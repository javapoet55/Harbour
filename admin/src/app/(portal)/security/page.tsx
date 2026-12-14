import Link from 'next/link';
import { Ban, Bug, KeyRound, LogIn, ShieldAlert, ShieldCheck, UserPlus, UserX } from 'lucide-react';
import { EmptyState, formatNumber, PageHeading, Panel } from '@/components/admin/admin-ui';
import { AlertButtons, BlockAddressButton } from '@/components/admin/security/security-actions';
import { eventsLink, formatUtc, SecurityTabs, SeverityBadge } from '@/components/admin/security/security-ui';
import { securityOverviewSchema } from '@/contract/security';
import { unusual } from '@/lib/security';
import { adminData } from '@/server/admin-data';
import { blockRecordedAddress, handleAlert } from './actions';

const icons: Record<string, React.ReactNode> = {
  failedSignIns: <UserX />, signIns: <LogIn />, signUps: <UserPlus />, refused: <Ban />,
  unauthorized: <KeyRound />, cspViolations: <Bug />, adminSignIns: <ShieldCheck />, adminFailures: <ShieldAlert />,
};
export default async function SecurityOverviewPage() {
  const data = await adminData('/api/admin/security/overview', securityOverviewSchema);
  const { watch } = data;
  return <>
    <PageHeading title="Security" description="Who is signing in, what is being refused, and what needs your attention. Times are UTC." />
    <SecurityTabs current="/security" />

    <div className="admin-metrics admin-security-tiles">
      {data.tiles.map((tile) => <article key={tile.key} className={`admin-metric-card${unusual(tile) ? ' admin-security-unusual' : ''}`}>
        <div className="admin-metric-icon">{icons[tile.key]}</div>
        <div className="admin-metric-copy"><strong>{formatNumber(tile.last24h)}</strong><span>{tile.label}, last 24 hours</span>
          <small className={unusual(tile) ? 'negative' : undefined}>{unusual(tile) ? 'Above normal · ' : ''}{tile.dailyAverage7d.toLocaleString('en-US')} a day over the week before</small></div>
      </article>)}
    </div>

    <div className="admin-grid">
      <Panel title="Alerts that need attention" className="admin-span-12" action={<Link href="/security/events">All events</Link>}>
        {data.alerts.length === 0 ? <EmptyState>No open alerts. Rules run about once a minute.</EmptyState> : <ul className="admin-security-alerts">
          {data.alerts.map((alert) => <li key={alert.id}>
            <div><SeverityBadge severity={alert.severity} /><strong>{alert.summary}</strong>
              <small>{alert.ruleLabel} · {formatUtc(alert.createdAt)} UTC · {alert.emailed ? 'Emailed' : 'Not emailed'}{alert.status === 'ACKNOWLEDGED' && alert.handledBy ? ` · Acknowledged by ${alert.handledBy}` : ''}</small>
              <span className="admin-security-links">
                {alert.user && <Link href={`/users/${alert.user.id}#security`}>{alert.user.name}</Link>}
                {alert.ipRef && <Link href={eventsLink({ ipRef: alert.ipRef })}>Events from {alert.address ?? 'this address'}</Link>}
                {alert.accountRef && !alert.user && <Link href={eventsLink({ accountRef: alert.accountRef })}>Events for this email address</Link>}
              </span></div>
            <AlertButtons status={alert.status} handle={handleAlert.bind(null, alert.id)} />
          </li>)}
        </ul>}
      </Panel>

      <Panel title="Addresses with the most failed sign-ins (24 hours)" className="admin-span-6">
        {watch.addressesByFailedSignIns.length === 0 ? <EmptyState>No failed sign-ins in the last 24 hours.</EmptyState> : <table className="admin-list admin-security-watch">
          <thead><tr><th scope="col">Address</th><th scope="col">Failures</th><th scope="col">Accounts tried</th><th scope="col"><span className="admin-sr-only">Actions</span></th></tr></thead>
          <tbody>{watch.addressesByFailedSignIns.map((row) => <tr key={row.ipRef}>
            <td><Link href={eventsLink({ ipRef: row.ipRef })}>{row.address}</Link></td><td>{row.failures}</td><td>{row.accounts}</td>
            <td><BlockAddressButton address={row.address} block={blockRecordedAddress.bind(null, row.ipRef, row.address)} /></td>
          </tr>)}</tbody>
        </table>}
      </Panel>

      <Panel title="Accounts with the most failed sign-ins (24 hours)" className="admin-span-6">
        {watch.accountsByFailedSignIns.length === 0 ? <EmptyState>No failed sign-ins in the last 24 hours.</EmptyState> : <table className="admin-list admin-security-watch">
          <thead><tr><th scope="col">Account</th><th scope="col">Failures</th><th scope="col">From addresses</th></tr></thead>
          <tbody>{watch.accountsByFailedSignIns.map((row) => <tr key={row.accountRef}>
            <td>{row.user ? <><Link href={`/users/${row.user.id}#security`}>{row.user.name}</Link><small>{row.user.email}</small></> : <Link href={eventsLink({ accountRef: row.accountRef })}>An email address with no account</Link>}</td>
            <td>{row.failures}</td><td>{row.addresses}</td>
          </tr>)}</tbody>
        </table>}
      </Panel>

      <Panel title="Addresses used by three or more accounts (7 days)" className="admin-span-12">
        {watch.addressesWithManyAccounts.length === 0 ? <EmptyState>No address has signed in to or created three or more accounts this week.</EmptyState> : <table className="admin-list admin-security-watch">
          <thead><tr><th scope="col">Address</th><th scope="col">Accounts</th><th scope="col"><span className="admin-sr-only">Actions</span></th></tr></thead>
          <tbody>{watch.addressesWithManyAccounts.map((row) => <tr key={row.ipRef}>
            <td><Link href={eventsLink({ ipRef: row.ipRef, hours: 24 * 7 })}>{row.address}</Link></td><td>{row.accounts}</td>
            <td><BlockAddressButton address={row.address} block={blockRecordedAddress.bind(null, row.ipRef, row.address)} /></td>
          </tr>)}</tbody>
        </table>}
        <p className="admin-security-note">A family, an office or a phone carrier can share one address, so several accounts on it are normal. Many new accounts on one address in a short time are not.</p>
      </Panel>
    </div>
  </>;
}
