import { z } from 'zod';
import { healthRoute } from '@/server/health/telemetry';
import { requireAdmin } from '@/server/admin-auth';
import { adminApiFailure, adminJson } from '@/server/admin-api';
import { handleSecurityAlert, listSecurityAlerts } from '@/server/security/admin';

export const runtime = 'nodejs';

async function list(request: Request) {
  try {
    await requireAdmin();
    return adminJson(await listSecurityAlerts({ includeResolved: new URL(request.url).searchParams.get('all') === '1' }));
  } catch (error) { return adminApiFailure(error); }
}

const input = z.object({ id: z.string().regex(/^[a-z0-9]{10,40}$/), action: z.enum(['acknowledge', 'resolve']) }).strict();

// Only the admin frontend's server calls this, with a bearer and the client secret; there is no browser cookie to forge.
async function handle(request: Request) {
  try {
    const admin = await requireAdmin();
    const parsed = input.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return adminJson({ error: 'Invalid alert action.' }, 400);
    if (!await handleSecurityAlert(admin, parsed.data.id, parsed.data.action)) return adminJson({ error: 'That alert is already resolved.' }, 404);
    return adminJson({ ok: true });
  } catch (error) { return adminApiFailure(error); }
}

export const GET = healthRoute('GET /api/admin/security/alerts', list);
export const POST = healthRoute('POST /api/admin/security/alerts', handle);
