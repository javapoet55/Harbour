import { limitAuthRequest } from '@/server/signup/abuse';
import { healthRoute } from '@/server/health/telemetry';
import { NextResponse } from 'next/server';
import { verifyEmail } from '@/server/account-auth';
import { writeSession } from '@/server/session';
import { jsonError } from '@/lib/http';
import { assertRequestAllowed } from '@/server/security/blocks';
import { recordSecurityEvent } from '@/server/security/events';

async function healthHandlerPOST(req: Request) {
  try {
    await assertRequestAllowed(req);
    await limitAuthRequest(req, 'verify');
    const body = await req.json().catch(() => ({}));
    const email = String(body.email ?? '');
    let user;
    try {
      user = await verifyEmail(email, String(body.code ?? ''), String(body.verificationProof ?? ''));
    } catch (error) {
      if (error instanceof Error && error.message === 'INVALID_VERIFICATION_CODE') await recordSecurityEvent({ type: 'auth.email.verify_failed', outcome: 'failure', request: req, email });
      throw error;
    }
    await writeSession(user.id);
    await recordSecurityEvent({ type: 'auth.email.verified', outcome: 'success', request: req, email, userId: user.id });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return jsonError(error);
  }
}

export const POST = healthRoute('POST /api/auth/verify-email', healthHandlerPOST);
