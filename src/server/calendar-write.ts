import { createHash, randomUUID } from 'node:crypto';
import { prisma } from './db';

// Never hold a DB transaction open across an OAuth refresh or a provider request.
// Serialize across processes. Re-read the object after acquiring, including on retries.
export async function withCalendarWrite<T>(key: string, run: () => Promise<T>): Promise<T> {
  const owner = randomUUID();
  const deadline = Date.now() + 20_000;
  for (;;) {
    const expiresAt = new Date(Date.now() + 90_000);
    const inserted = await prisma.calendarWriteLease
      .createMany({
        data: [{ key, owner, expiresAt }],
      })
      .catch((error) => {
        if (error.code !== 'P2002') throw error;
        return { count: 0 };
      });
    if (inserted.count) break;
    const taken = await prisma.calendarWriteLease.updateMany({
      where: { key, expiresAt: { lte: new Date() } },
      data: { owner, expiresAt },
    });
    if (taken.count) break;
    if (Date.now() >= deadline) throw new Error('CALENDAR_WRITE_BUSY');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  try {
    return await run();
  } finally {
    await prisma.calendarWriteLease.deleteMany({ where: { key, owner } });
  }
}

// A retry after a lost POST response must address the same provider event.
export function creationKey(connectionId: string, objectKey: string) {
  return createHash('sha256')
    .update(JSON.stringify([connectionId, objectKey]))
    .digest('hex');
}
