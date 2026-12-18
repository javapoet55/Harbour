export const MIN_PASSWORD_LETTERS = 6;
export const MAX_PASSWORD_BYTES = 72;
export const PASSWORD_HINT = `Use at least ${MIN_PASSWORD_LETTERS} letters. Numbers, symbols, and spaces don’t count.`;

// Only new passwords are checked. Count Unicode letters without altering
// the original value, including spaces, that bcrypt will receive.
export function newPasswordIssue(value: string): string | null {
  if (value.length > MAX_PASSWORD_BYTES || new TextEncoder().encode(value).length > MAX_PASSWORD_BYTES) {
    return `Shorten your password to ${MAX_PASSWORD_BYTES} bytes or fewer.`;
  }
  const letters = value.match(/\p{L}/gu)?.length ?? 0;
  if (letters === 0) return PASSWORD_HINT;
  const missing = MIN_PASSWORD_LETTERS - letters;
  if (missing <= 0) return null;
  return `Add ${missing} more ${missing === 1 ? 'letter' : 'letters'}. Numbers, symbols, and spaces don’t count.`;
}

export function isValidNewPassword(value: unknown): value is string {
  return typeof value === 'string' && newPasswordIssue(value) === null;
}

export function validatePassword(value: unknown): string {
  if (!isValidNewPassword(value)) throw new Error('PASSWORD_POLICY');
  return value;
}
