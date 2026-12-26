import { beforeAll, afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/server/db';
import { liveFacts } from '@/server/live-brief';
const session = vi.hoisted(() => ({ id: '' }));
vi.mock('@/server/session', () => ({
  readSession: async () => (session.id ? { userId: session.id, sessionId: null, issuedAt: new Date() } : null),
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
    expect((await GET()).status).toBe(401);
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
    expect(await (await GET()).json()).toMatchObject({ enabled: false });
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
});
