import bcrypt from 'bcryptjs';
import { randomInt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { prisma } from './db';
import { revokeAllSessions } from './session-store';
import { emailDeliveryMocked, emailProvider } from '@/providers';
import { passwordResetMessage, verifyEmailMessage } from './email/messages';

import { normalizeSignupEmail } from './signup/email-risk';
import { limitCodeSend, securityEvent, securityRef } from './signup/abuse';
import { recordPromotionEligibility } from './signup/promotion';
const nameSchema = z.string().trim().min(1).max(100);

export const CODE_TTL_MINUTES = { verify: 24 * 60, reset: 15 } as const;
const MAX_CODE_ATTEMPTS = 5;
const SEND_WINDOW_MINUTES = 15;
const MAX_SENDS_PER_WINDOW = 3;

type CodePurpose = keyof typeof CODE_TTL_MINUTES;

export function validatePassword(value: string) {
  if (value.length === 0 || Buffer.byteLength(value, 'utf8') > 72) {
    throw new Error('PASSWORD_POLICY');
  }
  return value;
}

export function normalizeEmail(value: string) {
  return normalizeSignupEmail(value);
}

function generateCode() {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

function codeExpiry(purpose: CodePurpose) {
  return new Date(Date.now() + CODE_TTL_MINUTES[purpose] * 60_000);
}

function codeLifetime(purpose: CodePurpose) {
  const minutes = CODE_TTL_MINUTES[purpose];
  return minutes % 60 === 0 ? `${minutes / 60} hours` : `${minutes} minutes`;
}

type CodeDelivery = { delivered: boolean; developmentCode?: string };

function developmentCode(code: string): Pick<CodeDelivery, 'developmentCode'> {
  return process.env.NODE_ENV !== 'production' && emailDeliveryMocked() ? { developmentCode: code } : {};
}

function codeEmail(code: string, purpose: CodePurpose) {
  return purpose === 'verify' ? verifyEmailMessage(code, codeLifetime(purpose)) : passwordResetMessage(code, codeLifetime(purpose));
}

export async function registerAccount(input: { name: string; email: string; password: string }) {
  const name = nameSchema.safeParse(input.name);
  if (!name.success) throw new Error('INVALID_ACCOUNT_INPUT');
  const email = normalizeEmail(input.email);
  const password = validatePassword(input.password);
  const passwordHash = await bcrypt.hash(password, 12);
  if (await prisma.user.findFirst({ where: { OR: [{ email }, { email: email.toLowerCase() }] } })) throw new Error('ACCOUNT_EXISTS');
  try {
    return await prisma.user.create({
      data: { name: name.data, email, passwordHash, preference: { create: {} } },
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && String(error.code) === 'P2002') throw new Error('ACCOUNT_EXISTS');
    throw error;
  }
}

export async function sendEmailVerification(user: { id: string; email: string }, sendReserved = false): Promise<CodeDelivery> {
  if (!sendReserved) await limitCodeSend(user.email, 'verify');
  const recent = await prisma.emailVerificationToken.count({
    where: { userId: user.id, createdAt: { gte: new Date(Date.now() - SEND_WINDOW_MINUTES * 60_000) } },
  });
  if (recent >= MAX_SENDS_PER_WINDOW) return { delivered: true };

  const code = generateCode();
  const codeHash = await bcrypt.hash(code, 10);
  await prisma.$transaction(async tx => {
    // Lock the account before invalidating old codes; resends cannot leave two active codes.
    await tx.user.update({ where: { id: user.id }, data: { updatedAt: new Date() } });
    await tx.emailVerificationToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: new Date() } });
    await tx.emailVerificationToken.create({ data: { userId: user.id, codeHash, expiresAt: codeExpiry('verify') } });
  });

  const delivery = await emailProvider.send({ to: user.email, ...codeEmail(code, 'verify') });
  if (delivery.status === 'FAILED') throw new Error('EMAIL_UNAVAILABLE');
  securityEvent('otp_requested', user.email);
  return { delivered: true, ...developmentCode(code) };
}

export async function requestEmailVerification(emailValue: string): Promise<CodeDelivery> {
  const email = normalizeEmail(emailValue);
  const user = await prisma.user.findFirst({ where: { OR: [{ email }, { email: email.toLowerCase() }], deletedAt: null } });
  if (!user || user.emailVerifiedAt) {
    // Keep the response timing closer to the real-account path to reduce account enumeration signals.
    await limitCodeSend(email, 'verify');
    await bcrypt.hash('000000', 10);
    return { delivered: true };
  }
  return sendEmailVerification(user);
}

// Bind OTP activation to the password-authenticated signup context. This prevents a victim
// from activating an attacker-pre-registered password merely by entering an emailed code.
export function signupProof(user: { id: string; passwordHash: string }) {
  return securityRef(`signup-context:${user.id}:${user.passwordHash}`);
}

export async function verifyEmail(emailValue: string, code: string, proof = '') {
  const email = normalizeEmail(emailValue);
  if (!/^\d{6}$/.test(code)) throw new Error('INVALID_VERIFICATION_CODE');
  const user = await prisma.user.findFirst({ where: { OR: [{ email }, { email: email.toLowerCase() }], deletedAt: null } });
  if (!user) throw new Error('INVALID_VERIFICATION_CONTEXT');
  if (!/^[a-f0-9]{64}$/.test(proof) || !timingSafeEqual(Buffer.from(proof), Buffer.from(signupProof(user)))) throw new Error('INVALID_VERIFICATION_CONTEXT');
  const token = await prisma.emailVerificationToken.findFirst({
    where: { userId: user.id, usedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
  if (!token) throw new Error('INVALID_VERIFICATION_CODE');
  // Count the attempt before comparing so concurrent guesses cannot exceed the limit.
  const counted = await prisma.emailVerificationToken.updateMany({
    where: { id: token.id, usedAt: null, expiresAt: { gt: new Date() }, attempts: { lt: MAX_CODE_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count !== 1 || !await bcrypt.compare(code, token.codeHash)) throw new Error('INVALID_VERIFICATION_CODE');
  const verifiedAt = new Date();
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.emailVerificationToken.updateMany({ where: { id: token.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: verifiedAt } });
    if (claimed.count !== 1) throw new Error('INVALID_VERIFICATION_CODE');
    await tx.user.update({ where: { id: user.id }, data: { emailVerifiedAt: user.emailVerifiedAt ?? verifiedAt } });
    await recordPromotionEligibility(user.id, tx);
  });
  securityEvent('otp_verified', email);
  securityEvent('signup_activated', email);
  return user;
}

export async function createPasswordReset(emailValue: string): Promise<CodeDelivery> {
  const email = normalizeEmail(emailValue);
  await limitCodeSend(email, 'reset');
  const user = await prisma.user.findFirst({ where: { OR: [{ email }, { email: email.toLowerCase() }], deletedAt: null } });
  if (!user) throw new Error('RESET_ACCOUNT_NOT_FOUND');

  const recent = await prisma.passwordResetToken.count({
    where: { userId: user.id, createdAt: { gte: new Date(Date.now() - SEND_WINDOW_MINUTES * 60_000) } },
  });
  if (recent >= MAX_SENDS_PER_WINDOW) return { delivered: true };

  const code = generateCode();
  const codeHash = await bcrypt.hash(code, 10);
  await prisma.$transaction(async tx => {
    await tx.user.update({ where: { id: user.id }, data: { updatedAt: new Date() } });
    await tx.passwordResetToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: new Date() } });
    await tx.passwordResetToken.create({ data: { userId: user.id, codeHash, expiresAt: codeExpiry('reset') } });
  });

  const delivery = await emailProvider.send({ to: user.email, ...codeEmail(code, 'reset') });
  if (delivery.status === 'FAILED') throw new Error('EMAIL_UNAVAILABLE');
  securityEvent('otp_requested', user.email);
  return { delivered: true, ...developmentCode(code) };
}

export async function resetPassword(input: { email: string; code: string; password: string }) {
  const email = normalizeEmail(input.email);
  const password = validatePassword(input.password);
  if (!/^\d{6}$/.test(input.code)) throw new Error('INVALID_RESET_CODE');
  const user = await prisma.user.findFirst({ where: { OR: [{ email }, { email: email.toLowerCase() }], deletedAt: null } });
  if (!user) throw new Error('INVALID_RESET_CODE');
  const token = await prisma.passwordResetToken.findFirst({
    where: { userId: user.id, usedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
  if (!token) throw new Error('INVALID_RESET_CODE');
  // Count the attempt before comparing so concurrent guesses cannot exceed the limit.
  const counted = await prisma.passwordResetToken.updateMany({
    where: { id: token.id, usedAt: null, expiresAt: { gt: new Date() }, attempts: { lt: MAX_CODE_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count !== 1 || !await bcrypt.compare(input.code, token.codeHash)) throw new Error('INVALID_RESET_CODE');
  const passwordHash = await bcrypt.hash(password, 12);
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.passwordResetToken.updateMany({ where: { id: token.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
    if (claimed.count !== 1) throw new Error('INVALID_RESET_CODE');
    await tx.emailVerificationToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: new Date() } });
    // A valid reset code proves control of the inbox, so it also verifies the email.
    // It also satisfies a reset an administrator required (passwordResetRequiredAt).
    await tx.user.update({ where: { id: user.id }, data: { passwordHash, emailVerifiedAt: user.emailVerifiedAt ?? new Date(), passwordResetRequiredAt: null } });
    // Whoever was signed in with the forgotten password is signed out everywhere.
    await revokeAllSessions(user.id, tx);
    await recordPromotionEligibility(user.id, tx);
  });
}
