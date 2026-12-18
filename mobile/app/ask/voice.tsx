import { requireOptionalNativeModule } from 'expo';
import { requestRecordingPermissionsAsync } from 'expo-audio';
import { router, useFocusEffect } from 'expo-router';
import * as Speech from 'expo-speech';
import { useCallback, useRef, useState } from 'react';
import { AppState, Button, ScrollView, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAsk } from '../../src/query/useAssistant';
import { useAppearance } from '../../src/store/appearance';
import { useAssistantStore } from '../../src/store/assistant';
import { useConsent } from '../../src/store/consent';
import { useTheme } from '../../src/theme';
import { converse, type Phase } from '../../src/voice/screened';

const voice = requireOptionalNativeModule<{ listen(): Promise<string>; stop(): Promise<void> }>('NexdoVoice');

export default function AskVoice() {
  const { colors, typography } = useTheme();
  const { ai, voice: allowed, setConsent } = useConsent();
  const { turn, lastAssistantPrompt } = useAssistantStore();
  const { mutateAsync, isPending } = useAsk();
  const [phase, setPhase] = useState<Phase | null>(null);
  const [error, setError] = useState('');
  const session = useRef<AbortController | null>(null);
  const stop = useCallback(() => {
    if (!session.current) return;
    session.current.abort();
    session.current = null;
    void voice?.stop();
    void Speech.stop();
    setPhase(null);
  }, []);

  useFocusEffect(useCallback(() => {
    if (!ai || !allowed) stop();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background') stop();
    });
    return () => { subscription.remove(); stop(); };
  }, [stop, ai, allowed]));

  async function start() {
    if (session.current || !ai || !allowed || isPending) return;
    const active = new AbortController();
    session.current = active;
    const { signal } = active;
    setError('');
    setPhase('listening');
    try {
      if (!voice) throw Error('Install the updated app to use on-device voice.');
      if (!(await requestRecordingPermissionsAsync()).granted) throw Error('Allow microphone access in Settings.');
      await converse(signal, {
        phase: setPhase,
        listen: () => voice.listen(),
        ask: async text => {
          if (!useConsent.getState().voice || AppState.currentState !== 'active') return;
          return mutateAsync({ text });
        },
        speak: reply => new Promise<void>((resolve, reject) => {
          Speech.speak(reply, {
            volume: useAppearance.getState().voiceVolume,
            onDone: resolve,
            onStopped: () => { active.abort(); resolve(); },
            onError: () => reject(Error('Could not play the answer.')),
          });
        }),
      });
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : 'Voice unavailable. Try typing in Ask NexDo.');
    } finally {
      if (session.current === active) { session.current = null; setPhase(null); }
    }
  }

  async function decide(accept: boolean) {
    setError('');
    try { await mutateAsync({ text: accept ? 'yes' : 'no', accept }); }
    catch { setError('Could not confirm the result. Check your plan before retrying.'); }
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
      <ScrollView contentContainerStyle={{ padding: 24, gap: 20 }}>
        <Button title="Close" onPress={() => { stop(); router.back(); }} />
        <Text accessibilityRole="header" style={{ color: colors.ink, fontSize: 28, fontWeight: '600' }}>Ask NexDo</Text>
        <Text style={[typography.body, { color: colors.secondary }]}>
          English speech is transcribed on this device. NexDo may share screened text and relevant task and calendar details with OpenAI. Voice listens again after each reply until you stop.
        </Text>
        {!ai || !allowed ? (
          <Button title="Allow voice and AI" onPress={() => setConsent({ ai: true, voice: true })} />
        ) : <>
          {lastAssistantPrompt && <Text style={{ color: colors.secondary }}>{lastAssistantPrompt}</Text>}
          {turn && <Text style={[typography.body, { color: colors.ink }]}>{turn.spoken || turn.visual.summary}</Text>}
          {phase ? <Button title={'Stop · ' + phase} onPress={stop} /> : turn?.confirmation ? <>
            <Text style={{ color: colors.ink }}>{turn.confirmation.prompt}</Text>
            <Button title="Apply changes" disabled={isPending} onPress={() => void decide(true)} />
            <Button title="Keep current plan" disabled={isPending} onPress={() => void decide(false)} />
          </> : <Button title="Start conversation" disabled={isPending} onPress={() => void start()} />}
        </>}
        {!!error && <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text>}
      </ScrollView>
    </SafeAreaView>
  );
}
