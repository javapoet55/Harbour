import { z } from 'zod';
import { healthRoute } from '@/server/health/telemetry';
import { requireAdmin } from '@/server/admin-auth';
import { adminApiFailure, adminJson } from '@/server/admin-api';
import { adminAudit } from '@/server/admin-audit';
import { USER_SECURITY_ACTIONS, applyUserSecurityAction, userSecurity } from '@/server/security/admin';

export const runtime = 'nodejs';
const validUser = (value: string) => /^[A-Za-z0-9_-]{1,64}$/.test(value);
type Context = { params: Promise<{ userId: string }> };

async function read(_request: Request, { params }: Context) {
  try {
    const admin = await requireAdmin();
    const { userId } = await params;
    if (!validUser(userId)) return adminJson({ error: 'Invalid user' }, 400);
    const data = await userSecurity(userId);
    if (!data) return adminJson({ error: 'User not found' }, 404);
    await adminAudit(admin.id, 'ADMIN_VIEW_USER_SECURITY', userId, 'Viewed sessions and security events');
    return adminJson(data);
  } catch (error) { return adminApiFailure(error); }
}

const input = z.object({ action: z.enum(USER_SECURITY_ACTIONS), reason: z.string().trim().max(300).default('') }).strict();

// Only the admin frontend's server calls this, with a bearer and the client secret; there is no browser cookie to forge.
async function act(request: Request, { params }: Context) {
  try {
    const admin = await requireAdmin();
    const { userId } = await params;
    if (!validUser(userId)) return adminJson({ error: 'Invalid user' }, 400);
    const parsed = input.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return adminJson({ error: 'Invalid action.' }, 400);
    // Taking an account away from its owner needs a written reason in the audit trail.
    if (parsed.data.action === 'suspend' && parsed.data.reason.length < 3) return adminJson({ error: 'Give a reason for suspending this account.' }, 400);
    try {
      await applyUserSecurityAction(admin, userId, parsed.data.action, parsed.data.reason);
    } catch (error) {
      const reason = error instanceof Error ? error.message : '';
      if (reason === 'NOT_FOUND') return adminJson({ error: 'User not found' }, 404);
      if (reason === 'PROTECTED_ACCOUNT') return adminJson({ error: 'Administrator accounts cannot be suspended here. Remove the address from NEXDO_ADMIN_EMAILS first.' }, 409);
      throw error;
    }
    return adminJson({ ok: true });
  } catch (error) { return adminApiFailure(error); }
}

export const GET = healthRoute('GET /api/admin/security/users/[userId]', read);
export const POST = healthRoute('POST /api/admin/security/users/[userId]', act);
