import { z } from 'zod';

import { isValidNewPassword, PASSWORD_HINT } from './passwordPolicy';
export { MAX_PASSWORD_BYTES, MIN_PASSWORD_LETTERS, utf8Length } from './passwordPolicy';

export const CODE_LENGTH = 6;

/** Matches src/server/account-auth.ts:6 `z.string().trim().toLowerCase().email().max(254)`. */
const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, 'Enter a valid email address.')
  .refine((value) => z.string().email().safeParse(value).success, 'Enter a valid email address.');

/** Matches src/server/account-auth.ts:7 `z.string().trim().min(1).max(100)`. */
const name = z.string().trim().min(1, 'Enter your name.').max(100, 'Enter a name of 100 characters or fewer.');

const newPassword = z.string().refine(isValidNewPassword, PASSWORD_HINT);

/** Matches the `/^\d{6}$/` test the server applies before looking a code up. */
const code = z.string().regex(new RegExp(String.raw`^\d{${CODE_LENGTH}}$`), `Enter the ${CODE_LENGTH}-digit code.`);

/**
 * Sign-in requires a non-empty password, including for existing accounts.
 */
export const signInSchema = z.object({
  email,
  password: z.string().min(1, 'Enter your password.'),
});

export const signUpSchema = z
  .object({
    name,
    email,
    password: newPassword,
    confirmation: z.string(),
  })
  // RootView.swift:566 `guard password == confirmation else { localError = "The passwords do not match." }`
  .refine((values) => values.password === values.confirmation, {
    message: 'The passwords do not match.',
    path: ['confirmation'],
  });

export const verifyEmailSchema = z.object({ code });

/** Stage one of `PasswordResetView`: the email only. */
export const passwordResetRequestSchema = z.object({ email });

/** Stage two: the emailed code and the new password. */
export const passwordResetConfirmSchema = z
  .object({
    code,
    password: newPassword,
    confirmation: z.string(),
  })
  .refine((values) => values.password === values.confirmation, {
    message: 'The passwords do not match.',
    path: ['confirmation'],
  });

export type SignInValues = z.infer<typeof signInSchema>;
export type SignUpValues = z.infer<typeof signUpSchema>;
export type VerifyEmailValues = z.infer<typeof verifyEmailSchema>;
export type PasswordResetRequestValues = z.infer<typeof passwordResetRequestSchema>;
export type PasswordResetConfirmValues = z.infer<typeof passwordResetConfirmSchema>;

/** `VerificationCode.sanitized` (ios/Sources/NexdoCore/EmailVerification.swift:30–32). */
export function sanitizeCode(value: string): string {
  return value.replace(/[^0-9]/g, '').slice(0, CODE_LENGTH);
}

/** `VerificationCode.isComplete` (ios/Sources/NexdoCore/EmailVerification.swift:33–35). */
export function isCodeComplete(value: string): boolean {
  return new RegExp(String.raw`^\d{${CODE_LENGTH}}$`).test(value);
}
