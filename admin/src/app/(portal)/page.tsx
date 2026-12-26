import { OverviewAnalytics } from '@/components/admin/overview-analytics';
import { PageHeading } from '@/components/admin/admin-ui';
import { AdminDateRangeFilter } from '@/components/admin/admin-date-range-filter';
import { adminDateRangeLabel, parseAdminDateRange } from '@/lib/admin-date-range';
import { adminSnapshotSchema } from '@/contract/snapshot';
import { adminData } from '@/server/admin-data';
import { rangeQuery } from '@/lib/admin-api-paths';

export default async function AdminOverviewPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const params = await searchParams;
  const range = parseAdminDateRange(params.from, params.to);
  const path = `/api/admin/snapshot?${rangeQuery(range)}`;
  const data = await adminData(`${path}&view=overview`, adminSnapshotSchema);
  async function loadDetails(key: string, page: number) {
    'use server';
    if (
      !['users', 'active', 'signups', 'voice', 'recentVoice', 'actions'].includes(key) ||
      !Number.isInteger(page) ||
      page < 0 ||
      page > 9999999
    )
      throw new Error('Invalid detail page');
    return adminData(`${path}&view=${key}&page=${page}`, adminSnapshotSchema);
  }
  const rangeLabel = adminDateRangeLabel(range);
  return (
    <div className="admin-analytics-page">
      <PageHeading title="Overview" description="Live metrics and insights for the Nexdo platform.">
        <AdminDateRangeFilter
          key={`${range.from}-${range.to}`}
          from={range.from}
          to={range.to}
          today={new Date().toISOString().slice(0, 10)}
          label={rangeLabel}
          pathname="/"
        />
      </PageHeading>
      <OverviewAnalytics
        key={`${range.from}-${range.to}`}
        data={data}
        loadDetails={loadDetails}
        rangeLabel={rangeLabel}
      />
    </div>
  );
}
