import { describe, it, expect } from 'vitest';
import { DAY, onboardingSchedule, onboardingConfig, outcome, validToken, newToken, tokenHash } from './onboarding-policy';
import { renderOnboardingEmail } from './email/onboarding';
describe('onboarding email policies', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  it('is due exactly one hour after signup and expires after seven days', () => {
    const schedule = onboardingSchedule(now);
    expect(schedule.dueAt.toISOString()).toBe('2026-12-15T13:00:00.000Z');
    expect(schedule.nextAttemptAt).toEqual(schedule.dueAt);
    expect(+schedule.expiresAt).toBe(+now + 7 * DAY);
  });
  it('defaults off, blocks nonproduction and requires a configured mailing address and sender', () => {
    const env = { RAILWAY_ENVIRONMENT_ID: 'ae671585-c210-4f49-b8f8-9047e9f38182', NEXDO_ONBOARDING_EMAIL_ENABLED: 'true', SENDGRID_API_KEY:'test', EMAIL_FROM_ADDRESS:'test@example.com', NEXDO_ONBOARDING_MAILING_ADDRESS:'123 Example Street, Example City' };
    expect(onboardingConfig({}).enabled).toBe(false);
    expect(onboardingConfig({...env, RAILWAY_ENVIRONMENT_ID:'staging'}).enabled).toBe(false);
    expect(onboardingConfig({...env, NEXDO_ONBOARDING_MAILING_ADDRESS:''}).enabled).toBe(false);
    expect(onboardingConfig({...env, NEXDO_ONBOARDING_MAILING_ADDRESS:'support@nexdoai.com'}).enabled).toBe(false);
    expect(onboardingConfig({...env, SENDGRID_API_KEY:''}).enabled).toBe(false);
    expect(onboardingConfig(env).enabled).toBe(true);
  });
  it('allows bounded 429 retries, but never retries ambiguous outcomes', () => {
    expect(outcome({id:'ok',status:'SENT'},1,now).status).toBe('ACCEPTED');
    expect(outcome({id:'',status:'FAILED',providerStatus:429},1,now).status).toBe('RETRY');
    expect(outcome({id:'',status:'FAILED',providerStatus:429},3,now).status).toBe('FAILED');
    expect(outcome({id:'',status:'FAILED',providerStatus:500},1,now).status).toBe('UNCERTAIN');
    expect(outcome({id:'',status:'FAILED',errorCode:'TIMEOUT'},1,now).status).toBe('UNCERTAIN');
  });
  it('renders escaped personalized content, neutral review request, mailing address and unsubscribe link', () => {
    const token = newToken();
    expect(validToken(token)).toBe(true);
    expect(tokenHash(token)).not.toBe(token);
    const email = renderOnboardingEmail('<script> name', 'Example & Co', token);
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('Example &amp; Co');
    expect(email.text).toContain('Review NexDo on the App Store');
    expect(email.html).toContain('6812225981');
    expect(email.text).toContain('/api/onboarding/unsubscribe?token='+token);
  });
});
