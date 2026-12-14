import { healthRoute } from '@/server/health/telemetry';
import { NextResponse } from 'next/server';
import { registerAccount, sendEmailVerification, normalizeEmail, validatePassword, signupProof } from '@/server/account-auth';
import { checkEmail } from '@/server/signup/email-risk';
import { limitAuthRequest, limitCodeSend, securityEvent, verifyBot } from '@/server/signup/abuse';
import { jsonError } from '@/lib/http';
import { assertRequestAllowed } from '@/server/security/blocks';
import { recordSecurityEvent } from '@/server/security/events';

async function healthHandlerPOST(req: Request) {
  try {
    await assertRequestAllowed(req);
    await limitAuthRequest(req, 'signup');
    const body = await req.json().catch(() => ({}));
    const email = normalizeEmail(String(body.email ?? ''));
    // Email domains on the admin blocklist cannot create accounts.
    await assertRequestAllowed(req, email);
    validatePassword(String(body.password ?? ''));
    securityEvent('signup_started', email);
    await verifyBot(body.turnstileToken);
    const risk = await checkEmail(email);
    if (risk.decision === 'REJECT') {
      securityEvent('signup_email_risk_rejected', email);
      await recordSecurityEvent({ type: 'auth.signup.email_rejected', outcome: 'blocked', request: req, email, detail: { reason: risk.reasonCodes[0] } });
      throw new Error(risk.reasonCodes[0]);
    }
    await limitCodeSend(email, 'verify');
    const user = await registerAccount({ name: String(body.name ?? ''), email, password: String(body.password ?? '') });
    let developmentCode: string | undefined;
    // registerAccount returns nothing for an address that already has an account; only a new account is recorded.
    if (user) await recordSecurityEvent({ type: 'auth.signup.created', outcome: 'success', request: req, email, userId: user.id });
    if (user) {
      try { developmentCode = (await sendEmailVerification(user, true)).developmentCode; }
      catch { securityEvent('signup_verification_delivery_deferred', email); }
    }
    return NextResponse.json({ email, verificationProof: signupProof(user), emailVerificationRequired: true, emailSent: true,
      message: 'If your account needs verification, check your inbox. You can also sign in or reset your password.',
      ...(developmentCode ? { developmentCode } : {}),
    }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return jsonError(error); }
}
export const POST = healthRoute('POST /api/auth/register', healthHandlerPOST);
