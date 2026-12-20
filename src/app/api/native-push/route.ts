import { createHash } from 'node:crypto';
import { encryptCredential } from '@/lib/credentials';
import { z } from 'zod';
import { requireUser } from '@/server/auth';
import { readSession } from '@/server/session';
import { prisma } from '@/server/db';
import { jsonError } from '@/lib/http';

import { applePlatform } from '@/server/apple-push';

const expoRegistration = z
  .object({
    owner: z.string().min(1),
    platform: z.enum(['ios', 'android']),
    token: z
      .string()
      .max(256)
      .regex(/^Expo(nent)?PushToken\[[\w-]{8,220}\]$/),
  })
  .strict();

const registration = z.union([expoRegistration, z.object({
  owner: z.string().min(1),
  platform: z.enum(['apns-sandbox', 'apns-production']).refine(platform => platform === applePlatform()),
  token: z.string().max(512).regex(/^(?:[0-9a-f]{2}){16,256}$/),
}).strict()]);

export async function POST(request: Request) {
  try {
    const user = await requireUser();
    const session = await readSession();
    if (!session?.sessionId || session.userId !== user.id) throw new Error('UNAUTHENTICATED');
    const sessionId = session.sessionId;
    const parsed = registration.safeParse(await request.json().catch(() => null));
    if (!parsed.success || parsed.data.owner !== user.id || !user.preference?.pushEnabled)
      return Response.json({ error: 'Invalid or disabled push registration.' }, { status: 400 });
    const { platform } = parsed.data;
    const tokenHash = createHash('sha256').update(parsed.data.token).digest('hex');
    const token = encryptCredential(parsed.data.token)!;
    await prisma.$transaction(
      async (tx) => {
        // A rotation or account switch must also retire receipts for the old binding.
        await tx.nativePushDevice.deleteMany({
          where: {
            OR: [
              { sessionId, tokenHash: { not: tokenHash } },
              { tokenHash, sessionId: { not: sessionId } },
            ],
          },
        });
        await tx.nativePushDevice.upsert({
          where: { sessionId },
          create: { sessionId, tokenHash, token, platform },
          update: { platform },
        });
      },
      { isolationLevel: 'Serializable' },
    );
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}

export async function DELETE() {
  try {
    const user = await requireUser();
    const session = await readSession();
    if (!session?.sessionId || session.userId !== user.id) throw new Error('UNAUTHENTICATED');
    await prisma.nativePushDevice.deleteMany({ where: { sessionId: session.sessionId } });
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}
