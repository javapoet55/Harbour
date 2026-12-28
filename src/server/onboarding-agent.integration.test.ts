import { afterEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/server/db';
import { emailProvider } from '@/providers';
import { runOnboardingEmails } from './onboarding-agent';
import { onboardingSchedule } from './onboarding-policy';

describe('durable onboarding worker', () => {
  const ids: string[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await prisma.user.deleteMany({ where: { id: { in: ids.splice(0) } } });
  });
  it('does not send early, does not duplicate under concurrent ticks, and respects verification/preferences', async () => {
    vi.stubEnv('RAILWAY_ENVIRONMENT_ID','ae671585-c210-4f49-b8f8-9047e9f38182');
    vi.stubEnv('NEXDO_ONBOARDING_EMAIL_ENABLED','true');
    vi.stubEnv('NEXDO_ONBOARDING_MAILING_ADDRESS','123 Example Street, Example City');
    vi.stubEnv('SENDGRID_API_KEY','test-no-network');
    vi.stubEnv('EMAIL_FROM_ADDRESS','test@example.com');
    const send = vi.spyOn(emailProvider,'send').mockResolvedValue({ id:'test', status:'SENT' });
    const now = new Date();
    const makeUser = async (verified: boolean, enabled: boolean, signup: Date) => {
      const user = await prisma.user.create({ data: { name:'Test', email: 'onboarding-' + crypto.randomUUID() + '@example.com', passwordHash:'not-a-password', emailVerifiedAt:verified?now:null, preference:{create:{emailEnabled:enabled}}, onboardingEmail:{create:onboardingSchedule(signup)} } });
      ids.push(user.id);
      return user;
    };
    const oneHourAgo = new Date(+now - 60 * 60_000);
    const due = await makeUser(true, true, oneHourAgo);
    const early = await makeUser(true, true, new Date(+oneHourAgo + 1));
    const unverified = await makeUser(false,true,oneHourAgo);
    const disabled = await makeUser(true,false,oneHourAgo);
    await Promise.all([runOnboardingEmails(now),runOnboardingEmails(now)]);
    expect(send.mock.calls.filter(([msg])=>msg.to===due.email)).toHaveLength(1);
    expect(send.mock.calls.filter(([msg])=>[early.email,unverified.email,disabled.email].includes(msg.to))).toHaveLength(0);
    const state = async (id:string) => (await prisma.onboardingEmail.findUniqueOrThrow({where:{userId:id}})).status;
    expect(await state(due.id)).toBe('ACCEPTED');
    expect(await state(early.id)).toBe('PENDING');
    expect(await state(unverified.id)).toBe('PENDING');
    expect(await state(disabled.id)).toBe('SKIPPED');

    await runOnboardingEmails(new Date(+now + 1));
    expect(send.mock.calls.filter(([msg]) => msg.to === early.email)).toHaveLength(1);
    expect(send.mock.calls.filter(([msg]) => msg.to === due.email)).toHaveLength(1);
  });
});
