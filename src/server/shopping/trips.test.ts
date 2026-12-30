import { clearLimit } from '@/server/signup/abuse';
import { vi } from 'vitest';
import * as providers from '@/providers';
import SharedShopping from '@/app/shared/shopping/[token]/page';
import { renderToStaticMarkup } from 'react-dom/server';
import { shareUrl } from '@/lib/shopping';

import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { prisma } from '@/server/db';
import { mobileSnapshot, shoppingAction, watchTrip } from './service';
import { family, insights } from './trips';

const [a, b] = [randomUUID(), randomUUID()];
beforeAll(async () => {
  for (const id of [a, b])
    await prisma.user.create({
      data: { id, name: id, email: id + '@example.com', passwordHash: '', emailVerifiedAt: new Date() },
    });
});
afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: { in: [a, b] } } });
});
const input = {
  title: 'Trip',
  date: '2026-12-26',
  weekly: false,
  timeZone: 'America/Los_Angeles',
  budgetCents: 2500,
  items: [
    { id: randomUUID(), name: 'Milk', priceCents: 500, quantity: '2', checked: true },
    { id: randomUUID(), name: 'Rice', checked: false, notes: 'Long grain' },
  ],
};
async function create() {
  const r = await shoppingAction(a, { operation: 'create', input });
  if (!('list' in r) || !r.list) throw Error();
  return r.list;
}
it('keeps links private, requires acceptance, protects owner settings and rejects stale and revoked writes', async () => {
  const { id } = await create();
  await shoppingAction(a, { id, operation: 'share' });
  await family(a, id, { action: 'invite', email: b + '@example.com', role: 'view' });
  expect((await mobileSnapshot(b)).invites).toHaveLength(1);
  expect(await watchTrip(b, id, -1)).toEqual({ removed: true });
  await family(b, id, { action: 'accept' });
  const view = (await mobileSnapshot(b)).lists[0];
  expect(view.shareToken).toBeNull();
  await expect(shoppingAction(b, { operation: 'save', id, input: view, revision: view.revision })).rejects.toThrow();
  await family(a, id, { action: 'role', target: b, role: 'edit' });
  const editor = (await mobileSnapshot(b)).lists[0];
  const change = {
    operation: 'save',
    id,
    revision: editor.revision,
    input: { ...editor, title: 'Changed', items: [...editor.items, { id: randomUUID(), name: 'Eggs' }] },
  };
  await expect(shoppingAction(b, change)).resolves.toMatchObject({
    list: { title: 'Trip', shareToken: null, changes: [{ message: 'added Eggs' }] },
  });
  await expect(shoppingAction(b, change)).rejects.toThrow();
  await expect(shoppingAction(b, { operation: 'delete', id })).rejects.toThrow();
  await family(a, id, { action: 'remove', target: b });
  expect(await watchTrip(b, id, -1)).toEqual({ removed: true });
  await expect(shoppingAction(b, change)).rejects.toThrow();
});
it('replays offline checks without duplicates, rejects changed products and keeps other rows', async () => {
  const { id, items } = await create();
  const patch = { id, operation: 'cart', input: [{ ...items[1], original: '1', newQuantity: '3', checked: true }] };
  await shoppingAction(a, { id, operation: 'check', revision: 0, input: { itemId: items[0].id, checked: false } });
  for (let i = 0; i < 2; i++)
    await expect(shoppingAction(a, patch)).resolves.toMatchObject({
      list: { revision: 2, items: [{ checked: false }, { quantity: '3', checked: true }] },
    });
  await expect(
    shoppingAction(a, {
      ...patch,
      input: [{ ...patch.input[0], original: '3', newQuantity: '4', checkChanged: false, checked: false }],
    }),
  ).resolves.toMatchObject({ list: { items: [{ checked: false }, { checked: true, quantity: '4' }] } });
  await expect(shoppingAction(a, { ...patch, input: [{ ...patch.input[0], name: 'Other' }] })).rejects.toThrow();
});
it('carries only unchecked items and recommends only real purchases with previous prices', async () => {
  const { id } = await create();
  const done = await shoppingAction(a, { operation: 'complete', id, revision: 0, input: { carry: true } });
  if (!('list' in done) || !done.list) throw Error();
  expect(done.list.items.map((i) => i.name)).toEqual(['Rice']);
  expect((await insights(a, done.list.id)).suggestions.map((i) => i.name)).toEqual(['Milk']);
  const fresh = await create();
  const stats = await insights(a, fresh.id);
  expect(stats.estimates[fresh.items[0].id]).toBe(500);
  expect(stats.suggestions).toEqual([]);
  expect(stats.spending).toBe(1000);
});

it('emails a verified member after commit, limits retries and never grants access automatically', async () => {
  const { id } = await create();
  await clearLimit('shopping-invite-pair', a + ':' + b + '@example.com');
  const send = vi.spyOn(providers.emailProvider, 'send').mockResolvedValue({ id: 'simulated', status: 'SENT' });
  vi.spyOn(providers, 'emailDeliveryMocked').mockReturnValue(false);
  try {
    const invite = { action: 'invite', email: ' ' + b.toUpperCase() + '@example.com ', role: 'view' };
    await expect(family(b, id, invite)).rejects.toThrow();
    await expect(family(a, id, { ...invite, email: 'unknown@example.com' })).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(await family(a, id, invite)).toMatchObject({ invitationEmail: 'sent' });
    const [message] = send.mock.calls[0];
    expect(message.to).toBe(b + '@example.com');
    expect(message.subject).toBe(`${a} shared a shopping list with you`);
    expect(message.text).toContain('Trip · View only');
    expect(message.text).toContain('Shopping List → My Lists');
    expect(message.html).toContain('/email/shopping-invite/download.png');
    expect(message.html).toContain('View only');
    expect(message.html).not.toContain('/shared/shopping/');
    expect(message.html).not.toContain(id);
    expect(JSON.stringify(send.mock.calls)).not.toContain('Milk');
    expect(await family(a, id, invite)).toMatchObject({ invitationEmail: 'limited' });
    await expect(family(a, id, { ...invite, role: 'edit' })).rejects.toThrow();
    expect(await watchTrip(b, id, -1)).toEqual({ removed: true });
    await family(b, id, { action: 'accept' });
    await expect(family(a, id, invite)).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  } finally { vi.restoreAllMocks(); }
});

it('sends the stored owner, title and edit permission without exposing the share link or accepting on delivery', async () => {
  const { id } = await create();
  const shared = await shoppingAction(a, { operation: 'share', id });
  if (!('list' in shared) || !shared.list?.shareToken) throw Error('Missing share token');
  await clearLimit('shopping-invite-pair', a + ':' + b + '@example.com');
  const send = vi.spyOn(providers.emailProvider, 'send').mockResolvedValue({ id: 'simulated', status: 'SENT' });
  vi.spyOn(providers, 'emailDeliveryMocked').mockReturnValue(false);
  try {
    await family(a, id, { action: 'invite', email: b + '@example.com', role: 'edit', senderName: 'Fake', title: 'Fake' });
    expect(send).toHaveBeenCalledTimes(1);
    const [message] = send.mock.calls[0];
    expect(message.subject).toBe(`${a} shared a shopping list with you`);
    expect(message.text).toContain('Trip · Can edit');
    expect(message.html).toContain('Can edit');
    expect(JSON.stringify(message)).not.toContain(shared.list.shareToken);
    expect(await watchTrip(b, id, -1)).toEqual({ removed: true });
    await family(b, id, { action: 'decline' });
    expect(send).toHaveBeenCalledTimes(1);
  } finally { vi.restoreAllMocks(); }
});

it('keeps the in-app invitation on simulated mail failure', async () => {
  const { id } = await create();
  await clearLimit('shopping-invite-pair', a + ':' + b + '@example.com');
  vi.spyOn(providers.emailProvider, 'send').mockRejectedValue(new Error('offline'));
  vi.spyOn(providers, 'emailDeliveryMocked').mockReturnValue(false);
  try {
    expect(await family(a, id, { action: 'invite', email: b + '@example.com' })).toMatchObject({ invitationEmail: 'unavailable' });
    expect((await mobileSnapshot(b)).invites.some(i => i.id === id)).toBe(true);
  } finally { vi.restoreAllMocks(); }
});

it('renders all items only for explicitly created full links and stops serving revoked links', async () => {
  const { id } = await create();
  const share = async (scope?: string) => {
    const r = await shoppingAction(a, { operation: 'share', id, light: 'logos', input: { scope } });
    if (!('list' in r) || !r.list?.shareToken) throw Error();
    return r.list.shareToken;
  };
  const read = async (token: string) => renderToStaticMarkup(await SharedShopping({ params: Promise.resolve({ token }) }));
  await expect(shoppingAction(b, { operation: 'share', id })).rejects.toThrow();
  const legacy = await share();
  expect(await share('all')).toBe(legacy);
  expect(await read(legacy)).toContain('Milk');
  expect(await read(legacy)).not.toContain('Rice');
  expect(await read(legacy)).not.toContain('Long grain');
  await expect(read('all-' + legacy)).rejects.toThrow();
  await shoppingAction(a, { operation: 'revoke', id });
  const token = await share('all');
  expect(shareUrl('https://dev.example/', token)).toBe('https://dev.example/shared/shopping/' + token);
  const html = await read(token);
  expect(html).toContain('Rice');
  expect(html).toContain('Long grain');
  expect(html).toContain('Milk');
  expect(html).toContain('View only');
  await shoppingAction(a, { operation: 'revoke', id });
  await expect(read(token)).rejects.toThrow();
});
