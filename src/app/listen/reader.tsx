'use client';
import { useEffect,useMemo,useRef,useState } from 'react';
import { endpoint,language,rates,splitText,type Reader,type Mode,type Source } from '@/lib/use-reader';

export async function loadReading(id:string,mode:Mode):Promise<Source>{
  const res=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,mode})});
  const body=await res.json();
  if(!res.ok)throw Error(body.error||'Could not load article.');
  return body;
}
function get(key:string){try{return localStorage.getItem(key)??'';}catch{return '';}}
function save(key:string,value:string){try{localStorage.setItem(key,value);}catch{}}

function Narrator({reader}:{reader:Reader}){
  const chunks=useMemo(()=>splitText(reader.source!.text,210),[reader.source]);
  const lang=language(reader.active!.item);
  const [at,seek]=useState(()=>Math.min(chunks.length-1,Math.max(0,Number(get(reader.key))||0)));
  const [playing,play]=useState(true),[rate,speed]=useState(1);
  const [voices,setVoices]=useState<SpeechSynthesisVoice[]>([]),[voice,choose]=useState(()=>get(reader.key.split(':').slice(0,2).join(':')+':voice:'+lang));
  const [error,report]=useState('');
  const next=useRef(reader.next);
  useEffect(()=>{next.current=reader.next;});
  useEffect(()=>{
    if(!window.speechSynthesis){report('Device narration is unavailable in this browser.');return;}
    const synth=window.speechSynthesis;
    function refresh(){
      const list=synth.getVoices().filter(v=>v.localService&&(!lang||v.lang.toLowerCase().split(/[-_]/)[0]===lang));
      setVoices(list);
      report(list.length?'':'No local voice found. Install a matching device voice or try another browser.');
    }
    refresh();synth.addEventListener('voiceschanged',refresh);
    return ()=>{synth.removeEventListener('voiceschanged',refresh);synth.cancel();};
  },[lang]);
  const current=voices.find(v=>v.voiceURI===voice)??voices[0];
  useEffect(()=>{
    save(reader.key,String(at));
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
      else{save(reader.key,'0');next.current();}
    };
    utterance.onerror=()=>{if(live){play(false);report('Tap Play or choose a different voice.');}};
    synth.cancel();synth.speak(utterance);
    return ()=>{live=false;clearTimeout(timer);synth.cancel();};
  },[at,playing,current,rate,chunks,reader.key]);
  function preview(){
    play(false);
    setTimeout(()=>{
      if(!current||!document.getElementById('nr-preview'))return;
      const sample=new SpeechSynthesisUtterance(chunks[at].slice(0,90));
      sample.voice=current;sample.lang=current.lang;sample.rate=rate;
      window.speechSynthesis.cancel();window.speechSynthesis.speak(sample);
    },80);
  }
  return <>
    <div className="nr-actions">
      <button disabled={!at} onClick={()=>seek(at-1)}>Back</button>
      <button disabled={!current} onClick={()=>{report('');play(!playing);}}>{playing&&current?'Pause':'Play'}</button>
      <button disabled={at===chunks.length-1} onClick={()=>seek(at+1)}>Forward</button>
      <span>{at+1} / {chunks.length}</span>
      <select aria-label="Reading speed" value={rate} onChange={e=>speed(Number(e.target.value))}>{rates.map(r=><option value={r} key={r}>{r}×</option>)}</select>
      {!!current&&<><select aria-label="Device voice" value={current.voiceURI} onChange={e=>{choose(e.target.value);save(reader.key.split(':').slice(0,2).join(':')+':voice:'+lang,e.target.value);}}>
        {voices.map(v=><option key={v.voiceURI} value={v.voiceURI}>{v.name} · {v.lang}</option>)}
      </select><button id="nr-preview" onClick={preview}>Preview</button></>}
    </div>
    {error&&<p role="alert">{error}</p>}
    <details><summary>Show {reader.active?.mode==='brief'?'AI brief':'article text'}</summary><div className="nr-copy">{chunks.map((c,i)=><span key={i}>{i===at?<mark>{c}</mark>:c} </span>)}</div></details>
  </>;
}
export function ReaderPanel({reader:r}:{reader:Reader}){
  const panel=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(r.active)panel.current?.scrollIntoView({block:'start'});},[r.active]);
  return <div ref={panel}>
    <div className="nr-note">
      <span><strong>Premium AI Podcast</strong> · GPT script + AI voices</span>
      <strong className="nr-soon">Coming soon</strong>
    </div>
    <p className="nr-disclosure">Listen Now uses a local voice. AI Quick Brief sends article text to OpenAI for summarization.</p>
    {(r.active||r.queue.length>0)&&<section className="nr-player">
      {r.active&&<>
        <small>{r.active.mode==='brief'?'AI QUICK BRIEF · Verify with the original':'DEVICE VOICE'} · {r.active.item.publisher}</small>
        <h2>{r.active.item.title}</h2>
        {r.error?<p role="alert">{r.error}</p>:r.source?<Narrator key={r.key} reader={r}/>:<p role="status">Preparing narration…</p>}
        <div className="nr-actions">
          <a href={r.active.item.url} target="_blank" rel="noopener noreferrer">Original article ↗</a>
          {!!r.queue.length&&<button onClick={r.next}>Next article</button>}
          <button onClick={r.close}>Close</button>
        </div>
      </>}
      {!!r.queue.length&&<details><summary>Up next · {r.queue.length}</summary>
        {r.queue.map(i=><div key={i.id} className="nr-actions"><button onClick={()=>r.start(i,'article')}>{i.title}</button><button onClick={()=>r.toggle(i)}>Remove</button></div>)}
      </details>}
    </section>}
  </div>;
}
