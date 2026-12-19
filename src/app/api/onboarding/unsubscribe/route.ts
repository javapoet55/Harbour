import { prisma } from '@/server/db';
import { tokenHash, validToken } from '@/server/onboarding-policy';
export const runtime = 'nodejs';
const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" };
const page = (body: string, status = 200) => new Response('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Nexdo email preferences</title></head><body><main><h1>Nexdo email preferences</h1>' + body + '</main></body></html>', { status, headers });
export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get('token');
  if (!validToken(token)) return page('<p>This link is invalid.</p>', 400);
  // Link scanners must not unsubscribe users. Only an explicit form submission changes preferences.
  return page('<p>Stop receiving Nexdo product emails? Account security and task notifications are unaffected.</p><form method="post" action="/api/onboarding/unsubscribe"><input type="hidden" name="token" value="' + token + '"><button type="submit">Unsubscribe</button></form>');
}
export async function POST(request: Request) {
  let token: unknown;
  try { token = (await request.formData()).get('token'); } catch { return page('<p>This link is invalid.</p>', 400); }
  if (!validToken(token)) return page('<p>This link is invalid.</p>', 400);
  const where = { unsubscribeTokenHash: tokenHash(token) };
  const select = { userId: true };
  const job = await prisma.onboardingEmail.findUnique({ where, select })
    ?? await prisma.featureEmail.findUnique({ where, select });
  if (!job) return page('<p>This link is invalid or has expired.</p>', 400);
  const active = { userId: job.userId, unsubscribedAt: null };
  const pending = { userId: job.userId, status: { in: ['PENDING','RETRY'] } };
  const data = { unsubscribedAt: new Date() };
  const skip = { status: 'SKIPPED', failureCode: 'UNSUBSCRIBED' };
  await prisma.$transaction([
    prisma.onboardingEmail.updateMany({ where: active, data }),
    prisma.featureEmail.updateMany({ where: active, data }),
    prisma.onboardingEmail.updateMany({ where: pending, data: skip }),
    prisma.featureEmail.updateMany({ where: pending, data: skip }),
  ]);
  return page('<p>You are unsubscribed from Nexdo product emails.</p>');
}
