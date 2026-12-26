import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from './db';
import { personalFacts } from './personal-brief';

const zone = 'America/Los_Angeles';
const now = new Date('2032-07-05T14:00:00Z');
const options = { mode: 'morning', style: 'direct', learnHours: false } as const;
let owner = '',
  other = '',
  taskId = '';
const at = (value: string) => new Date('2032-07-' + value + ':00Z');

describe('iPhone personal briefing', () => {
  beforeAll(async () => {
    async function account(name: string) {
      return (
        await prisma.user.create({
          data: {
            name,
            email: name + Date.now() + '@test.invalid',
            passwordHash: '',
            timeZone: zone,
            preference: { create: { workingDays: '0,1,2,3,4,5,6', workStart: '08:00', workEnd: '18:00' } },
          },
        })
      ).id;
    }
    owner = await account('brief-owner');
    other = await account('brief-other');
    const task = await prisma.task.create({
      data: {
        userId: owner,
        title: 'Prepare budget',
        priority: 'HIGH',
        notes: 'never reveal',
        createdAt: at('01T13:00'),
        updatedAt: at('05T13:15'),
        dueAt: at('05T22:00'),
        durationMin: 30,
      },
    });
    taskId = task.id;
    await prisma.task.createMany({
      data: [
        {
          userId: other,
          title: 'Foreign activity',
          priority: 'HIGH',
          createdAt: at('05T13:10'),
          updatedAt: at('05T13:20'),
        },
        {
          userId: owner,
          title: 'Completed late yesterday',
          status: 'COMPLETED',
          completedAt: at('05T06:59'),
        },
        { userId: owner, title: 'Completed today', status: 'COMPLETED', completedAt: at('05T07:01') },
        { userId: owner, title: 'Last day of plan', dueAt: at('12T06:59') },
        { userId: owner, title: 'Outside plan', dueAt: at('12T07:00') },
      ],
    });
    await prisma.calendarEvent.createMany({
      data: [
        {
          userId: owner,
          title: 'Tomorrow meeting',
          startAt: at('06T16:00'),
          endAt: at('06T17:00'),
          location: 'private address',
        },
        { userId: owner, title: 'Tomorrow follow-up', startAt: at('06T18:00'), endAt: at('06T19:00') },
        {
          userId: owner,
          title: 'New call',
          createdAt: at('05T13:25'),
          updatedAt: at('05T13:25'),
          startAt: at('05T19:00'),
          endAt: at('05T20:00'),
        },
      ],
    });
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [owner, other] } } });
  });
  it('reads focus sessions only with explicit permission, and requires multiple days', async () => {
    const readSessions = prisma.taskWorkSession.findMany;
    const spy = vi.spyOn(prisma.taskWorkSession, 'findMany').mockImplementation(readSessions);
    try {
      const initial = await personalFacts(owner, zone, options, now);
      expect(spy).not.toHaveBeenCalled();
      expect(initial.cards.at(-1)?.detail).toContain('8:00 AM');
      const learn = { ...options, learnHours: true };
      const session = (d: string) => ({
        taskId,
        userId: owner,
        startedAt: at(d + 'T17:10'),
        endedAt: at(d + 'T17:40'),
        durationMin: 30,
      });
      await prisma.taskWorkSession.createMany({ data: [session('01'), session('01'), session('02')] });
      expect(JSON.stringify(await personalFacts(owner, zone, learn, now))).toContain('Learning focus hours');
      await prisma.taskWorkSession.create({ data: session('03') });
      const result = await personalFacts(owner, zone, learn, now);
      expect(result.cards.at(-1)?.title).toContain('usual focus hour');
      expect(result.cards.at(-1)?.detail).toContain('10:00 AM');
      expect(JSON.stringify(result)).not.toContain(taskId);
      spy.mockClear();
      expect((await personalFacts(owner, zone, options, now)).cards).toEqual(initial.cards);
      expect(spy).not.toHaveBeenCalled();
      const prefs = await prisma.userPreference.findUniqueOrThrow({ where: { userId: owner } });
      expect([prefs.workStart, prefs.workEnd, prefs.personalizationEnabled]).toEqual([
        '08:00',
        '18:00',
        false,
      ]);
    } finally {
      spy.mockRestore();
    }
  });
  it('reports only relevant changes after the last brief, with no cross-account or private content', async () => {
    const result = await personalFacts(owner, zone, { ...options, since: at('05T13:00').toISOString() }, now);
    const recent = result.cards.filter((card) => card.title.startsWith('Since last brief'));
    expect(recent).toHaveLength(2);
    expect(recent[0].title).toContain('Updated');
    expect(recent[0].detail).toContain('Prepare budget');
    expect(recent[1].title).toContain('Added');
    expect(recent[1].detail).toContain('New call');
    expect(result.cards.filter((c) => (c.title + c.detail).includes('New call'))).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain(taskId);
    expect(JSON.stringify(result)).not.toMatch(/never reveal|Foreign activity|private address/);
    const next = await personalFacts(
      owner,
      zone,
      { ...options, since: now.toISOString() },
      new Date(+now + 1000),
    );
    expect(JSON.stringify(next)).not.toContain('Since last brief');
  });
  it('separates the evening recap from tomorrow using the local calendar', async () => {
    const result = await personalFacts(owner, zone, { ...options, mode: 'evening' }, at('06T02:00'));
    expect(result.heading).toBe('Evening brief');
    expect(result.cards[0].detail).toContain('1 completed');
    expect(
      result.cards.some((card) => card.title.includes('Tomorrow meeting') && card.detail.includes('9:00 AM')),
    ).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private address');
  });
  it('plans exactly seven local days and points to the busiest day', async () => {
    const result = await personalFacts(owner, zone, { ...options, mode: 'weekly' }, now);
    expect(result.heading).toBe('Weekly planning');
    expect(result.cards.find((c) => c.title === 'Busiest day')?.detail).toContain('2032-07-06');
    expect(JSON.stringify(result)).toContain('Last day of plan');
    expect(JSON.stringify(result)).not.toContain('Outside plan');
  });
});
