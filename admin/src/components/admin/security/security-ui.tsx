import Link from 'next/link';
import type { ReactNode } from 'react';
import type { SecurityEvent } from '@/contract/security';

// Pieces shared by the Security pages. Server components: nothing here runs in the browser.

const tabs = [
  { href: '/security', label: 'Overview' },
  { href: '/security/events', label: 'Events' },
  { href: '/security/blocklist', label: 'Blocklist' },
  { href: '/security/usage', label: 'Cost & usage' },
  { href: '/security/audit', label: 'Admin audit' },
];

export function SecurityTabs({ current }: { current: string }) {
  return <nav className="admin-security-tabs" aria-label="Security sections">
    {tabs.map((tab) => <Link key={tab.href} href={tab.href} aria-current={tab.href === current ? 'page' : undefined} className={tab.href === current ? 'active' : ''}>{tab.label}</Link>)}
  </nav>;
}

/** All times on the Security pages are UTC, so two administrators in different places read the same clock. */
export function formatUtc(value: string) {
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(new Date(value));
}

export function OutcomeBadge({ outcome }: { outcome: SecurityEvent['outcome'] }) {
  const label = { success: 'Allowed', failure: 'Failed', blocked: 'Refused', info: 'Noted' }[outcome];
  return <span className={`admin-security-badge ${outcome}`}>{label}</span>;
}

export function SeverityBadge({ severity }: { severity: string }) {
  return <span className={`admin-security-badge severity-${severity}`}>{severity === 'high' ? 'High' : severity === 'warn' ? 'Warning' : 'Info'}</span>;
}

/** Links to the event feed filtered to one account, address or unknown-account reference. */
export function eventsLink(filter: { userId?: string; ipRef?: string | null; accountRef?: string | null; type?: string; hours?: number }) {
  const query = new URLSearchParams();
  if (filter.userId) query.set('userId', filter.userId);
  if (filter.ipRef) query.set('ipRef', filter.ipRef);
  if (filter.accountRef) query.set('accountRef', filter.accountRef);
  if (filter.type) query.set('type', filter.type);
  if (filter.hours) query.set('hours', String(filter.hours));
  return `/security/events${query.size ? `?${query}` : ''}`;
}

export function EventsTable({ events, empty }: { events: SecurityEvent[]; empty: ReactNode }) {
  if (!events.length) return <div className="admin-empty">{empty}</div>;
  return <div className="admin-table-scroll">
    <table className="admin-table admin-security-table">
      <thead><tr><th scope="col">Time (UTC)</th><th scope="col">Event</th><th scope="col">Result</th><th scope="col">Account</th><th scope="col">Address</th><th scope="col">Device</th><th scope="col">Details</th></tr></thead>
      <tbody>{events.map((event) => <tr key={event.id} className={event.severity === 'high' ? 'high' : undefined}>
        <td><time dateTime={event.at}>{formatUtc(event.at)}</time>{event.count > 1 && <small>since {formatUtc(event.firstAt)}</small>}</td>
        <td><strong>{event.label}</strong>{event.count > 1 && <small>{event.count.toLocaleString('en-US')} times</small>}</td>
        <td><OutcomeBadge outcome={event.outcome} /></td>
        <td>{event.user
          ? <><Link href={`/users/${event.user.id}#security`}>{event.user.name}</Link><small>{event.user.email}</small></>
          : event.accountRef ? <><Link href={eventsLink({ accountRef: event.accountRef })}>No account with this email</Link><small>All attempts on this address</small></> : '—'}</td>
        <td>{event.ipRef ? <Link href={eventsLink({ ipRef: event.ipRef })}>{event.address ?? 'Recorded address'}</Link> : '—'}</td>
        <td>{event.device ?? '—'}</td>
        <td className="admin-security-detail">{event.route && <code>{event.route}</code>}{Object.entries(event.detail).map(([key, value]) => <span key={key}>{key}: {String(value)}</span>)}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}
