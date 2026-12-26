import { expect, it } from 'vitest';
import { getAdminSnapshot } from './admin-analytics';
import { prisma } from './db';

it('counts actions past the former cap and pages the final record', async () => {
  const date = new Date('2020-03-07T12:00:00Z');
  const range = { from: date, to: date };
  const user = await prisma.user.create({
    data: { name: 'Load', email: crypto.randomUUID() + '@example.test', passwordHash: 'unused', createdAt: date },
  });
  try {
    await prisma.$executeRaw`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<20001)
      INSERT INTO "AssistantAction" (id, "userId", intent, "payloadJson", "createdAt")
      SELECT ${user.id} || n, ${user.id}, 'test', '{}', ${date} FROM seq`;
    await prisma.userMemory.createMany({
      data: [
        { userId: user.id, key: 'voice-a', kind: 'voice_usage', value: '180', updatedAt: date },
        { userId: user.id, key: 'voice-b', kind: 'voice_usage', value: '24', updatedAt: new Date(+date - 86400000) },
        { userId: user.id, key: 'device:model', value: 'iPhone' },
      ],
    });
    const summary = await getAdminSnapshot(1, range, 'overview');
    expect(summary.metrics.voiceMinutes).toBe(3);
    expect(summary.changes.voiceMinutes).toBe(650);
    expect(summary.deviceCounts.iPhone).toBeGreaterThanOrEqual(1);
    expect(summary.users[0]).toMatchObject({ aiActions: 20001, voiceMinutes: 3, activeInPeriod: true });
    expect(summary.metrics.aiActions).toBe(20001);
    expect(summary.trends.aiActions[0].value).toBe(20001);
    expect(summary.actionRecords).toEqual([]);
    const last = await getAdminSnapshot(1, range, 'actions', 800);
    expect(last.actionRecords).toHaveLength(1);
    expect(last.actionRecords[0].user).toBe(user.email);
  } finally {
    await prisma.userMemory.deleteMany({ where: { userId: user.id } });
    await prisma.assistantAction.deleteMany({ where: { userId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
});
