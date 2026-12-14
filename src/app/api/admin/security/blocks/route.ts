import { headers } from 'next/headers';
import { z } from 'zod';
import { healthRoute } from '@/server/health/telemetry';
import { requireAdmin } from '@/server/admin-auth';
import { adminApiFailure, adminJson } from '@/server/admin-api';
import { adminAudit } from '@/server/admin-audit';
import { createBlock, listBlocks, revokeBlock } from '@/server/security/blocks';
import { contextForAddress } from '@/server/security/refs';

export const runtime = 'nodejs';

async function list() {
  try {
    await requireAdmin();
    return adminJson({ blocks: await listBlocks() });
  } catch (error) { return adminApiFailure(error); }
}

const reason = z.string().trim().min(3).max(300);
// 0 = until removed. The longest timed block is one year.
const hours = z.number().int().min(0).max(24 * 366);
const input = z.discriminatedUnion('action', [
  z.object({ action: z.literal('block_address'), address: z.string().trim().min(3).max(64), reason, hours }).strict(),
  z.object({ action: z.literal('block_recorded_address'), ipRef: z.string().regex(/^ip_[a-f0-9]{32}$/), address: z.string().trim().max(80), reason, hours }).strict(),
  z.object({ action: z.literal('block_email_domain'), domain: z.string().trim().min(4).max(253), reason, hours }).strict(),
  z.object({ action: z.literal('unblock'), id: z.string().regex(/^[a-z0-9]{10,40}$/) }).strict(),
]);

// Only the admin frontend's server calls this, with a bearer and the client secret; there is no browser cookie to forge.
async function change(request: Request) {
  try {
    const admin = await requireAdmin();
    const parsed = input.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return adminJson({ error: 'Enter what to block, a reason of at least 3 characters and how long.' }, 400);
    const body = parsed.data;
    if (body.action === 'unblock') {
      if (!await revokeBlock(body.id, admin.id)) return adminJson({ error: 'That block was already removed.' }, 404);
      await adminAudit(admin.id, 'ADMIN_SECURITY_UNBLOCK', body.id, 'Removed a block');
      return adminJson({ ok: true });
    }
    const incoming = await headers();
    const options = {
      reason: body.reason, adminId: admin.id, expiresAt: body.hours ? new Date(Date.now() + body.hours * 60 * 60_000) : null,
      // The administrator's own address, forwarded by the admin frontend, so they cannot block themselves.
      actor: contextForAddress(incoming.get('x-admin-client-ip'), incoming.get('x-admin-client-user-agent')),
    };
    try {
      const block = body.action === 'block_email_domain' ? await createBlock({ kind: 'email_domain', domain: body.domain }, options)
        : body.action === 'block_address' ? await createBlock({ kind: 'ip', address: body.address }, options)
        : await createBlock({ kind: 'ip', ipRef: body.ipRef, ipHint: body.address }, options);
      await adminAudit(admin.id, 'ADMIN_SECURITY_BLOCK', block.id, `${block.kind === 'ip' ? 'Address' : 'Email domain'} ${block.label}: ${block.reason}`.slice(0, 400));
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (message === 'INVALID_BLOCK') return adminJson({ error: 'Enter a valid IP address or email domain.' }, 400);
      if (message === 'OWN_ADDRESS') return adminJson({ error: 'That is the address you are using now. Blocking it would lock you out.' }, 409);
      throw error;
    }
    return adminJson({ ok: true });
  } catch (error) { return adminApiFailure(error); }
}

export const GET = healthRoute('GET /api/admin/security/blocks', list);
export const POST = healthRoute('POST /api/admin/security/blocks', change);
