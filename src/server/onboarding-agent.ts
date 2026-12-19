import { prisma } from '@/server/db';
import { emailProvider } from '@/providers';
import { newToken, tokenHash, onboardingConfig, outcome } from './onboarding-policy';
import { renderOnboardingEmail, ONBOARDING_SUBJECT } from './email/onboarding';

export async function runOnboardingEmails(now = new Date()) {
  const config = onboardingConfig();
  if (!config.enabled) return { enabled: false, processed: 0 };
  const pending = ['PENDING', 'RETRY'];
  await prisma.onboardingEmail.updateMany({ where: { status: 'SENDING', claimedAt: { lt: new Date(+now - 10 * 60_000) } }, data: { status: 'UNCERTAIN', failureCode: 'STALE_CLAIM' } });
  await prisma.onboardingEmail.updateMany({ where: { status: { in: pending }, expiresAt: { lte: now } }, data: { status: 'SKIPPED', failureCode: 'EXPIRED' } });
  const jobs = await prisma.onboardingEmail.findMany({
    where: { status: { in: pending }, dueAt: { lte: now }, nextAttemptAt: { lte: now }, expiresAt: { gt: now } },
    orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }], take: 12,
  });
  // Multiple instances may select the same job. Only the atomic status transition wins.
  await Promise.all(jobs.map(async job => {
    const token = newToken();
    const claim = await prisma.onboardingEmail.updateMany({ where: { id: job.id, status: job.status, attempts: job.attempts, nextAttemptAt: { lte: now }, unsubscribedAt: null }, data: { status: 'SENDING', claimedAt: now, unsubscribeTokenHash: tokenHash(token) } });
    if (!claim.count) return;
    const current = await prisma.onboardingEmail.findUnique({ where: { id: job.id }, include: { user: { include: { preference: true } } } });
    if (!current || current.status !== 'SENDING') return;
    const finish = (data: Parameters<typeof prisma.onboardingEmail.updateMany>[0]['data']) => prisma.onboardingEmail.updateMany({ where: { id: job.id, status: 'SENDING', claimedAt: now }, data });
    if (current.unsubscribedAt || current.user.deletedAt || current.user.preference?.emailEnabled !== true) {
      await finish({ status: 'SKIPPED', failureCode: 'EMAIL_DISABLED_OR_ACCOUNT_INACTIVE' }); return;
    }
    if (!current.user.emailVerifiedAt) {
      await finish({ status: 'PENDING', nextAttemptAt: new Date(+now + 60 * 60_000), failureCode: 'AWAITING_VERIFICATION' }); return;
    }
    if (!onboardingConfig().enabled) {
      await finish({ status: job.status, nextAttemptAt: new Date(+now + 60_000) }); return;
    }
    const message = renderOnboardingEmail(current.user.name, config.address, token);
    const started = await prisma.onboardingEmail.updateMany({ where: { id: job.id, status: 'SENDING', claimedAt: now, unsubscribedAt: null }, data: { attempts: { increment: 1 } } });
    if (!started.count) return;
    try {
      const result = await emailProvider.send({ to: current.user.email, subject: ONBOARDING_SUBJECT, ...message, signal: AbortSignal.timeout(20_000) });
      await finish(outcome(result, job.attempts + 1, new Date()));
    } catch {
      // A transport interruption may have occurred after SendGrid accepted the message. Never replay.
      await finish({ status: 'UNCERTAIN', failureCode: 'PROVIDER_OUTCOME_UNKNOWN' });
    }
  }));
  return { enabled: true, processed: jobs.length };
}
