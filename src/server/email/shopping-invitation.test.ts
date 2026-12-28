import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shoppingInvitationEmail } from './shopping-invitation';

describe('shopping list invitation', () => {
  beforeEach(() => {
    vi.stubEnv('APP_URL', 'https://app-dev.nexdo.test/nested/');
    vi.stubEnv('EMAIL_SUPPORT_ADDRESS', 'support@nexdo.test');
  });
  afterEach(() => vi.unstubAllEnvs());

  const example = { senderName: 'Sri', listName: 'Weekly Groceries', role: 'edit' } as const;

  it.each([['edit', 'Can edit'], ['view', 'View only']] as const)('describes %s access in both formats', (role, label) => {
    const { subject, html, text } = shoppingInvitationEmail({ ...example, role });
    expect(subject).toBe('Sri shared a shopping list with you');
    for (const part of [html, text]) {
      expect(part).toContain('Weekly Groceries');
      expect(part).toContain(label);
      expect(part).not.toContain(role === 'edit' ? 'View only' : 'Can edit');
      expect(part).toContain('Use the email address this invitation was sent to.');
      expect(part).toContain('Shopping List → My Lists');
      expect(part).toContain('Accept');
      expect(part).toContain('support@nexdo.test');
    }
  });

  it('links only to public download destinations and support, with hosted assets for email clients', () => {
    const { html, text } = shoppingInvitationEmail(example);
    const destinations = [
      'https://apps.apple.com/us/app/nexdo-ai-tasks-planner/id6812225981',
      'https://play.google.com/store/apps/details?id=com.pinslots.nexdo',
      'https://nexdoapp.com/start',
    ];
    expect([...html.matchAll(/href="([^"]+)"/g)].map(m => m[1])).toEqual([...destinations, 'mailto:support@nexdo.test']);
    for (const url of destinations) expect(text).toContain(url);
    const images = [...html.matchAll(/<img [^>]*src="([^"]+)"/g)].map(m => m[1]);
    expect(images).toHaveLength(6);
    expect(images).toContain('https://app-dev.nexdo.test/email/shopping-invite/download.png');
    for (const image of images) {
      expect(image).toMatch(/^https:\/\/app-dev\.nexdo\.test\/email\//);
      const png = readFileSync('public' + new URL(image).pathname);
      expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    }
  });

  it('keeps user-supplied names out of markup and header fields', () => {
    const { subject, html, text } = shoppingInvitationEmail({
      ...example, senderName: 'Sam & Pat\r\n<test>', listName: 'Dinner <img src="x"> & snacks',
    });
    expect(subject).toBe('Sam & Pat <test> shared a shopping list with you');
    expect(html).toContain('Sam &amp; Pat &lt;test&gt;');
    expect(html).toContain('Dinner &lt;img src=&quot;x&quot;&gt; &amp; snacks');
    expect(html).not.toContain('<img src="x">');
    expect(text).toContain('Dinner <img src="x"> & snacks');
  });

  it('falls back gracefully for blank names', () => {
    const email = shoppingInvitationEmail({ senderName: ' ', listName: '', role: 'view' });
    expect(email.subject).toBe('A NexDo member shared a shopping list with you');
    expect(email.text).toContain('Shopping list · View only');
  });
});
