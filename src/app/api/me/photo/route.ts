import { healthRoute } from '@/server/health/telemetry';
import { currentUser } from '@/server/auth';
import { prisma } from '@/server/db';

const headers = { 'Cache-Control': 'private, no-store' };
async function photo() {
  const user = await currentUser();
  if (!user) return Response.json({ error: 'Sign in required.' }, { status: 401, headers });
  const profile = await prisma.user.findFirst({
    where: { id: user.id, deletedAt: null },
    select: { id: true, photo: true },
  });
  return Response.json({ profile }, { headers });
}
export const GET = healthRoute('GET /api/me/photo', photo);
