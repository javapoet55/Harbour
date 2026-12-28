import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_STORE_URL, newToken, ONBOARDING_ORIGIN } from '../onboarding-policy';
import { ONBOARDING_SUBJECT, renderOnboardingEmail } from './onboarding';

describe('signup follow-up', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('keeps the approved copy, destinations and account-specific opt-out in both formats', () => {
    vi.stubEnv('EMAIL_SUPPORT_ADDRESS', 'help@example.com');
    const token = newToken();
    const url = ONBOARDING_ORIGIN + '/api/onboarding/unsubscribe?token=' + token;
    const { text, html } = renderOnboardingEmail('  Sri Kumar ', '123 Main St, Example City', token);
    expect(ONBOARDING_SUBJECT).toBe('Welcome to NexDo! Let’s make your day easier ✨');
    expect(html).toContain('Plan by voice, shop together, and listen on the go.');
    for (const body of [html, text]) {
      for (const part of ['Welcome, Sri!', 'Plan your day by voice', 'Schedule lunch with Maya on Friday at noon.',
        'Shop together', 'Listen on the go', 'Open NexDo', APP_STORE_URL, 'help@example.com', '123 Main St, Example City', url]) {
        expect(body).toContain(part);
      }
      expect(body).not.toContain('Kumar');
      expect(body.split(token)).toHaveLength(2);
    }
    expect(html).toContain('href="' + ONBOARDING_ORIGIN + '"');
    expect(html).toContain('href="' + url + '"');
    expect(html).toContain('href="mailto:help@example.com"');
    expect(renderOnboardingEmail('   ', 'Address', newToken()).text).toMatch(/^Welcome!/);
  });

  it('ships all four public images without customer data and fits Gmail’s message size limit', () => {
    const { html } = renderOnboardingEmail('Sample', 'Example', newToken());
    const sources = Array.from(html.matchAll(/<img src="([^"]+)"/g), match => match[1]);
    expect(sources).toHaveLength(4);
    for (const src of sources) {
      expect(src).toMatch(/^https:\/\/app\.nexdoapp\.com\/email\/[a-z0-9/-]+\.(jpg|png)$/);
      expect(readFileSync('public' + new URL(src).pathname).length).toBeGreaterThan(0);
    }
    expect(Buffer.byteLength(html)).toBeLessThan(100_000);
  });
});
