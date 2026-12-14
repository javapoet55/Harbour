import { EmptyState, PageHeading, Panel } from '@/components/admin/admin-ui';
import { AddBlockForm, RemoveBlockButton } from '@/components/admin/security/security-actions';
import { formatUtc, SecurityTabs } from '@/components/admin/security/security-ui';
import { securityBlocksSchema } from '@/contract/security';
import { adminData } from '@/server/admin-data';
import { addBlock, removeBlock } from '../actions';

export default async function SecurityBlocklistPage() {
  const { blocks } = await adminData('/api/admin/security/blocks', securityBlocksSchema);
  const active = blocks.filter((block) => block.active);
  const past = blocks.filter((block) => !block.active);
  return <>
    <PageHeading title="Blocklist" description="Addresses and email domains that Nexdo refuses." />
    <SecurityTabs current="/security/blocklist" />
    <p className="admin-callout" role="note"><span>A blocked <strong>address</strong> cannot sign in, sign up, reset a password or use an existing session. A blocked <strong>email domain</strong> cannot create new accounts; existing accounts are not affected (suspend those from the user’s page). Addresses are shared by offices, schools and phone carriers, so prefer short blocks. To block an address you saw in an event, use the Block button beside it: addresses are stored masked, so the full address is only needed when you type one in here.</span></p>
    <Panel title="Add a block"><AddBlockForm add={addBlock} /></Panel>
    <div className="admin-grid">
      <Panel title={`Active blocks (${active.length})`} className="admin-span-12">
        {active.length === 0 ? <EmptyState>Nothing is blocked.</EmptyState> : <div className="admin-table-scroll"><table className="admin-table admin-security-table">
          <thead><tr><th scope="col">Blocked</th><th scope="col">Reason</th><th scope="col">Added (UTC)</th><th scope="col">Ends (UTC)</th><th scope="col"><span className="admin-sr-only">Actions</span></th></tr></thead>
          <tbody>{active.map((block) => <tr key={block.id}>
            <td><strong>{block.label}</strong><small>{block.kind === 'ip' ? 'Address' : 'Email domain, sign-up only'}</small></td>
            <td className="admin-security-detail">{block.reason}</td>
            <td>{formatUtc(block.createdAt)}<small>by {block.createdBy}</small></td>
            <td>{block.expiresAt ? formatUtc(block.expiresAt) : 'Until removed'}</td>
            <td><RemoveBlockButton remove={removeBlock.bind(null, block.id)} /></td>
          </tr>)}</tbody>
        </table></div>}
      </Panel>
      {past.length > 0 && <Panel title="Ended blocks" className="admin-span-12"><div className="admin-table-scroll"><table className="admin-table admin-security-table">
        <thead><tr><th scope="col">Was blocked</th><th scope="col">Reason</th><th scope="col">Added (UTC)</th><th scope="col">Ended</th></tr></thead>
        <tbody>{past.map((block) => <tr key={block.id}>
          <td><strong>{block.label}</strong><small>{block.kind === 'ip' ? 'Address' : 'Email domain'}</small></td>
          <td className="admin-security-detail">{block.reason}</td>
          <td>{formatUtc(block.createdAt)}<small>by {block.createdBy}</small></td>
          <td>{block.revokedAt ? <>Removed {formatUtc(block.revokedAt)}<small>by {block.revokedBy ?? 'Unknown'}</small></> : block.expiresAt ? `Expired ${formatUtc(block.expiresAt)}` : '—'}</td>
        </tr>)}</tbody>
      </table></div></Panel>}
    </div>
  </>;
}
