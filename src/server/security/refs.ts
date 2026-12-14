import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import { sessionSigningKey } from '@/server/session-key';

// How security records name an address, an account and a device without holding the sensitive value.
//
// An address is stored twice: as a keyed hash (ipRef), so "everything this address did" and "block this
// address" work without the address itself, and as a masked hint (ipHint) a person can recognise. The
// full address is kept in the hint only when SECURITY_EVENTS_FULL_IP=true. An email address is stored
// only as a keyed hash (accountRef). Hashes are keyed with SIGNUP_ABUSE_SECRET, the secret meant to stay
// the same when the session secret is rotated, and with the session secret only where that is not set.
// Changing the key in use starts new references: older rows stop grouping with new ones and existing
// address blocks stop matching.

function referenceKey() {
  const stable = process.env.SIGNUP_ABUSE_SECRET;
  return stable && stable.length >= 32 ? stable : sessionSigningKey();
}
const keyed = (kind: string, value: string) => createHmac('sha256', referenceKey()).update(`security:${kind}:${value}`).digest('hex').slice(0, 32);

export const ipRefFor = (address: string) => `ip_${keyed('ip', address)}`;
export const accountRefFor = (email: string) => `acct_${keyed('email', email.trim().toLowerCase().slice(0, 254))}`;

/** One form per client: IPv4 as written, IPv6 as its /64 (one customer line), so cheap rotation does not help. */
export function normalizeAddress(raw: string | null | undefined) {
  const value = raw?.trim() ?? '';
  const family = isIP(value);
  if (!family) return null;
  if (family === 4) return value;
  const canonical = new URL(`http://[${value}]/`).hostname.slice(1, -1);
  const [head, tail] = canonical.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = canonical.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).join(':')}::/64`;
}

/** What an administrator reads: 203.0.113.x, or the first 48 bits of an IPv6 address. */
export function ipHintFor(address: string, env: Record<string, string | undefined> = process.env) {
  if (env.SECURITY_EVENTS_FULL_IP === 'true') return address;
  if (address.includes(':')) return `${address.split(':').slice(0, 3).join(':')}::/48`;
  return `${address.split('.').slice(0, 3).join('.')}.x`;
}

/** A short device description from the user agent, e.g. "Chrome · Windows". Never the user agent itself. */
export function deviceLabel(userAgent: string | null | undefined) {
  const ua = userAgent?.slice(0, 400) ?? '';
  if (!ua) return null;
  const system = /iPhone/i.test(ua) ? 'iPhone' : /iPad/i.test(ua) ? 'iPad' : /Android/i.test(ua) ? 'Android'
    : /Macintosh|Mac OS X/i.test(ua) ? 'Mac' : /Windows/i.test(ua) ? 'Windows' : /CrOS/i.test(ua) ? 'ChromeOS' : /Linux/i.test(ua) ? 'Linux' : null;
  const client = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) && /Version\//.test(ua) ? 'Safari'
    : /CFNetwork|Darwin/i.test(ua) ? 'iOS app' : /okhttp|Expo|ReactNative|Dalvik/i.test(ua) ? 'Android app'
    : /curl|python|node|axios|go-http|java|wget|postman|bot|spider|crawl/i.test(ua) ? 'Script' : system ? 'App' : 'Other';
  const mobileApp = client === 'iOS app' || client === 'Android app';
  return (system && !mobileApp ? `${client} · ${system}` : client).slice(0, 60);
}

export type SecurityContext = { ipRef: string | null; ipHint: string | null; device: string | null };
export const NO_CONTEXT: SecurityContext = { ipRef: null, ipHint: null, device: null };

export function contextForAddress(raw: string | null | undefined, userAgent?: string | null): SecurityContext {
  const address = normalizeAddress(raw);
  return { ipRef: address ? ipRefFor(address) : null, ipHint: address ? ipHintFor(address) : null, device: deviceLabel(userAgent) };
}

/**
 * The client behind a request to the main app. The address is read only from AUTH_TRUSTED_IP_HEADER, the
 * header the hosting edge overwrites (the same one the sign-in limits use); a caller-chosen forwarding
 * chain is never trusted. Without that setting the address is unknown.
 */
export function contextFromHeaders(headers: Pick<Headers, 'get'>, env: Record<string, string | undefined> = process.env): SecurityContext {
  const header = env.AUTH_TRUSTED_IP_HEADER;
  return contextForAddress(header ? headers.get(header) : null, headers.get('user-agent'));
}

/** The context of the request being handled: from the Request when the caller has it, else from Next. */
export async function currentSecurityContext(request?: Request | null): Promise<SecurityContext> {
  try {
    if (request) return contextFromHeaders(request.headers);
    const { headers } = await import('next/headers');
    return contextFromHeaders(await headers());
  } catch {
    return NO_CONTEXT; // Outside a request (a worker, a script) or before the session secret is configured.
  }
}
