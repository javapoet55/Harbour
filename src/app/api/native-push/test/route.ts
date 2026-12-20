import { requireUser } from '@/server/auth';
import { readSession } from '@/server/session';
import { applePlatform } from '@/server/apple-push';
import { nativePush } from '@/server/native-push';
import { jsonError } from '@/lib/http';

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
    const now = Date.now();
    for (const [id, until] of cooldown) if (until <= now) cooldown.delete(id);
    if (cooldown.has(user.id)) return Response.json({ error: 'Try again later.' }, { status: 429 });
    cooldown.set(user.id, now + 60000);
    const result = await nativePush({ userId: user.id, title: 'NexDo', body: '' }, session.sessionId);
    return result.accepted.length ? Response.json({ ok: true }) :
      Response.json({ error: 'Test push unconfirmed.' }, { status: 503 });
  } catch (e) {
    return jsonError(e);
  }
}
