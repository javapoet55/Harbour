import { requireAdmin } from '@/server/admin-auth';
import { prisma } from '@/server/db';
import { adminApiFailure, adminJson, adminQueryRange, invalidRange } from '@/server/admin-api';
import { adminRangeEnd } from '@/lib/admin-date-range';
import { onboardingConfig } from '@/server/onboarding-policy';
export const runtime = 'nodejs';
export async function GET(request: Request) {
  try {
    await requireAdmin();
    const campaign = new URL(request.url).searchParams.get('campaign') === 'features';
    const range = adminQueryRange(request);
    if (!range) return invalidRange();
    const where = { createdAt: { gte: range.fromDate, lte: adminRangeEnd(range) } };
    const pageParam = Number(new URL(request.url).searchParams.get('page') || '1');
    if (!Number.isSafeInteger(pageParam) || pageParam < 1 || pageParam > 10000) return adminJson({ error: 'Invalid page' }, 400);
    const [groups, unsubscribed, rows] = campaign ? await Promise.all([
      prisma.featureEmail.groupBy({ by: ['status'], where, _count: { _all: true } }),
      prisma.featureEmail.count({ where: { ...where, unsubscribedAt: { not: null } } }),
      prisma.featureEmail.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (pageParam - 1) * 50, take: 50, select: {
        id: true, status: true, attempts: true, dueAt: true, nextAttemptAt: true, acceptedAt: true, createdAt: true, failureCode: true, unsubscribedAt: true,
        user: { select: { name: true, email: true } },
      } }),
    ]) : await Promise.all([
      prisma.onboardingEmail.groupBy({ by: ['status'], where, _count: { _all: true } }),
      prisma.onboardingEmail.count({ where: { ...where, unsubscribedAt: { not: null } } }),
      prisma.onboardingEmail.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (pageParam - 1) * 50, take: 50, select: {
        id: true, status: true, attempts: true, dueAt: true, nextAttemptAt: true, acceptedAt: true, createdAt: true, failureCode: true, unsubscribedAt: true,
        user: { select: { name: true, email: true } },
      } }),
    ]);

    const config = onboardingConfig();
    return adminJson({ campaign, enabled: config.enabled, reason: config.reason, counts: Object.fromEntries(groups.map(g => [g.status, g._count._all])), unsubscribed, total: groups.reduce((n,g) => n + g._count._all, 0), page: pageParam, rows });
  } catch (e) { return adminApiFailure(e); }
}
