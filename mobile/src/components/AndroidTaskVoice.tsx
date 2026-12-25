import { requireOptionalNativeModule } from 'expo';
import { requestRecordingPermissionsAsync } from 'expo-audio';
import { randomUUID } from 'expo-crypto';
import { router, useFocusEffect } from 'expo-router';
import * as Speech from 'expo-speech';
import {createAudioPlayer,setAudioModeAsync} from 'expo-audio';
import {File,Paths} from 'expo-file-system';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Button, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { endpoints, getApi } from '../api';
import { isApiError } from '../api/client';
import { queryKeys } from '../query/keys';
import { synchronizeDeviceTimeZone } from '../query/useProfile';
import { recordVoiceUsage } from '../query/useVoiceUsage';
import { useAppearance } from '../store/appearance';
import { useConsent } from '../store/consent';
import { useSession } from '../store/session';
import { useTheme } from '../theme';
import { nextPending, taskGreeting, type TaskVoicePlan } from '../voice/task-greeting';

const voice = requireOptionalNativeModule<{ listen(): Promise<string>; stop(): Promise<void>; inputs(): Promise<string[]>; selectInput(name:string): Promise<boolean>; releaseInput(): Promise<void> }>('NexdoVoice');
type Draft = Extract<TaskVoicePlan, { action: 'create' | 'correct' }>;
type Saved = {id: string; title: string; startAt?: string | null; durationMin: number};
type ToolResult = {success: boolean; task?: Saved; requiresConfirmation?: boolean; warnings?: string[]; error?: string; uncertain?: boolean};
/** Dedicated Android task input: microphone stays on device, only screened text goes to task-plan. */
export function AndroidTaskVoice({ projectId, onClose }: { projectId?: string; onClose?: () => void }) {
  const { colors, typography } = useTheme();
  const profile = useSession(s => s.profile), owner = profile?.id;
  const consent = useConsent(), queryClient = useQueryClient();
  const [phase, setPhase] = useState(''), [message, setMessage] = useState(''), [error, setError] = useState('');
  const [typed, setTyped] = useState(''), [route, setRoute] = useState('');
  const [routes, setRoutes] = useState<string[] | null>(null);
  const last = useRef<Saved | null>(null);
  const active = useRef<AbortController | null>(null), greeted = useRef(false), saveLock = useRef(false);
  const pending = useRef<string | undefined>(undefined);
  const running = useRef(false);
  const stop = useCallback(() => {
    const session = active.current;
    active.current = null;
    if (session) { session.abort(); void voice?.stop(); void voice?.releaseInput(); void Speech.stop(); }
    setPhase('');
  }, []);
  useEffect(() => {
    greeted.current = false; pending.current = undefined; last.current = null; setMessage(''); setError(''); setTyped(''); setRoute(''); setRoutes(null);
  }, [owner]);
  useFocusEffect(useCallback(() => {
    if (!consent.ai || !consent.voice) { stop(); last.current = null; pending.current = undefined; setMessage(''); setError(''); }
    const listener = AppState.addEventListener('change', state => {
      if (state === 'background') { stop(); pending.current = undefined; last.current = null; }
    });
    return () => { listener.remove(); stop(); pending.current = undefined; last.current=null; };
  }, [stop, consent.ai, consent.voice, owner]));
  const authorized = () => !!owner && useSession.getState().profile?.id === owner &&
    useConsent.getState().ai && useConsent.getState().voice && AppState.currentState === 'active';
  async function listen(initial?: string) {
    if (!authorized() || active.current || saveLock.current || running.current) return;
    running.current = true;
    const current = new AbortController(); active.current = current;
    const valid = () => !current.signal.aborted && active.current === current && authorized();
    let started = 0, timer: ReturnType<typeof setInterval> | undefined;
    const sessionId = randomUUID();
    const report = () => {
      if (started && useSession.getState().profile?.id === owner)
        void recordVoiceUsage(queryClient, sessionId, Math.ceil((Date.now() - started) / 1000));
    };
    async function say(text: string, local = false) {
      if (!valid()) return;
      setMessage(text);
      if (profile?.preference?.voiceEnabled === false) return;
      setPhase('Speaking…');
      if (!local) {
        let file: File | undefined;
        let player: ReturnType<typeof createAudioPlayer> | undefined;
        try {
          const bytes = await getApi().requestBytes('/api/voice/task-reply', {body:{consent:true,text:text.slice(0,500)},accept:'audio/wav',timeoutMs:30000});
          if (!valid()) return;
          if (!bytes?.mime.startsWith('audio/wav')) throw Error('Voice reply unavailable');
          file = new File(Paths.cache,randomUUID()+'.wav'); file.create(); file.write(bytes.base64,{encoding:'base64'});
          await setAudioModeAsync({playsInSilentMode:true,shouldPlayInBackground:false,interruptionMode:'doNotMix'});
          if (!valid()) return;
          const audio = player = createAudioPlayer(file.uri);
          audio.volume = useAppearance.getState().voiceVolume;
          await new Promise<void>(resolve=>{
            const done=()=>{clearTimeout(timeout);current.signal.removeEventListener('abort',done);subscription.remove();resolve();};
            const subscription=audio.addListener('playbackStatusUpdate',status=>{if(status.didJustFinish)done();});
            const timeout=setTimeout(done,60000);
            current.signal.addEventListener('abort',done,{once:true});
            audio.play();
          });
          return;
        } catch(e) {
          if (isApiError(e) && e.status === 429) throw e;
          if(valid()) setError('OpenAI spoken reply unavailable. Using device voice.');
        } finally {try{player?.remove();}catch{} try{file?.delete();}catch{} }
      }
      if(!valid())return;
      await new Promise<void>(resolve=>{
        const done=()=>{clearTimeout(timeout);current.signal.removeEventListener('abort',done);resolve();};
        const timeout=setTimeout(()=>{void Speech.stop();done();},30000);
        current.signal.addEventListener('abort',done,{once:true});
        Speech.speak(text,{volume:useAppearance.getState().voiceVolume,onDone:done,onStopped:done,onError:done});
      });
    }
    async function save(plan:Draft) {
      const correction=plan.action==='correct';
      if(correction && !last.current) return null;
      const args={title:plan.title,durationMin:plan.durationMin,
        ...(plan.scheduledAt ? {scheduledAt:plan.scheduledAt} : correction ? {} : {scheduledAt:new Date(Date.now()+60000).toISOString()}),
        ...(correction?{taskId:last.current!.id}:{})};
      const submit=(override=false)=>getApi().post<ToolResult>('/api/realtime/tool',{
        consent:true,scope:'general',sessionId,callId:randomUUID(),name:correction?'update_task':'create_task',
        ...(!correction&&projectId?{projectId}:{}),arguments:{...args,...(override?{allowScheduleConflict:true}:{})}
      });
      saveLock.current=true;
      try {
        let result:ToolResult;
        try{result=await submit();}catch{throw Error('Could not confirm save. Check Tasks before trying again.');}
        if(!valid())return null;
        if(result.requiresConfirmation){
          setPhase('Review schedule conflict…');
          const confirmed=await new Promise<boolean>(resolve=>{
            const cancel=()=>{current.signal.removeEventListener('abort',cancel);resolve(false);};
            current.signal.addEventListener('abort',cancel,{once:true});
            Alert.alert('Schedule conflict',(result.warnings??[]).join('\\n'),[
              {text:'Cancel',style:'cancel',onPress:cancel},
              {text:'Save anyway',onPress:()=>{current.signal.removeEventListener('abort',cancel);resolve(true);}}
            ],{cancelable:true,onDismiss:cancel});
          });
          if(!confirmed||!valid())return null;
          try{result=await submit(true);}catch{throw Error('Could not confirm save. Check Tasks before trying again.');}
        }
        if(!valid())return null;
        if(!result.success||!result.task)throw Error(result.error??'Could not confirm save. Check Tasks before trying again.');
        return result.task;
      } finally {
        saveLock.current=false;
        if(useSession.getState().profile?.id===owner){
          void queryClient.invalidateQueries({queryKey:queryKeys.tasks.all()});
          void queryClient.invalidateQueries({queryKey:queryKeys.agenda.all()});
          void queryClient.invalidateQueries({queryKey:queryKeys.projects.all()});
        }
      }
    }
    try {
      setError(''); setPhase('Preparing…');
      if (!initial && !voice) throw Error('Install the latest Android build to use on-device speech, or type your task.');
      if (!initial && !(await requestRecordingPermissionsAsync()).granted) throw Error('Allow microphone access in Settings.');
      if (!valid()) return;
      await synchronizeDeviceTimeZone(queryClient);
      if(!valid())return;
      const usage = await endpoints.voiceUsage();
      if (!valid()) return;
      if (usage.remainingSeconds <= 0) throw Error('Your monthly voice minutes are used up. You can still add tasks manually.');
      if (!initial && route && !(await voice?.selectInput(route))) setError('Requested route unavailable. Using the default microphone.');
      if(!valid())return;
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
        await say(taskGreeting(profile?.name), true); if (!valid()) return;
        greeted.current = true;
      }
      let silence=0, recovery=0, input=initial;
      while (valid()) {
        if (Date.now() - started >= usage.remainingSeconds * 1000) throw Error('Your monthly voice minutes are used up.');
        setPhase('Listening…');
        let words: string;
        try { words=(input ?? await voice!.listen()).trim(); input=undefined; recovery=0; }
        catch(e){if(!valid())return;if(recovery++===0){await say('Let’s try the microphone again.',true);continue;}throw e;}
        if (!valid()) return;
        if (!words) { if(++silence<=1){await say('I didn’t hear you. Try again.',true);continue;} setMessage('Tap Start listening or type your task.'); return; }
        silence=0;
        const short=words.toLowerCase().replace(/[.!?]/g,'').trim();
        if(last.current&&!pending.current&&/^(no|done|no thanks|no thank you)$/.test(short)){await say('All done. Have a great day!');return;}
        if(last.current&&!pending.current&&/^(yes|next|next task|yes please)$/.test(short)){await say('What would you like to add next?');if(initial)return;continue;}
        setPhase('Planning…');
        const result = await getApi().post<TaskVoicePlan>('/api/voice/task-plan',
          { consent: true, realtime: true, transcript: words, ...(pending.current ? { pending: pending.current } : {}), ...(last.current ? {last:{title:last.current.title,scheduledAt:last.current.startAt??null,durationMin:last.current.durationMin}} : {}) },
          { timeoutMs: 35000 });
        if (!valid()) return;
        if (result.action === 'finish') { pending.current = undefined; await say('All done. Have a great day!'); return; }
        if (result.action === 'clarify') {
          pending.current = nextPending(pending.current, words, result.resetPending);
          await say(result.question); if(initial)return; continue;
        }
        pending.current = undefined;
        if (!result.title) throw Error('Please dictate one task.');
        setPhase('Saving…');
        const saved=await save(result);
        if(!valid())return;
        if(saved){last.current=saved;await say((result.action==='correct'?'Task updated.':'Task saved.')+' Would you like to add another task or correct this one?');}
        else await say('No task was saved. What would you like to do next?');
        if(initial)return;
      }
    } catch (e) {
      if (valid()) setError(e instanceof Error ? e.message : 'Voice unavailable. Try again or type your task.');
    } finally {
      if (timer) clearInterval(timer);
      report();
      running.current=false;
      void voice?.releaseInput();
      if (active.current === current) { active.current = null; setPhase(''); }
    }
  }
  return <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
    <ScrollView contentContainerStyle={{ padding: 24, gap: 20 }}>
      <Button title="Close" onPress={() => { stop(); (onClose ?? (() => router.back()))(); }} />
      <Text accessibilityRole="header" style={{ color: colors.ink, fontSize: 28, fontWeight: '600' }}>Add by Voice</Text>
      <Text style={[typography.body, { color: colors.secondary }]}>Your voice is transcribed on this device. Only screened text is shared for task planning. Clear task requests are saved automatically. Scheduling conflicts require your confirmation.</Text>
      {!consent.ai || !consent.voice ? <Button title="Allow voice and AI" onPress={() => consent.setConsent({ ai: true, voice: true })} /> : <>
        <Text accessibilityLiveRegion="polite" style={{ color: colors.ink }}>{message || taskGreeting(profile?.name)}</Text>
        {!phase && <><Button title={route ? 'Requested input: '+route : 'Choose microphone'} onPress={()=>{
          if(routes){setRoutes(null);return;}
          if(!voice){setError('Microphone routing unavailable.');return;}
          void voice.inputs().then(setRoutes).catch(()=>setError('Microphone routing unavailable.'));
        }}/>
        {routes && <View style={{gap:8}}>
          <Text style={{color:colors.secondary}}>Request a communication route; speech recognition may use the system default.</Text>
          {['System default',...routes].map(name=><Button key={name} title={name} onPress={()=>{setRoute(name==='System default'?'':name);setRoutes(null);}}/>)}
        </View>}<TextInput accessibilityLabel="Type a task or correction" value={typed} onChangeText={setTyped} placeholder="Type a task or correction" style={{color:colors.ink,borderWidth:1,borderColor:colors.secondary,padding:12}}/><Button title="Send task" disabled={!typed.trim()||!owner} onPress={()=>{const words=typed;setTyped('');void listen(words);}}/></>}
        {phase ? <Button title={'Stop · ' + phase} onPress={stop} /> : <Button title="Start listening" disabled={!owner} onPress={() => void listen()} />}
      </>}
      {!!error && <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text>}
    </ScrollView>
  </SafeAreaView>;
}
