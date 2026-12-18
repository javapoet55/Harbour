import { healthRoute } from '@/server/health/telemetry';
import { NextRequest, NextResponse } from 'next/server';
import { connect } from '@/server/moments/email';
async function healthHandlerGET(req:Request) {
 const url=new URL(req.url);let location='nexdo://moments-email?status=error';
 // The app confirms the encrypted ticket while signed in (operation connectEmailConfirm); only then is the account saved.
 try {
   const code=url.searchParams.get('code'), state=url.searchParams.get('state');
   // Moments uses a signed JWT. Execute authenticates its own encrypted state,
   // PKCE verifier and browser/user binding before writing a separate account.
   if (state?.startsWith('v1.') && process.env.EXECUTE_GMAIL_USE_MOMENTS === 'true') {
     const { executeCallback } = await import('@/server/execute-email/callback');
     return await executeCallback(new NextRequest(req), 'gmail');
   }
   if (!url.searchParams.has('error') && code && state) location=`nexdo://moments-email?status=confirm&ticket=${encodeURIComponent(await connect(code,state))}`;
 } catch { /* Never expose credentials or provider payloads. */ }
 return new NextResponse(null,{status:303,headers:{Location:location,'Cache-Control':'no-store'}});
}

export const GET = healthRoute('GET /api/moments/email/callback', healthHandlerGET);
