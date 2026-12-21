import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { prisma } from '@/server/db';
import { POST as save } from '@/app/api/realtime/tool/route';
import { recordVoiceUsage } from '@/server/voice/usage';
import { aiQuotaStatus, quotaDay } from '@/server/ai-quota';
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

it('saves groceries beyond ten requests, stops at 100 minutes and resets next month', async () => {
  const user = await prisma.user.create({ data: { name: 'Voice QA', email: randomUUID() + '@example.test',
    passwordHash: 'unused', timeZone: 'America/Los_Angeles' } });
  auth.requireUser.mockResolvedValue(user);
  vi.stubEnv('OPENAI_API_KEY', 'fixture');
  vi.stubEnv('AI_DAILY_LIMIT', '10');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-21T07:29:00Z'));
  const sessionId = randomUUID();
  const speak = () => plan(new Request('https://example.test/api/voice/task-plan', {
    method: 'POST', body: JSON.stringify({ consent: true, realtime: true, transcript: 'Buy groceries tomorrow at 5 PM' }),
  }));
  try {
    await prisma.aiDailyUsage.create({ data: { userId: user.id, feature: 'voice_tasks',
      day: quotaDay(user.timeZone).day, count: 10 } });
    await recordVoiceUsage(user.id, user.timeZone, sessionId, 5999);
    const response = await speak();
    expect(response.status).toBe(200);
    const { title, durationMin, scheduledAt } = await response.json();
    expect(title).toBe('Buy groceries');
    expect(scheduledAt).toBe('2026-12-22T01:00:00.000Z');
    const result = await save(new Request('https://example.test/api/realtime/tool', {
      method: 'POST', body: JSON.stringify({ consent: true, name: 'create_task', sessionId, callId: randomUUID(),
        arguments: { title, durationMin, scheduledAt } }),
    }));
    expect(await result.json()).toMatchObject({ success: true, task: { title, dueAt: scheduledAt } });
    expect((await aiQuotaStatus(user)).features.map(f => f.feature)).not.toContain('voice_tasks');
    await recordVoiceUsage(user.id, user.timeZone, sessionId, 6000);
    const limit = await speak();
    expect(limit.status).toBe(429);
    expect(await limit.json()).toMatchObject({ code: 'VOICE_MONTHLY_LIMIT_REACHED', limitMinutes: 100,
      error: expect.stringContaining('100 voice minutes this month') });
    vi.setSystemTime(new Date('2027-01-01T08:00:00Z'));
    expect((await speak()).status).toBe(200);
    expect(await prisma.task.count({ where: { userId: user.id } })).toBe(1);
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await prisma.user.delete({ where: { id: user.id } });
  }
});
