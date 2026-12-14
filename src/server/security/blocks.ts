import { prisma } from '@/server/db';
import { log } from '@/lib/logger';
import { recordSecurityEvent } from './events';
import { contextForAddress, currentSecurityContext, normalizeAddress, type SecurityContext } from './refs';

// The admin blocklist. An address block refuses sign-in, sign-up, password reset and every signed-in
// request from that address; an email-domain block refuses new sign-ups with that domain. Blocks are
// read from a short-lived in-memory copy, so a new block reaches every server instance within
// BLOCK_CACHE_MS and checking costs no query per request. If the list cannot be read, nothing is blocked.

export const BLOCK_CACHE_MS = 30_000;
export const BLOCK_KINDS = ['ip', 'email_domain'] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];

type Active = { ips: Set<string>; domains: Set<string>; loadedAt: number };
let cache: Active | undefined;
export function resetBlockCache() { cache = undefined; }

async function activeBlocks(now = Date.now()): Promise<Active> {
  if (cache && now - cache.loadedAt < BLOCK_CACHE_MS) return cache;
  try {
    const rows = await prisma.securityBlock.findMany({
      where: { revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date(now) } }] },
      select: { kind: true, value: true },
    });
    cache = {
      ips: new Set(rows.filter((row) => row.kind === 'ip').map((row) => row.value)),
      domains: new Set(rows.filter((row) => row.kind === 'email_domain').map((row) => row.value)),
      loadedAt: now,
    };
  } catch {
    log('error', 'security_blocklist_unavailable');
    cache = { ips: cache?.ips ?? new Set(), domains: cache?.domains ?? new Set(), loadedAt: now };
  }
  return cache;
}

export const emailDomain = (email: string) => email.trim().toLowerCase().split('@').pop() ?? '';

/** Whether the request being handled comes from a blocked address. Signed-in requests use this. */
export async function requestAddressBlocked(request?: Request | null) {
  const context = await currentSecurityContext(request);
  if (!context.ipRef) return false;
  const blocked = (await activeBlocks()).ips.has(context.ipRef);
  if (blocked) await recordBlocked(context, 'address');
  return blocked;
}

async function recordBlocked(context: SecurityContext, reason: 'address' | 'email_domain', email?: string) {
  await recordSecurityEvent({
    type: 'access.blocked', outcome: 'blocked', context, email, detail: { reason },
    fold: { key: `${reason}:${context.ipRef ?? email ?? ''}`, windowMs: 10 * 60_000 },
  });
}

/**
 * Refuses a sign-in, sign-up or password-reset request from a blocked address, and a sign-up with a
 * blocked email domain when `signupEmail` is given. Throws ACCESS_BLOCKED (answered as 403).
 */
export async function assertRequestAllowed(request?: Request | null, signupEmail?: string) {
  const context = await currentSecurityContext(request);
  const blocks = await activeBlocks();
  if (context.ipRef && blocks.ips.has(context.ipRef)) {
    await recordBlocked(context, 'address');
    throw new Error('ACCESS_BLOCKED');
  }
  if (signupEmail && blocks.domains.has(emailDomain(signupEmail))) {
    await recordBlocked(context, 'email_domain', signupEmail);
    throw new Error('ACCESS_BLOCKED');
  }
}

export async function listBlocks(now = new Date()) {
  const rows = await prisma.securityBlock.findMany({ orderBy: { createdAt: 'desc' }, take: 200 });
  const names = await adminNames([...rows.map((row) => row.createdById), ...rows.flatMap((row) => (row.revokedById ? [row.revokedById] : []))]);
  return rows.map((row) => ({
    id: row.id, kind: row.kind as BlockKind, label: row.label, reason: row.reason,
    createdAt: row.createdAt.toISOString(), createdBy: names.get(row.createdById) ?? 'Unknown',
    expiresAt: row.expiresAt?.toISOString() ?? null, revokedAt: row.revokedAt?.toISOString() ?? null,
    revokedBy: row.revokedById ? names.get(row.revokedById) ?? 'Unknown' : null,
    active: !row.revokedAt && (!row.expiresAt || row.expiresAt > now),
  }));
}

export async function adminNames(ids: string[]) {
  const unique = [...new Set(ids)].filter((id) => id && id !== 'anonymous' && id !== 'system');
  if (!unique.length) return new Map<string, string>();
  const users = await prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
  return new Map(users.map((user) => [user.id, user.name]));
}

export type NewBlock =
  | { kind: 'ip'; address: string } // Typed by the administrator.
  | { kind: 'ip'; ipRef: string; ipHint: string } // Taken from a recorded event.
  | { kind: 'email_domain'; domain: string };

const DOMAIN = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * Adds or renews a block. `actor` is the administrator's own request context: blocking your own address
 * is refused (OWN_ADDRESS), because it would lock you out of the customer app.
 */
export async function createBlock(input: NewBlock, options: { reason: string; expiresAt: Date | null; adminId: string; actor?: SecurityContext }) {
  let value: string; let label: string;
  if (input.kind === 'email_domain') {
    value = input.domain.trim().toLowerCase().replace(/^@/, '');
    if (!DOMAIN.test(value)) throw new Error('INVALID_BLOCK');
    label = value;
  } else if ('address' in input) {
    const context = contextForAddress(input.address);
    if (!context.ipRef || !context.ipHint || !normalizeAddress(input.address)) throw new Error('INVALID_BLOCK');
    value = context.ipRef; label = context.ipHint;
  } else {
    if (!/^ip_[a-f0-9]{32}$/.test(input.ipRef)) throw new Error('INVALID_BLOCK');
    value = input.ipRef; label = input.ipHint.slice(0, 80) || 'Recorded address';
  }
  if (input.kind === 'ip' && options.actor?.ipRef === value) throw new Error('OWN_ADDRESS');
  const data = { label, reason: options.reason.trim().slice(0, 300), createdById: options.adminId, createdAt: new Date(), expiresAt: options.expiresAt, revokedAt: null, revokedById: null };
  const row = await prisma.securityBlock.upsert({ where: { kind_value: { kind: input.kind, value } }, create: { kind: input.kind, value, ...data }, update: data });
  resetBlockCache();
  return row;
}

export async function revokeBlock(id: string, adminId: string) {
  const updated = await prisma.securityBlock.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date(), revokedById: adminId } });
  resetBlockCache();
  return updated.count === 1;
}
