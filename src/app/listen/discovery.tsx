'use client';
import { useState } from 'react';
import { CustomInterests } from './custom-interests';
import { InterestEditor } from './interest-sources';
import { Videos } from './videos';
import { Playlist } from './playlist';
import { RadioCard } from './radio';
import type { Reader } from '@/lib/use-reader';
import { Bookmark, ExternalLink, SlidersHorizontal, RefreshCw } from 'lucide-react';
import { discoveryFilters, browseSources, topics, discoveryLanguages, openLabel, type DiscoveryData } from '@/lib/listen-discovery';
import { useDiscovery } from '@/lib/use-discovery';

async function request(action?:object){
  const res=await fetch('/api/listen/discovery',action?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(action),keepalive:true}:{cache:'no-store'});
  const value=await res.json();
  if(!res.ok)throw Error(value.error||'Please try again.');
  return value;
}
const load=():Promise<DiscoveryData>=>request();
function BloombergLive({reader}:{reader:Reader}) {
  const [open,setOpen] = useState(false);
  return <section className="nd-panel" aria-label="Bloomberg Live">
    <div className="nd-top">
      <h3>Bloomberg Live</h3>
      <button className="nd-primary" aria-expanded={open} onClick={() => {
        if (!open && reader.transport?.playing) reader.transport.toggle();
        setOpen(!open);
      }}>{open ? 'Close' : 'Watch'}</button>
    </div>
    {open && <iframe title="Bloomberg Television on YouTube" src="/api/listen/bloomberg"
      allowFullScreen allow="encrypted-media; fullscreen"
      style={{width:'100%',aspectRatio:'16 / 9',minHeight:210,border:0,display:'block'}} />}
    <a href="https://www.youtube.com/channel/UCIALMKvObZNtJ6AmdCLP7Lg/live" target="_blank" rel="noopener noreferrer">
      Bloomberg Television on YouTube ↗
    </a>
  </section>;
}

export function Discovery({library=false,radio=false,reader}:{library?:boolean;radio?:boolean;reader:Reader}){
  const s=useDiscovery(load,request,library);
  const [videos, showVideos] = useState(false);
  if(radio&&!s.editing) return <section className="nd">
    {s.data ? <RadioCard key={s.data.owner} data={s.data} reader={reader} tune={()=>s.edit(true)}/> : <p role="status">{s.error||'Loading radio…'}</p>}
    {s.error && <button onClick={()=>s.reload(false)}>Retry</button>}
  </section>;
  const rows=library?s.data?.saved??[]:s.items;
  return <section className={library?'nd':'nd picks'}>
    <div className="picks-heading">
    {!library&&s.data&&!s.editing&&<RadioCard key={s.data.owner} data={s.data} reader={reader} tune={()=>s.edit(true)}/>}
    {s.data?.owner && !s.editing && <div className="nd-filters" role="group" aria-label="Content type">
      <button aria-pressed={!videos} onClick={()=>showVideos(false)}>{library?'Saved stories':'Articles & audio'}</button>
      <button aria-pressed={videos} onClick={()=>showVideos(true)}>{library?'Saved videos':'Videos'}</button>
    </div>}
    {!videos && <div className="nd-top">
      <div><h2>{library?'Saved for later':'Your daily picks'}</h2>
        {library&&<p>Original links</p>}</div>
      {!library&&s.current&&s.filter!=='Saved'&&<select aria-label="Topic" value={s.current.id} onChange={e=>s.select(e.target.value)}>
        {s.followed.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}
      </select>}
      {!library&&s.data&&<button onClick={()=>s.edit(!s.editing)} aria-expanded={s.editing} aria-label="Interests" title="Interests"><SlidersHorizontal size={19}/></button>}
      <button aria-label="Refresh picks" disabled={s.busy} onClick={()=>s.reload(library)}><RefreshCw size={17}/></button>
    </div>}
    {s.error&&<p role="alert">{s.error}</p>}
    {!s.data&&!s.error&&<p role="status">Loading picks…</p>}
    {s.editing&&<div className="nd-panel">
      <h3>Choose at least one topic</h3>
      <div className="nd-options">{topics.map(t=><button key={t.id} aria-pressed={s.interests.includes(t.id)} onClick={()=>s.toggle(t.id)}>{t.label}</button>)}</div>
      <CustomInterests interests={s.interests} toggle={s.toggle} busy={s.busy}/>
      <label>Original language <select value={s.language} onChange={e=>s.setLanguage(e.target.value)}>{discoveryLanguages.map(l=><option key={l}>{l}</option>)}</select></label>
      <InterestEditor key={s.data?.owner} initial={s.data?.interestSources} interests={s.interests} busy={s.busy} save={s.apply}/>
    </div>}
    {!videos&&!library&&s.data&&<>
      <div className="nd-filters" role="group" aria-label="Filter daily picks">
        {discoveryFilters.map(filter=><button key={filter} aria-pressed={s.filter===filter} onClick={()=>s.setFilter(filter)}>{filter}</button>)}
      </div>
    </>}
    {!videos&&s.searching&&<p role="status">Finding fresh stories about {s.current?.label}…</p>}
    {s.status&&<span className="sr-only" role="status">{s.status}</span>}
    {!videos&&!library&&s.fallbackNote&&<p role="status">{s.fallbackNote}</p>}
    </div>
    <div className={library?'nd-panel-list':'picks-body'}>
    {videos && s.data?.owner ? <Videos key={s.data.owner} owner={s.data.owner} interests={s.data.interests} initial={s.current?.id} library={library} live={<BloombergLive reader={reader}/>}/> : <>
    {!library && !s.editing && s.current?.id === 'markets' && s.filter !== 'Saved' && s.filter !== 'Listen Only' &&
      <BloombergLive reader={reader}/>}
    {s.data&&!s.searching&&!rows.length&&<p>{library?'Save a pick from Discover to find it here.':s.empty}</p>}
    {!library&&s.filter!=='Saved'&&s.current&&s.data&&!s.searching&&!rows.length&&<div className="nd-options">
      {browseSources(s.current.label,s.data.language).map(source=><a key={source.name} target="_blank" rel="noopener noreferrer" href={source.url}>{source.name} <ExternalLink size={15}/></a>)}
    </div>}
    {!library?<Playlist state={s} reader={reader}/>:<>
    <p className="nr-disclosure">Listen Now sends eligible article text to OpenAI and uses voice minutes. Restricted items stay on device. AI Quick Brief offers personalized OpenAI narration in three lengths.</p>
    {rows.map((item,i)=><div className="nd-card" key={item.id}>
      <div><p>{item.publisher} · {item.publishedAt} · {item.language}</p>
        {!!s.labels(item).length&&<div className="nd-labels">{s.labels(item).map(label=><span key={label}>{label}</span>)}</div>}
        {i===0&&!library?<h2>{item.title}</h2>:<h3>{item.title}</h3>}
        <div className="nr-actions">
          {item.kind==='article'&&<div className="nd-action-pair">
            <button className="nd-primary" onClick={()=>reader.start(item,'article')}>▶ Listen Now</button>
            {!item.aiRestricted && item.category !== 'india' && <button title="Choose a 30-second, 1-minute or 3-minute AI brief" onClick={()=>reader.start(item,'brief')}>✦ AI Quick Brief</button>}
          </div>}
          <div className="nd-action-pair">
            {item.kind==='article'&&<button aria-pressed={reader.queue.some(i=>i.id===item.id)} onClick={()=>reader.toggle(item)}>{reader.queue.some(i=>i.id===item.id)?'✓ Queued':'+ Queue'}</button>}
            <a href={item.url} target="_blank" rel="noopener noreferrer" onClick={()=>s.track(item.id)}>{item.kind==='article'?'Original article':openLabel(item)} <ExternalLink size={16}/></a>
          </div>
        </div>
      </div>
      <button aria-label={(s.saved(item)?'Remove ':'Save ')+item.title} aria-pressed={s.saved(item)} disabled={s.busy} onClick={()=>s.save(item)}><Bookmark size={20} fill={s.saved(item)?'currentColor':'none'}/></button>
    </div>)}
    </>}
    </>}
    </div>
  </section>;
}
