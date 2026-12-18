import { requireUser } from '@/server/auth';
import { jsonError } from '@/lib/http';
import { activityUsage } from '@/server/execution-center';

export async function GET() {
  try {
    const user = await requireUser();
    return Response.json(await activityUsage(user.id), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    const response = jsonError(error);
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }
}
