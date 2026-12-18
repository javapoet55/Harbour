// Keep in sync with src/lib/password-policy.ts. Expo builds independently of the web app.
export const MIN_PASSWORD_LETTERS = 6;
export const MAX_PASSWORD_BYTES = 72;
export const PASSWORD_HINT = `Use at least ${MIN_PASSWORD_LETTERS} letters. Numbers, symbols, and spaces don’t count.`;

// Only new passwords are checked. Count Unicode letters without altering
// the original value, including spaces, that bcrypt will receive.
export function newPasswordIssue(value: string): string | null {
  if (value.length > MAX_PASSWORD_BYTES || utf8Length(value) > MAX_PASSWORD_BYTES) {
    return `Shorten your password to ${MAX_PASSWORD_BYTES} bytes or fewer.`;
  }
  const letters = value.match(/\p{L}/gu)?.length ?? 0;
  if (letters === 0) return PASSWORD_HINT;
  const missing = MIN_PASSWORD_LETTERS - letters;
  if (missing <= 0) return null;
  return `Add ${missing} more ${missing === 1 ? 'letter' : 'letters'}. Numbers, symbols, and spaces don’t count.`;
}

export function isValidNewPassword(value: string): boolean {
  return newPasswordIssue(value) === null;
}

export function utf8Length(value: string): number {
  let bytes = 0;
  for (const character of value) {
    const point = character.codePointAt(0) ?? 0;
    if (point < 0x80) bytes += 1;
    else if (point < 0x800) bytes += 2;
    else if (point < 0x10000) bytes += 3;
    else bytes += 4;
  }
  return bytes;
}
