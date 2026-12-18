'use client';

import { useEffect, useState } from 'react';
import { Activity, ArrowUpRight, Headphones, Mail, RefreshCw, Search, ShoppingCart, Sparkles } from 'lucide-react';
import { agents, type ActivityUsage, type Agent, type Category, type Execution, type ExecutionPage, type ResearchAction } from '@/lib/execution-center';
import styles from './execution-center.module.css';

const icons = { assistant: Sparkles, email: Mail, shopping: ShoppingCart, listen: Headphones, research: Search };
const review = { assistant: 'Ask NexDo', email: 'Review email', shopping: 'Review trip', listen: 'Open library', research: 'Open task' };
const labels = { approval: 'To review', attention: 'Needs attention', waiting: 'Waiting', completed: 'Completed', cancelled: 'Cancelled' };
const commands = { pause: 'Pause', resume: 'Resume', retry: 'Retry research', cancel: 'Stop research' };

function Usage() {
  const [usage, setUsage] = useState<ActivityUsage | null>();
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/execution-center/usage', { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw Error();
        setUsage(await response.json());
      }).catch(() => { if (!controller.signal.aborted) setUsage(null); });
    return () => controller.abort();
  }, []);
  return <details className={styles.usage}>
    <summary>AI usage · Last 7 days</summary>
    {!usage ? <p>{usage === null ? 'Usage unavailable.' : 'Loading usage…'}</p> : <>
      <p>{usage.requests.toLocaleString()} requests · {usage.tokens.toLocaleString()} recorded tokens · {usage.estimatedUsd === null ? 'No cost estimate' : '$' + usage.estimatedUsd.toFixed(4) + ' estimated cost'}</p>
      <small>Based on {usage.priced} priced requests out of {usage.requests} attributed to your account. This estimate is not a bill.</small>
    </>}
  </details>;
}

export function ExecutionCenter({ compact = false, emailEnabled = false }: { emailEnabled?: boolean; compact?: boolean }) {
  const [category, setCategory] = useState<Category | ''>('');
  const [agent, setAgent] = useState<Agent | ''>('');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [pages, setPages] = useState<string[]>([]);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState('');
  const [result, setResult] = useState<{ key: string; data?: ExecutionPage; time?: string; error?: boolean }>();
  const cursor = pages.at(-1) ?? '';
  const params = new URLSearchParams({ view:'activity', limit: compact ? '1' : '20' });
  if (agent) params.set('agent', agent);
  if (category) params.set('category', category);
  if (search) params.set('q', search);
  if (cursor) params.set('cursor', cursor);
  const key = params.toString();
  const refresh = () => setVersion(v => v + 1);

  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    async function load() {
      if (loading || document.hidden) return;
      loading = true;
      try {
        const response = await fetch('/api/execution-center?' + key, {cache:'no-store',signal:controller.signal});
        if (!response.ok) throw Error();
        const data: ExecutionPage = await response.json();
        if (!controller.signal.aborted) setResult({ key, data, time:new Date().toLocaleTimeString([], { hour:'numeric',minute:'2-digit' }) });
      } catch {
        if (!controller.signal.aborted) setResult({ key, error:true });
      } finally { loading = false; }
    }
    void load();
    document.addEventListener('visibilitychange',load);
    window.addEventListener('pageshow',load);
    window.addEventListener('focus',load);
    const interval = compact ? undefined : window.setInterval(load,30000);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange',load);
      window.removeEventListener('pageshow',load);
      window.removeEventListener('focus',load);
      window.clearInterval(interval);
    };
  },[key,version,compact]);

  async function control(item: Execution, action: ResearchAction) {
    if (busy || !item.control?.actions.includes(action)) return;
    setBusy(item.id);
    setNotice('');
    setConfirm('');
    try {
      const res = await fetch('/api/tasks/'+encodeURIComponent(item.taskId)+'/agent', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action,version:item.control.version}),
      });
      setNotice(res.ok ? 'Research updated.' : res.status === 409 ? 'Research changed. Check its latest status.' : 'Could not update research.');
    } catch { setNotice('Update unconfirmed. Check the latest status before trying again.'); }
    finally { setBusy(''); refresh(); }
  }

  const current = result?.key === key ? result : undefined;
  const data = current?.data;
  const total = data && Object.values(data.counts).reduce((a,b) => a+b,0);
  const loading = current?.error ? <p role="alert">Activity unavailable. <button onClick={refresh}>Try again</button></p> : <p role="status">Loading activity…</p>;
  if (compact) return <a href="/execution-center" className={styles.compact}>
    <Activity aria-hidden="true" />
    <span><strong>AI Activity &amp; Execution Center</strong><br/>
      <small>{data ? data.counts.approval+' to review · '+data.counts.attention+' need attention · '+data.counts.waiting+' waiting' : current?.error ? 'Open activity history' : 'Checking activity…'}</small>
    </span><ArrowUpRight aria-hidden="true"/>
  </a>;

  return <section className={styles.center} aria-label="AI Activity & Execution Center">
    <header className={styles.hero}>
      <div><h1>AI Activity &amp; Execution Center</h1>
        <p>{current?.time ? 'Updated '+current.time+' · ' : ''}Refreshes every 30 seconds</p>
      </div>
      <button aria-label="Refresh activity" onClick={refresh}><RefreshCw size={19}/></button>
    </header>
    {emailEnabled && <a className="harbor-btn" href="/execution-center/email">Compose email</a>}
    <div className={styles.tools}>
      <form onSubmit={e=>{e.preventDefault();setPages([]);setSearch(query.trim());}}>
        <input type="search" aria-label="Search activity titles" placeholder="Search activity" value={query} maxLength={100}
          onChange={e=>{setQuery(e.target.value);if(!e.target.value){setPages([]);setSearch('');}}}/>
        <button aria-label="Search"><Search size={18}/></button>
      </form>
      <select aria-label="Filter by agent" value={agent} onChange={e=>{setPages([]);setAgent(e.target.value as Agent|'');}}>
        <option value="">All agents</option>
        {Object.entries(agents).map(([id,name])=><option key={id} value={id}>{name}</option>)}
      </select>
    </div>
    <div className={styles.filters} aria-label="Filter by status">
      {(['',...Object.keys(labels)] as (Category|'')[]).map(status=>
        <button key={status} aria-pressed={category===status} onClick={()=>{setCategory(status);setPages([]);}}>
          {status ? labels[status] : 'All'} <b>{(status ? data?.counts[status] : total) ?? '–'}</b>
        </button>)}
    </div>
    {notice && <p role="status">{notice}</p>}
    {!data ? loading : <>
      {!data.items.length && <div className={styles.empty}>
        <h2>{category||search||agent||cursor ? 'No matching activity' : 'Your AI activity will appear here'}</h2>
        {category||search||agent||cursor ? <button onClick={()=>{setAgent('');setQuery('');setCategory('');setSearch('');setPages([]);}}>Show all activity</button> : <a href="/voice">Ask NexDo</a>}
      </div>}
      <ol className={styles.list} aria-label="Activity, newest first">
        {data.items.map(item=>{
          const Icon = icons[item.agent];
          const token = item.id + ':' + item.control?.version;
          return <li key={item.id}>
            <span className={styles.icon}><Icon size={20} aria-hidden="true"/></span>
            <div className={styles.body}>
              <div className={styles.meta}>{agents[item.agent]} <span data-status={item.category}>{labels[item.category]}</span></div>
              <h2>{item.title}</h2>
              <p>{item.detail}</p>
              <small>Created <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>
                {item.submittedAt && ' · '+(item.agent==='email'?'Accepted ':'Submission started ')+new Date(item.submittedAt).toLocaleString()}</small>
              <div className={styles.actions}>
                {item.reviewUrl && <a href={item.reviewUrl}>{review[item.agent]} <ArrowUpRight size={15}/></a>}
                {item.taskAvailable && item.agent!=='research' && <a href={'/tasks?task='+encodeURIComponent(item.taskId)}>Open task</a>}
                {item.control?.actions.map(action=> action==='cancel' && confirm===token ?
                  <span key={action}>Stop research and keep the task? <button onClick={()=>void control(item,action)}>Stop</button> <button onClick={()=>setConfirm('')}>Keep running</button></span>
                  : <button key={action} disabled={!!busy} onClick={()=>action==='cancel'?setConfirm(token):void control(item,action)}>{commands[action]}</button>)}
              </div>
            </div>
          </li>;
        })}
      </ol>
      {(cursor || data.nextCursor) && <div className={styles.actions}>
        {cursor && <button onClick={()=>setPages(p=>p.slice(0,-1))}>Newer activity</button>}
        {data.nextCursor && <button onClick={()=>setPages(p=>[...p,data.nextCursor!])}>Older activity</button>}
      </div>}
    </>}
    <Usage key={version}/>
  </section>;
}
