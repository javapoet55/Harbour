'use client';
import { useState } from 'react';
import { AudioLines, CircleDollarSign, Users, Headphones } from 'lucide-react';
import { Panel, MetricCard } from './admin-ui';
import { usd } from '@/lib/voice-costs';
import type { ListenCostReport, PodcastMetrics } from '@/contract/listen-costs';
const number=(value:number|null)=>value===null?'Unavailable':value.toLocaleString();
const partial=(value:number|null,known:number,total:number,format:(v:number|null)=>string)=>value===null?'Unavailable':format(value)+(known<total?' (partial)':'');
function cells(m:PodcastMetrics) {
 return <>
  <td>{partial(m.inputTokens,m.inputTokenRequests,m.requests,number)}</td>
  <td>{partial(m.outputTokens,m.outputTokenRequests,m.scriptRequests,number)}</td>
  <td>{partial(m.audioTokens,m.audioTokenRequests,m.speechRequests,number)}</td>
  <td>{partial(m.scriptCostUsd,m.scriptPricedRequests,m.scriptRequests,usd)}</td><td>{partial(m.audioCostUsd,m.speechPricedRequests,m.speechRequests,usd)}</td>
  <td><strong>{partial(m.totalCostUsd,m.pricedRequests,m.requests,usd)}</strong></td>
  <td>{m.requests?m.pricedRequests+'/'+m.requests:'No receipts'}</td>
 </>;
}
const metricHeaders=<><th>Input tokens</th><th>Output text tokens</th><th>Audio tokens</th><th>Known script cost</th><th>Known audio cost</th><th>Total known cost</th><th>Priced requests</th></>;
const pageSize=25;
export function ListenCosts({report}:{report:ListenCostReport}) {
 const [search,setSearch]=useState(''),[page,setPage]=useState(0),[customerPage,setCustomerPage]=useState(0);
 const q=search.trim().toLowerCase();
 const rows=report.rows.filter(r=>!q||[r.customer,r.title??''].some(s=>s.toLowerCase().includes(q)));
 const customers=report.customers.filter(r=>!q||r.customer.toLowerCase().includes(q));
 const m=report.totals;
 const pages=(length:number,p:number,set:(n:number)=>void)=><div className="admin-note">
  <button type="button" disabled={p===0} onClick={()=>set(p-1)}>Previous</button>{' · '}{Math.min(p+1,Math.max(1,Math.ceil(length/pageSize)))} / {Math.max(1,Math.ceil(length/pageSize))}{' · '}
  <button type="button" disabled={(p+1)*pageSize>=length} onClick={()=>set(p+1)}>Next</button>
 </div>;
 return <>
  <div className="admin-metrics">
   <MetricCard icon={<Headphones size={22}/>} value={number(report.rows.length)} label="Conversions / episodes" note="Includes untracked episodes"/>
   <MetricCard icon={<CircleDollarSign size={22}/>} value={usd(m.totalCostUsd)} label="Known attributed AI cost" note={m.pricedRequests+' / '+m.requests+' priced requests'}/>
   <MetricCard icon={<AudioLines size={22}/>} value={number(m.audioTokens)} label="Reported audio tokens" note={m.audioTokenRequests+' / '+m.speechRequests+' speech requests reporting tokens'}/>
   <MetricCard icon={<Users size={22}/>} value={number(report.customers.length)} label="Customer groups"/>
  </div>
  <p className="admin-note">Costs use the provider receipts recorded within the selected UTC dates, including retries. A podcast resumed outside the period may have other costs. Estimates use configured rates, not invoices; no subscription revenue is allocated to episodes. Missing values are unavailable, never zero.</p>
  <p className="admin-note">Unattributed Listen requests: {report.unattributed.requests} ({report.unattributed.pricedRequests} priced), known cost {usd(report.unattributed.costUsd)}. These are excluded from podcast totals. Historical episodes may have no attribution.</p>
  <Panel title="Podcast-level usage & cost">
   <label>Search customers or podcast titles <input type="search" value={search} onChange={e=>{setSearch(e.target.value);setPage(0);setCustomerPage(0);}} placeholder="Search"/></label>
   <div className="admin-table-scroll"><table className="admin-list"><thead><tr><th>Podcast</th><th>Customer</th><th>Created (UTC)</th><th>State</th>{metricHeaders}</tr></thead>
    <tbody>{rows.slice(page*pageSize,(page+1)*pageSize).map(r=><tr key={r.key}><td>{r.title??'Deleted or unsaved conversion'}</td><td>{r.customer}</td><td>{r.createdAt.slice(0,10)}</td><td>{r.state==='not-saved'?'Not saved / deleted':r.state==='complete'?'Ready':'In progress'}{!r.metrics.requests?' · Untracked':!r.metrics.scriptRequests?' · Script not tracked':!r.metrics.speechRequests?' · No speech receipts':''}</td>{cells(r.metrics)}</tr>)}</tbody>
   </table></div>
   {!rows.length&&<p>No matching podcast records.</p>}{pages(rows.length,page,setPage)}
  </Panel>
  <Panel title="Cost by customer">
   <div className="admin-table-scroll"><table className="admin-list"><thead><tr><th>Customer</th><th>Conversions / episodes</th><th>Untracked</th>{metricHeaders}</tr></thead>
    <tbody>{customers.slice(customerPage*pageSize,(customerPage+1)*pageSize).map(r=><tr key={r.userId??'deleted'}><td>{r.customer}</td><td>{r.episodes}</td><td>{r.untracked}</td>{cells(r.metrics)}</tr>)}</tbody>
   </table></div>
   {!customers.length&&<p>No matching customers.</p>}{pages(customers.length,customerPage,setCustomerPage)}
  </Panel>
  <p className="admin-note">Input tokens include script and speech text inputs; output text tokens are script outputs; audio tokens are speech outputs. Values marked partial are known subtotals. Separately generated audio without reported usage remains unpriced.</p>
 </>;
}
