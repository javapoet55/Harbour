import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { prisma } from '@/server/db';
import { aiDailyLimit, quotaDay } from '@/server/ai-quota';
import { recordVoiceUsage } from '@/server/voice/usage';
import { POST } from './route';

const stub = vi.hoisted(() => ({
  owner: vi.fn(),
  audio: vi.fn(async (_session: unknown, transcript: string) => ({ audio: new Uint8Array([1, 2, 3]), transcript })),
}));
vi.mock('@/server/auth', () => ({ requireUser: stub.owner }));
vi.mock('@/server/voice/task-realtime', () => ({ realtimeReply: stub.audio }));

it('serves greetings after daily speech exhaustion but rejects cached audio at 100 minutes', async () => {
  const user = await prisma.user.create({ data: {
    name: 'John Smith', timeZone: 'America/Los_Angeles',
    email: `voice-greeting-${randomUUID()}@example.test`, passwordHash: 'test',
  } });
  const speak = () => POST(new Request('https://example.test/api/voice/task-reply', {
    method: 'POST', body: JSON.stringify({
      consent: true, text: 'Hi John! What task can I create for you? Please include the due date and time.',
    }),
  }));
  try {
    stub.owner.mockResolvedValue(user);
    vi.stubEnv('OPENAI_API_KEY', 'fixture');
    const session = randomUUID();
    await prisma.aiDailyUsage.create({ data: {
      userId: user.id, feature: 'spoken_replies', day: quotaDay(user.timeZone).day, count: aiDailyLimit('spoken_replies'),
    } });
    await recordVoiceUsage(user.id, user.timeZone, session, 5999);
    expect((await speak()).status).toBe(200);
    expect((await speak()).status).toBe(200);
    await recordVoiceUsage(user.id, user.timeZone, session, 6000);
    const denied = await speak();
    expect(denied.status).toBe(429);
    expect(await denied.json()).toMatchObject({
      code: 'VOICE_MONTHLY_LIMIT_REACHED', remainingSeconds: 0,
      error: expect.stringContaining('100 voice minutes this month'),
    });
    expect(stub.audio).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllEnvs();
    await prisma.user.delete({ where: { id: user.id } });
  }
});
