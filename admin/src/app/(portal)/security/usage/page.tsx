import Link from 'next/link';
import { EmptyState, formatCurrency, PageHeading, Panel } from '@/components/admin/admin-ui';
import { formatUtc, SecurityTabs } from '@/components/admin/security/security-ui';
import { securityUsageSchema } from '@/contract/security';
import { adminData } from '@/server/admin-data';

type Row = { user: { id: string; name: string; email: string }; value: number; flagged: boolean };

function UsageTable<T extends Row>({ rows, value, valueLabel, extra, empty }: { rows: T[]; value: (row: T) => string; valueLabel: string; extra?: { label: string; value: (row: T) => string }; empty: string }) {
  if (!rows.length) return <EmptyState>{empty}</EmptyState>;
  return <table className="admin-list admin-security-watch">
    <thead><tr><th scope="col">Account</th><th scope="col">{valueLabel}</th>{extra && <th scope="col">{extra.label}</th>}<th scope="col"><span className="admin-sr-only">Flag</span></th></tr></thead>
    <tbody>{rows.map((row) => <tr key={row.user.id} className={row.flagged ? 'flagged' : undefined}>
      <td>{row.user.email ? <><Link href={`/users/${row.user.id}#security`}>{row.user.name}</Link><small>{row.user.email}</small></> : row.user.name}</td>
      <td>{value(row)}</td>{extra && <td>{extra.value(row)}</td>}
      <td>{row.flagged && <span className="admin-security-badge severity-warn">Unusual</span>}</td>
    </tr>)}</tbody>
  </table>;
}

export default async function SecurityUsagePage() {
  const data = await adminData('/api/admin/security/usage', securityUsageSchema);
  return <>
    <PageHeading title="Cost & usage" description="The accounts using the most of what costs money: AI, phone calls and emailed codes." />
    <SecurityTabs current="/security/usage" />
    <p className="admin-callout" role="note"><span>“Unusual” marks an account using at least three times the typical account in that table, above a small floor. It is a prompt to look, not proof of abuse. Each account is limited to {data.aiDailyLimit} uses of each AI feature a day, and an alert is raised when one account’s AI spend passes {formatCurrency(data.aiCostAlertUsd)} in a day. As of {formatUtc(data.generatedAt)} UTC.</span></p>
    <div className="admin-grid">
      <Panel title="AI spend today (UTC day)" className="admin-span-6"><UsageTable rows={data.aiSpendToday} valueLabel="Spend" value={(row) => formatCurrency(row.value)} extra={{ label: 'AI calls', value: (row) => row.calls.toLocaleString('en-US') }} empty="No AI spend recorded today." /></Panel>
      <Panel title="AI spend, last 7 days" className="admin-span-6"><UsageTable rows={data.aiSpend7Days} valueLabel="Spend" value={(row) => formatCurrency(row.value)} extra={{ label: 'AI calls', value: (row) => row.calls.toLocaleString('en-US') }} empty="No AI spend recorded this week." /></Panel>
      <Panel title="AI uses, last 24 hours" className="admin-span-4"><UsageTable rows={data.aiUsesLastDay} valueLabel="Uses" value={(row) => row.value.toLocaleString('en-US')} extra={{ label: 'Features at the daily limit', value: (row) => String(row.featuresAtLimit) }} empty="No AI uses in the last 24 hours." /></Panel>
      <Panel title="Phone calls placed, last 7 days" className="admin-span-4"><UsageTable rows={data.phoneCalls7Days} valueLabel="Calls" value={(row) => row.value.toLocaleString('en-US')} empty="No calls placed this week." /></Panel>
      <Panel title="Email codes sent, last 24 hours" className="admin-span-4"><UsageTable rows={data.emailCodesLastDay} valueLabel="Codes" value={(row) => row.value.toLocaleString('en-US')} empty="No verification or reset codes sent in the last 24 hours." /></Panel>
    </div>
  </>;
}
