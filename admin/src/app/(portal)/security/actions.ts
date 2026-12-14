'use server';

import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { isAdminUserId } from '@/contract/user-dashboard';
import { isIpRef, isRecordId, userSecurityActions } from '@/contract/security';
import { BackendError, backendErrorMessage, backendFetch } from '@/server/backend';
import { clientIpFromHeaders, clientUserAgent } from '@/server/request';
import { sessionToken } from '@/server/session';

// Every change the Security pages can make. Each runs on the admin server with the signed-in
// administrator's session, checks its input again (a server action can be called with anything), and
// asks the backend, which checks the session, applies the change and writes the audit trail.

export type ActionResult = { ok: true } | { ok: false; error: string };
const failed = (error: string): ActionResult => ({ ok: false, error });

async function send(path: string, body: object): Promise<ActionResult> {
  const token = await sessionToken();
  if (!token) return failed('Your admin session expired. Sign in again.');
  const incoming = await headers();
  try {
    const response = await backendFetch(path, { method: 'POST', token, body, clientIp: clientIpFromHeaders(incoming), clientUserAgent: clientUserAgent(incoming) });
    if (!response.ok) return failed(await backendErrorMessage(response, 'The change could not be saved.'));
  } catch (error) {
    return failed(error instanceof BackendError ? error.message : 'The change could not be saved.');
  }
  revalidatePath('/security', 'layout');
  return { ok: true };
}

const reason = z.string().trim().max(300);
const hours = z.number().int().min(0).max(24 * 366);

export async function changeUserSecurity(userId: string, action: string, why: string): Promise<ActionResult> {
  const parsed = z.object({ action: z.enum(userSecurityActions), reason }).safeParse({ action, reason: why });
  if (!isAdminUserId(userId) || !parsed.success) return failed('That action is not valid.');
  const result = await send(`/api/admin/security/users/${userId}`, parsed.data);
  if (result.ok) revalidatePath(`/users/${userId}`);
  return result;
}

export async function blockRecordedAddress(ipRef: string, address: string, why: string, forHours: number): Promise<ActionResult> {
  const parsed = z.object({ address: z.string().trim().max(80), reason: reason.min(3), hours }).safeParse({ address, reason: why, hours: forHours });
  if (!isIpRef(ipRef) || !parsed.success) return failed('Give a reason of at least 3 characters.');
  return send('/api/admin/security/blocks', { action: 'block_recorded_address', ipRef, ...parsed.data });
}

export async function addBlock(kind: string, value: string, why: string, forHours: number): Promise<ActionResult> {
  const parsed = z.object({ kind: z.enum(['ip', 'email_domain']), value: z.string().trim().min(3).max(253), reason: reason.min(3), hours }).safeParse({ kind, value, reason: why, hours: forHours });
  if (!parsed.success) return failed('Enter what to block and a reason of at least 3 characters.');
  const { kind: blockKind, value: blockValue, ...rest } = parsed.data;
  return send('/api/admin/security/blocks', blockKind === 'ip' ? { action: 'block_address', address: blockValue, ...rest } : { action: 'block_email_domain', domain: blockValue, ...rest });
}

export async function removeBlock(id: string): Promise<ActionResult> {
  if (!isRecordId(id)) return failed('That block is not valid.');
  return send('/api/admin/security/blocks', { action: 'unblock', id });
}

export async function handleAlert(id: string, action: string): Promise<ActionResult> {
  const parsed = z.enum(['acknowledge', 'resolve']).safeParse(action);
  if (!isRecordId(id) || !parsed.success) return failed('That alert is not valid.');
  return send('/api/admin/security/alerts', { id, action: parsed.data });
}
