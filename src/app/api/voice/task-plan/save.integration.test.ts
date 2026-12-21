import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { prisma } from '@/server/db';
import { POST as save } from '@/app/api/realtime/tool/route';
import { POST as plan } from './route';

const auth = vi.hoisted(() => ({ requireUser: vi.fn() }));
vi.mock('@/server/auth', () => auth);
vi.mock('@/server/calendar-sync', () => ({ pushTaskToExternal: vi.fn() }));
vi.mock('@/server/replanner', () => ({ generateReplanProposal: vi.fn() }));
vi.mock('@/server/voice/task-realtime', () => ({ realtimeDraft: vi.fn(() => { throw Error('Unexpected provider request'); }) }));

it('plans and saves the iPhone transcript once in Pacific time, even on replay', async () => {
  const user = await prisma.user.create({ data: { name: 'Voice QA', email: randomUUID() + '@example.test',
    passwordHash: 'unused', timeZone: 'America/Los_Angeles' } });
  auth.requireUser.mockResolvedValue(user);
  vi.stubEnv('OPENAI_API_KEY', 'fixture');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-21T05:24:00Z'));
  try {
    const request = (path: string, body: object) => new Request('https://example.test/api/' + path, {
      method: 'POST', body: JSON.stringify({ consent: true, ...body }),
    });
    const res = await plan(request('voice/task-plan', { realtime: true, transcript: 'Buy milk tomorrow at 11 AM' }));
    expect(res.status).toBe(200);
    const { title, durationMin, scheduledAt } = await res.json();
    expect(await prisma.task.count({ where: { userId: user.id } })).toBe(0);
    const payload = { name: 'create_task', sessionId: randomUUID(), callId: randomUUID(),
      arguments: { title, durationMin, scheduledAt } };
    const created = await save(request('realtime/tool', payload));
    expect(created.status).toBe(200);
    expect(await created.json()).toMatchObject({ success: true, task: {
      title: 'Buy milk', durationMin: 30, startAt: '2026-12-21T19:00:00.000Z', dueAt: '2026-12-21T19:00:00.000Z',
    } });
    const replay = await save(request('realtime/tool', payload));
    expect(replay.status).toBe(200);
    expect(await prisma.task.count({ where: { userId: user.id } })).toBe(1);
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await prisma.user.delete({ where: { id: user.id } });
  }
});
