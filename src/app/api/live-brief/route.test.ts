import { beforeAll, afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/server/db';
import { quotaDay } from '@/server/ai-quota';
import { liveFacts } from '@/server/live-brief';
const session = vi.hoisted(() => ({ id: '' }));
vi.mock('@/server/session', () => ({
  readSession: async () =>
    session.id ? { userId: session.id, sessionId: null, issuedAt: new Date() } : null,
}));
import { GET, POST } from './route';

const zone = 'America/Los_Angeles';
const time = new Date('2026-12-26T15:00:00Z');
const boundary = new Date('2026-12-27T07:30:00Z');
const remote = vi.fn();
let owner = '',
  other = '';
const post = (changes: Record<string, unknown> = {}) =>
  POST(
    new Request('https://nexdo.test/api/live-brief', {
      method: 'POST',
      body: JSON.stringify({ owner, timeZone: zone, consent: true, ...changes }),
    }),
  );
describe('live brief', () => {
  beforeAll(async () => {
    async function create(name: string) {
      return prisma.user.create({
        data: {
          name,
          email: name + Date.now() + '@test.invalid',
          emailVerifiedAt: new Date(),
          passwordHash: '',
          timeZone: zone,
          preference: { create: { workingDays: '0,1,2,3,4,5,6' } },
        },
      });
    }
    owner = (await create('Owner')).id;
    other = (await create('Other')).id;
    await prisma.task.create({
      data: {
        userId: owner,
        title: 'Date boundary check',
        notes: 'never share this',
        startAt: boundary,
        status: 'PLANNED',
      },
    });
    await prisma.task.create({
      data: { userId: other, title: 'another user', startAt: boundary, status: 'PLANNED' },
    });
    await prisma.calendarEvent.create({
      data: {
        userId: owner,
        title: 'Late meeting',
        notes: 'private notes',
        location: 'private address',
        startAt: boundary,
        endAt: new Date(+boundary + 15 * 60000),
      },
    });
  });
  beforeEach(() => {
    session.id = owner;
    vi.stubEnv('NUANCE_LIVE_ENABLED', 'true');
    vi.stubEnv('NUANCE_API_KEY', 'fake-key');
    vi.stubEnv('NUANCE_PERSONA_ID', '');
    remote.mockReset().mockImplementation(async () => Response.json({ token: 'single-use', warnings: [] }));
    vi.stubGlobal('fetch', remote);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [owner, other] } } });
  });
  it('requires authentication, consent and an unchanged account and zone', async () => {
    session.id = '';
    expect((await GET(new Request('https://nexdo.test/api/live-brief'))).status).toBe(401);
    expect((await post()).status).toBe(401);
    session.id = owner;
    expect((await post({ consent: false })).status).toBe(400);
    expect((await post({ owner: other })).status).toBe(409);
    expect((await post({ timeZone: 'UTC' })).status).toBe(409);
    expect(remote).not.toHaveBeenCalled();
  });
  it('requires explicit enablement and respects voice preferences', async () => {
    vi.stubEnv('NUANCE_LIVE_ENABLED', 'false');
    expect((await post()).status).toBe(503);
    vi.stubEnv('NUANCE_LIVE_ENABLED', 'true');
    await prisma.userPreference.update({ where: { userId: owner }, data: { voiceEnabled: false } });
    try {
      expect((await post()).status).toBe(503);
      expect(remote).not.toHaveBeenCalled();
    } finally {
      await prisma.userPreference.update({ where: { userId: owner }, data: { voiceEnabled: true } });
    }
  });
  it('stays hidden and never mints with no key', async () => {
    vi.stubEnv('NUANCE_API_KEY', '');
    expect(await (await GET(new Request('https://nexdo.test/api/live-brief'))).json()).toMatchObject({ enabled: false });
    expect((await post()).status).toBe(503);
    expect(remote).not.toHaveBeenCalled();
  });
  it('defaults to Mira, keeps the secret on the server and disables the camera', async () => {
    const response = await post();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    const result = await response.json();
    expect(result.token).toBe('single-use');
    expect(JSON.stringify(result)).not.toMatch(
      /fake-key|never share this|private address|private notes|another user/,
    );
    const [url, options] = remote.mock.calls[0];
    expect(url).toBe('https://api.nuancelabs.ai/session-tokens');
    expect(options.headers.Authorization).toBe('Bearer fake-key');
    const payload = JSON.parse(options.body);
    expect(payload.personality.persona_id).toBe('mira');
    expect(payload.personality.system_prompt).toContain('say the number once and stop');
    expect(payload.interface_setup.delegation.responses.instructions).toContain('without a recap');
    expect(payload.interface_setup.video.input.camera).toBe(false);
    expect(payload.interface_setup.delegation.responses.tools.map((t: { name: string }) => t.name)).toEqual([
      'read_schedule',
    ]);
    vi.stubEnv('NUANCE_PERSONA_ID', 'nora');
    await post();
    expect(JSON.parse(remote.mock.calls[1][1].body).personality.persona_id).toBe('nora');
  });
  it('refuses edits and invalid dates and keeps the schedule read-only', async () => {
    for (const tool of [
      { name: 'delete_task', arguments: {} },
      { name: 'read_schedule', arguments: { kind: 'schedule', date: '2026-02-31' } },
      { name: 'read_schedule', arguments: { kind: 'schedule', days: 90 } },
      { name: 'read_schedule', arguments: { kind: 'tasks', owner: other } },
    ])
      expect((await post({ tool })).status).toBe(400);
    const res = await post({
      tool: { name: 'read_schedule', arguments: { kind: 'schedule', date: '2026-12-26' } },
    });
    const text = JSON.stringify(await res.json());
    expect(text).toMatch(/11:30/);
    expect(text).toContain('Date boundary check');
    expect(text).not.toMatch(/another user|private notes|private address|never share this/);
    expect(remote).not.toHaveBeenCalled();
  });
  it('combines schedule and deadline by task identity, retaining namesakes and due-only tasks', async () => {
    const title = 'Shared title';
    const startAt = new Date('2026-12-28T07:00:00Z');
    const later = new Date('2026-12-28T07:45:00Z');
    const task = { userId: owner, title, status: 'PLANNED' };
    await prisma.task.createMany({
      data: [
        { ...task, startAt, dueAt: startAt },
        { ...task, startAt, dueAt: later },
        { ...task, startAt: boundary, dueAt: later },
        { ...task, dueAt: later },
      ],
    });
    try {
      for (const kind of ['schedule', 'search'] as const) {
        const facts = await liveFacts(owner, zone, { kind, date: '2026-12-27', days: 1, query: title }, time);
        expect(facts.total).toBe(4);
        expect(facts.cards).toHaveLength(4);
        expect(facts.cards.filter((c) => c.detail.startsWith('Due '))).toHaveLength(2);
        expect(facts.cards.some((c) => /11:00 PM.*Due .*11:00 PM/.test(c.detail))).toBe(true);
        expect(facts.cards.some((c) => /11:00 PM.*Due .*11:45 PM/.test(c.detail))).toBe(true);
      }
    } finally {
      await prisma.task.deleteMany({ where: { userId: owner, title } });
    }
  });
  it('switches from overlaps to overdue cards with the current total', async () => {
    const title = 'Past deadline';
    await prisma.task.create({ data: { userId: owner, title, status: 'PLANNED', dueAt: new Date(+time - 60000) } });
    try {
      const conflicts = await liveFacts(owner, zone, { kind: 'conflicts' }, time);
      expect(conflicts).toMatchObject({ heading: 'Overlaps', total: 1 });
      const overdue = await liveFacts(owner, zone, { kind: 'overdue' }, time);
      expect(overdue).toMatchObject({ heading: 'Overdue', total: 1, cards: [{ title }] });
      expect(overdue.cards[0].detail).toContain('Due ');
    } finally {
      await prisma.task.deleteMany({ where: { userId: owner, title } });
    }
  });
  it('places the UTC boundary in the correct day and detects conflicts', async () => {
    const facts = (kind: 'schedule' | 'conflicts' | 'free_time' | 'brief', date: string) =>
      liveFacts(owner, zone, { kind, date }, time);
    expect((await facts('schedule', '2026-12-27')).total).toBe(0);
    expect((await facts('conflicts', '2026-12-26')).total).toBe(1);
    expect((await facts('brief', '2026-12-26')).cards.some((c) => c.title === 'Late meeting')).toBe(true);
    expect((await facts('free_time', '2026-12-26')).total).toBeGreaterThan(0);
  });
  it('withholds free-time suggestions if a visible calendar is stale', async () => {
    const connection = await prisma.calendarConnection.create({
      data: {
        userId: owner,
        provider: 'google',
        calendarId: 'test',
        calendarName: 'Testing',
        accountEmail: 'calendar@test.invalid',
        visible: true,
        lastSyncedAt: null,
      },
    });
    try {
      const facts = await liveFacts(owner, zone, { kind: 'free_time' }, time);
      expect(facts.warnings.join(' ')).toContain('stale');
      expect(facts.cards).toHaveLength(0);
    } finally {
      await prisma.calendarConnection.delete({ where: { id: connection.id } });
    }
  });
  it('keeps personal data out of the reusable prompt and stays within the speech limit', async () => {
    const data = await (await post()).json();
    expect(data.opening.length).toBeLessThanOrEqual(2000);
    expect(data.opening).toContain('Owner');
    expect(data.opening).toContain(zone);
    expect(remote.mock.calls[0][1].body).not.toContain(zone);
    expect(remote.mock.calls[0][1].body).not.toContain('Date boundary check');
  });
  it('reports the account allowance and rejects excess starts before contacting Nuance', async () => {
    session.id = other;
    vi.stubEnv('NUANCE_LIVE_DAILY_LIMIT', '1');
    const { day, resetsAt } = quotaDay(zone);
    const request = new Request('https://nexdo.test/api/live-brief?allowance=1');
    const status = async () => (await (await GET(request)).json()).allowance;
    await prisma.aiDailyUsage.create({ data: { userId: other, day, feature: 'live_brief_bonus', count: 1 } });
    try {
      expect(await status()).toEqual({ remaining: 2, limit: 2, resetsAt: resetsAt.toISOString() });
      expect((await post({ owner: other })).status).toBe(200);
      expect(await status()).toMatchObject({ remaining: 1 });
      expect((await post({ owner: other })).status).toBe(200);
      const refused = await post({ owner: other });
      expect(refused.status).toBe(429);
      expect(await refused.json()).toMatchObject({ code: 'AI_DAILY_LIMIT_REACHED', feature: 'live_brief', limit: 2 });
      expect(await status()).toMatchObject({ remaining: 0 });
      expect(remote).toHaveBeenCalledTimes(2);
    } finally {
      await prisma.aiDailyUsage.deleteMany({ where: { userId: other, day } });
    }
  });
  it('refunds quota on provider failures without leaking details', async () => {
    const count = async () =>
      (await prisma.aiDailyUsage.findFirst({ where: { userId: owner, feature: 'live_brief' } }))?.count ?? 0;
    const before = await count();
    remote.mockResolvedValueOnce(new Response('sensitive vendor error', { status: 401 }));
    const response = await post();
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('sensitive');
    expect(await count()).toBe(before);
  });

  const propose = (args: Record<string, unknown>) =>
    post({ supportsChanges: true, tool: { name: 'propose_change', arguments: args } }).then((r) => r.json());
  const decide = (id: string, confirm = true) =>
    post({ supportsChanges: true, decision: { id, confirm } }).then((r) => r.json());
  const create = { kind: 'task', action: 'create', title: 'Review budget' };
  it('offers only proposal and read tools on iPhone, never a confirmation tool', async () => {
    await post({ supportsChanges: true });
    const { tools, instructions } = JSON.parse(remote.mock.calls[0][1].body).interface_setup.delegation.responses;
    expect(instructions).toContain('read_schedule kind overdue');
    expect(tools.map((t: { name: string }) => t.name)).toEqual(['read_schedule', 'propose_change']);
    const tool = { name: 'propose_change', arguments: create };
    expect((await post({ tool })).status).toBe(400);
    expect(
      (await post({ supportsChanges: true, tool: { ...tool, arguments: { ...create, confirm: true } } }))
        .status,
    ).toBe(400);
    expect(
      (await post({ supportsChanges: true, tool, decision: { id: crypto.randomUUID(), confirm: true } }))
        .status,
    ).toBe(400);
    const browser = new Request('https://nexdo.test/api/live-brief', {
      method: 'POST',
      headers: { origin: 'https://nexdo.test' },
      body: JSON.stringify({ owner, timeZone: zone, consent: true, supportsChanges: true, tool }),
    });
    expect((await POST(browser)).status).toBe(400);
  });
  it('requires the correct account and an unexpired, unused review', async () => {
    const { proposal } = await propose(create);
    const id = proposal.id;
    expect((await post({ decision: { id, confirm: true } })).status).toBe(400);
    session.id = other;
    const wrong = await post({ owner: other, supportsChanges: true, decision: { id, confirm: true } });
    expect((await wrong.json()).saved).toBe(false);
    session.id = owner;
    expect((await decide(id, false)).saved).toBe(false);
    expect((await decide(id)).saved).toBe(false);
    const expired = (await propose(create)).proposal.id;
    await prisma.assistantAction.update({ where: { id: expired }, data: { createdAt: new Date(0) } });
    expect((await decide(expired)).saved).toBe(false);
    expect(await prisma.task.count({ where: { userId: owner, title: create.title } })).toBe(0);
  });
  it('confirms task create, edit, reschedule and completion once in local time', async () => {
    const { proposal } = await propose({ ...create, start: '2034-06-12T15:00', durationMin: 45 });
    expect(proposal.summary).toContain(zone);
    const results = await Promise.all([decide(proposal.id), decide(proposal.id)]);
    expect(results.filter((r) => r.saved)).toHaveLength(1);
    const task = await prisma.task.findFirstOrThrow({ where: { userId: owner, title: create.title } });
    expect(task.startAt?.toISOString()).toBe('2034-06-12T22:00:00.000Z');
    const title = 'Review Q3 budget';
    for (const args of [
      { ...create, action: 'edit', newTitle: title, priority: 'HIGH' },
      { ...create, title, action: 'reschedule', start: '2034-06-13T23:30' },
      { ...create, title, action: 'complete' },
    ]) {
      const review = await propose(args);
      expect(review.proposal, review.message).toBeDefined();
      expect((await decide(review.proposal.id)).saved).toBe(true);
    }
    expect(await prisma.task.findUnique({ where: { id: task.id } })).toMatchObject({
      title,
      priority: 'HIGH',
      status: 'COMPLETED',
      durationMin: 45,
      startAt: new Date('2034-06-14T06:30:00Z'),
    });
  });
  it('rejects ambiguous and stale targets, and deletes only the confirmed task', async () => {
    const title = 'Select original';
    const a = await prisma.task.create({
      data: { userId: owner, title, startAt: new Date('2034-01-07T18:00:00Z') },
    });
    const b = await prisma.task.create({ data: { userId: owner, title } });
    const args = { kind: 'task', action: 'delete', title };
    expect((await propose(args)).proposal).toBeUndefined();
    const exact = { ...args, existingStart: '2034-01-07T10:00' };
    const first = await propose(exact);
    expect(first.proposal.destructive).toBe(true);
    await prisma.task.update({ where: { id: a.id }, data: { notes: 'changed', updatedAt: new Date(1) } });
    expect((await decide(first.proposal.id)).saved).toBe(false);
    expect((await decide((await propose(exact)).proposal.id)).saved).toBe(true);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: a.id } })).deletedAt).toBeTruthy();
    expect((await prisma.task.findUniqueOrThrow({ where: { id: b.id } })).deletedAt).toBeNull();
  });
  it('checks appointment creation, editing, moving and cancellation before deletion', async () => {
    const kind = 'appointment',
      title = 'Studio meeting';
    const request = { kind, title, action: 'create', start: '2034-06-14T13:00', durationMin: 50 };
    const review = await propose(request);
    expect(await prisma.calendarEvent.count({ where: { userId: owner, title } })).toBe(0);
    expect((await decide(review.proposal.id)).saved).toBe(true);
    const event = await prisma.calendarEvent.findFirstOrThrow({ where: { userId: owner, title } });
    for (const args of [
      { action: 'edit', location: 'Studio A' },
      { action: 'reschedule', start: '2034-06-14T13:20' },
    ]) {
      const change = await propose({ kind, title, ...args });
      expect((await decide(change.proposal.id)).saved).toBe(true);
    }
    const remove = { kind, title, action: 'delete' };
    await decide((await propose(remove)).proposal.id, false);
    const where = { id: event.id };
    expect(await prisma.calendarEvent.findUnique({ where })).toMatchObject({
      deletedAt: null,
      location: 'Studio A',
      startAt: new Date('2034-06-14T20:20Z'),
      endAt: new Date('2034-06-14T21:10Z'),
    });
    expect((await decide((await propose(remove)).proposal.id)).saved).toBe(true);
    expect((await prisma.calendarEvent.findUniqueOrThrow({ where })).deletedAt).toBeTruthy();
  });
  it('rejects nonexistent or ambiguous times, read-only calendars and incomplete appointments', async () => {
    for (const start of ['2034-03-12T02:30', '2034-11-05T01:30'])
      expect((await propose({ ...create, start })).proposal).toBeUndefined();
    const kind = 'appointment',
      title = 'Private import';
    await prisma.calendarEvent.create({
      data: {
        userId: owner,
        title,
        source: 'google',
        startAt: new Date('2034-01-07T19:00Z'),
        endAt: new Date('2034-01-07T20:00Z'),
      },
    });
    expect((await propose({ kind, title, action: 'delete' })).proposal).toBeUndefined();
    expect((await propose({ kind, title, action: 'create' })).proposal).toBeUndefined();
    expect((await propose({ ...create, start: '2034-01-07T11:15' })).proposal).toBeUndefined();
  });

  it('rechecks conflicts after review and keeps task alerts aligned with an explicit deadline', async () => {
    const title = 'Budget for May';
    const request = { ...create, title, start: '2034-05-01T09:30' };
    const review = await propose(request);
    await prisma.calendarEvent.create({
      data: {
        userId: owner,
        title: 'Late arrival',
        startAt: new Date('2034-05-01T16:15Z'),
        endAt: new Date('2034-05-01T16:45Z'),
      },
    });
    expect((await decide(review.proposal.id)).saved).toBe(false);
    expect(await prisma.task.count({ where: { userId: owner, title } })).toBe(0);
    const fresh = await propose({ ...request, start: '2034-05-01T11:00' });
    expect((await decide(fresh.proposal.id)).saved).toBe(true);
    const edit = await propose({
      kind: 'task',
      title: title.toLowerCase(),
      action: 'reschedule',
      start: '2034-05-01T12:00',
      due: '2034-05-01T13:30',
    });
    expect(edit.proposal.summary).toContain(title);
    expect((await decide(edit.proposal.id)).saved).toBe(true);
    const task = await prisma.task.findFirstOrThrow({
      where: { userId: owner, title },
      include: { reminders: true },
    });
    expect(task.dueAt).toEqual(new Date('2034-05-01T20:30Z'));
    expect(task.reminders.some((r) => +r.fireAt === +task.dueAt!)).toBe(true);
  });

  it('personalizes only opt-in native sessions and keeps private facts outside the reusable prompt', async () => {
    const personal = { mode: 'weekly', style: 'coach', learnHours: false };
    expect((await post({ personal })).status).toBe(400);
    expect(
      (await post({ supportsChanges: true, personal: { ...personal, style: 'custom text' } })).status,
    ).toBe(400);
    const result = await (await post({ supportsChanges: true, personal, length: 'quick' })).json();
    expect(result.opening).toContain('25 seconds');
    expect(result.opening).toContain('next seven days');
    expect(result.opening.length).toBeLessThanOrEqual(2000);
    expect(result.facts.heading).toBe('Weekly planning');
    expect(Date.parse(result.asOf)).toBeGreaterThan(0);
    const payload = JSON.parse(remote.mock.calls[0][1].body);
    expect(payload.personality.system_prompt).toContain('encouraging coach');
    expect(JSON.stringify(payload)).not.toMatch(
      /private address|Late meeting|private notes|Date boundary check/,
    );
  });
});
