import { PageHeading } from '@/components/admin/admin-ui';
import { ListenCosts } from '@/components/admin/listen-costs';
import { listenCostReportSchema } from '@/contract/listen-costs';
import { AdminDateRangeFilter } from '@/components/admin/admin-date-range-filter';
import { parseAdminDateRange, adminDateRangeLabel } from '@/lib/admin-date-range';
import { rangeQuery } from '@/lib/admin-api-paths';
import { adminData } from '@/server/admin-data';

export default async function ListenCostsPage({searchParams}:{searchParams:Promise<{from?:string;to?:string}>}) {
 const params=await searchParams,range=parseAdminDateRange(params.from,params.to);
 const data=await adminData('/api/admin/listen-costs?'+rangeQuery(range),listenCostReportSchema);
 return <div className="admin-analytics-page">
  <PageHeading title="Podcast Cost Analytics" description="Track NexDo Listen token usage and AI conversion costs by podcast and customer.">
   <AdminDateRangeFilter key={range.from+'-'+range.to} from={range.from} to={range.to} today={new Date().toISOString().slice(0,10)} label={adminDateRangeLabel(range)} pathname="/listen-costs"/>
  </PageHeading>
  <ListenCosts key={range.from+'-'+range.to} report={data}/>
 </div>;
}
