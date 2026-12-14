import { recordSecurityEvent } from './events';
import type { SecurityContext } from './refs';

// Turns a browser's Content Security Policy report into one folded security event. Reports are sent by
// anyone's browser without signing in, so nothing in them is trusted: only a few short, well-formed
// fields are kept, and URLs are cut down to their origin and path (query strings can hold personal data).

const MAX_REPORT_BYTES = 16 * 1024;

function place(value: unknown) {
  if (typeof value !== 'string' || !value) return null;
  if (/^(inline|eval|data|blob|self|wasm-eval|about)$/i.test(value)) return value.toLowerCase();
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? `${url.origin}${url.pathname}`.slice(0, 160) : `${url.protocol.slice(0, 20)}`;
  } catch { return null; }
}
const directive = (value: unknown) => (typeof value === 'string' && /^[a-z-]{3,40}/.test(value) ? value.match(/^[a-z-]{3,40}/)![0] : null);

/** The fields of a report in either format browsers send: the older "csp-report" object or the Reporting API list. */
export function parseCspReport(text: string) {
  if (!text || text.length > MAX_REPORT_BYTES) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return null; }
  const first = Array.isArray(parsed) ? parsed.find((entry) => entry && typeof entry === 'object' && (entry as { type?: unknown }).type === 'csp-violation') : parsed;
  if (!first || typeof first !== 'object') return null;
  const legacy = (first as Record<string, unknown>)['csp-report'];
  const body = (legacy && typeof legacy === 'object' ? legacy : (first as Record<string, unknown>).body) as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object') return null;
  const violated = directive(body['effective-directive'] ?? body.effectiveDirective ?? body['violated-directive']);
  if (!violated) return null;
  return {
    directive: violated,
    blocked: place(body['blocked-uri'] ?? body.blockedURL) ?? 'unknown',
    page: place(body['document-uri'] ?? body.documentURL) ?? 'unknown',
    reportOnly: body.disposition === 'report',
  };
}

export async function recordCspReport(text: string, options: { app: 'web' | 'admin'; request?: Request; context?: SecurityContext }) {
  const report = parseCspReport(text);
  if (!report) return false;
  await recordSecurityEvent({
    type: 'csp.violation', outcome: report.reportOnly ? 'info' : 'blocked', severity: 'warn', request: options.request, context: options.context,
    route: report.page, detail: { app: options.app, directive: report.directive, blocked: report.blocked, reportOnly: report.reportOnly },
    fold: { key: `${options.app}:${report.directive}:${report.blocked}:${report.page}`, windowMs: 60 * 60_000 },
  });
  return true;
}
