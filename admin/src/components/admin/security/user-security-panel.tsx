import Link from 'next/link';
import { EmptyState, Panel } from '@/components/admin/admin-ui';
import type { UserSecurity, UserSecurityAction } from '@/contract/security';
import type { ActionOutcome } from './confirm-action';
import { UserSecurityActions } from './security-actions';
import { EventsTable, eventsLink, formatUtc } from './security-ui';

/** The Security section of a user's page: status, where they are signed in, what to do, and recent events. */
export function UserSecurityPanel({ data, act }: { data: UserSecurity; act: (action: UserSecurityAction, reason: string) => Promise<ActionOutcome> }) {
  const { user, sessions, last30Days } = data;
  return <div id="security" className="admin-grid admin-user-security">
    <Panel title="Account security" className="admin-span-5" action={<Link href={eventsLink({ userId: user.id, hours: 24 * 30 })}>All events for this account</Link>}>
      <div className="admin-device-list">
        <div><span>Status</span><strong>{user.suspendedAt ? <span className="admin-security-badge severity-high">Suspended</span> : <span className="admin-status">Active</span>}</strong></div>
        {user.suspendedAt && <div><span>Suspended</span><strong>{formatUtc(user.suspendedAt)} UTC{user.suspendedReason ? ` · ${user.suspendedReason}` : ''}</strong></div>}
        {user.passwordResetRequiredAt && <div><span>Password</span><strong><span className="admin-security-badge severity-warn">Reset required</span> since {formatUtc(user.passwordResetRequiredAt)} UTC</strong></div>}
        {user.admin && <div><span>Role</span><strong>Administrator</strong></div>}
        <div><span>Sign-ins, 30 days</span><strong>{last30Days.signIns}</strong></div>
        <div><span>Failed sign-ins, 30 days</span><strong>{last30Days.failedSignIns}</strong></div>
        <div><span>Refused or limited, 30 days</span><strong>{last30Days.refused}</strong></div>
        <div><span>Different addresses, 30 days</span><strong>{last30Days.addresses}</strong></div>
        {user.signedOutEverywhereAt && <div><span>Last signed out everywhere</span><strong>{formatUtc(user.signedOutEverywhereAt)} UTC</strong></div>}
      </div>
      <UserSecurityActions suspended={Boolean(user.suspendedAt)} resetRequired={Boolean(user.passwordResetRequiredAt)} protectedAccount={user.admin} sessions={sessions.length} act={act} />
    </Panel>
    <Panel title={`Signed in on (${sessions.length})`} className="admin-span-7">
      {sessions.length === 0 ? <EmptyState>Not signed in anywhere.</EmptyState> : <table className="admin-list admin-security-watch">
        <thead><tr><th scope="col">Device</th><th scope="col">Address</th><th scope="col">Signed in (UTC)</th><th scope="col">Last active (UTC)</th></tr></thead>
        <tbody>{sessions.map((session) => <tr key={session.key}>
          <td>{session.device ?? 'Not recorded'}</td><td>{session.address ?? 'Not recorded'}</td><td>{formatUtc(session.startedAt)}</td><td>{formatUtc(session.lastSeenAt)}</td>
        </tr>)}</tbody>
      </table>}
      <p className="admin-security-note">Sessions started before security monitoring was turned on show “Not recorded”. Activity is updated at most every five minutes.</p>
    </Panel>
    <Panel title="Recent security events" className="admin-span-12"><EventsTable events={data.events} empty="No security events recorded for this account." /></Panel>
  </div>;
}
