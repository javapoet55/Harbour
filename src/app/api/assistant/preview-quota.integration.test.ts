import { createHash, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { requireUser } from '@/server/auth';
import { prisma } from '@/server/db';
import { aiQuotaStatus, refundAiQuota, takeAiQuota } from '@/server/ai-quota';
import { POST } from './route';

// Use the actual assistant, guardrails, quota transaction and isolated test database.
vi.mock('@/server/auth', () => ({ requireUser: vi.fn() }));
const account = () => prisma.user.create({
  data: { email: randomUUID() + '@preview.test', emailVerifiedAt: new Date(), name: 'QA',
    passwordHash: 'unused', timeZone: 'America/Los_Angeles', preference: { create: { workingDays: '1,2,3,4,5' } } },
  include: { preference: true },
});
let user: Awaited<ReturnType<typeof account>>;
const ask = (transcript = 'How many tasks do I have today?') => POST(new Request('https://app-dev.nexdoapp.com/api/assistant', {
  method: 'POST', headers: { 'x-fast-preview': 'true', 'x-nexdo-build': '118' }, body: JSON.stringify({ transcript }),
}));
const status = async () => (await aiQuotaStatus(user)).features.find(f => f.feature === 'assistant');

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-28T18:00:00Z'));
  vi.stubEnv('OPENAI_API_KEY', '');
  user = await account();
  vi.mocked(requireUser).mockResolvedValue(user);
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID', '87ef667d-83c1-4e44-b999-da36996d4cfd');
  vi.stubEnv('APP_URL', 'https://app-dev.nexdoapp.com');
  vi.stubEnv('NEXDO_PREVIEW_ASSISTANT_ACCOUNT_SHA256', createHash('sha256').update(user.id).digest('hex'));
  vi.stubEnv('NEXDO_PREVIEW_ASSISTANT_UNTIL', '2026-12-30T00:00:00Z');
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await prisma.user.delete({ where: { id: user.id } });
});

it('counts 30 questions and both Focus Next prompts without blocking a verified preview tester', async () => {
  await prisma.task.create({ data: { userId: user.id, title: 'Review notes', durationMin: 15, status: 'PLANNED' } });
  for (let i = 0; i < 30; i++) expect((await ask()).status).toBe(200);
  for (const prompt of ['What should I do next?', 'I have 30 minutes free. What should I do?']) {
    const response = await ask(prompt);
    expect(response.status).toBe(200);
    expect((await response.json()).executive.nextAction.bestAction.title).toBe('Review notes');
  }
  expect(await status()).toMatchObject({ unlimited: true, used: 32, remaining: null, limit: null });
  await refundAiQuota(user, 'assistant');
  expect(await status()).toMatchObject({ used: 31 });
  vi.stubEnv('AI_DAILY_LIMIT', '1');
  await takeAiQuota(user, 'dictation');
  await expect(takeAiQuota(user, 'dictation')).rejects.toThrow('AI_DAILY_LIMIT_REACHED');
  vi.setSystemTime(new Date('2026-12-28T18:01:00Z'));
  vi.stubEnv('NEXDO_PREVIEW_ASSISTANT_UNTIL', new Date().toISOString());
  expect((await ask()).status).toBe(429);
});

it('still checks the session, owner, and content policy before granting access', async () => {
  vi.mocked(requireUser).mockRejectedValueOnce(new Error('UNAUTHENTICATED'));
  expect((await ask()).status).toBe(401);
  const mismatch = await POST(new Request('https://app-dev.nexdoapp.com/api/assistant', {
    method: 'POST', headers: { 'x-nexdo-owner': 'different-owner' },
    body: JSON.stringify({ transcript: 'What should I do next?' }),
  }));
  expect(mismatch.status).toBe(409);
  const blocked = await ask('Why is the sky blue?');
  expect((await blocked.json()).spoken).toMatch(/Ask me about your tasks|I can’t help with that request/i);
  expect(await status()).toMatchObject({ used: 0 });
});

it.each([
  ['RAILWAY_ENVIRONMENT_ID', 'ae671585-c210-4f49-b8f8-9047e9f38182'],
  ['RAILWAY_ENVIRONMENT_ID', ''],
  ['APP_URL', 'https://app.nexdoapp.com'],
  ['NEXDO_PREVIEW_ASSISTANT_ACCOUNT_SHA256', createHash('sha256').update('other').digest('hex')],
  ['NEXDO_PREVIEW_ASSISTANT_ACCOUNT_SHA256', ''],
  ['NEXDO_PREVIEW_ASSISTANT_UNTIL', 'invalid'],
])('enforces 25 despite client flags with %s=%s and resets at local midnight', async (key, value) => {
  vi.stubEnv(key, value);
  for (let i = 0; i < 25; i++) await takeAiQuota(user, 'assistant');
  vi.setSystemTime(new Date('2026-12-29T07:59:59Z'));
  expect(await status()).toMatchObject({ limit: 25, remaining: 0, used: 25 });
  const response = await ask('What should I do next?');
  expect(response.status).toBe(429);
  expect(await response.json()).toMatchObject({ code: 'AI_DAILY_LIMIT_REACHED', limit: 25 });
  vi.setSystemTime(new Date('2026-12-29T08:00:00Z'));
  expect((await ask()).status).toBe(200);
  expect(await status()).toMatchObject({ limit: 25, used: 1 });
});
