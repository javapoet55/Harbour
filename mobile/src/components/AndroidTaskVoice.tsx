import { requireOptionalNativeModule } from 'expo';
import { requestRecordingPermissionsAsync } from 'expo-audio';
import { randomUUID } from 'expo-crypto';
import { router, useFocusEffect } from 'expo-router';
import * as Speech from 'expo-speech';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Button, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { endpoints, getApi, type TaskResponse } from '../api';
import { queryKeys } from '../query/keys';
import { replaceTask, scheduleRequest, isConflictCancelled } from '../query/useTasks';
import { recordVoiceUsage } from '../query/useVoiceUsage';
import { useAppearance } from '../store/appearance';
import { useConsent } from '../store/consent';
import { useSession } from '../store/session';
import { useTheme } from '../theme';
import { endsConversation } from '../voice/screened';
import { nextPending, taskGreeting, type TaskVoicePlan } from '../voice/task-greeting';

const voice = requireOptionalNativeModule<{ listen(): Promise<string>; stop(): Promise<void> }>('NexdoVoice');
type Draft = Extract<TaskVoicePlan, { action: 'create' | 'correct' }> & { key: string };
/** Dedicated Android task input: microphone stays on device, only screened text goes to task-plan. */
export function AndroidTaskVoice({ projectId, onClose }: { projectId?: string; onClose?: () => void }) {
  const { colors, typography } = useTheme();
  const profile = useSession(s => s.profile), owner = profile?.id;
  const consent = useConsent(), queryClient = useQueryClient();
  const [phase, setPhase] = useState(''), [message, setMessage] = useState(''), [error, setError] = useState('');
  const [draft, setDraft] = useState<Draft>(), [saving, setSaving] = useState(false);
  const active = useRef<AbortController | null>(null), greeted = useRef(false), saveLock = useRef(false);
  const pending = useRef<string | undefined>(undefined);
  const stop = useCallback(() => {
    const session = active.current;
    active.current = null;
    if (session) { session.abort(); void voice?.stop(); void Speech.stop(); }
    setPhase('');
  }, []);
  useEffect(() => {
    greeted.current = false; pending.current = undefined; setDraft(undefined); setMessage(''); setError('');
  }, [owner]);
  useFocusEffect(useCallback(() => {
    if (!consent.ai || !consent.voice) { stop(); setDraft(undefined); pending.current = undefined; setMessage(''); setError(''); }
    const listener = AppState.addEventListener('change', state => {
      if (state === 'background') { stop(); pending.current = undefined; setDraft(undefined); }
    });
    return () => { listener.remove(); stop(); pending.current = undefined; };
  }, [stop, consent.ai, consent.voice, owner]));
  const authorized = () => !!owner && useSession.getState().profile?.id === owner &&
    useConsent.getState().ai && useConsent.getState().voice && AppState.currentState === 'active';
  async function listen() {
    if (!authorized() || active.current || saveLock.current || draft) return;
    const current = new AbortController(); active.current = current;
    const valid = () => !current.signal.aborted && active.current === current && authorized();
    let started = 0, timer: ReturnType<typeof setInterval> | undefined;
    const sessionId = randomUUID();
    const report = () => {
      if (started && useSession.getState().profile?.id === owner)
        void recordVoiceUsage(queryClient, sessionId, Math.ceil((Date.now() - started) / 1000));
    };
    async function say(text: string) {
      if (!valid()) return;
      setMessage(text);
      if (profile?.preference?.voiceEnabled === false) return;
      setPhase('Speaking…');
      await new Promise<void>(resolve => {
        const done = () => { current.signal.removeEventListener('abort', done); resolve(); };
        current.signal.addEventListener('abort', done, { once: true });
        Speech.speak(text, { volume: useAppearance.getState().voiceVolume, onDone: done, onStopped: done, onError: done });
      });
    }
    try {
      setError(''); setPhase('Preparing…');
      if (!voice) throw Error('Install the latest Android build to use on-device speech.');
      if (!(await requestRecordingPermissionsAsync()).granted) throw Error('Allow microphone access in Settings.');
      if (!valid()) return;
      const usage = await endpoints.voiceUsage();
      if (!valid()) return;
      if (usage.remainingSeconds <= 0) throw Error('Your monthly voice minutes are used up. You can still add tasks manually.');
      started = Date.now();
      let lastReported = 0;
      timer = setInterval(() => {
        const elapsed = Date.now() - started;
        if (elapsed - lastReported >= 15000) { lastReported = elapsed; report(); }
        if (Date.now() - started >= usage.remainingSeconds * 1000 && valid()) {
          stop(); setError('Your monthly voice minutes are used up.');
        }
      }, 1000);
      if (!greeted.current) {
        await say(taskGreeting(profile?.name)); if (!valid()) return;
        greeted.current = true;
      }
      let misses = 0;
      while (valid()) {
        if (Date.now() - started >= usage.remainingSeconds * 1000) throw Error('Your monthly voice minutes are used up.');
        setPhase('Listening…');
        const words = (await voice.listen()).trim();
        if (!valid()) return;
        if (endsConversation(words)) { pending.current = undefined; await say('You’re all set.'); return; }
        if (!words) {
          if (++misses >= 2) { setMessage('Try again or type the task manually.'); return; }
          await say('Could you repeat that?'); continue;
        }
        misses = 0;
        setPhase('Planning…');
        const result = await getApi().post<TaskVoicePlan>('/api/voice/task-plan',
          { consent: true, realtime: true, transcript: words, ...(pending.current ? { pending: pending.current } : {}) },
          { timeoutMs: 35000 });
        if (!valid()) return;
        if (result.action === 'finish') { pending.current = undefined; setMessage('All done.'); return; }
        if (result.action === 'clarify') {
          pending.current = nextPending(pending.current, words, result.resetPending);
          await say(result.question); continue;
        }
        pending.current = undefined;
        if (result.action !== 'create' || !result.title) throw Error('Please dictate one new task.');
        setDraft({ ...result, key: randomUUID() });
        await say('Please review your task and tap Save task.');
        return;
      }
    } catch (e) {
      if (valid()) setError(e instanceof Error ? e.message : 'Voice unavailable. Try again or type your task.');
    } finally {
      if (timer) clearInterval(timer);
      report();
      if (active.current === current) { active.current = null; setPhase(''); }
    }
  }
  async function save() {
    if (!draft || saveLock.current || active.current || !authorized()) return;
    saveLock.current = true; setSaving(true); setError('');
    try {
      const body = { title: draft.title, notes: '', durationMin: draft.durationMin, startAt: draft.scheduledAt,
        idempotencyKey: draft.key, ...(projectId ? { projectId } : {}) };
      const result = await scheduleRequest(
        (input) => {
          if (!authorized()) return Promise.reject(Error('Voice consent or account changed. Nothing was saved.'));
          return getApi().post<TaskResponse>('/api/tasks', input);
        }, body, conflict => Alert.alert('Schedule conflict', conflict.warnings.join('\n'), [
          { text: 'Cancel', style: 'cancel', onPress: conflict.cancel }, { text: 'Save anyway', onPress: conflict.confirm },
        ], { cancelable: true, onDismiss: conflict.cancel }));
      if (useSession.getState().profile?.id !== owner) return;
      if (!result.task?.id || result.task.title !== draft.title) throw Error('Check Tasks to verify the save.');
      replaceTask(queryClient, result.task);
      void queryClient.invalidateQueries({ queryKey: queryKeys.agenda.all() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() });
      setDraft(undefined); setMessage('Task saved. Start listening to add another.');
    } catch (e) { if (!isConflictCancelled(e)) setError(e instanceof Error ? e.message : 'Unable to save task.'); }
    finally { saveLock.current = false; setSaving(false); }
  }
  return <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
    <ScrollView contentContainerStyle={{ padding: 24, gap: 20 }}>
      <Button title="Close" onPress={() => { stop(); (onClose ?? (() => router.back()))(); }} />
      <Text accessibilityRole="header" style={{ color: colors.ink, fontSize: 28, fontWeight: '600' }}>Add by Voice</Text>
      <Text style={[typography.body, { color: colors.secondary }]}>Your voice is transcribed on this device. Only screened text is shared for task planning. Review the task before saving it.</Text>
      {!consent.ai || !consent.voice ? <Button title="Allow voice and AI" onPress={() => consent.setConsent({ ai: true, voice: true })} /> : <>
        <Text accessibilityLiveRegion="polite" style={{ color: colors.ink }}>{message || taskGreeting(profile?.name)}</Text>
        {phase === 'Speaking…' && <Button title="Interrupt reply" onPress={() => void Speech.stop()} />}
        {phase ? <Button title={'Stop · ' + phase} onPress={stop} /> : draft ? <View style={{ gap: 12 }}>
          <Text style={{ color: colors.ink, fontWeight: '700' }}>{draft.title}</Text>
          <Text style={{ color: colors.secondary }}>{draft.scheduledAt ? new Date(draft.scheduledAt).toLocaleString() : 'Unscheduled'} · {draft.durationMin} minutes</Text>
          <Button title="Save task" disabled={saving} onPress={() => void save()} />
          <Button title="Discard draft" disabled={saving} onPress={() => { setDraft(undefined); setMessage('Ready for another task.'); }} />
        </View> : <Button title="Start listening" disabled={!owner || saving} onPress={() => void listen()} />}
      </>}
      {!!error && <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text>}
    </ScrollView>
  </SafeAreaView>;
}
