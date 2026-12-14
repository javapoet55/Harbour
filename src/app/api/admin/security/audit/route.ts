import { healthRoute } from '@/server/health/telemetry';
import { requireAdmin } from '@/server/admin-auth';
import { adminApiFailure, adminJson } from '@/server/admin-api';
import { listAdminAudit } from '@/server/security/admin';

export const runtime = 'nodejs';

async function audit(request: Request) {
  try {
    await requireAdmin();
    const cursor = new URL(request.url).searchParams.get('cursor');
    if (cursor && !/^[a-z0-9]{10,40}$/.test(cursor)) return adminJson({ error: 'Invalid audit cursor.' }, 400);
    return adminJson(await listAdminAudit(cursor ?? undefined));
  } catch (error) { return adminApiFailure(error); }
}

export const GET = healthRoute('GET /api/admin/security/audit', audit);
