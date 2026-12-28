import { createHash, randomBytes } from 'node:crypto';
import type { EmailSendResult } from '@/providers/types';

const HOUR = 60 * 60_000;
export const DAY = 24 * HOUR;
export const APP_STORE_URL = 'https://apps.apple.com/us/app/nexdo-ai-planner/id6812225981';
export const ONBOARDING_ORIGIN = 'https://app.nexdoapp.com';
export const MAX_ATTEMPTS = 3;
export const onboardingSchedule = (now = new Date()) => {
  const dueAt = new Date(+now + HOUR);
  return { dueAt, nextAttemptAt: dueAt, expiresAt: new Date(+now + 7 * DAY) };
};
export function onboardingConfig(env: Record<string, string | undefined> = process.env) {
  const address = env.NEXDO_ONBOARDING_MAILING_ADDRESS?.trim() || '';
  const reason = env.RAILWAY_ENVIRONMENT_ID !== 'ae671585-c210-4f49-b8f8-9047e9f38182' ? 'Not the production environment'
    : env.NEXDO_ONBOARDING_EMAIL_ENABLED !== 'true' ? 'Sending disabled by configuration'
    : address.length < 10 || address.length > 500 || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) ? 'Business mailing address required'
    : !env.SENDGRID_API_KEY?.trim() || !(env.EMAIL_FROM_ADDRESS?.trim() || env.SENDGRID_FROM_EMAIL?.trim()) ? 'Email provider or sender not configured'
    : null;
  return { enabled: reason === null, reason, address };
}
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export const validToken = (token: unknown): token is string => typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);
export const newToken = () => randomBytes(32).toString('hex');

export function outcome(result: EmailSendResult, attempts: number, now: Date) {
  if (result.status === 'SENT') return { status: 'ACCEPTED', acceptedAt: now, providerMessageId: result.id, failureCode: null };
  if (result.providerStatus === 429 && attempts < MAX_ATTEMPTS) return { status: 'RETRY', nextAttemptAt: new Date(+now + attempts * 15 * 60_000), failureCode: 'HTTP_429' };
  if (result.providerStatus && result.providerStatus >= 400 && result.providerStatus < 500) return { status: 'FAILED', failureCode: 'HTTP_' + result.providerStatus };
  if (result.errorCode === 'sender_not_configured') return { status: 'FAILED', failureCode: 'SENDER_NOT_CONFIGURED' };
  return { status: 'UNCERTAIN', failureCode: 'PROVIDER_OUTCOME_UNKNOWN' };
}
