import { isIP } from 'node:net';
import { z } from 'zod';
import { customLimit, isCustom, normalizeLabel, validInterest } from '@/lib/custom-interests';
import { blockedInput } from '@/lib/prompt-policy';
import type { InterestSources } from '@/lib/listen-discovery';

// Only search within public websites. Never fetch the user's URL directly.
function website(raw: string) {
  const value = raw.trim();
  if (!value || /[\s\\?#%]/u.test(value) || /\/\.\.?(?:\/|$)/.test(value)) return;
  try {
    const u = new URL(/^https?:\/\//i.test(value) ? value : 'https://' + value);
    const host = u.hostname.replace(/^www\./, '');
    if (u.username || u.password || u.port || isIP(host) || host.length > 253 ||
        !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
        /\.(local|localhost|internal|test|invalid|onion|arpa|lan|home|example)$/.test(host) ||
        !/^\/[\w./~+-]*$/.test(u.pathname) || blockedInput([host, u.pathname])) return;
    return 'https://' + host + u.pathname.replace(/\/+$/, '');
  } catch { return; }
}
export const keyword = z.string().max(100).transform(normalizeLabel).refine(k =>
  /^[\p{L}\p{N}][\p{L}\p{N}\p{M} &+.#’'()-]{1,59}$/u.test(k) && /\p{L}/u.test(k) &&
  !/www\.|\.[a-z]{2,}\b/i.test(k) && !blockedInput(k));
export const source = z.string().max(256).transform(website).pipe(z.string().max(256));
const unique = (rows: string[]) => new Set(rows).size === rows.length;
export const sourceRule = z.object({
  id: z.string().max(80).refine(id => isCustom(id) && validInterest(id)),
  urls: z.array(source).max(10).refine(unique),
  keywords: z.array(keyword).max(10).refine(rows => unique(rows.map(k => k.toLowerCase()))),
}).strict().refine(r => r.urls.length + r.keywords.length > 0 && !blockedInput([r.id, ...r.keywords].join(' ')));
export const sourceRules = z.array(sourceRule).max(customLimit).refine(rows => unique(rows.map(r => r.id)));

export function readSources(value?: string | null): InterestSources[] {
  return value ? sourceRules.parse(JSON.parse(value)) : [];
}

export function matchesKeywords(title: string, keywords: string[]) {
  const words = (v: string) => v.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);
  const tokens = new Set(words(title));
  return !keywords.length || keywords.some(k => words(k).every(w => tokens.has(w)));
}

export function matchesSource(url: URL, urls: string[]) {
  return !urls.length || urls.some(value => {
    const source = new URL(value);
    if (url.hostname !== source.hostname && !url.hostname.endsWith('.' + source.hostname)) return false;
    return source.pathname === '/' || url.pathname.replace(/\/+$/, '').startsWith(source.pathname + '/');
  });
}
