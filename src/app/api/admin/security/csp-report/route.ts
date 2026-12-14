import { adminClientAuthorized } from '@/server/admin-session';
import { recordCspReport } from '@/server/security/csp-report';
import { contextForAddress } from '@/server/security/refs';

export const runtime = 'nodejs';

/**
 * Content Security Policy reports from the admin app's own pages, forwarded by the admin frontend's
 * server (which limits them per visitor). Needs the admin client secret but no admin session: the
 * sign-in page reports too.
 */
export async function POST(request: Request) {
  if (!adminClientAuthorized(request.headers)) return Response.json({ error: 'Admin client not authorized.' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } });
  const context = contextForAddress(request.headers.get('x-admin-client-ip'), request.headers.get('x-admin-client-user-agent'));
  await recordCspReport((await request.text()).slice(0, 16 * 1024 + 1), { app: 'admin', context });
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'private, no-store' } });
}
