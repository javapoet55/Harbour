'use client';
import {StoryActions} from '@/lib/radio-actions';
import type {Lens} from '@/lib/radio-plan';
import {Pause,Play,X,Sparkles} from 'lucide-react';
import {PickAudio} from './pick-audio';
import {RadioHeader,RadioNav} from './radio';
import { useEffect,useMemo,useRef,useState } from 'react';
import { endpoint,language,rates,splitText,type Reader,type Mode,type RecordingRequest,type Source } from '@/lib/use-reader';

export async function loadReading(id:string,mode:Mode,lens?:Lens,daily?:RecordingRequest):Promise<Source>{
  const res=await fetch(daily?'/api/listen/daily':endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(daily??{id,mode,lens})});
  const body=await res.json();
  if(daily && 'ids' in daily && ((res.status===409 && ['busy','exhausted'].includes(body.fallback)) ||
    (res.status===502 && body.fallback==='failed'))) return body;
  if(!res.ok)throw Error(body.error||'Could not load article.');
  return body;
}
function get(key:string){try{return localStorage.getItem(key)??'';}catch{return '';}}
function save(key:string,value:string){try{localStorage.setItem(key,value);}catch{}}

function DailyPlayer({r}:{r:Reader}){
 const ref=useRef<HTMLAudioElement>(null);
 const [playing,play]=useState(false),[failed,fail]=useState(false);
 return <>
 <audio ref={ref} style={{width:'100%'}} controls autoPlay src={r.source!.audio} onLoadedMetadata={e=>{e.currentTarget.playbackRate=r.rate}} onPlay={()=>play(true)} onPause={()=>play(false)} onError={()=>fail(true)} onEnded={r.next}/>
 <RadioNav reader={r}><button className="air-pause" onClick={()=>{const a=ref.current;if(a?.paused)void a.play().catch(()=>fail(true));else a?.pause()}}>{playing?'Pause':'Play'}</button></RadioNav>
 {failed&&<button onClick={()=>r.jump(r.station!.index)}>Retry audio</button>}
 {r.station?.mode!=='Driving'&&<details><summary>Transcript</summary><p style={{whiteSpace:'pre-line'}}>{r.source!.text}</p></details>}
 </>
}
function Narrator({reader}:{reader:Reader}){
  const chunks=useMemo(()=>splitText(reader.source!.text,210),[reader.source]);
  const lang=language(reader.active!.item);
  const [at,seek]=useState(()=>Math.min(chunks.length-1,Math.max(0,Number((reader.station?.budget?0:get(reader.key)))||0)));
  const [playing,play]=useState(true),{rate,speed}=reader;
  const [voices,setVoices]=useState<SpeechSynthesisVoice[]>([]),[voice,choose]=useState(()=>get(reader.key.split(':').slice(0,2).join(':')+':voice:'+lang));
  const [error,report]=useState('');
  const next=useRef(reader.next);
  useEffect(()=>{next.current=reader.next;});
  useEffect(()=>{
    if(!window.speechSynthesis)return;
    const synth=window.speechSynthesis;
    function refresh(){
      const list=synth.getVoices().filter(v=>v.localService&&(!lang||v.lang.toLowerCase().split(/[-_]/)[0]===lang));
      setVoices(list);
      report(list.length?'':'No local voice found. Install a matching device voice or try another browser.');
    }
    const start=window.setTimeout(refresh,0);synth.addEventListener('voiceschanged',refresh);
    return ()=>{window.clearTimeout(start);synth.removeEventListener('voiceschanged',refresh);synth.cancel();};
  },[lang]);
  const current=voices.find(v=>v.voiceURI===voice)??voices[0];
  useEffect(()=>{
    if(!reader.station?.budget)save(reader.key,String(at));
    if(!playing||!current)return;
    const synth=window.speechSynthesis;
    let live=true;
    const utterance=new SpeechSynthesisUtterance(chunks[at]);
    utterance.voice=current;utterance.lang=current.lang;utterance.rate=rate;
    const timer=setTimeout(()=>{if(live){play(false);report('Tap Play to start device speech.');}},5000);
    utterance.onstart=()=>clearTimeout(timer);
    utterance.onend=()=>{
      if(!live)return;
      clearTimeout(timer);
      if(at+1<chunks.length)seek(at+1);
      else{if(!reader.station?.budget)save(reader.key,'0');next.current();}
    };
    utterance.onerror=()=>{if(live){play(false);report('Tap Play or choose a different voice.');}};
    synth.cancel();synth.speak(utterance);
    return ()=>{live=false;clearTimeout(timer);synth.cancel();};
  },[at,playing,current,rate,chunks,reader.key,reader.station?.budget]);
  function preview(){
    play(false);
    setTimeout(()=>{
      if(!current||!document.getElementById('nr-preview'))return;
      const sample=new SpeechSynthesisUtterance(chunks[at].slice(0,90));
      sample.voice=current;sample.lang=current.lang;sample.rate=rate;
      window.speechSynthesis.cancel();window.speechSynthesis.speak(sample);
    },80);
  }
  const { setTransport } = reader;
  const channelId = reader.station?.channelId;
  useEffect(()=>{
    if(!channelId || !current)return;
    setTransport({playing,toggle:()=>{report('');play(value=>!value)}});
    return ()=>setTransport(undefined);
  },[channelId,current,playing,setTransport]);
  const pause=<button className="air-pause" disabled={!current} aria-label={playing&&current?'Pause':'Play'} onClick={()=>{report('');play(!playing);}}>
    {reader.station?(playing&&current?<Pause size={32} fill="currentColor"/>:<Play size={32} fill="currentColor"/>):(playing&&current?'Pause':'Play')}
  </button>;
  const settings=<div className="nr-actions">
      <select aria-label="Reading speed" value={rate} onChange={e=>speed(Number(e.target.value))}>{rates.map(r=><option value={r} key={r}>{r}×</option>)}</select>
      {!!current&&<><select aria-label="Device voice" value={current.voiceURI} onChange={e=>{choose(e.target.value);save(reader.key.split(':').slice(0,2).join(':')+':voice:'+lang,e.target.value);}}>
        {voices.map(v=><option key={v.voiceURI} value={v.voiceURI}>{v.name} · {v.lang}</option>)}
      </select><button id="nr-preview" onClick={preview}>Preview</button></>}
  </div>;
  return <>
    {reader.station?.mode==='Playlist'&&<input type="range" aria-label="Reading position" min={0} max={Math.max(0,chunks.length-1)} value={at} onChange={e=>seek(Number(e.target.value))}/>}
    {reader.station&&<RadioNav reader={reader}>{pause}</RadioNav>}
    {reader.station?.mode!=='Playlist'&&(!reader.station||chunks.length>1)&&<div className="nr-actions">
      <button disabled={!at} onClick={()=>seek(at-1)}>Back</button>
      {!reader.station&&pause}
      <button disabled={at===chunks.length-1} onClick={()=>seek(at+1)}>Forward</button>
      <span>{at+1} / {chunks.length}</span>
    </div>}
    {reader.station?.mode==='Driving'?null:reader.station?<details><summary>Voice &amp; speed · {rate}×</summary>{settings}</details>:settings}
    {typeof window!=='undefined'&&!window.speechSynthesis&&<p role="alert">Device narration is unavailable in this browser.</p>}
    {error&&<p role="alert">{error}</p>}
    {reader.station?.mode!=='Driving'&&<details><summary>Show {reader.active?.mode==='brief'?'AI brief':reader.active?.mode==='headline'?'headline':'article text'}</summary><div className="nr-copy">{chunks.map((c,i)=><span key={i}>{i===at?<mark>{c}</mark>:c} </span>)}</div></details>}
  </>;
}
export function ReaderPanel({reader:r}:{reader:Reader}){
  const panel=useRef<HTMLDivElement>(null);
  const open=!!r.active;
  useEffect(()=>{if(open)panel.current?.querySelector("section")?.scrollIntoView({block:'nearest'});},[open]);
  const playlist=r.station?.mode==='Playlist';
  const podcast=playlist||!!r.station?.channelId;
  const extras=r.active&&<>
    {r.source&&r.station?.mode!=='Driving'&&<StoryActions key={r.active.item.id} r={r}/>}
    <div className="nr-actions">
      <a href={r.active.item.url} target="_blank" rel="noopener noreferrer">Original article ↗</a>
      {!r.station&&!!r.queue.length&&<button onClick={r.next}>Next article</button>}
      {!r.station&&<button onClick={r.close}>Close</button>}
    </div>
  </>;
  return <div ref={panel} className={playlist?'pick-player':podcast?'station-podcast':undefined}>
    {(r.active||r.queue.length>0)&&<section className={r.station?"nr-player air-player air-"+r.station.mode:"nr-player"}>
      {playlist?<div className="air-row"><small>NOW PLAYING</small><button aria-label="Close player" onClick={r.close}><X/></button></div>:r.station&&<RadioHeader reader={r}/>}
      {podcast&&<svg className="pick-wave" aria-hidden="true" viewBox="0 0 320 90">
        {Array.from({length:24},(_,i)=><path key={i} d={`M0 45 Q32 ${i*3} 65 45 T130 45 T195 45 T260 45 T325 45`} fill="none" stroke={i<12?'#99ffe3':'#c6a1ff'} opacity=".65"/>)}
      </svg>}
      {playlist&&r.notice&&<p role="status">{r.notice}</p>}
      {r.active&&<>
        <small>{r.answer?'AI ANSWER':podcast?'OPENAI VOICES · CORAL + ASH':r.station?.daily&&r.source?.fallback?'DAILY MIX · DEVICE VOICE · HEADLINE':r.station?.daily?'DAILY MIX · CORAL + ASH · AI VOICES':r.active.mode==='brief'?'AI QUICK BRIEF · Verify with the original':r.active.mode==='headline'?'HEADLINE':'DEVICE VOICE'} · {r.active.item.publisher}</small>
        <h2>{r.active.item.title}</h2>
        {r.explore?null:r.error?<p role="alert">{r.error} {(podcast||r.station?.daily)&&<button onClick={()=>r.jump(r.station!.index)}>Retry</button>}</p>:r.source?r.source.audio?podcast?<PickAudio key={r.key} reader={r}/>:<DailyPlayer key={r.key} r={r}/>:<Narrator key={r.key} reader={r}/>:<p role="status">{podcast||r.station?.daily?'Preparing your two-host podcast…':'Preparing narration…'}</p>}
        {r.station&&!r.source&&<RadioNav reader={r}/>}
        {playlist&&<details><summary><Sparkles size={16}/> AI Quick Brief</summary>
          <p>This sends article text to OpenAI for summarization and leaves the playlist.</p>
          <button onClick={()=>r.start(r.active!.item,'brief')}>Start brief</button>
        </details>}
        {playlist?<details><summary>More story actions</summary>{extras}</details>:extras}
      </>}
      {!r.station&&!!r.queue.length&&<details><summary>Up next · {r.queue.length}</summary>
        {r.queue.map(i=><div key={i.id} className="nr-actions"><button onClick={()=>r.start(i,'article')}>{i.title}</button><button onClick={()=>r.toggle(i)}>Remove</button></div>)}
      </details>}
    </section>}
  </div>;
}
