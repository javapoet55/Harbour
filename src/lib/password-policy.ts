export const MIN_PASSWORD_LENGTH = 15;
export const MAX_PASSWORD_BYTES = 72;
export const PASSWORD_HINT = `Use at least ${MIN_PASSWORD_LENGTH} characters, excluding spaces at either end (${MAX_PASSWORD_BYTES} bytes maximum).`;

// New passwords only. Count Unicode code points, not UTF-16 units. Never
// alter the value we hash; bcrypt must receive all bytes, including spaces.
export function isValidNewPassword(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_PASSWORD_BYTES
    && Array.from(value.replace(/^[\s\u0085\u200B]+|[\s\u0085\u200B]+$/g, '')).length >= MIN_PASSWORD_LENGTH
    && new TextEncoder().encode(value).length <= MAX_PASSWORD_BYTES;
}

export function validatePassword(value: unknown): string {
  if (!isValidNewPassword(value)) throw new Error('PASSWORD_POLICY');
  return value;
}
