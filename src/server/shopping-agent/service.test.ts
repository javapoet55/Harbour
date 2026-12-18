import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { prisma } from '@/server/db';
import { approval, occurrences, scheduleInput } from './domain';
import { applyPickup, preview, schedule, send, snapshot, storeReply } from './service';
import { GET as storePage } from '@/app/api/shopping-agent/store/route';
const mocks = vi.hoisted(() => ({ sms: vi.fn(), availability: vi.fn(), mail: vi.fn() }));
vi.mock('@/server/availability', () => ({ checkOccurrenceAvailability: mocks.availability }));
vi.mock('@/server/health/telemetry', () => ({ observedFetch: mocks.mail }));
vi.mock('@/providers', () => ({ smsProvider: { send: mocks.sms } }));
const plan = {
  date: '2098-03-01',
  time: '09:30',
  timeZone: 'America/New_York',
  recurrence: 'once' as const,
  count: 1,
  groceries: '2 eggs, milk',
};
let owner: string;
beforeEach(async () => {
  vi.stubEnv('NEXDO_SHOPPING_AGENT_ENABLED', 'true');
  vi.stubEnv('SHOPPING_AGENT_CONTACTS', JSON.stringify([{ store: 'Test market', sms: '+12025550101' }]));
  for (const key of ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN']) vi.stubEnv(key, 'fixture');
  vi.stubEnv('TWILIO_FROM_NUMBER', '+12025550102');
  owner = (
    await prisma.user.create({
      data: { name: 'Shopper', email: randomUUID() + '@example.test', passwordHash: 'fixture' },
    })
  ).id;
  mocks.availability.mockReset().mockResolvedValue([]);
  mocks.mail.mockReset();
  mocks.sms.mockReset().mockResolvedValue({ status: 'SENT', id: 'fixture' });
});
async function setup() {
  const {
    ids: [listId],
  } = await schedule(owner, plan);
  const choice = { listId, store: 'Test market', provider: 'sms' as const, connectionKey: 'sms' };
  const msg = await preview(owner, choice);
  return {
    listId,
    choice,
    msg,
    approved: { ...choice, hash: msg.hash, token: msg.token, approved: true as const },
  };
}
describe('Shopping List Agent', () => {
  it('allows a typed number without a directory and binds approval to it', async () => {
    vi.stubEnv('SHOPPING_AGENT_CONTACTS', '[]');
    const { ids: [listId] } = await schedule(owner, plan);
    const choice = { listId, store: 'Corner Market', provider: 'sms' as const, connectionKey: 'sms',
      customRecipient: '+12025550103' };
    const msg = await preview(owner, choice);
    expect(msg.recipient).toBe(choice.customRecipient);
    expect(mocks.sms).not.toHaveBeenCalled();
    const input = { ...choice, token: msg.token, hash: msg.hash, approved: true as const };
    await expect(send(owner, { ...input, customRecipient: '+12025550104' })).rejects.toThrow(/changed/);
    await expect(send(owner, { ...input, store: 'Other' })).rejects.toThrow(/changed/);
    expect(mocks.sms).not.toHaveBeenCalled();
    await send(owner, input);
    expect(mocks.sms).toHaveBeenCalledWith({ to: choice.customRecipient, text: msg.body });
    expect((await snapshot(owner, listId)).contacts).toEqual([]);
  });
  it('rejects malformed contacts and prevents switching from directory to manual', async () => {
    const { choice, approved } = await setup();
    for (const value of ['2025550101', '+000', 'a@example.test', '+12025550101, +12025550102'])
      await expect(preview(owner, { ...choice, customRecipient: value })).rejects.toThrow(/country code/);
    for (const value of ['+12025550101', 'a@example.test\r\nBcc: b@example.test'])
      await expect(preview(owner, { ...choice, provider: 'gmail', customRecipient: value })).rejects.toThrow(/email/);
    await expect(send(owner, { ...approved, customRecipient: '+12025550101' })).rejects.toThrow(/changed/);
    expect(mocks.sms).not.toHaveBeenCalled();
  });
  it.each([
    ['gmail', false], ['outlook', false], ['gmail', true], ['outlook', true],
  ] as const)(
    'uses the authorized %s sender and waits for store confirmation (manual = %s)',
    async (provider, manual) => {
      vi.stubEnv('NEXDO_EXECUTE_EMAIL_ENABLED', 'true');
      const prefix = 'EXECUTE_' + provider.toUpperCase();
      for (const key of ['CLIENT_ID', 'CLIENT_SECRET', 'REDIRECT_URI'])
        vi.stubEnv(prefix + '_' + key, 'test-only');
      vi.stubEnv(
        'SHOPPING_AGENT_CONTACTS',
        JSON.stringify([{ store: 'Test market', email: 'store@example.test' }]),
      );
      const {
        ids: [listId],
      } = await schedule(owner, plan);
      const connectionKey = randomUUID();
      await prisma.executeEmailAccount.create({
        data: {
          userId: owner,
          provider,
          email: 'shopper@example.test',
          refreshToken: 'fixture',
          connectionKey,
        },
      });
      const recipient = manual ? 'orders@example.test' : 'store@example.test';
      if (manual) vi.stubEnv('SHOPPING_AGENT_CONTACTS', '[]');
      const choice = { listId, store: 'Test market', provider, connectionKey,
        ...(manual ? { customRecipient: recipient } : {}) };
      const message = await preview(owner, choice);
      mocks.mail
        .mockResolvedValueOnce(Response.json({ access_token: 'simulated' }))
        .mockResolvedValueOnce(
          provider === 'gmail' ? Response.json({ id: 'simulated' }) : new Response(null, { status: 202 }),
        );
      await send(owner, { ...choice, hash: message.hash, token: message.token, approved: true });
      expect(mocks.mail).toHaveBeenCalledTimes(2);
      const payload = JSON.parse(mocks.mail.mock.calls[1][1].body);
      if (provider === 'outlook') {
        expect(payload.message.body.content).toBe(message.body);
        expect(payload.message.toRecipients[0].emailAddress.address).toBe(recipient);
      }
      else {
        const mime = Buffer.from(payload.raw, 'base64url').toString();
        expect(mime).toContain('To: ' + recipient);
        expect(Buffer.from(mime.split('\r\n\r\n')[1], 'base64').toString()).toBe(message.body);
      }
      expect(await snapshot(owner, listId)).toMatchObject({
        response: 'WAITING',
        submission: 'ACCEPTED',
        recipient,
      });
    },
  );
  it('requires a fresh review after rejection and invalidates the prior link', async () => {
    const { listId, choice, msg, approved } = await setup();
    mocks.sms.mockResolvedValueOnce({ status: 'FAILED', reason: 'Twilio 429' });
    expect((await send(owner, approved)).submission).toBe('FAILED');
    await expect(send(owner, approved)).rejects.toThrow();
    await expect(storeReply({ action: 'ready', token: msg.token })).rejects.toThrow();
    const next = await preview(owner, choice);
    await send(owner, { ...approved, hash: next.hash, token: next.token });
    expect(mocks.sms).toHaveBeenCalledTimes(2);
    expect((await snapshot(owner, listId)).submission).toBe('ACCEPTED');
  });
  it('returns conflicts for separate approval before writing any occurrences', async () => {
    mocks.availability.mockResolvedValue(['Existing appointment']);
    await expect(schedule(owner, plan)).rejects.toThrow('Existing appointment');
    expect(await prisma.task.count({ where: { userId: owner } })).toBe(0);
    await schedule(owner, plan, true);
    await expect(schedule(owner, { ...plan, groceries: 'rice' })).rejects.toThrow(/already occupies/);
  });
  it('requires recurrence and preserves local time through DST', () => {
    expect(scheduleInput.safeParse({ ...plan, recurrence: undefined }).success).toBe(false);
    const dates = occurrences({ ...plan, date: '2027-03-07', recurrence: 'weekly', count: 2 });
    expect(dates.map((d) => d.start.toISOString().slice(11, 16))).toEqual(['14:30', '13:30']);
    expect(() => occurrences({ ...plan, date: '2027-03-14', time: '02:30' })).toThrow();
  });
  it('creates one linked trip per occurrence across retries', async () => {
    const rows = { ...plan, recurrence: 'weekly' as const, count: 2 };
    const { ids } = await schedule(owner, rows);
    expect(await schedule(owner, rows)).toEqual({ ids, newEvents: [] });
    expect(await prisma.task.count({ where: { userId: owner, title: 'Weekly Grocery Shopping' } })).toBe(2);
    expect(await prisma.calendarEvent.count({ where: { userId: owner } })).toBe(2);
    expect(await prisma.shoppingList.count({ where: { userId: owner } })).toBe(2);
  });
  it('requires the owner, explicit approval, verified destination, current list and enabled flag', async () => {
    const { listId, choice, approved } = await setup();
    await expect(snapshot('other', listId)).rejects.toThrow();
    await expect(preview(owner, { ...choice, store: 'unknown' })).rejects.toThrow();
    expect(approval.safeParse({ ...approved, approved: false }).success).toBe(false);
    await prisma.shoppingList.update({ where: { id: listId }, data: { revision: { increment: 1 } } });
    await expect(send(owner, approved)).rejects.toThrow(/changed/);
    vi.stubEnv('NEXDO_SHOPPING_AGENT_ENABLED', 'false');
    await expect(preview(owner, choice)).rejects.toThrow(/disabled/);
    expect(mocks.sms).not.toHaveBeenCalled();
  });
  it('queues one ready reminder only on explicit readiness and requires a separate calendar approval', async () => {
    const { listId, msg, approved } = await setup();
    const replies = await Promise.allSettled([send(owner, approved), send(owner, approved)]);
    expect(replies.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(mocks.sms).toHaveBeenCalledTimes(1);
    expect(mocks.sms).toHaveBeenCalledWith({ to: '+12025550101', text: msg.body });
    const waiting = await snapshot(owner, listId);
    expect([waiting.submission, waiting.response]).toEqual(['ACCEPTED', 'WAITING']);
    await expect(storeReply({ action: 'ready', token: msg.token })).rejects.toThrow();
    expect(await prisma.reminder.count({ where: { idempotencyKey: 'shopping-ready:' + listId } })).toBe(0);
    const pickupAt = new Date(Date.now() + 86400000).toISOString();
    await storeReply({ action: 'confirm', token: msg.token, pickupAt });
    const confirmed = await snapshot(owner, listId);
    expect(confirmed.response).toBe('CONFIRMED');
    expect(confirmed.startAt).toEqual(waiting.startAt);
    await expect(
      applyPickup(
        'other',
        listId,
        pickupAt,
        confirmed.eventVersion.toISOString(),
        confirmed.taskVersion.toISOString(),
      ),
    ).rejects.toThrow();
    await applyPickup(
      owner,
      listId,
      pickupAt,
      confirmed.eventVersion.toISOString(),
      confirmed.taskVersion.toISOString(),
    );
    await storeReply({ action: 'ready', token: msg.token });
    await storeReply({ action: 'ready', token: msg.token });
    expect(
      await prisma.reminder.count({
        where: { idempotencyKey: 'shopping-ready:' + listId, status: 'SCHEDULED' },
      }),
    ).toBe(1);
    expect((await snapshot(owner, listId)).startAt.toISOString()).toBe(pickupAt);
    expect(
      (await prisma.reminder.findUnique({ where: { idempotencyKey: 'shopping-wait:' + listId } }))?.status,
    ).toBe('CANCELLED');
  });
  it('records a thrown SMS transport as uncertain without resubmitting', async () => {
    const { listId, approved } = await setup();
    mocks.sms.mockRejectedValueOnce(new Error('connection lost'));
    expect((await send(owner, approved)).submission).toBe('UNCERTAIN');
    expect((await snapshot(owner, listId)).submission).toBe('UNCERTAIN');
    await expect(send(owner, approved)).rejects.toThrow();
    expect(mocks.sms).toHaveBeenCalledTimes(1);
  });
  it('blocks uncertain sends, expires store access and queues follow-up without resending', async () => {
    const { listId, approved, msg } = await setup();
    mocks.sms.mockResolvedValue({ status: 'FAILED', reason: 'Twilio request failed' });
    expect((await send(owner, approved)).submission).toBe('UNCERTAIN');
    await expect(send(owner, approved)).rejects.toThrow();
    expect(mocks.sms).toHaveBeenCalledTimes(1);
    expect(await prisma.reminder.count({ where: { idempotencyKey: 'shopping-wait:' + listId } })).toBe(1);
    await prisma.shoppingTrip.update({ where: { listId }, data: { expiresAt: new Date(0) } });
    await expect(storeReply({ action: 'ready', token: msg.token })).rejects.toThrow(/unavailable/);
  });
  it('keeps private notes off outbound messages and store pages, supports system dark appearance', async () => {
    const { listId, choice } = await setup();
    await prisma.shoppingItem.updateMany({ where: { listId }, data: { notes: 'PRIVATE' } });
    expect((await preview(owner, choice)).body).not.toContain('PRIVATE');
    const page = storePage();
    expect(page.headers.get('Referrer-Policy')).toBe('no-referrer');
    const html = await page.text();
    expect(html).toContain('light dark');
    expect(html).not.toContain(listId);
    const css = readFileSync('src/components/shopping-agent.css', 'utf8').split(
      /prefers-color-scheme:\s*dark/,
    )[1];
    expect(css).toBeTruthy();
    // WCAG relative luminance for the dark review text and its form controls.
    const colors = css.match(
      /\.shopping-agent :is\([^)]+\)\s*\{\s*color:\s*(#[a-f0-9]{6});\s*background:\s*(#[a-f0-9]{6})/i,
    );
    expect(colors).toBeTruthy();
    const luminance = (hex: string) =>
      [1, 3, 5]
        .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    expect((luminance(colors![1]) + 0.05) / (luminance(colors![2]) + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
});

it('settles an unexpected SMS exception as uncertain without permitting another submission', async () => {
  const { listId, approved } = await setup();
  mocks.sms.mockRejectedValueOnce(new Error('lost response'));
  expect((await send(owner, approved)).submission).toBe('UNCERTAIN');
  expect((await snapshot(owner, listId)).submission).toBe('UNCERTAIN');
  await expect(send(owner, approved)).rejects.toThrow();
  expect(mocks.sms).toHaveBeenCalledTimes(1);
});
