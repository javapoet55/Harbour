import { phonePlatform } from '@/server/account-device';
import { prisma } from '@/server/db';
import { signupProof } from '@/server/account-auth';
import { healthRoute } from '@/server/health/telemetry';
import { NextResponse } from 'next/server';
import { login } from '@/server/auth';
import { writeSession } from '@/server/session';
import { jsonError } from '@/lib/http';
import { isAdminEmail } from '@/server/admin-auth';
import { clearLoginFailures, limitLogin } from '@/server/signup/abuse';
import { assertRequestAllowed } from '@/server/security/blocks';
import { recordSecurityEvent } from '@/server/security/events';

async function healthHandlerPOST(req: Request) {
  try {
  const body = await req.json().catch(() => ({}));
  const email = String(body.email ?? '');
  // An address on the admin blocklist is refused before anything else.
  await assertRequestAllowed(req);
  // Count the attempt before any password work; too many in a window is a 429 whether or not the account exists.
  await limitLogin(req, email);
  const user = await login(email, String(body.password ?? ''));
  if (!user) {
    // Recorded for every address, known or not, so the answer and its timing stay the same for both.
    const account = await prisma.user.findFirst({ where: { OR: [{ email: email.trim() }, { email: email.trim().toLowerCase() }], deletedAt: null }, select: { id: true } }).catch(() => null);
    await recordSecurityEvent({ type: 'auth.login.failed', outcome: 'failure', request: req, email, userId: account?.id });
    return NextResponse.json({ error: 'Invalid email or password.' }, { status: 401 });
  }
  // The right password: the failed-attempt count starts over.
  await clearLoginFailures(email);
  // Told only to someone who knows the password, so these answers do not reveal an account to a stranger.
  if (user.suspendedAt) {
    await recordSecurityEvent({ type: 'auth.login.suspended', outcome: 'blocked', request: req, email, userId: user.id });
    throw new Error('ACCOUNT_SUSPENDED');
  }
  if (user.passwordResetRequiredAt) {
    await recordSecurityEvent({ type: 'auth.login.reset_required', outcome: 'blocked', request: req, email, userId: user.id });
    throw new Error('PASSWORD_RESET_REQUIRED');
  }
  if (!user.emailVerifiedAt) {
    await recordSecurityEvent({ type: 'auth.login.unverified', outcome: 'info', request: req, email, userId: user.id });
    return NextResponse.json({ code: 'EMAIL_NOT_VERIFIED', verificationProof: signupProof(user), error: 'Verify your email address to sign in.', email: user.email }, { status: 403 });
  }
  // Only an explicit `remember: false` (the web login page's unticked box) shortens the session. The phone
  // apps send nothing and stay signed in as before.
  await writeSession(user.id, { remember: body.remember !== false });
  await recordSecurityEvent({ type: 'auth.login.success', outcome: 'success', request: req, email, userId: user.id });
  const platform = phonePlatform(req.headers.get('user-agent'));
  if (platform) {
    await prisma.userMemory.upsert({
      where: { userId_key: { userId: user.id, key: 'device:login' } },
      create: { userId: user.id, key: 'device:login', value: platform, kind: 'device', source: 'login' },
      update: { value: platform },
    }).catch(() => { /* Device reporting must not prevent sign-in. */ });
  }
  // Signing in here always lands in the main app, admins included. Administrators sign in to the standalone
  // admin app separately (email code), so this response carries no admin app link.
  return NextResponse.json({ id: user.id, name: user.name, email: user.email, admin: isAdminEmail(user.email) });
  } catch (error) { return jsonError(error); }
}

export const POST = healthRoute('POST /api/auth/login', healthHandlerPOST);
