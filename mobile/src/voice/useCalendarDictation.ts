import { useQueryClient } from '@tanstack/react-query';
import { requireOptionalNativeModule } from 'expo';
import { requestRecordingPermissionsAsync } from 'expo-audio';
import { randomUUID } from 'expo-crypto';
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { endpoints, getApi } from '../api';
import { synchronizeDeviceTimeZone } from '../query/useProfile';
import { recordVoiceUsage } from '../query/useVoiceUsage';
import { useAppearance } from '../store/appearance';
import { useConsent } from '../store/consent';
import { useSession } from '../store/session';
import { calendarPlan, moveAppointment, replacementTime, type Appointment } from './calendarPlan';
import { playSpeech, type SpeechPlayback } from './speech';
import { VoiceToolExecutor } from './toolExecutor';
import { endsConversation } from './screened';
import { VoiceUsageMeter } from './usageMeter';

type Draft = { event: Appointment; sessionId: string; callId: string; dictated: boolean; conflict?: string; duplicateSlots?: Appointment[] };
type Phase = 'Preparing…' | 'Listening…' | 'Understanding…' | 'Speaking…' | 'Saving…' | '';
type Recognizer = { listen(): Promise<string>; stop(): Promise<void> };
const limit = 'Your monthly voice minutes are used up. You can still add an event manually.';

const conflictPrompts = [
  'This time conflicts with your schedule. What would you like to do? Say save anyway, dictate again, or cancel.',
  'I didn’t catch that. Please say save anyway, dictate again, or cancel.',
];
const canSpeak = () => useSession.getState().profile?.preference?.voiceEnabled !== false &&
  useAppearance.getState().voiceVolume > 0;

// Match whole local answers only. Never ask the planner for permission to override.
function conflictChoice(words: string) {
  switch (words.toLowerCase().replace(/[\s\p{P}]+/gu, ' ').trim()) {
    case 'save anyway': case 'save it anyway': case 'yes save anyway': case 'yes save it anyway':
    case 'save anyway please': return 'save';
    case 'dictate again': case 'try again': case 'start over': case 'change the time':
    case 'reschedule': return 'again';
    case 'no': case 'cancel': case 'cancel it': case 'stop': case 'never mind':
    case 'nevermind': case 'don t save': case 'do not save': return 'cancel';
    default: return 'unclear';
  }
}

export function useCalendarDictation(onCancel: () => void) {
  const queryClient = useQueryClient();
  const owner = useSession(s => s.profile?.id);
  const allowed = useConsent(s => s.ai && s.voice);
  const [phase, setPhase] = useState<Phase>('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [typed, setTyped] = useState('');
  const [draft, setDraft] = useState<Draft>();
  const pending = useRef('');
  const interrupt = useRef<(() => void) | null>(null);
  const active = useRef<AbortController | null>(null);
  const conflictTurn = useRef<AbortController | null>(null);
  const authorized = useCallback(() => !!owner && useSession.getState().profile?.id === owner &&
    useConsent.getState().ai && useConsent.getState().voice && AppState.currentState === 'active', [owner]);

  const stop = useCallback(() => {
    active.current?.abort();
    active.current = null;
    setPhase('');
  }, []);

  const listen = useCallback(async (input = '', conflict?: Draft) => {
    if (active.current || !authorized()) return;
    const turn = new AbortController();
    active.current = turn;
    if (conflict) conflictTurn.current = turn;
    const valid = () => active.current === turn && authorized();
    const sessionId = randomUUID();
    const meter = new VoiceUsageMeter({ sessionId, record: (id, seconds) => {
      if (useSession.getState().profile?.id === owner) return recordVoiceUsage(queryClient, id, seconds);
    } });
    let clock: ReturnType<typeof setInterval> | undefined;
    let mic: Recognizer | null = null;
    let playback: SpeechPlayback | undefined;
    let listening = false;
    const release = () => {
      if (active.current === turn) interrupt.current = null;
      if (clock) clearInterval(clock);
      if (listening) void mic?.stop();
      playback?.stop();
    };
    turn.signal.addEventListener('abort', release, { once: true });
    const speak = (text: string) => new Promise<boolean>(resolve => {
      setPhase('Speaking…');
      const abort = () => resolve(false);
      const done = (ok: boolean) => {
        turn.signal.removeEventListener('abort', abort);
        interrupt.current = null;
        resolve(ok);
      };
      turn.signal.addEventListener('abort', abort, { once: true });
      if (!conflict) interrupt.current = () => { playback?.stop(); done(true); };
      playback = playSpeech([text], {
        onPreparing: () => {}, onPlaying: () => {}, onFinished: () => done(true), onError: () => done(false),
      });
    });
    setPhase('Preparing…');
    setError('');
    try {
      if (!input) {
        mic = requireOptionalNativeModule<Recognizer>('NexdoVoice');
        if (!mic) throw Error('On-device speech is unavailable. Type your event below.');
        if (!(await requestRecordingPermissionsAsync()).granted) {
          throw Error('Allow microphone access in Settings or type your event below.');
        }
        if (!valid()) return;
      }
      await synchronizeDeviceTimeZone(queryClient);
      if (!valid()) return;
      const usage = await endpoints.voiceUsage();
      if (!valid()) return;
      if (usage.remainingSeconds <= 0) throw Error(limit);
      clock = setInterval(() => {
        meter.tick(listening ? 'listening' : 'processing');
        if (meter.activeSeconds >= usage.remainingSeconds && valid()) { stop(); setError(limit); }
      }, 1000);
      if (conflict) {
        const zone = useSession.getState().profile?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
        const slots = conflict.duplicateSlots;
        const choices = slots?.map(slot => new Intl.DateTimeFormat('en-US', {
          hour: 'numeric', minute: '2-digit', timeZone: zone,
        }).format(new Date(slot.startAt))).join(' or ');
        const prompts = slots ? [
          'That event is already on your calendar at that time.' + (choices ? ' I found ' + choices + '.' : '') +
            ' What other time would you like? You can also say cancel.',
          'Please say a different time with A M or P M, or say cancel.',
        ] : conflictPrompts;
        for (const prompt of prompts) {
          if (!valid() || !canSpeak() || !(await speak(prompt)) || !valid() || !canSpeak()) return;
          setPhase('Listening…');
          listening = true;
          const answer = await mic!.listen();
          listening = false;
          if (!valid() || !canSpeak()) return;
          const choice = conflictChoice(answer);
          if (slots) {
            const revised = replacementTime(conflict.event, slots, answer, zone);
            if (revised) return revised;
            if (choice === 'save') continue;
          }
          if (choice !== 'unclear') return choice;
        }
        return;
      }
      let misses = 0;
      while (valid()) {
        setPhase('Listening…');
        listening = !input;
        const words = input || (await mic!.listen()).trim();
        listening = false;
        if (!valid()) return;
        if (endsConversation(words)) { pending.current = ''; setMessage('All done.'); return; }
        if (!words) {
          if (++misses >= 2) {
            setTyped(pending.current);
            pending.current = '';
            throw Error('I couldn’t catch that. Edit the event below or try again.');
          }
          if (canSpeak()) await speak('Could you repeat that?');
          continue;
        }
        misses = 0;
        setPhase('Understanding…');
        const raw = await getApi().post<unknown>('/api/voice/task-plan', {
          scope: 'calendar', consent: true, transcript: words, pending: pending.current || undefined,
        }, { timeoutMs: 35000 });
        if (!valid()) return;
        const plan = calendarPlan(raw);
        setTyped('');
        if (plan.action === 'finish') { pending.current = ''; setMessage('All done.'); return; }
        if (plan.action === 'review') {
          pending.current = '';
          setMessage('');
          setDraft({ event: plan.event, sessionId, callId: randomUUID(), dictated: !input });
          return;
        }
        const combined = [pending.current, words].filter(Boolean).join(' ');
        if (combined.length > 1000) { setTyped(combined); pending.current = ''; throw Error('Please shorten the event below.'); }
        pending.current = combined;
        setMessage(plan.question);
        if (input) return; // Typed fallback never turns the microphone back on.
        if (useSession.getState().profile?.preference?.voiceEnabled !== false) {
          await speak(plan.question);
        }
      }
    } catch (e) {
      if (valid()) setError(conflict ? 'Voice unavailable. Choose an option below.' :
        e instanceof Error ? e.message : 'Try again or type your event below.');
    } finally {
      turn.signal.removeEventListener('abort', release);
      if (!turn.signal.aborted) release();
      meter.finish();
      if (conflictTurn.current === turn) conflictTurn.current = null;
      if (active.current === turn) { active.current = null; setPhase(''); }
    }
  }, [authorized, owner, queryClient, stop]);

  const reset = useCallback(() => {
    stop();
    pending.current = '';
    setMessage(''); setError(''); setDraft(undefined); setTyped('');
  }, [stop]);

  useFocusEffect(useCallback(() => {
    const listener = AppState.addEventListener('change', state => {
      if (state === 'background') reset();
    });
    if (allowed) void listen();
    return () => { listener.remove(); reset(); };
  }, [allowed, listen, reset]));

  function selectSlot(target: Draft, event: Appointment) {
    if (!authorized() || (active.current && active.current !== conflictTurn.current)) return;
    stop();
    setError('');
    setDraft({ event, sessionId: target.sessionId, callId: randomUUID(), dictated: target.dictated });
  }

  async function resolveConflict(blocked: Draft) {
    const choice = await listen('', blocked);
    if (!choice || !authorized() || active.current) return;
    if (typeof choice === 'object') selectSlot(blocked, choice);
    else if (choice === 'cancel') onCancel();
    else if (choice === 'again') { reset(); await listen(); }
    else if (choice === 'save' && !blocked.duplicateSlots) await save(blocked);
  }

  async function save(target = draft): Promise<void> {
    if (!owner || !target || target.duplicateSlots || !authorized()) return;
    if (target.conflict && active.current && active.current === conflictTurn.current) stop();
    if (active.current) return;
    if (Date.parse(target.event.startAt) <= Date.now()) {
      setError('That time has passed. Dictate a new event.');
      return;
    }
    const turn = new AbortController();
    active.current = turn;
    setPhase('Saving…');
    setError('');
    const executor = new VoiceToolExecutor({
      scope: 'calendar', ownerId: owner, queryClient, uuid: randomUUID,
      currentOwnerId: () => useSession.getState().profile?.id, consent: useConsent.getState,
    });
    try {
      // Reuse both IDs across overlap approval and retries after uncertain delivery.
      const result = await executor.execute({
        name: 'create_calendar_event', sessionId: target.sessionId, callId: target.callId,
        args: { ...target.event, ...(target.conflict ? { allowScheduleConflict: true } : {}) },
      }) as { success: boolean; duplicate?: boolean; alternatives?: string[]; requiresConfirmation?: boolean; warnings?: string[]; error?: string };
      if (active.current !== turn || !authorized()) return;
      if (result.duplicate) {
        const duplicateSlots = (result.alternatives ?? []).map(at => moveAppointment(target.event, Date.parse(at)))
          .filter((slot): slot is Appointment => !!slot).slice(0, 2);
        const blocked = { ...target, conflict: 'This event already exists. Choose a different time or cancel.', duplicateSlots };
        setDraft(blocked);
        if (target.dictated && canSpeak()) {
          active.current = null;
          await resolveConflict(blocked);
        }
      } else if (result.requiresConfirmation) {
        const blocked = { ...target, conflict: result.warnings?.join('\n') || 'This overlaps your schedule.' };
        setDraft(blocked);
        if (target.dictated && !target.conflict && canSpeak()) {
          active.current = null;
          await resolveConflict(blocked);
        }
      } else if (result.success) {
        const saved = (result as { event?: Appointment & { id?: string } }).event;
        if (!saved?.id || saved.title !== target.event.title || Date.parse(saved.startAt) !== Date.parse(target.event.startAt)
          || Date.parse(saved.endAt) !== Date.parse(target.event.endAt)) throw Error('Unverified event');
        setDraft(undefined);
        setMessage('Event saved. You can add another appointment.');
      } else {
        setError(result.error || 'No event was saved. Check the details and try again.');
      }
    } catch {
      if (active.current === turn && authorized()) setError('Couldn’t confirm the save. Check Calendar before retrying.');
    } finally {
      if (active.current === turn) { active.current = null; setPhase(''); }
    }
  }

  return { selectSlot, resolveConflict, interrupt: () => interrupt.current?.(), allowed, phase, draft, message, error, typed, setTyped, listen, stop, reset, save };
}
