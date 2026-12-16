import { z } from 'zod';
import { PageHeading } from '@/components/admin/admin-ui';
import { AdminDateRangeFilter } from '@/components/admin/admin-date-range-filter';
import { parseAdminDateRange, adminDateRangeLabel } from '@/lib/admin-date-range';
import { rangeQuery } from '@/lib/admin-api-paths';
import { adminData } from '@/server/admin-data';


export default async function DiscoveryPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; page?: string }> }) {
  const params = await searchParams;
  const range = parseAdminDateRange(params.from, params.to);
  const report=await adminData('/api/admin/listen-discovery?'+rangeQuery(range),z.object({
    users:z.number(),saves:z.number(),unknown:z.number(),rows:z.array(z.object({
      topic:z.string(),day:z.string(),status:z.string(),items:z.number(),opens:z.number(),searches:z.number(),cost:z.number()
    }))
  }));
  return <div className="admin-analytics-page">
    <PageHeading title="Listen Discovery" description="Daily editions and publisher link activity">
      <AdminDateRangeFilter key={range.from+'-'+range.to} from={range.from} to={range.to} today={new Date().toISOString().slice(0,10)} label={adminDateRangeLabel(range)} pathname="/listen-discovery"/>
    </PageHeading>
    <section className="admin-card"><h2>{report.users} people opened links · {report.saves} links still saved from this period</h2>
      <p>Opens count once per person, link and UTC day for the last 90 days. Playback happens externally.</p>
      <h2>${report.rows.reduce((n,r)=>n+r.cost,0).toFixed(4)} estimated spend</h2>
      <p>Includes model tokens and estimated search fees. {report.unknown} runs have incomplete costs.</p>
    </section>
    <section className="admin-card" style={{overflowX:'auto'}}><table className="admin-table">
      <thead><tr>{['Topic','Last run (UTC)','Latest status','Picks','Opens','Searches','Est. USD'].map(h=><th key={h}>{h}</th>)}</tr></thead>
      <tbody>{report.rows.map(r=><tr key={r.topic}><td>{r.topic}</td><td>{r.day}</td><td>{r.status}</td><td>{r.items}</td><td>{r.opens}</td><td>{r.searches}</td><td>{r.cost.toFixed(4)}</td></tr>)}</tbody>
    </table></section>
  </div>;
}
