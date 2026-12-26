import {BriefLengths,StoryActions} from './radio-actions';
import type {Lens} from './radio-plan';
import {RadioControls} from './Radio';
import { useEffect,useMemo,useRef,useState } from 'react';
import { Text,View,Pressable,Linking,Alert,StyleSheet,ScrollView } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import {randomUUID} from 'expo-crypto';
import { File,Paths } from 'expo-file-system';
import { setAudioModeAsync,useAudioPlayer,useAudioPlayerStatus } from 'expo-audio';
import Storage from '@react-native-async-storage/async-storage';
import { getApi } from './api';
import { downloadAudio } from './lib/audioDownload';
import { endpoint,language,rates,splitText,type Reader,type BriefVoice,type Mode,type DailyRequest,type Source } from './use-reader';

type Voice={id:string;lang:string;name:string};
const speech=requireOptionalNativeModule<{voices:()=>Promise<Voice[]>;render:(text:string,voice:string)=>Promise<string>}>('NexdoReader');
export function loadReading(id:string,mode:Mode,lens?:Lens,daily?:DailyRequest,seconds?:Source["seconds"],voice?:BriefVoice){
  if(daily)return getApi().post<Source>('/api/listen/daily',daily,{timeoutMs:125000});
  return getApi().post<Source>(endpoint,{id,mode,lens,seconds,voice},{timeoutMs:seconds?120000:50000});
}
function Button({label,press,active=false}:{label:string;press:()=>void;active?:boolean}){
  return <Pressable accessibilityRole="button" style={[styles.button,active&&{backgroundColor:'#6044c5',minHeight:54,paddingHorizontal:19}]} onPress={press}>
    <Text style={{fontWeight:'600',color:active?'white':'#251844'}}>{label}</Text>
  </Pressable>;
}
function remove(uri:string){try{new File(uri).delete();}catch{}}
function BriefPlayer({r}:{r:Reader}){
 const {mp3,voiceNotice,text}=r.source!;
 const [uri,setUri]=useState(''),[failed,fail]=useState(false),[open,show]=useState(false);
 useEffect(()=>{
   if(!mp3)return;
   const file=new File(Paths.cache,randomUUID()+'.mp3');
   try{
     file.create();
     file.write(mp3,{encoding:'base64'});
     setUri(file.uri);
   }catch{fail(true);}
   return ()=>remove(file.uri);
 },[mp3]);
 return <>
   {!!uri&&<Section uri={uri} title={r.active!.item.title} rate={r.rate} resume={0} save={()=>{}} done={r.station?r.next:()=>{}}/>}
   {r.station&&<RadioControls reader={r}/>}
   {!!voiceNotice&&<Text style={styles.white}>{voiceNotice}</Text>}
   {failed&&<Text style={styles.white}>Audio could not play. Read the transcript below.</Text>}
   {r.station?.mode!=='Driving'&&<>
     {!!uri&&<Button label={open?'Hide transcript':'Transcript'} press={()=>show(!open)}/>}
     {(open||failed||!mp3)&&<Text selectable style={styles.white}>{text}</Text>}
   </>}
 </>;
}
function DailyPlayer({r}:{r:Reader}){
 const audio=r.source!.audio!;
 const [uri,set]=useState(''),[failed,fail]=useState(false),[show,toggle]=useState(false);
 useEffect(()=>{
 const gone=new AbortController(),file=new File(Paths.cache,randomUUID()+'.wav');
 downloadAudio(audio,file,{accept:'audio/wav',type:'audio/wav',signal:gone.signal}).then(saved=>{
 if(gone.signal.aborted)remove(file.uri);
 else if(saved)set(file.uri);
 else fail(true);
 }).catch(()=>{if(!gone.signal.aborted)fail(true)});
 return ()=>{gone.abort();remove(file.uri)};
 },[audio]);
 return <>
 {failed?<Button label="Retry audio" press={()=>r.jump(r.station!.index)}/>:uri?<Section uri={uri} title={r.active!.item.title} rate={r.rate} resume={0} save={()=>{}} done={r.next}/>:<Text style={styles.white}>Loading audio…</Text>}
 <RadioControls reader={r}/>
 {r.station?.mode!=='Driving'&&<Button label={show?'Hide transcript':'Transcript'} press={()=>toggle(!show)}/>}
 {show&&<Text style={styles.white}>{r.source!.text}</Text>}
 </>
}
function Narrator({reader:r}:{reader:Reader}){
  const item=r.active!.item;
  const parts=useMemo(()=>splitText(r.source!.text,2400),[r.source]);
  const voiceKey='reader-voice:'+r.source!.owner+':'+language(item);
  const [voices,list]=useState<Voice[]>([]),[voice,select]=useState(''),[at,seek]=useState(0);
  const [error,report]=useState(''),[preview,sample]=useState(false),{rate,speed}=r;
  const [uri,setUri]=useState(''),[generation,retry]=useState(0);
  const [settings,expand]=useState(false);
  const position=useRef(0);
  useEffect(()=>{
    let live=true;
    if(!speech){report('Install the latest NexDo build for device narration.');return;}
    Promise.all([speech.voices(),Storage.getItem(voiceKey),r.station?.budget?Promise.resolve(null):Storage.getItem(r.key)]).then(([all,preferred,last])=>{
      if(!live)return;
      const matching=all.filter(v=>!language(item)||v.lang.toLowerCase().split(/[-_]/)[0]===language(item));
      if(!matching.length){report('Download a matching offline voice in device settings.');return;}
      const [part,seconds]=(last??'0:0').split(':').map(Number);
      if(Number.isInteger(part)&&part>=0&&part<parts.length){seek(part);position.current=seconds||0;}
      list(matching);select(matching.find(v=>v.id===preferred)?.id??matching[0].id);
    }).catch(()=>{if(live)report('Unable to access downloaded voices. Check device settings.');});
    return ()=>{live=false;};
  },[r.key,item,voiceKey,parts,r.station?.budget]);
  useEffect(()=>{
    if(!voice||!speech)return;
    let live=true,file='';
    report('');setUri('');
    const timer=setTimeout(()=>{if(live){live=false;report('Device speech timed out. Try another voice.');}},60000);
    speech.render(preview?parts[at].slice(0,95):parts[at],voice).then(value=>{
      if(!live){remove(value);return;}
      clearTimeout(timer);file=value;setUri(value);
    }).catch(()=>{if(live)report('Cannot render speech. Try a different voice.');});
    return ()=>{clearTimeout(timer);live=false;if(file)remove(file);};
  },[voice,at,parts,preview,generation]);
  function go(index:number){
    position.current=0;setUri('');sample(false);seek(index);
    if(!r.station?.budget)void Storage.setItem(r.key,index+':0').catch(()=>{});
  }
  return <>
    {error?<Text style={styles.white}>{error}</Text>:!uri?<Text style={styles.white}>Preparing device audio…</Text>:
      <Section setTransport={r.station?.channelId?r.setTransport:undefined} key={uri} uri={uri} title={item.title} rate={rate} resume={preview?0:position.current}
        save={time=>{if(!preview){position.current=time;if(!r.station?.budget)void Storage.setItem(r.key,at+':'+time).catch(()=>{});}}}
        done={()=>{
          if(preview){setUri('');sample(false);}
          else if(at+1<parts.length)go(at+1);
          else{void Storage.removeItem(r.key).catch(()=>{});r.next();}
        }}/>}
    {r.station&&<RadioControls reader={r}/>}
    {!!voice&&r.station&&r.station.mode!=='Driving'&&<Button label={'Voice & speed · '+rate+'× '+(settings?'−':'+')} press={()=>expand(!settings)}/>}
    {!!voice&&(!r.station||settings)&&<>
      {parts.length>1&&<Text style={styles.white}>Section {at+1} of {parts.length}</Text>}
      <View style={styles.row}>
        {at>0&&<Button label="Previous section" press={()=>go(at-1)}/>}
        {at+1<parts.length&&<Button label="Next section" press={()=>go(at+1)}/>}
        {rates.map(n=><Button key={n} label={n+'×'} active={n===rate} press={()=>speed(n)}/>)}
      </View>
      <ScrollView horizontal contentContainerStyle={{gap:8}}>
        {voices.map(v=><Button key={v.id} label={v.name+' · '+v.lang} active={v.id===voice} press={()=>{
          if(v.id===voice)return;
          setUri('');select(v.id);void Storage.setItem(voiceKey,v.id).catch(()=>{});
        }}/>)}
      </ScrollView>
      <Button label={preview?'End preview':'Preview voice'} press={()=>{setUri('');sample(!preview);}}/>
      {!!error&&<Button label="Retry" press={()=>retry(n=>n+1)}/>}
    </>}
  </>;
}
function Section({uri,title,rate,resume,save,done,setTransport}:{setTransport?:Reader['setTransport'];uri:string;title:string;rate:number;resume:number;save:(time:number)=>void;done:()=>void}){
  const player=useAudioPlayer(uri),status=useAudioPlayerStatus(player);
  useEffect(()=>{
    if(!setTransport||!status.isLoaded)return;
    setTransport({playing:status.playing,toggle:()=>player.playing?player.pause():player.play()});
    return ()=>setTransport(undefined);
  },[setTransport,player,status.isLoaded,status.playing]);
  const initial=useRef(resume),last=useRef(resume),finished=useRef(false);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    if(!status.isLoaded)return;
    let live=true;
    async function start(){
      await setAudioModeAsync({playsInSilentMode:true,shouldPlayInBackground:true,interruptionMode:'doNotMix'});
      if(!live)return;
      if(initial.current>0&&initial.current<player.duration)await player.seekTo(initial.current);
      if(!live)return;
      try{player.setActiveForLockScreen(true,{title,artist:'NexDo Listen'},{showSeekForward:true,showSeekBackward:true});}catch{}
      player.play();
    }
    void start().catch(()=>{if(live)setFailed(true);});
    return ()=>{live=false;try{player.setActiveForLockScreen(false);}catch{}};
  },[status.isLoaded,player,title]);
  useEffect(()=>{if(status.isLoaded)player.setPlaybackRate(rate);},[rate,player,status.isLoaded]);
  useEffect(()=>{
    if(finished.current||!status.isLoaded)return;
    if(status.didJustFinish){finished.current=true;done();return;}
    if(status.currentTime>0&&Math.abs(status.currentTime-last.current)>=(status.playing?3:.1)){
      last.current=status.currentTime;save(last.current);
    }
  },[status.currentTime,status.didJustFinish,status.isLoaded,status.playing,done,save]);
  return <View style={styles.row}>
    <Button label="−15 s" press={()=>void player.seekTo(Math.max(0,player.currentTime-15))}/>
    <Button label={status.playing?'Pause':'Play'} active press={()=>status.playing?player.pause():player.play()}/>
    <Button label="+15 s" press={()=>void player.seekTo(Math.min(player.duration,player.currentTime+15))}/>
    {failed&&<Text style={styles.white}>Audio unavailable. Try Play again.</Text>}
  </View>;
}
export function ReaderPanel({reader:r}:{reader:Reader}){
  useEffect(()=>()=>{void setAudioModeAsync({shouldPlayInBackground:false}).catch(()=>{});},[]);
  return <>
    {(!!r.active||r.queue.length>0)&&<View style={[styles.panel,r.station?.mode==='Driving'&&{backgroundColor:'#090e1d'},r.station?.mode==='Workout'&&{backgroundColor:'#103c42'}]}>
      {r.station&&<>
        <Text style={{color:'#a5f8df',fontWeight:'800',letterSpacing:1}}>MY AI RADIO · {r.station.mode} · {r.station.index+1} / {r.station.items.length}</Text>
        <View style={{flexDirection:'row',gap:4}}>{r.station.items.map((v,i)=><View key={v.id} style={{height:4,flex:1,borderRadius:3,backgroundColor:i<=r.station!.index?'#a5f8df':'#ffffff30'}}/>)}</View>
        {!!r.notice&&<Text style={styles.white}>{r.notice}</Text>}
      </>}
      {r.active&&<>
        <Text style={styles.white}>{r.answer?'AI ANSWER':r.station?.daily?'DAILY MIX · CORAL + ASH · AI VOICES':r.active.mode==='brief'?'AI QUICK BRIEF · Verify with the original':r.active.mode==='headline'?'HEADLINE':'DEVICE VOICE'} · {r.active.item.publisher}</Text>
        <Text style={[styles.white,{fontWeight:'700',fontSize:21}]}>{r.active.item.title}</Text>
        {r.explore?null:r.active.mode==='brief'&&!r.station&&!r.active.seconds?<BriefLengths r={r}/>:r.error?<><Text style={styles.white}>{r.error}</Text>{r.station?.daily&&<Button label="Retry" press={()=>r.jump(r.station!.index)}/>}</>:r.source?r.source.seconds?<BriefPlayer key={r.key} r={r}/>:r.source.audio?<DailyPlayer key={r.key} r={r}/>:<Narrator reader={r} key={r.key}/>:<Text style={styles.white}>{r.station?.daily?'Preparing your two-host podcast…':'Loading article…'}</Text>}
        {r.source&&r.station?.mode!=='Driving'&&<StoryActions key={r.active.item.id} r={r}/>}
        {r.station&&!r.source&&<RadioControls reader={r}/>}
        <View style={styles.row}>
          <Button label="Original article ↗" press={()=>void Linking.openURL(r.active!.item.url).catch(()=>Alert.alert('Unable to open publisher'))}/>
          {!r.station&&!!r.queue.length&&<Button label="Next article" press={r.next}/>}
          <Button label="Close" press={r.close}/>
        </View>
      </>}
      {!r.station&&!!r.queue.length&&<Text style={styles.white}>Up next · {r.queue.length}</Text>}
      {!r.station&&r.queue.map(i=><View key={i.id} style={styles.row}><Button label={i.title} press={()=>r.start(i,'article')}/><Button label="Remove" press={()=>r.toggle(i)}/></View>)}
    </View>}
  </>;
}
const styles=StyleSheet.create({
  panel:{padding:18,gap:12,backgroundColor:'#21194b',borderRadius:22},
  row:{flexDirection:'row',flexWrap:'wrap',gap:8},white:{color:'white'},
  button:{minHeight:46,justifyContent:'center',borderRadius:15,backgroundColor:'#f0ebff',paddingHorizontal:13,maxWidth:'100%'}
});
