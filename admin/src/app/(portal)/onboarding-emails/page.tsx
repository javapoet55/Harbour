import Link from 'next/link';
import { PageHeading } from '@/components/admin/admin-ui';
import { AdminDateRangeFilter } from '@/components/admin/admin-date-range-filter';
import { parseAdminDateRange, adminDateRangeLabel } from '@/lib/admin-date-range';
import { rangeQuery } from '@/lib/admin-api-paths';
import { adminData } from '@/server/admin-data';
import { onboardingEmailReportSchema } from '@/contract/onboarding-emails';

export default async function OnboardingEmailsPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; campaign?: string; page?: string }> }) {
  const params = await searchParams;
  const range = params.campaign === 'features' ? parseAdminDateRange('2026-12-18','2026-12-19') : parseAdminDateRange(params.from, params.to);
  const page = Math.min(10000, Math.max(1, Math.floor(Number(params.page) || 1)));
  const campaign = params.campaign === 'features';
  const query = rangeQuery(range) + (campaign ? '&campaign=features' : '');
  const report = await adminData('/api/admin/onboarding-emails?' + query + '&page=' + page, onboardingEmailReportSchema);
  if (campaign && !report.campaign) return <p>Campaign reporting is waiting for the API deployment.</p>;
  const count = (status: string) => report.counts[status] ?? 0;
  const time = (value: string | null) => value ? new Date(value).toLocaleString('en-US', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' }) : '—';
  const metrics = [
    [campaign ? 'Campaign recipients' : 'New signup jobs', report.total], ['Pending / retry', count('PENDING') + count('RETRY')], ['Sending', count('SENDING')],
    [campaign ? 'Accepted by SendGrid (total)' : 'Provider accepted', count('ACCEPTED') + count('DELIVERED') + count('NOT_DELIVERED')],
    ...(campaign ? [['Delivered', count('DELIVERED')], ['Not delivered', count('NOT_DELIVERED')], ['Awaiting confirmation', count('ACCEPTED')]] as const : []), ['Failed', count('FAILED')], ['Needs investigation', count('UNCERTAIN')],
    ['Skipped', count('SKIPPED')], ['Unsubscribed', report.unsubscribed],
  ] as const;
  return <div className="admin-analytics-page">
    <nav><Link href="/onboarding-emails">Welcome emails</Link> · <Link href="/onboarding-emails?campaign=features">Dec 18 re-engagement</Link></nav>
    <PageHeading title={campaign ? 'NexDo re-engagement · Dec 18, 2026' : 'Onboarding Email Agent'} description={campaign ? 'One-time update for verified existing users with email enabled. Delivery means the receiving server accepted the message.' : 'One personalized welcome and App Store feedback invitation, scheduled 24 hours after new signup.'}>
      {!campaign && <AdminDateRangeFilter key={range.from+'-'+range.to} from={range.from} to={range.to} today={new Date().toISOString().slice(0,10)} label={adminDateRangeLabel(range)} pathname="/onboarding-emails"/>}
    </PageHeading>
    <section className="admin-card"><h2>{report.enabled ? (campaign ? 'One-time campaign' : 'Sending enabled') : 'Sending paused'}</h2><p>{report.reason || (campaign ? 'The audience is fixed. Each eligible address is queued once. SendGrid acceptance is tracked separately from delivery confirmation.' : 'Verified new accounts with email notifications enabled are eligible. Accepted means SendGrid accepted the message, not confirmed inbox delivery.')}</p></section>
    <div style={{ display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(150px,1fr))',gap:12 }}>
      {metrics.map(([label,value]) => <section className="admin-card" key={label}><p>{label}</p><h2>{value.toLocaleString()}</h2></section>)}
    </div>
    <section className="admin-card">
      <h2>{campaign ? 'Campaign delivery history' : 'Signup email history'}</h2><p>Dates are in UTC. {campaign ? 'Delivery updates come from SendGrid. An ACTIVITY_ error means the latest lookup failed and does not indicate a failed send.' : 'App Store reviews are anonymous to Nexdo.'} Unknown provider outcomes are never retried automatically.</p>
      <div style={{overflowX:'auto'}}><table className="admin-table"><thead><tr>{['User',campaign ? 'Queued' : 'Signup','Scheduled','Status','Attempts','Accepted','Next attempt','Unsubscribed','Details'].map(h=><th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{report.rows.map(row=><tr key={row.id}><td>{row.user.name}<br/>{row.user.email}</td><td>{time(row.createdAt)}</td><td>{time(row.dueAt)}</td><td>{row.status}</td><td>{row.attempts}</td><td>{time(row.acceptedAt)}</td><td>{['PENDING','RETRY'].includes(row.status)?time(row.nextAttemptAt):'—'}</td><td>{time(row.unsubscribedAt)}</td><td>{row.failureCode || '—'}</td></tr>)}</tbody>
      </table></div>
      {!report.rows.length && <p>No email records in this period.</p>}
      <nav aria-label="Email history pagination">{page>1 && <Link href={'/onboarding-emails?'+query+'&page='+(page-1)}>Previous</Link>} <span>Page {page} of {Math.max(1, Math.ceil(report.total/50))}</span> {page*50<report.total && <Link href={'/onboarding-emails?'+query+'&page='+(page+1)}>Next</Link>}</nav>
    </section>
  </div>;
}
