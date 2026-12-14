import { healthRoute } from '@/server/health/telemetry';
import { requireAdmin } from '@/server/admin-auth';
import { adminApiFailure, adminJson } from '@/server/admin-api';
import { securityOverview } from '@/server/security/admin';

export const runtime = 'nodejs';

async function overview() {
  try {
    await requireAdmin();
    return adminJson(await securityOverview());
  } catch (error) { return adminApiFailure(error); }
}

export const GET = healthRoute('GET /api/admin/security/overview', overview);
