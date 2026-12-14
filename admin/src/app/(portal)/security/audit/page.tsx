import Link from 'next/link';
import { EmptyState, PageHeading, Panel } from '@/components/admin/admin-ui';
import { formatUtc, SecurityTabs } from '@/components/admin/security/security-ui';
import { isRecordId, securityAuditSchema } from '@/contract/security';
import { adminData } from '@/server/admin-data';

/** "ADMIN_SECURITY_REVOKE_SESSIONS" reads as "Security revoke sessions". */
const readable = (action: string) => { const text = action.replace(/^ADMIN_/, '').replaceAll('_', ' ').toLowerCase(); return text.charAt(0).toUpperCase() + text.slice(1); };

export default async function SecurityAuditPage({ searchParams }: { searchParams: Promise<{ cursor?: string }> }) {
  const { cursor } = await searchParams;
  const data = await adminData(`/api/admin/security/audit${isRecordId(cursor) ? `?cursor=${cursor}` : ''}`, securityAuditSchema);
  return <>
    <PageHeading title="Admin audit" description="What administrators did and looked at, newest first. This record cannot be edited or deleted, from here or from the database." />
    <SecurityTabs current="/security/audit" />
    <Panel title="Audit trail">
      {data.entries.length === 0 ? <EmptyState>Nothing recorded yet.</EmptyState> : <div className="admin-table-scroll"><table className="admin-table admin-security-table">
        <thead><tr><th scope="col">Time (UTC)</th><th scope="col">Who</th><th scope="col">Action</th><th scope="col">On</th><th scope="col">Note</th></tr></thead>
        <tbody>{data.entries.map((entry) => <tr key={entry.id}>
          <td><time dateTime={entry.at}>{formatUtc(entry.at)}</time></td><td>{entry.actor}</td><td><strong>{readable(entry.action)}</strong></td>
          <td>{entry.targetUserId ? <Link href={`/users/${entry.targetUserId}#security`}>{entry.target}</Link> : entry.target}</td>
          <td className="admin-security-detail">{entry.detail}</td>
        </tr>)}</tbody>
      </table></div>}
      {data.nextCursor && <p className="admin-bug-pages"><Link className="admin-bug-action" href={`/security/audit?cursor=${data.nextCursor}`}>Older entries</Link></p>}
    </Panel>
  </>;
}
