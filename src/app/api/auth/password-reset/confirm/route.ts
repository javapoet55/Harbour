import { limitAuthRequest } from '@/server/signup/abuse';
import { healthRoute } from '@/server/health/telemetry';
import { NextResponse } from 'next/server';
import { resetPassword } from '@/server/account-auth';
import { jsonError } from '@/lib/http';
import { assertRequestAllowed } from '@/server/security/blocks';
import { recordSecurityEvent } from '@/server/security/events';

async function healthHandlerPOST(req: Request) {
  try {
    await assertRequestAllowed(req);
    await limitAuthRequest(req, 'verify');
    const body = await req.json().catch(() => ({}));
    const email = String(body.email ?? '');
    try {
      await resetPassword({ email, code: String(body.code ?? ''), password: String(body.password ?? '') });
    } catch (error) {
      if (error instanceof Error && error.message === 'INVALID_RESET_CODE') await recordSecurityEvent({ type: 'auth.password.reset_failed', outcome: 'failure', request: req, email });
      throw error;
    }
    await recordSecurityEvent({ type: 'auth.password.reset_completed', outcome: 'success', request: req, email });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return jsonError(error);
  }
}

export const POST = healthRoute('POST /api/auth/password-reset/confirm', healthHandlerPOST);
