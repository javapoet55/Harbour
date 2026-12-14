import { healthRoute } from '@/server/health/telemetry';
import { requireAdmin } from '@/server/admin-auth';
import { adminApiFailure, adminJson } from '@/server/admin-api';
import { securityUsage } from '@/server/security/admin';

export const runtime = 'nodejs';

async function usage() {
  try {
    await requireAdmin();
    return adminJson(await securityUsage());
  } catch (error) { return adminApiFailure(error); }
}

export const GET = healthRoute('GET /api/admin/security/usage', usage);
