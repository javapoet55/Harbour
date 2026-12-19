import { useEffect, useState, useRef } from 'react';
import { Alert, Modal, Pressable, ScrollView, TextInput, View, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as WebBrowser from 'expo-web-browser';
import { getApi } from '../api';
import { useTheme, readableIndigo } from '../theme';
import { Text } from './Text';

type Provider='gmail'|'outlook';
type Account={provider:Provider;email:string;connectionKey:string};
type Draft={id:string;revision:string;recipient:string;subject:string;body:string;status:string};
type Snapshot={enabled:boolean;providers:{provider:Provider;configured:boolean}[];accounts:Account[];draft:Draft|null};
const endpoint='/api/execute-email';
const name=(provider:Provider)=>provider==='gmail'?'Gmail':'Outlook';

export function ExecuteEmailReview({taskId,recipient,recipientName,onClose,onNative,onAccepted}:{taskId:string;recipient:string;recipientName:string;onClose:()=>void;onNative:()=>void;onAccepted:()=>void}){
  const theme=useTheme({elevated:true}),accent=readableIndigo(theme.scheme,theme.colors.link);
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null),[draft,setDraft]=useState<Draft|null>(null);
  const [subject,setSubject]=useState(''),[body,setBody]=useState(''),[instructions,setInstructions]=useState('');
  const [selected,setSelected]=useState<Provider|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const locked=useRef(false),live=useRef(true);
  const [needsRefresh,setNeedsRefresh]=useState(false);
  const install=(d:Draft|null)=>{setDraft(d);setSubject(d?.subject??'');setBody(d?.body??'');};
  const refresh=async()=>{const value=await getApi().get<Snapshot>(endpoint+'?taskId='+encodeURIComponent(taskId));if(!live.current)return;setSnapshot(value);install(value.draft);setNeedsRefresh(false);setSelected(old=>value.accounts.some(a=>a.provider===old)?old:value.accounts[0]?.provider??null);};
  useEffect(()=>{live.current=true;void refresh().catch(()=>{if(live.current)setNotice('Could not load email execution. Try refreshing or use your mail app.');});return()=>{live.current=false;};},[taskId]);
  const run=async(fn:()=>Promise<void>)=>{if(locked.current)return;locked.current=true;setBusy(true);setNotice('');try{await fn();}catch(e){if(live.current)setNotice(e instanceof Error?e.message:'Email action failed. Refresh to check status.');}finally{locked.current=false;if(live.current)setBusy(false);}};
  const connect=(provider:Provider)=>void run(async()=>{
    const result=await getApi().post<{url:string}>(endpoint,{operation:'connect',provider});
    const auth=await WebBrowser.openAuthSessionAsync(result.url,'nexdo://execute-email');
    if(auth.type!=='success')return;
    const callback=new URL(auth.url);
    const ticket=callback.searchParams.get('ticket');
    if(callback.protocol!=='nexdo:'||callback.hostname!=='execute-email'||callback.searchParams.get('status')!=='confirm'||!ticket)throw new Error('Connection cancelled or expired.');
    await getApi().post(endpoint,{operation:'confirm',ticket});await refresh();setSelected(provider);
  });
  const generate=()=>void run(async()=>{
    const result=await getApi().post<{draft:Draft}>(endpoint,{operation:'generate',input:{taskId,recipient,recipientName,instructions}});
    if(live.current)install(result.draft);
  });
  const account=snapshot?.accounts.find(a=>a.provider===selected);
  const editable=!needsRefresh&&(!draft||['READY','FAILED'].includes(draft.status));
  const matches=draft?.recipient.toLowerCase()===recipient.toLowerCase();
  const send=()=>{
    if(!account||!draft||!matches||!editable||!subject.trim()||!body.trim()||busy)return;
    const input={taskId,draftId:draft.id,revision:draft.revision,provider:account.provider,connectionKey:account.connectionKey,sender:account.email,recipient:draft.recipient,subject,body,approved:true};
    Alert.alert('Approve and send email?', 'From: '+input.sender+'\nTo: '+input.recipient+'\nSubject: '+input.subject,[
      {text:'Cancel',style:'cancel'},{text:'Send',onPress:()=>void run(async()=>{
        setNeedsRefresh(true);
        try{
          const result=await getApi().post<{draft:Draft;message:string}>(endpoint,{operation:'send',input});
          if(live.current){install(result.draft);setNeedsRefresh(false);setNotice(result.message);if(result.draft.status==='ACCEPTED')onAccepted();}
        }catch{await refresh().catch(()=>undefined);setNotice('Send result unavailable. Check the latest status and Sent mail before reviewing another attempt.');}
      })}
    ]);
  };
  const button=(label:string,action:()=>void,disabled=false)=><Pressable accessibilityRole="button" disabled={disabled||busy} onPress={action} style={{minHeight:46,justifyContent:'center',alignItems:'center',borderRadius:12,backgroundColor:withOpacity(accent,0.14),opacity:disabled||busy?0.5:1,padding:10}}><Text style={{color:accent,fontWeight:'600'}}>{label}</Text></Pressable>;
  const field={color:theme.colors.ink,backgroundColor:theme.colors.fieldSurface,borderColor:theme.colors.fieldBorder,borderWidth:1,borderRadius:12,padding:12,fontSize:16};
  return <Modal presentationStyle="pageSheet" visible onRequestClose={()=>{if(!busy)onClose();}}>
    <SafeAreaView style={{flex:1,backgroundColor:theme.colors.background}}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{padding:20,gap:14}}>
        <Text style={{fontSize:24,fontWeight:'700',color:theme.colors.ink}}>AI Email Execute</Text>
        <Text style={{color:theme.colors.secondary}}>To: {recipient}</Text>
        {notice?<Text accessibilityLiveRegion="polite" style={{color:theme.colors.ink}}>{notice}</Text>:null}
        {busy?<ActivityIndicator color={accent}/>:null}
        {snapshot?.enabled?<>
          <Text style={{color:theme.colors.secondary}}>Choose the account that will send this email.</Text>
          {snapshot.providers.map(p=>{
            const a=snapshot.accounts.find(v=>v.provider===p.provider);
            return <View key={p.provider} style={{gap:6}}>
              {a?button((selected===p.provider?'✓ ':'')+name(p.provider)+': '+a.email,()=>setSelected(p.provider)):
                button('Connect '+name(p.provider),()=>connect(p.provider),!p.configured)}
              {a?button('Disconnect '+name(p.provider),()=>Alert.alert('Disconnect '+name(p.provider)+'?','NexDo will remove the saved sending grant.',[{text:'Cancel',style:'cancel'},{text:'Disconnect',style:'destructive',onPress:()=>void run(async()=>{await getApi().post(endpoint,{operation:'disconnect',provider:p.provider});await refresh();})}])):null}
            </View>;
          })}
          {editable?<>
            <Text style={{color:theme.colors.secondary}}>Optional instructions</Text>
            <TextInput value={instructions} onChangeText={setInstructions} placeholder="Tone, context or requests" placeholderTextColor={theme.colors.placeholder} maxLength={2000} style={field} multiline editable={!busy}/>
            <Text style={{color:theme.colors.secondary}}>Generating shares task context and the selected recipient name with AI. Nothing is sent without approval.</Text>
            {button(draft?'Regenerate AI draft':'Generate AI draft',generate)}
          </>:null}
          {draft?<>
            <Text style={{color:theme.colors.secondary}}>Status: {draft.status==='ACCEPTED'?'Accepted by email provider':draft.status==='SENDING'||draft.status==='UNCERTAIN'?'Submission unverified — check Sent mail':draft.status==='FAILED'?'Not submitted': 'Ready for review'}</Text>
            {!matches?<Text style={{color:theme.colors.secondary}}>Draft recipient differs. Generate a new draft for this recipient.</Text>:null}
            <Text style={{color:theme.colors.ink}}>Subject</Text>
            <TextInput style={field} value={subject} onChangeText={setSubject} maxLength={160} editable={editable&&!busy}/>
            <Text style={{color:theme.colors.ink}}>Message</Text>
            <TextInput style={[field,{minHeight:220,textAlignVertical:'top'}]} value={body} onChangeText={setBody} multiline maxLength={10000} editable={editable&&!busy}/>
            {button('Approve & send',send,!account||!matches||!editable||!subject.trim()||!body.trim())}
          </>:null}
        </>:snapshot?<Text style={{color:theme.colors.secondary}}>Connected sending is not enabled on this server.</Text>:null}
        {button('Refresh status',()=>void run(refresh))}
        {needsRefresh?<Text>Refresh status before another review or send.</Text>:null}
        {(snapshot&&!draft&&!needsRefresh)?button('Use device mail app instead',onNative):null}
        {button('Close',onClose)}
      </ScrollView>
    </SafeAreaView>
  </Modal>;
}
function withOpacity(hex:string,opacity:number){return /^#[0-9A-Fa-f]{6}$/.test(hex)?hex+Math.round(opacity*255).toString(16).padStart(2,'0'):hex;}
