import { z } from 'zod';
import { healthRoute } from '@/server/health/telemetry';
import { requireAdmin } from '@/server/admin-auth';
import { adminApiFailure, adminJson } from '@/server/admin-api';
import { listSecurityEvents } from '@/server/security/admin';

export const runtime = 'nodejs';

const optional = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((value) => (value === '' || value === null ? undefined : value), schema.optional());
const query = z.object({
  // A full type ("auth.login.failed") or a group ending in a dot ("auth.", "admin.").
  type: optional(z.string().regex(/^[a-z_]+(\.[a-z_]+)*\.?$/).max(60)),
  outcome: optional(z.enum(['success', 'failure', 'blocked', 'info'])),
  userId: optional(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)),
  ipRef: optional(z.string().regex(/^ip_[a-f0-9]{32}$/)),
  accountRef: optional(z.string().regex(/^acct_[a-f0-9]{32}$/)),
  hours: optional(z.coerce.number().int().min(1).max(24 * 366)),
  cursor: optional(z.string().regex(/^[a-z0-9]{10,40}$/)),
});

async function events(request: Request) {
  try {
    await requireAdmin();
    const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) return adminJson({ error: 'Invalid event filter.' }, 400);
    const { hours, ...filter } = parsed.data;
    return adminJson(await listSecurityEvents({ ...filter, from: hours ? new Date(Date.now() - hours * 60 * 60_000) : undefined }));
  } catch (error) { return adminApiFailure(error); }
}

export const GET = healthRoute('GET /api/admin/security/events', events);
