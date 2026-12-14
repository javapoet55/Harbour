import 'server-only';
import { isIP } from 'node:net';

/** Browser mutations must come from this admin domain. Missing or malformed origins fail closed. */
export function sameOrigin(request: Request) {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host') ?? new URL(request.url).host;
  try {
    const url = new URL(origin ?? '');
    return ['https:', 'http:'].includes(url.protocol) && url.host === host;
  } catch { return false; }
}

type HeaderReader = Pick<Headers, 'get'>;

/**
 * The visitor's address, or null when it cannot be read. It is taken from the header the hosting edge
 * sets itself: ADMIN_TRUSTED_IP_HEADER, default X-Real-IP (what Railway's edge sends). The first
 * X-Forwarded-For entry is whatever the caller typed, so it is used only when that header is absent
 * (local development, a host that sets nothing else); limits and security records keyed on it can then
 * be dodged, which is why the trusted header comes first.
 */
export function clientIpFromHeaders(headers: HeaderReader, env: Record<string, string | undefined> = process.env) {
  const trusted = headers.get(env.ADMIN_TRUSTED_IP_HEADER?.trim() || 'x-real-ip')?.trim() ?? '';
  if (isIP(trusted)) return trusted;
  const first = headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? '';
  return isIP(first) ? first : null;
}

export const clientIp = (request: Request) => clientIpFromHeaders(request.headers);

/** The visitor's browser, forwarded to the backend so security records can name the device. */
export const clientUserAgent = (headers: HeaderReader) => headers.get('user-agent')?.slice(0, 400) || null;
