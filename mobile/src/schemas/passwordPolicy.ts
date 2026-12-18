// Keep in sync with src/lib/password-policy.ts. Expo builds independently of the web app.
export const MIN_PASSWORD_LENGTH = 15;
export const MAX_PASSWORD_BYTES = 72;
export const PASSWORD_HINT = `Use at least ${MIN_PASSWORD_LENGTH} characters, excluding spaces at either end (${MAX_PASSWORD_BYTES} bytes maximum).`;

// New passwords only. Count Unicode code points, not UTF-16 units. Never
// alter the value we hash; bcrypt must receive all bytes, including spaces.
export function isValidNewPassword(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_PASSWORD_BYTES
    && Array.from(value.replace(/^[\s\u0085\u200B]+|[\s\u0085\u200B]+$/g, '')).length >= MIN_PASSWORD_LENGTH
    && utf8Length(value) <= MAX_PASSWORD_BYTES;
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
