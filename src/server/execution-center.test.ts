import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { prisma } from '@/server/db';
import { executionPage, pageQuery } from './execution-center';

const now = new Date('2026-12-14T20:00:00.000Z');
const owner = async () =>
  (
    await prisma.user.create({
      data: {
        name: 'Test',
        email: randomUUID() + '@example.test',
        passwordHash: 'fixture',
      },
    })
  ).id;
async function email(userId: string, status: string, taskStatus = 'PLANNED') {
  const task = await prisma.task.create({
    data: { userId, title: 'Email task', status: taskStatus },
  });
  return prisma.executeEmailDraft.create({
    data: {
      taskId: task.id,
      taskVersion: task.updatedAt.toISOString(),
      recipient: 'private@example.test',
      recipientName: 'Private',
      subject: 'Private subject',
      body: 'Private body',
      status,
      createdAt: now,
      updatedAt: now,
    },
  });
}
async function trip(userId: string, response: string, eventOwner = userId) {
  const listId = randomUUID().replaceAll('-', '').repeat(2);
  const task = await prisma.task.create({
    data: { userId, title: 'Shopping task', createdAt: now },
  });
  const event = await prisma.calendarEvent.create({
    data: { userId: eventOwner, title: 'Shopping', startAt: now, endAt: now },
  });
  await prisma.shoppingList.create({
    data: {
      id: listId,
      userId,
      title: 'List',
      date: '2026-12-14',
      timeZone: 'UTC',
    },
  });
  return prisma.shoppingTrip.create({
    data: {
      listId,
      taskId: task.id,
      eventId: event.id,
      scheduleHash: 'fixture',
      response,
      submission: 'ACCEPTED',
      submittedAt: now,
    },
  });
}
describe('owner execution history', () => {
  it('isolates related owners, returns global counts and stable keyset pages at tied timestamps', async () => {
    const a = await owner(),
      b = await owner();
    const draft = await email(a, 'READY');
    await email(a, 'ACCEPTED', 'COMPLETED');
    const removed = await email(a, 'READY', 'CANCELLED');
    await prisma.task.update({
      where: { id: removed.taskId },
      data: { deletedAt: now },
    });
    await email(a, 'UNCERTAIN');
    await email(b, 'READY');
    await trip(a, 'READY');
    await trip(a, 'CONFIRMED');
    await trip(a, 'READY', b);
    const own = await executionPage(a, { limit: 50 }, now);
    expect(own.counts).toEqual({
      approval: 1,
      waiting: 2,
      cancelled: 1,
      attention: 1,
      completed: 1,
    });
    expect(own.items.map((x) => x.detail)).toContain(
      'Provider accepted · delivery unconfirmed',
    );
    expect(JSON.stringify(own)).not.toMatch(
      /private@example|Private body|Private subject|fixture/,
    );
    expect(own.items.find((i) => i.taskId === removed.taskId)).toMatchObject({
      category: 'cancelled',
      title: 'Removed task',
      reviewUrl: null,
      taskAvailable: false,
    });
    const first = await executionPage(a, { limit: 3 }, now);
    const second = await executionPage(
      a,
      pageQuery.parse({ limit: 3, cursor: first.nextCursor }),
      now,
    );
    expect(second.nextCursor).toBeNull();
    expect([...first.items, ...second.items]).toEqual(own.items);
    const filtered = await executionPage(
      a,
      { limit: 2, category: 'approval' },
      now,
    );
    expect(filtered.counts).toEqual(own.counts);
    expect(filtered.items.map((x) => x.taskId)).toEqual([draft.taskId]);
    expect((await executionPage(b, { limit: 25 }, now)).items).toHaveLength(1);
  });
  it('limits email review links to fresh approvals and definite failures, and handles stale claims without writing', async () => {
    const a = await owner();
    vi.stubEnv('NEXDO_EXECUTE_EMAIL_ENABLED', 'true');
    try {
      for (const status of [
        'READY',
        'FAILED',
        'SENDING',
        'UNCERTAIN',
        'ACCEPTED',
        'UNRECOGNIZED',
      ])
        await email(a, status);
      const result = await executionPage(
        a,
        { limit: 25 },
        new Date(+now + 600001),
      );
      expect(result.items.filter((x) => x.reviewUrl)).toHaveLength(2);
      expect(
        result.items
          .filter((x) => x.reviewUrl)
          .every(
            (x) => x.reviewUrl === '/execution-center/email?task=' + x.taskId,
          ),
      ).toBe(true);
      expect(result.counts).toEqual({
        approval: 1,
        attention: 4,
        waiting: 1,
        completed: 0,
        cancelled: 0,
      });
      expect(
        await prisma.executeEmailDraft.count({
          where: { task: { userId: a }, status: 'SENDING' },
        }),
      ).toBe(1);
      vi.stubEnv('NEXDO_EXECUTE_EMAIL_ENABLED', 'false');
      expect(
        (await executionPage(a, { limit: 25 }, now)).items.every(
          (x) => x.reviewUrl === null,
        ),
      ).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('aggregates owner-only current outcomes in a rolling period independent of pagination and filters', async () => {
    const a = await owner(), b = await owner();
    const older = await email(a, 'ACCEPTED');
    await prisma.executeEmailDraft.update({where: {id: older.id}, data: {createdAt: new Date(+now - 8 * 86400000)}});
    await email(a, 'ACCEPTED');
    await email(a, 'FAILED');
    await email(a, 'UNCERTAIN');
    await email(a, 'READY');
    await email(b, 'ACCEPTED');
    await trip(a, 'READY');
    await trip(a, 'CONFIRMED');
    await trip(a, 'READY', b);
    const result = await executionPage(a, pageQuery.parse({ limit: 1, view: 'activity', agent: 'email', category: 'approval', analyticsDays: '7' }), now);
    expect(result.items).toHaveLength(1);
    expect(result.analytics?.totals).toMatchObject({total:6, providerAccepted:3, storeConfirmed:2, storeReady:1, rejected:1, uncertain:1,
      counts:{approval:1,waiting:2,completed:1,attention:2,cancelled:0}});
    expect(result.analytics?.agents.email).toMatchObject({total:4, providerAccepted:1, storeReady:0});
    expect(result.analytics?.agents.shopping).toMatchObject({total:2, providerAccepted:2, storeReady:1});
    expect(result.analytics?.from).toBe(new Date(+now - 7 * 86400000).toISOString());
    expect((await executionPage(a, pageQuery.parse({analyticsDays:'30'}), now)).analytics?.totals.total).toBe(7);
    expect((await executionPage(b, pageQuery.parse({analyticsDays:'7'}), now)).analytics?.totals.total).toBe(1);
    expect((await executionPage(await owner(), pageQuery.parse({analyticsDays:'7'}), now)).analytics?.totals.total).toBe(0);
  });
  it('returns owner-only AI usage independent of history pagination and only when requested', async () => {
    const a = await owner(), b = await owner();
    await prisma.aiApiReceipt.createMany({data:[
      {userId:a,createdAt:now,feature:'Email Execute',operation:'General AI',model:'test',status:200,costUsd:0.002,inputTokens:10},
      {userId:b,createdAt:now,feature:'Email Execute',operation:'General AI',model:'test',status:200,costUsd:99},
    ]});
    const result = await executionPage(a,pageQuery.parse({limit:1,category:'approval',analyticsDays:'7'}),now);
    expect(result.aiUsage?.totals).toMatchObject({requests:1,pricedRequests:1,estimatedCostUsd:0.002,inputTokens:10});
    expect((await executionPage(a,{limit:1},now)).aiUsage).toBeUndefined();
    expect(JSON.stringify(result.aiUsage)).not.toContain(a);
  });
  it('rejects invalid filters, limits and cursors', () => {
    for (const input of [
      { limit: 0 },
      { limit: 101 },
      { category: 'phone' },
      { cursor: 'bad' },
      { analyticsDays: 15 },
    ])
      expect(pageQuery.safeParse(input).success).toBe(false);
  });
});

it('retains redacted submission history when the linked calendar event is removed', async () => {
  const userId = await owner();
  const entry = await trip(userId, 'WAITING');
  await prisma.calendarEvent.update({ where: { id: entry.eventId }, data: { deletedAt: now } });
  vi.stubEnv('NEXDO_SHOPPING_AGENT_ENABLED', 'true');
  try {
    const result = await executionPage(userId, { limit: 25 }, now);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ submission: 'ACCEPTED', title: 'Removed task', taskAvailable: false, reviewUrl: null });
  } finally { vi.unstubAllEnvs(); }
});
