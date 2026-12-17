import { requireUser } from '@/server/auth';
import { jsonError } from '@/lib/http';
import { stations } from '@/lib/listen-stations';
import { prisma } from '@/server/db';
import { stationData } from '@/server/listen-stations';
const headers = { 'Cache-Control': 'private, no-store' };
export async function GET(request: Request) {
  try {
    const user = await requireUser();
    const morning = Number(new URL(request.url).searchParams.get('morning'));
    if (!Number.isSafeInteger(morning) || Math.abs(morning - Date.now()) > 26 * 3600000)
      return Response.json({ error: 'Invalid local date.' }, { status: 400, headers });
    return Response.json(await stationData(user.id, morning), { headers });
  } catch (error) {
    return jsonError(error);
  }
}
export async function POST(request: Request) {
  try {
    const { id: userId } = await requireUser();
    if (!request.headers.get('content-type')?.startsWith('application/json'))
      return Response.json({ error: 'JSON required.' }, { status: 415, headers });
    const params = new URL(request.url).searchParams;
    const channel = stations.find((s) => s.id === params.get('id'));
    const saved = params.get('saved');
    if (!channel || !['true', 'false'].includes(saved ?? ''))
      return Response.json({ error: 'Invalid station.' }, { status: 400, headers });
    const where = { userId, kind: 'listenStation', key: channel.id };
    if (saved === 'true')
      await prisma.radioEntry.upsert({
        where: { userId_kind_key: where },
        create: { ...where, value: '{}' },
        update: {},
      });
    else await prisma.radioEntry.deleteMany({ where });
    return Response.json({ ok: true }, { headers });
  } catch (error) {
    return jsonError(error);
  }
}
