import { POST } from '@/app/api/onboarding/unsubscribe/route';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/server/db';
import { emailProvider } from '@/providers';
import { runFeatureEmail } from './onboarding-feature';
import { onboardingSchedule, DAY } from './onboarding-policy';

describe('one-time feature campaign', () => {
  const ids: string[] = [];
  afterEach(async () => {
    vi.restoreAllMocks(); vi.unstubAllGlobals();
    await prisma.featureLaunch.deleteMany();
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
    const now = new Date('2026-12-18T13:00Z');
    const makeUser = async (verified: boolean, enabled: boolean, signup: Date) => {
      const user = await prisma.user.create({ data: { createdAt:signup, name:'Test', email: 'onboarding-' + crypto.randomUUID() + '@example.com', passwordHash:'not-a-password', emailVerifiedAt:verified?signup:null, preference:{create:{emailEnabled:enabled}}, onboardingEmail:{create:onboardingSchedule(signup)} } });
      ids.push(user.id);
      return user;
    };
    const old = new Date(+now-DAY);
    const user = await makeUser(true,true,old);
    await makeUser(false,true,old);
    await makeUser(true,false,old);
    await makeUser(true,true,now);
    const opted = await makeUser(true,true,old);
    await prisma.onboardingEmail.update({where:{userId:opted.id},data:{unsubscribedAt:old}});
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json({messages:[{msg_id:'test.x',status:'delivered',to_email:user.email}]})));
    await Promise.all([runFeatureEmail(now),runFeatureEmail(now)]);
    await makeUser(true,true,old);
    await runFeatureEmail(now);
    const calls = send.mock.calls.filter(([m])=>m.to===user.email);
    expect(calls).toHaveLength(1);
    expect(await prisma.featureEmail.count({where:{userId:{in:ids}}})).toBe(1);
    expect((await prisma.featureEmail.findUniqueOrThrow({where:{userId:user.id}})).status).toBe('DELIVERED');
    const token = calls[0][0].text.match(/token=([a-f0-9]{64})/)![1];
    await POST(new Request('https://example.com',{method:'POST',body:new URLSearchParams({token})}));
    expect((await prisma.onboardingEmail.findUniqueOrThrow({where:{userId:user.id}})).unsubscribedAt).toBeTruthy();
  });
});
