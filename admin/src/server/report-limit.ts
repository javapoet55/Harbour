import 'server-only';

// Limits Content Security Policy reports per visitor before they are forwarded to the backend.
// Per instance and in memory only, like the sign-in limit beside it.
const WINDOW_MS = 15 * 60_000;
export const CSP_REPORTS_PER_IP = 20;
const MAX_TRACKED = 2_000;
const seen = new Map<string, number[]>();

export function allowCspReport(ip: string | null, now = Date.now()) {
  const key = ip ?? 'unknown';
  const recent = (seen.get(key) ?? []).filter((time) => time > now - WINDOW_MS);
  if (recent.length >= CSP_REPORTS_PER_IP) { seen.set(key, recent); return false; }
  recent.push(now);
  seen.delete(key);
  seen.set(key, recent);
  if (seen.size > MAX_TRACKED) seen.delete(seen.keys().next().value!);
  return true;
}

export function resetCspReportLimit() { seen.clear(); }
