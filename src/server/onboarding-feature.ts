import { prisma } from '@/server/db';
import { emailProvider } from '@/providers';
import { renderEmail } from './email/template';
import { DAY, ONBOARDING_ORIGIN, newToken, tokenHash, onboardingConfig, outcome } from './onboarding-policy';

const id = 'features-dec18-2026';
const cutoff = new Date('2026-12-18T12:39:00Z');
const end = new Date(+cutoff + DAY);
const subject = 'New in NexDo: Listen to articles and manage AI tasks';
const digest = (email: string) => tokenHash(email.trim().toLowerCase());
function message(name: string, address: string, token: string) {
  return renderEmail({
    heading: 'Turn your reading list into a playlist',
    preheader: 'Try NexDo Listen, review AI actions and keep your calendars in sync.',
    intro: 'Hi ' + (name.trim().split(/\s+/)[0]?.slice(0, 60) || 'there') + ', have an article you keep meaning to read? Paste its link into NexDo Listen and take it on your next walk.',
    sections: [{ title: 'Three things to try in NexDo', items: [
      'Listen to an article as a podcast, or explore Daily Picks for something new.',
      'Open the AI Execution Center to see what’s finished and what needs your approval.',
      'Edit a linked event in NexDo or Google Calendar and keep the change in sync.',
    ] }],
    action: { label: 'Try NexDo Listen', url: ONBOARDING_ORIGIN + '/listen' },
    body: ['We’d love to hear what you think. Reach us at support@nexdoai.com.'],
    footerNote: 'You’re receiving this one-time product update because you have a NexDo account.',
    supportAddress: 'support@nexdoai.com',
    productFooter: { mailingAddress: address, unsubscribeUrl: ONBOARDING_ORIGIN + '/api/onboarding/unsubscribe?token=' + token },
  });
}

async function snapshot(now: Date) {
  if (await prisma.featureLaunch.findUnique({ where: { id } })) return;
  await prisma.$transaction(async tx => {
    // The marker and the entire audience commit together, including an empty audience.
    await tx.featureLaunch.create({ data: { id } });
    const users = await tx.user.findMany({
      where: { createdAt: { lte: cutoff }, deletedAt: null, emailVerifiedAt: { lte: cutoff }, preference: { emailEnabled: true },
        OR: [{ onboardingEmail: null }, { onboardingEmail: { unsubscribedAt: null } }] },
      select: { id: true, email: true },
    });
    const unique = new Map(users.map(u => [digest(u.email), u.id]));
    const data = Array.from(unique, ([recipientHash, userId]) => ({ recipientHash, userId, dueAt: now, expiresAt: end, nextAttemptAt: now }));
    for (let i = 0; i < data.length; i += 500) await tx.featureEmail.createMany({ data: data.slice(i, i + 500) });
    return data.length;
  }).then(total => console.info(id, 'eligible', total)).catch(async error => {
    if (!(await prisma.featureLaunch.findUnique({ where: { id } }))) throw error;
  });
}

// Correlate the SendGrid submission ID with the full message ID. A missing
// activity permission or absent event must never imply delivery.
async function reconcile(now: Date) {
  const waiting = { status: 'ACCEPTED', nextAttemptAt: { lte: now } };
  if (!await prisma.featureEmail.count({ where: waiting })) return;
  const query = new URLSearchParams({ limit: '1000', query: 'subject="' + subject + '"' });
  const response = await fetch('https://api.sendgrid.com/v3/messages?' + query, {
    headers: { Authorization: 'Bearer ' + process.env.SENDGRID_API_KEY }, cache: 'no-store', signal: AbortSignal.timeout(5000),
  }).catch(() => null);
  const messages: { msg_id: string; status: string; to_email: string }[] = response?.ok ? (await response.json()).messages ?? [] : [];
  for (const m of messages) {
    if (!m.msg_id || !m.to_email || !['delivered','not_delivered'].includes(m.status)) continue;
    await prisma.featureEmail.updateMany({
      where: { status: 'ACCEPTED', providerMessageId: m.msg_id.split('.')[0], recipientHash: digest(m.to_email) },
      data: { status: m.status.toUpperCase(), failureCode: null },
    });
  }
  await prisma.featureEmail.updateMany({ where: waiting, data: {
    nextAttemptAt: new Date(+now + (response?.ok ? 10 : 60) * 60_000),
    failureCode: response?.ok ? null : 'ACTIVITY_' + (response?.status ?? 'UNAVAILABLE'),
  } });
}

export async function runFeatureEmail(now = new Date()) {
  const config = onboardingConfig();
  if (!config.enabled || now < cutoff || +now > +end + 7 * DAY) return;
  if (now < end) await snapshot(now);
  const table = prisma.featureEmail;
  const pending = { in: ['PENDING', 'RETRY'] };
  await table.updateMany({ where: { status: 'SENDING', claimedAt: { lt: new Date(+now - 600_000) } }, data: { status: 'UNCERTAIN', failureCode: 'STALE_CLAIM' } });
  await table.updateMany({ where: { status: pending, expiresAt: { lte: now } }, data: { status: 'SKIPPED', failureCode: 'EXPIRED' } });
  const jobs = await table.findMany({ where: { status: pending, nextAttemptAt: { lte: now }, expiresAt: { gt: now } }, take: 12, orderBy: { id: 'asc' } });
  await Promise.all(jobs.map(async job => {
    const token = newToken();
    const claim = await table.updateMany({ where: { id: job.id, status: job.status, attempts: job.attempts, unsubscribedAt: null },
      data: { status: 'SENDING', claimedAt: now, unsubscribeTokenHash: tokenHash(token) } });
    if (!claim.count) return;
    const where = { id: job.id, status: 'SENDING', claimedAt: now };
    const user = await prisma.user.findUniqueOrThrow({ where: { id: job.userId }, select: { email: true, name: true } });
    const started = digest(user.email) === job.recipientHash && await table.updateMany({
      where: { ...where, unsubscribedAt: null, user: { deletedAt: null, email: user.email, emailVerifiedAt: { lte: cutoff },
        preference: { emailEnabled: true }, OR: [{ onboardingEmail: null }, { onboardingEmail: { unsubscribedAt: null } }] } },
      data: { attempts: { increment: 1 } },
    });
    if (!started || !started.count) {
      await table.updateMany({ where, data: { status: 'SKIPPED', failureCode: 'NO_LONGER_ELIGIBLE' } });
      return;
    }
    try {
      const result = await emailProvider.send({ to: user.email, subject, ...message(user.name, config.address, token), signal: AbortSignal.timeout(20000) });
      await table.updateMany({ where, data: outcome(result, job.attempts + 1, now) });
    } catch {
      await table.updateMany({ where, data: { status: 'UNCERTAIN', failureCode: 'PROVIDER_OUTCOME_UNKNOWN' } });
    }
  }));
  await reconcile(now);
  if (jobs.length) console.info(id, await table.groupBy({ by: ['status'], _count: true }));
  return { processed: jobs.length };
}
