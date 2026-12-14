import { limitAuthRequest } from '@/server/signup/abuse';
import { healthRoute } from '@/server/health/telemetry';
import { NextResponse } from 'next/server';
import { createPasswordReset } from '@/server/account-auth';
import { jsonError } from '@/lib/http';
import { assertRequestAllowed } from '@/server/security/blocks';
import { recordSecurityEvent } from '@/server/security/events';

async function healthHandlerPOST(req: Request) {
  try {
    await assertRequestAllowed(req);
    await limitAuthRequest(req, 'send');
    const body = await req.json().catch(() => ({}));
    const email = String(body.email ?? '');
    let result;
    try {
      result = await createPasswordReset(email);
    } catch (error) {
      // Asking about addresses that have no account is how an attacker finds out which ones do.
      if (error instanceof Error && error.message === 'RESET_ACCOUNT_NOT_FOUND') await recordSecurityEvent({ type: 'auth.password.reset_unknown', outcome: 'failure', request: req, email });
      throw error;
    }
    await recordSecurityEvent({ type: 'auth.password.reset_requested', outcome: 'info', request: req, email });
    return NextResponse.json({ message: 'A six-digit verification code has been sent to your email.', ...result });
  } catch (error) {
    return jsonError(error);
  }
}

export const POST = healthRoute('POST /api/auth/password-reset/request', healthHandlerPOST);
