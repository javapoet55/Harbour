import { requireUser } from '@/server/auth';
import { readSession } from '@/server/session';
import { applePlatform } from '@/server/apple-push';
import { nativePush } from '@/server/native-push';
import { jsonError } from '@/lib/http';
import { prisma } from '@/server/db';
import type { PushMessage } from '@/providers/types';

const cooldown = new Map<string, number>();
export async function POST(request: Request) {
  if (applePlatform() !== 'apns-sandbox') return new Response(null, { status: 404 });
  try {
    const user = await requireUser();
    const session = await readSession();
    if (!session?.sessionId || session.userId !== user.id) throw new Error('UNAUTHENTICATED');
    const body = await request.json().catch(() => null);
    if (body?.owner !== user.id || !user.preference?.pushEnabled)
      return Response.json({ error: 'Invalid or disabled test.' }, { status: 400 });
    let message: PushMessage = { userId: user.id, title: 'NexDo', body: '' };
    if (body.reminderKind !== undefined || body.reminderID !== undefined) {
      const kind = body.reminderKind;
      const id = body.reminderID;
      if ((kind !== 'task' && kind !== 'event') || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id))
        return Response.json({ error: 'Invalid reminder destination.' }, { status: 400 });
      const where = { id, userId: user.id, deletedAt: null };
      const item = kind === 'task'
        ? await prisma.task.findFirst({ where, select: { title: true } })
        : await prisma.calendarEvent.findFirst({ where, select: { title: true } });
      if (!item) return Response.json({ error: 'Reminder item unavailable.' }, { status: 404 });
      message = { ...message, title: item.title, reminder: { kind, id } };
    }
    const now = Date.now();
    for (const [id, until] of cooldown) if (until <= now) cooldown.delete(id);
    if (cooldown.has(user.id)) return Response.json({ error: 'Try again later.' }, { status: 429 });
    cooldown.set(user.id, now + 60000);
    const result = await nativePush(message, session.sessionId);
    return result.accepted.length ? Response.json({ ok: true }) :
      Response.json({ error: 'Test push unconfirmed.' }, { status: 503 });
  } catch (e) {
    return jsonError(e);
  }
}
