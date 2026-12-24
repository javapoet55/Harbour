import { createHash } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@/server/db';

const videoId = z.string().regex(/^[A-Za-z0-9_-]{11}$/);
const video = z.object({
  id: videoId,
  title: z.string().trim().min(1).max(512),
  channel: z.string().trim().min(1).max(256),
  publishedAt: z.string().datetime(),
  views: z.number().int().nonnegative(),
  likes: z.number().int().nonnegative(),
}).strict();
const base = z.object({ action: z.literal('videoBookmarks'), owner: z.string().min(1) }).strict();
export const bookmarkAction = z.discriminatedUnion('operation', [
  base.extend({ operation: z.literal('list') }),
  base.extend({ operation: z.literal('save'), video }),
  base.extend({ operation: z.literal('remove'), videoId }),
  base.extend({ operation: z.literal('import'), videos: z.array(video).min(1).max(5) }),
]);

// Keep removals as empty markers so a late import from another phone can't restore them.
const kind = 'youtubeBookmark';
function identity(userId: string, id: string) {
  return { userId, kind, key: createHash('sha256').update(userId + ':' + id).digest('hex') };
}

export async function videoBookmarks(userId: string, input: z.infer<typeof bookmarkAction>) {
  if (input.operation === 'import') {
    await prisma.$transaction(input.videos.map(v => {
      const where = identity(userId, v.id);
      return prisma.radioEntry.upsert({
        where: { userId_kind_key: where },
        create: { ...where, value: JSON.stringify(v) }, update: {},
      });
    }));
  } else if (input.operation !== 'list') {
    const where = identity(userId, input.operation === 'save' ? input.video.id : input.videoId);
    const value = input.operation === 'save' ? JSON.stringify(input.video) : '';
    await prisma.radioEntry.upsert({
      where: { userId_kind_key: where }, create: { ...where, value }, update: { value },
    });
  }
  const rows = await prisma.radioEntry.findMany({
    where: { userId, kind, value: { not: '' } }, orderBy: [{ updatedAt: 'desc' }, { key: 'asc' }],
    select: { value: true },
  });
  return { owner: userId, videos: rows.map(row => JSON.parse(row.value)) };
}
