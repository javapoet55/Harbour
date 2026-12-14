import { healthRoute } from '@/server/health/telemetry';
import { NextResponse } from 'next/server';
import { authenticateApple } from '@/server/apple-auth';
import { writeSession } from '@/server/session';
import { jsonError } from '@/lib/http';
import { assertRequestAllowed } from '@/server/security/blocks';
import { recordSecurityEvent } from '@/server/security/events';

async function healthHandlerPOST(req: Request) {
  try {
    await assertRequestAllowed(req);
    const body = await req.json().catch(() => ({}));
    let user;
    try {
      user = await authenticateApple({
        authorizationCode: String(body.authorizationCode ?? ''),
        rawNonce: String(body.rawNonce ?? ''),
        givenName: typeof body.givenName === 'string' ? body.givenName : undefined,
        familyName: typeof body.familyName === 'string' ? body.familyName : undefined,
      });
    } catch (error) {
      if (error instanceof Error && ['INVALID_APPLE_CREDENTIAL', 'APPLE_EMAIL_REQUIRED'].includes(error.message)) await recordSecurityEvent({ type: 'auth.apple.failed', outcome: 'failure', request: req });
      throw error;
    }
    await writeSession(user.id);
    await recordSecurityEvent({ type: 'auth.apple.success', outcome: 'success', request: req, userId: user.id });
    return NextResponse.json({ id: user.id, name: user.name, email: user.email });
  } catch (error) {
    return jsonError(error);
  }
}

export const POST = healthRoute('POST /api/auth/apple', healthHandlerPOST);
