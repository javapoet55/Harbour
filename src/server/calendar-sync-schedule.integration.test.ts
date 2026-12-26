import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

const m = vi.hoisted(() => ({ list: vi.fn(), replan: vi.fn(), userId: '' }));
vi.mock('@/providers/calendar', async (original) => ({
  ...await original<typeof import('@/providers/calendar')>(),
  calendarProviderFor: vi.fn(async (connection: { id: string }) => ({ list: (...args: unknown[]) => m.list(connection.id, ...args) })),
}));
vi.mock('./replanner', () => ({ generateReplanProposal: m.replan }));
vi.mock('@/server/auth', () => ({ requireUser: vi.fn(async () => ({ id: m.userId })) }));
import { prisma } from './db';
import { syncConnection } from './calendar-sync';
import { syncDueConnections } from './calendar-sync-schedule';
import { POST } from '@/app/api/calendar/sync/route';

const users: string[] = [];
const soon = new Date(Date.now() + 86_400_000);
const event = (id: string, title = id) => ({ externalId: id, title, startAt: soon, endAt: new Date(+soon + 1_800_000) });
async function person(calendars = 1, syncToken: string | null = 'token-0') {
  const user = await prisma.user.create({ data: { email: `${randomUUID()}@sync-schedule.test`, name: 'Sync', passwordHash: '', timeZone: 'UTC' } });
  users.push(user.id);
  const ids = [];
  for (let i = 0; i < calendars; i++) ids.push((await prisma.calendarConnection.create({ data: { userId: user.id, provider: 'google', accountEmail: 'a@b.test', calendarId: randomUUID(), calendarName: 'Work', syncToken } })).id);
  return { id: user.id, calendars: ids };
}
const saved = (id: string) => prisma.calendarConnection.findUniqueOrThrow({ where: { id } });
const run = (budgetMs = 10_000, before = new Date()) => syncDueConnections({ before, budgetMs, userIds: users });

beforeEach(async () => {
  for (const mock of [m.list, m.replan]) mock.mockReset();
  await prisma.calendarConnection.deleteMany({ where: { userId: { in: users } } });
  m.list.mockResolvedValue({ events: [], syncToken: 'token-1' });
  m.replan.mockResolvedValue({ moves: [], risks: [] });
});
afterEach(async () => { vi.unstubAllEnvs(); await prisma.user.deleteMany({ where: { id: { in: users.splice(0) } } }); });
const own = <T extends { userId: string }>(rows: T[]) => rows.filter((row) => users.includes(row.userId));

describe('scheduled sync', () => {
  it('syncs every calendar once per run and leaves none for a second call of the same run', async () => {
    const people = [await person(2), await person(1), await person(1)];
    const before = new Date();
    const first = await run(10_000, before);
    expect(own(first.results).map((row) => row.id).sort()).toEqual(people.flatMap((p) => p.calendars).sort());
    expect(first.remaining).toBe(false);
    expect(own((await run(10_000, before)).results)).toEqual([]);
    expect((await saved(people[0].calendars[0])).syncToken).toBe('token-1');
  });

  it('replans only people whose calendar changed or whose plan has moved on with time', async () => {
    const [changed, quiet, late] = [await person(), await person(), await person()];
    const earlier = new Date(Date.now() - 60_000);
    await prisma.calendarConnection.updateMany({ where: { userId: { in: users } }, data: { syncAttemptedAt: earlier } });
    await prisma.task.create({ data: { userId: late.id, title: 'Slipped', status: 'PLANNED', startAt: new Date(Date.now() - 30_000), durationMin: 30 } });
    m.list.mockImplementation(async (id: string) => ({ events: id === changed.calendars[0] ? [event('new')] : [], syncToken: 'token-1' }));
    // The day may roll over between `earlier` and now; that alone would replan everyone.
    const sameDay = earlier.toISOString().slice(0, 10) === new Date().toISOString().slice(0, 10);
    const { replans } = await run();
    const replanned = own(replans).map((row) => row.userId);
    expect(replanned).toEqual(expect.arrayContaining([changed.id, late.id]));
    if (sameDay) expect(replanned).not.toContain(quiet.id);
  });

  it('takes the longest-waiting calendar first and says when more are left', async () => {
    // One more than run side by side, so the last calendar taken is the one that waited least.
    const people = []; for (let i = 0; i < 7; i++) people.push(await person());
    const recent = people[2].calendars[0];
    await prisma.calendarConnection.update({ where: { id: recent }, data: { syncAttemptedAt: new Date(Date.now() - 1000) } });
    expect(await run(0)).toMatchObject({ results: [], remaining: true });
    const order: string[] = [];
    let release!: () => void;
    const six = new Promise<void>((resolve) => { release = resolve; });
    m.list.mockImplementation(async (id: string) => { order.push(id); if (order.length === 6) release(); await six; return { events: [], syncToken: 'token-1' }; });
    await run();
    expect(order).toHaveLength(7);
    expect(order[6]).toBe(recent);
  });

  it('shares calendars between two workers instead of syncing them twice', async () => {
    await Promise.all(Array.from({ length: 6 }, () => person()));
    const seen: string[] = [];
    m.list.mockImplementation(async (id: string) => { seen.push(id); return { events: [], syncToken: 'token-1' }; });
    const before = new Date();
    await Promise.all([run(10_000, before), run(10_000, before)]);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('reports one failing calendar without stopping the rest', async () => {
    const [bad, good] = [await person(), await person()];
    m.list.mockImplementation(async (id: string) => { if (id === bad.calendars[0]) throw new Error('timeout'); return { events: [], syncToken: 'token-1' }; });
    const { results, remaining } = await run();
    expect(own(results).find((row) => row.id === bad.calendars[0])).toMatchObject({ error: 'timeout' });
    expect(own(results).find((row) => row.id === good.calendars[0])).toMatchObject({ created: 0 });
    expect(remaining).toBe(false);
  });
});

describe('POST /api/calendar/sync', () => {
  const post = (init: RequestInit = {}) => POST(new Request('http://localhost/api/calendar/sync', { method: 'POST', ...init }));
  it('still syncs all of the signed-in person’s calendars, just now attempted or not, in the same shape', async () => {
    const me = await person(2); const other = await person();
    m.userId = me.id;
    await prisma.calendarConnection.updateMany({ where: { userId: me.id }, data: { syncAttemptedAt: new Date() } });
    const body = await (await post()).json();
    expect(body.results.map((row: { id: string }) => row.id).sort()).toEqual([...me.calendars].sort());
    expect(Object.keys(body.results[0]).sort()).toEqual(['created', 'deleted', 'id', 'lastSyncedAt', 'updated', 'userId']);
    expect(body.replans).toEqual([{ userId: me.id, changes: 0, risks: 0 }]);
    expect((await saved(other.calendars[0])).syncToken).toBe('token-0');
  });
});

describe('delta syncs', () => {
  it('reads no events or tasks when nothing changed', async () => {
    const p = await person();
    const events = prisma.calendarEvent.findMany; const tasks = prisma.task.findMany;
    const read = vi.fn(async () => []);
    prisma.calendarEvent.findMany = read as never; prisma.task.findMany = read as never;
    try { await expect(syncConnection(p.id, p.calendars[0])).resolves.toMatchObject({ created: 0, updated: 0, deleted: 0, changed: 0 }); }
    finally { prisma.calendarEvent.findMany = events; prisma.task.findMany = tasks; }
    expect(read).not.toHaveBeenCalled();
  });
  it('moves the linked task, and counts but does not rewrite an unchanged event', async () => {
    const p = await person(1, null);
    m.list.mockResolvedValueOnce({ events: [event('a'), event('b')], syncToken: 't1' });
    await syncConnection(p.id, p.calendars[0]);
    const row = await prisma.calendarEvent.findFirstOrThrow({ where: { userId: p.id, externalId: 'a' } });
    const task = await prisma.task.create({ data: { userId: p.id, title: 'a', status: 'PLANNED', startAt: row.startAt, durationMin: 30, externalEventId: 'a', calendarEventId: row.id } });
    const moved = { ...event('a'), startAt: new Date(+soon + 3_600_000), endAt: new Date(+soon + 5_400_000) };
    m.list.mockResolvedValueOnce({ events: [moved, event('b')], syncToken: 't2' });
    await expect(syncConnection(p.id, p.calendars[0])).resolves.toMatchObject({ updated: 2, changed: 1 });
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).startAt).toEqual(moved.startAt);
  });
  it('does not overwrite an event changed here while the provider was being listed', async () => {
    const p = await person(1, null);
    m.list.mockResolvedValueOnce({ events: [event('a')], syncToken: 't1' });
    await syncConnection(p.id, p.calendars[0]);
    m.list.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await prisma.calendarEvent.updateMany({ where: { userId: p.id }, data: { title: 'Newer here' } });
      return { events: [event('a', 'Older listing')], syncToken: 't2' };
    });
    await expect(syncConnection(p.id, p.calendars[0])).rejects.toThrow('CALENDAR_SYNC_STALE');
    expect((await prisma.calendarEvent.findFirstOrThrow({ where: { userId: p.id } })).title).toBe('Newer here');
    expect((await saved(p.calendars[0])).syncToken).toBe('t1');
  });
});
