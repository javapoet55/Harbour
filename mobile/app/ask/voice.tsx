import { requireOptionalNativeModule } from 'expo';
import { requestRecordingPermissionsAsync } from 'expo-audio';
import { router, useFocusEffect } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { endpoints } from '../../src/api';
import { useSession } from '../../src/store/session';
import { recordVoiceUsage } from '../../src/query/useVoiceUsage';
import { VoiceUsageMeter } from '../../src/voice/usageMeter';
import { speechChunks } from '../../src/lib/speechText';
import { playSpeech } from '../../src/voice/speech';
import { useCallback, useRef, useState } from 'react';
import { AppState, Button, ScrollView, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAsk } from '../../src/query/useAssistant';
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
  const owner = useSession(s => s.profile?.id);
  const client = useQueryClient();
  const interrupt = useRef<(() => void) | null>(null);
  const session = useRef<AbortController | null>(null);
  const stop = useCallback(() => {
    if (!session.current) return;
    session.current.abort();
    session.current = null;
    void voice?.stop();
    interrupt.current?.();
    setPhase(null);
  }, []);

  useFocusEffect(useCallback(() => {
    if (!ai || !allowed) stop();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background') stop();
    });
    return () => { subscription.remove(); stop(); };
  }, [stop, ai, allowed, owner]));

  async function start() {
    if (session.current || !ai || !allowed || isPending) return;
    const active = new AbortController();
    session.current = active;
    const { signal } = active;
    let timer: ReturnType<typeof setInterval> | undefined;
    const meter = new VoiceUsageMeter({ sessionId: randomUUID(), record: (id, seconds) => {
      if (owner && useSession.getState().profile?.id === owner) return recordVoiceUsage(client, id, seconds);
    } });
    setError('');
    setPhase('listening');
    try {
      if (!voice) throw Error('Install the updated app to use on-device voice.');
      if (!(await requestRecordingPermissionsAsync()).granted) throw Error('Allow microphone access in Settings.');
      if (signal.aborted) return;
      const usage = await endpoints.voiceUsage();
      if (signal.aborted) return;
      if (!usage.remainingSeconds) throw Error('Your monthly voice minutes are used up.');
      timer = setInterval(() => {
        if (signal.aborted) return;
        meter.tick('listening');
        if (meter.activeSeconds >= usage.remainingSeconds) { stop(); setError('Your monthly voice minutes are used up.'); }
      }, 1000);
      await converse(signal, {
        phase: setPhase,
        listen: () => voice.listen(),
        ask: async text => {
          if (!useConsent.getState().voice || AppState.currentState !== 'active') return;
          return mutateAsync({ text });
        },
        speak: reply => new Promise<void>((resolve, reject) => {
          if (signal.aborted || useSession.getState().profile?.preference?.voiceEnabled === false) { resolve(); return; }
          const done = (error?: string) => {
            interrupt.current = null;
            if (error) reject(Error(error)); else resolve();
          };
          const playback = playSpeech(speechChunks(reply), {
            onPreparing: () => {}, onPlaying: () => {}, onFinished: () => done(), onError: done,
          });
          interrupt.current = () => { playback.stop(); done(); };
        }),
      });
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : 'Voice unavailable. Try typing in Ask NexDo.');
    } finally {
      if (timer) clearInterval(timer);
      meter.finish();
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
          {phase === 'speaking' && <Button title="Interrupt reply" onPress={() => interrupt.current?.()} />}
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
