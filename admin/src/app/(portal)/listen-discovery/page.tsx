import { sessionToken } from '@/server/session';
import { backendJson } from '@/server/backend';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { PageHeading } from '@/components/admin/admin-ui';
import { AdminDateRangeFilter } from '@/components/admin/admin-date-range-filter';
import { parseAdminDateRange, adminDateRangeLabel } from '@/lib/admin-date-range';
import { rangeQuery } from '@/lib/admin-api-paths';
import { adminData } from '@/server/admin-data';


const costs=z.array(z.object({name:z.string(),cost:z.number()}));
const money=(value:number)=>'$'+value.toFixed(4);
function breakdown(title:string,rows:z.infer<typeof costs>){
  return <div style={{minWidth:0,overflowX:'auto'}}>
    <h3>{title}</h3>
    {rows.length?<table className="admin-table">
      <thead><tr><th>{title}</th><th>Estimated USD</th></tr></thead>
      <tbody>{rows.map(r=><tr key={r.name}><td>{r.name}</td><td>{money(r.cost)}</td></tr>)}</tbody>
    </table>:<p>No priced requests in this period.</p>}
  </div>;
}

export default async function DiscoveryPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; page?: string; result?: string }> }) {
  const params = await searchParams;
  const range = parseAdminDateRange(params.from, params.to);
  const report=await adminData('/api/admin/listen-discovery?'+rangeQuery(range),z.object({
    spend:z.object({spent:z.number(),held:z.number(),estimates:z.number(),listeners:z.number(),
      categories:costs,features:costs,budgets:z.array(z.object({period:z.string(),limit:z.number(),used:z.number()}))}).optional(),
    ranking:z.record(z.string(),z.number()).optional(),youtube:z.boolean().optional(),
    users:z.number(),saves:z.number(),unknown:z.number(),rows:z.array(z.object({
      topic:z.string(),day:z.string(),status:z.string(),items:z.number(),opens:z.number(),searches:z.number(),cost:z.number()
    }))
  }));
  const spend=report.spend;
  async function update(form:FormData){
    'use server';
    const token=await sessionToken();
    if(!token)redirect('/login');
    const body=Object.fromEntries(Array.from(form.entries()).filter(([key])=>!key.startsWith('$')).map(([key,value])=>[key,Number(value)]));
    try{
      await backendJson('/api/admin/listen-discovery',z.object({ok:z.literal(true)}),{method:'POST',token,body});
    }catch{redirect('/listen-discovery?'+rangeQuery(range)+'&result=failed');}
    redirect('/listen-discovery?'+rangeQuery(range)+'&result=saved');
  }
  return <div className="admin-analytics-page">
    <PageHeading title="Listen Discovery" description="Daily editions and publisher link activity">
      <AdminDateRangeFilter key={range.from+'-'+range.to} from={range.from} to={range.to} today={new Date().toISOString().slice(0,10)} label={adminDateRangeLabel(range)} pathname="/listen-discovery"/>
    </PageHeading>
    {spend&&<section className="admin-card">
      <h2>Listen AI costs</h2>
      <p>Selected period · Tracking starts when cost controls are deployed.</p>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(170px,1fr))',gap:16}}>
        <div>Estimated spend<h2>{money(spend.spent)}</h2></div>
        <div>Active listeners<h2>{spend.listeners}</h2></div>
        <div>Per active listener<h2>{spend.listeners?money(spend.spent/spend.listeners):'—'}</h2></div>
        <div>Reserved or unpriced<h2>{money(spend.held)}</h2></div>
      </div>
      <p>Counts unique accounts served audio, including replays and downloads. Costs include search fees and {spend.estimates} duration-based speech estimates. Unresolved reservations count toward limits.</p>
      <h3>Current UTC budgets</h3>
      {spend.budgets.map(b=><div key={b.period} style={{marginBlock:12}}>
        <strong>{b.period} · {money(b.used)} of ${b.limit.toFixed(2)}</strong>
        <progress aria-label={b.period+' budget used'} style={{display:'block',width:'100%',accentColor:b.used>=b.limit*.9?'#d97706':'#5536c9'}}
          max={b.limit||1} value={b.limit?Math.min(b.used,b.limit):1}/>
        <span>{b.used>=b.limit?'Limit reached':b.used>=b.limit*.9?'Near limit':money(b.limit-b.used)+' available'}</span>
      </div>)}
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,290px),1fr))',gap:24}}>
        {breakdown('Feature',spend.features)}{breakdown('Category',spend.categories)}
      </div>
      <p>Both tables break down the same spend. Other covers work without a news category.</p>
    </section>}
    {report.ranking&&<section className="admin-card">
      <h2>Ranking settings</h2>
      <p>Weights must total 100%. The publisher limit applies to each topic. Changes apply on refresh for all accounts.</p>
      <p>YouTube statistics {report.youtube?'configured':'disabled · YOUTUBE_API_KEY missing'}</p>
      <form action={update}>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(150px,1fr))',gap:16,marginBlock:16}}>
          {Object.entries(report.ranking).map(([name,value])=>{
            const limit=name==='publisherLimit';
            return <label key={name}>{limit?'Publisher limit':name[0].toUpperCase()+name.slice(1)+' (%)'}
              <input style={{display:'block',width:'100%',padding:10,border:'1px solid #958cb3',borderRadius:8}} name={name} type="number" required min={limit?1:0} max={limit?10:100} step={1} defaultValue={value}/>
            </label>;
          })}
        </div>
        <button type="submit" style={{padding:'12px 18px',background:'#5536c9',color:'white',borderRadius:12}}>Save ranking</button>
        {params.result==='saved'&&<p role="status">Ranking saved.</p>}
        {params.result==='failed'&&<p role="alert">Could not save. Check that weights total 100 and try again.</p>}
      </form>
    </section>}
    <section className="admin-card"><h2>{report.users} people opened links · {report.saves} links still saved from this period</h2>
      <p>Opens count once per person, link and UTC day for the last 90 days. Playback happens externally.</p>
      <h2>${report.rows.reduce((n,r)=>n+r.cost,0).toFixed(4)} estimated discovery spend only</h2>
      <p>Includes model tokens and estimated search fees. {report.unknown} runs have incomplete costs.</p>
    </section>
    <section className="admin-card" style={{overflowX:'auto'}}><table className="admin-table">
      <thead><tr>{['Topic','Last run (UTC)','Latest status','Picks','Opens','Searches','Est. USD'].map(h=><th key={h}>{h}</th>)}</tr></thead>
      <tbody>{report.rows.map(r=><tr key={r.topic}><td>{r.topic}</td><td>{r.day}</td><td>{r.status}</td><td>{r.items}</td><td>{r.opens}</td><td>{r.searches}</td><td>{r.cost.toFixed(4)}</td></tr>)}</tbody>
    </table></section>
  </div>;
}
