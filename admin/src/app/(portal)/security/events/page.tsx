import Link from 'next/link';
import { PageHeading, Panel } from '@/components/admin/admin-ui';
import { EventsTable, SecurityTabs } from '@/components/admin/security/security-ui';
import { isAccountRef, isIpRef, isRecordId, securityEventsSchema, securityOutcomes } from '@/contract/security';
import { isAdminUserId } from '@/contract/user-dashboard';
import { adminData } from '@/server/admin-data';

const groups = [
  { value: 'auth.', label: 'All sign-in and account events' },
  { value: 'admin.', label: 'All admin sign-in events' },
  { value: 'request.', label: 'All refused requests' },
];
const periods = [{ hours: 1, label: 'Last hour' }, { hours: 24, label: 'Last 24 hours' }, { hours: 24 * 7, label: 'Last 7 days' }, { hours: 24 * 30, label: 'Last 30 days' }, { hours: 0, label: 'All kept events' }];
type Search = { type?: string; outcome?: string; userId?: string; ipRef?: string; accountRef?: string; hours?: string; cursor?: string };

export default async function SecurityEventsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const raw = await searchParams;
  // Only well-formed filters reach the backend; anything else is ignored rather than turned into an error page.
  const hours = periods.find((period) => String(period.hours) === raw.hours)?.hours ?? 24;
  const filter = {
    type: raw.type && /^[a-z_]+(\.[a-z_]+)*\.?$/.test(raw.type) && raw.type.length <= 60 ? raw.type : undefined,
    outcome: (securityOutcomes as readonly string[]).includes(raw.outcome ?? '') ? raw.outcome : undefined,
    userId: raw.userId && isAdminUserId(raw.userId) ? raw.userId : undefined,
    ipRef: isIpRef(raw.ipRef) ? raw.ipRef : undefined,
    accountRef: isAccountRef(raw.accountRef) ? raw.accountRef : undefined,
  };
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) if (value) query.set(key, value);
  if (hours) query.set('hours', String(hours));
  const pageQuery = new URLSearchParams(query);
  if (isRecordId(raw.cursor)) query.set('cursor', raw.cursor);
  const data = await adminData(`/api/admin/security/events?${query}`, securityEventsSchema);
  const without = (key: string) => { const next = new URLSearchParams(pageQuery); next.delete(key); return `/security/events?${next}`; };
  const next = new URLSearchParams(pageQuery);
  if (data.nextCursor) next.set('cursor', data.nextCursor);
  const subject = data.events.find((event) => event.user?.id === filter.userId)?.user;
  const address = data.events.find((event) => event.ipRef === filter.ipRef)?.address;

  return <>
    <PageHeading title="Security events" description="Every sign-in, refusal and limit that was recorded, newest first. Events are kept for 90 days unless configured otherwise." />
    <SecurityTabs current="/security/events" />
    <Panel title="Filter">
      <form className="admin-security-form" method="get" action="/security/events">
        {filter.userId && <input type="hidden" name="userId" value={filter.userId} />}
        {filter.ipRef && <input type="hidden" name="ipRef" value={filter.ipRef} />}
        {filter.accountRef && <input type="hidden" name="accountRef" value={filter.accountRef} />}
        <div><label htmlFor="event-type">Event</label>
          <select id="event-type" name="type" defaultValue={filter.type ?? ''}>
            <option value="">Every event</option>
            {groups.map((group) => <option key={group.value} value={group.value}>{group.label}</option>)}
            {data.types.map((type) => <option key={type.type} value={type.type}>{type.label}</option>)}
          </select></div>
        <div><label htmlFor="event-outcome">Result</label>
          <select id="event-outcome" name="outcome" defaultValue={filter.outcome ?? ''}>
            <option value="">Any result</option><option value="success">Allowed</option><option value="failure">Failed</option><option value="blocked">Refused</option><option value="info">Noted</option>
          </select></div>
        <div><label htmlFor="event-hours">Period</label>
          <select id="event-hours" name="hours" defaultValue={String(hours)}>{periods.map((period) => <option key={period.hours} value={period.hours}>{period.label}</option>)}</select></div>
        <button type="submit" className="admin-security-button">Apply</button>
      </form>
      {(filter.userId || filter.ipRef || filter.accountRef) && <p className="admin-security-chips">
        {filter.userId && <span>Account: {subject ? subject.name : filter.userId} <Link href={without('userId')} aria-label="Remove account filter">×</Link></span>}
        {filter.ipRef && <span>Address: {address ?? 'recorded address'} <Link href={without('ipRef')} aria-label="Remove address filter">×</Link></span>}
        {filter.accountRef && <span>One email address with no account <Link href={without('accountRef')} aria-label="Remove email filter">×</Link></span>}
      </p>}
    </Panel>
    <div className="admin-grid"><Panel title="Events" className="admin-span-12">
      <EventsTable events={data.events} empty="No events match this filter." />
      {data.nextCursor && <p className="admin-bug-pages"><Link className="admin-bug-action" href={`/security/events?${next}`}>Older events</Link></p>}
    </Panel></div>
  </>;
}
