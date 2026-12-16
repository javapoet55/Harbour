'use client';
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
export function Discovery({library=false}:{library?:boolean}){
  const s=useDiscovery(load,request);
  const rows=library?s.data?.saved??[]:s.items;
  return <section className="nd">
    <div className="nd-top">
      <div><h2>{library?'Saved for later':'Your daily picks'}</h2>
        <p>{library?'Original links': 'Up to 10 per topic · Opens on the publisher’s site'}</p></div>
      {!library&&s.data&&<button onClick={()=>s.edit(!s.editing)} aria-expanded={s.editing}><SlidersHorizontal size={17}/>Interests</button>}
      <button aria-label="Refresh picks" disabled={s.busy} onClick={s.reload}><RefreshCw size={17}/></button>
    </div>
    {s.error&&<p role="alert">{s.error}</p>}
    {!s.data&&!s.error&&<p role="status">Loading picks…</p>}
    {s.editing&&<div className="nd-panel">
      <h3>Choose at least one topic</h3>
      <div className="nd-options">{topics.map(t=><button key={t.id} aria-pressed={s.interests.includes(t.id)} onClick={()=>s.toggle(t.id)}>{t.label}</button>)}</div>
      <label>Original language <select value={s.language} onChange={e=>s.setLanguage(e.target.value)}>{discoveryLanguages.map(l=><option key={l}>{l}</option>)}</select></label>
      <button className="nd-primary" disabled={s.busy||!s.interests.length} onClick={s.apply}>Save interests</button>
    </div>}
    {!library&&s.data&&<>
      <div className="nd-filters" role="group" aria-label="Filter daily picks">
        {discoveryFilters.map(filter=><button key={filter} aria-pressed={s.filter===filter} onClick={()=>s.setFilter(filter)}>{filter}</button>)}
      </div>
      {s.filter!=='Saved'&&<><div className="nd-options">{s.followed.map(t=><button key={t.id} aria-pressed={t===s.current} onClick={()=>s.select(t.id)}>{t.label}</button>)}</div>
      <p>{s.feed?.day?'Edition · '+s.feed.day+' UTC · ':''}{s.data.language}</p></>}
    </>}
    {s.data&&!rows.length&&<p>{library?'Save a pick from Discover to find it here.':s.empty}</p>}
    {!library&&s.filter!=='Saved'&&s.filter!=='Trending'&&s.current&&s.data&&!rows.length&&<div className="nd-options">
      {browseSources(s.current.label,s.data.language).map(source=><a key={source.name} target="_blank" rel="noopener noreferrer" href={source.url}>{source.name} <ExternalLink size={15}/></a>)}
    </div>}
    {rows.map((item,i)=><div className="nd-card" key={item.id}>
      <div><p>{item.publisher} · {item.publishedAt} · {item.language}</p>
        {!!s.labels(item).length&&<div className="nd-labels">{s.labels(item).map(label=><span key={label}>{label}</span>)}</div>}
        {i===0&&!library?<h2>{item.title}</h2>:<h3>{item.title}</h3>}
        <a href={item.url} target="_blank" rel="noopener noreferrer" onClick={()=>s.track(item.id)}>{openLabel(item)} <ExternalLink size={16}/></a>
      </div>
      <button aria-label={(s.saved(item)?'Remove ':'Save ')+item.title} aria-pressed={s.saved(item)} disabled={s.busy} onClick={()=>s.save(item)}><Bookmark size={20} fill={s.saved(item)?'currentColor':'none'}/></button>
    </div>)}
  </section>;
}
