import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { prisma } from '../db';
import { approveAndSend } from './service';
import { executionPage } from '../execution-center';

const transport = vi.hoisted(() => vi.fn());
vi.mock('@/server/health/telemetry', () => ({ observedFetch: transport }));
let userId: string;

async function setup(provider: 'gmail' | 'outlook') {
  vi.stubEnv('NEXDO_EXECUTE_EMAIL_ENABLED', 'true');
  for (const key of ['CLIENT_ID', 'CLIENT_SECRET', 'REDIRECT_URI'])
    vi.stubEnv('EXECUTE_' + provider.toUpperCase() + '_' + key, 'test-only');
  const sender = randomUUID() + '@example.test';
  userId = (await prisma.user.create({ data: { email: sender, passwordHash: 'fixture', name: 'Test' } })).id;
  const connectionKey = randomUUID();
  await prisma.executeEmailAccount.create({
    data: { userId, provider, connectionKey, email: sender, refreshToken: 'fixture' },
  });
  const task = await prisma.task.create({ data: { userId, title: 'Email John', status: 'PLANNED' } });
  const recipient = 'john@example.test';
  const draft = await prisma.executeEmailDraft.create({
    data: {
      taskId: task.id,
      taskVersion: task.updatedAt.toISOString(),
      recipient,
      recipientName: 'John',
      subject: 'Draft',
      body: 'Before edits',
      status: 'READY',
    },
  });
  return {
    taskId: task.id,
    draftId: draft.id,
    revision: draft.updatedAt.toISOString(),
    provider,
    connectionKey,
    sender,
    recipient,
    subject: 'Approved',
    body: 'Reviewed message',
    approved: true as const,
  };
}
afterEach(async () => {
  transport.mockReset();
  vi.unstubAllEnvs();
  await prisma.user.delete({ where: { id: userId } });
});

it.each(['outlook', 'gmail'] as const)('blocks a stale %s approval after authorization', async (provider) => {
  const input = await setup(provider);
  transport.mockImplementationOnce(async () => {
    await prisma.task.update({
      where: { id: input.taskId },
      data: { title: 'Changed', updatedAt: new Date(Date.now() + 5000) },
    });
    return Response.json({ access_token: 'test' });
  });
  expect((await approveAndSend(userId, input)).draft?.status).toBe('FAILED');
  expect(transport).toHaveBeenCalledTimes(1);
});

it('requires approval at the service boundary and submits once across concurrent requests', async () => {
  const input = await setup('gmail');
  await expect(approveAndSend(userId, { ...input, approved: false as never })).rejects.toThrow();
  expect(transport).not.toHaveBeenCalled();
  transport
    .mockResolvedValueOnce(Response.json({ access_token: 'test' }))
    .mockResolvedValueOnce(Response.json({ id: 'receipt' }));
  await Promise.allSettled([approveAndSend(userId, input), approveAndSend(userId, input)]);
  const draft = await prisma.executeEmailDraft.findUniqueOrThrow({ where: { id: input.draftId } });
  expect(draft).toMatchObject({
    status: 'ACCEPTED',
    providerReceipt: 'receipt',
    body: input.body,
    subject: input.subject,
  });
  expect(transport).toHaveBeenCalledTimes(2);
});

it('does not resubmit after a lost response, even if the approval is replayed', async () => {
  const input = await setup('outlook');
  transport
    .mockResolvedValueOnce(Response.json({ access_token: 'test' }))
    .mockRejectedValueOnce(new Error('lost response'));
  expect((await approveAndSend(userId, input)).draft?.status).toBe('UNCERTAIN');
  await approveAndSend(userId, input);
  expect(transport).toHaveBeenCalledTimes(2);
  expect((await executionPage(userId, { limit: 10 })).items[0]).toMatchObject({
    category: 'attention',
    reviewUrl: null,
    submission: 'UNCERTAIN',
  });
});
