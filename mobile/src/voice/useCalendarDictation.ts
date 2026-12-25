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
import { useConsent } from '../store/consent';
import { useSession } from '../store/session';
import { calendarPlan, type Appointment } from './calendarPlan';
import { playSpeech, type SpeechPlayback } from './speech';
import { VoiceToolExecutor } from './toolExecutor';
import { VoiceUsageMeter } from './usageMeter';

type Draft = { event: Appointment; sessionId: string; callId: string; conflict?: string };
type Phase = 'Preparing…' | 'Listening…' | 'Understanding…' | 'Speaking…' | 'Saving…' | '';
type Recognizer = { listen(): Promise<string>; stop(): Promise<void> };
const limit = 'Your monthly voice minutes are used up. You can still add an event manually.';

export function useCalendarDictation() {
  const queryClient = useQueryClient();
  const owner = useSession(s => s.profile?.id);
  const allowed = useConsent(s => s.ai && s.voice);
  const [phase, setPhase] = useState<Phase>('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [typed, setTyped] = useState('');
  const [draft, setDraft] = useState<Draft>();
  const pending = useRef('');
  const active = useRef<AbortController | null>(null);
  const authorized = useCallback(() => !!owner && useSession.getState().profile?.id === owner &&
    useConsent.getState().ai && useConsent.getState().voice && AppState.currentState === 'active', [owner]);

  const stop = useCallback(() => {
    active.current?.abort();
    active.current = null;
    setPhase('');
  }, []);

  const listen = useCallback(async (input = '') => {
    if (active.current || !authorized()) return;
    const turn = new AbortController();
    active.current = turn;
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
      if (clock) clearInterval(clock);
      if (listening) void mic?.stop();
      playback?.stop();
    };
    turn.signal.addEventListener('abort', release, { once: true });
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
      while (valid()) {
        setPhase('Listening…');
        listening = !input;
        const words = input || (await mic!.listen()).trim();
        listening = false;
        if (!valid()) return;
        if (!words) throw Error('No speech detected. Try again or type the event below.');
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
          setDraft({ event: plan.event, sessionId, callId: randomUUID() });
          return;
        }
        pending.current = [pending.current, words].filter(Boolean).join(' ').slice(-1000);
        setMessage(plan.question);
        if (input) return; // Typed fallback never turns the microphone back on.
        if (useSession.getState().profile?.preference?.voiceEnabled !== false) {
          setPhase('Speaking…');
          await new Promise<void>(resolve => {
            const done = () => { turn.signal.removeEventListener('abort', done); resolve(); };
            turn.signal.addEventListener('abort', done, { once: true });
            playback = playSpeech([plan.question], {
              onPreparing: () => {}, onPlaying: () => {}, onFinished: done, onError: () => done(),
            });
          });
        }
      }
    } catch (e) {
      if (valid()) setError(e instanceof Error ? e.message : 'Try again or type your event below.');
    } finally {
      turn.signal.removeEventListener('abort', release);
      if (!turn.signal.aborted) release();
      meter.finish();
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

  async function save() {
    if (!owner || !draft || active.current || !authorized()) return;
    if (Date.parse(draft.event.startAt) <= Date.now()) {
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
        name: 'create_calendar_event', sessionId: draft.sessionId, callId: draft.callId,
        args: { ...draft.event, ...(draft.conflict ? { allowScheduleConflict: true } : {}) },
      }) as { success: boolean; requiresConfirmation?: boolean; warnings?: string[]; error?: string };
      if (active.current !== turn || !authorized()) return;
      if (result.requiresConfirmation) {
        setDraft({ ...draft, conflict: result.warnings?.join('\n') || 'This overlaps your schedule.' });
      } else if (result.success) {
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

  return { allowed, phase, draft, message, error, typed, setTyped, listen, stop, reset, save };
}
