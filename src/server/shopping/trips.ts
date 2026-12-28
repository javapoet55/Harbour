import { emailDeliveryMocked, emailProvider } from '@/providers';
import { renderEmail } from '@/server/email/template';
import { consumeLimit } from '@/server/signup/abuse';
import { sourceForList } from './offers/domain';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '@/generated/prisma';
import { prisma } from '@/server/db';
import { MomentError } from '@/server/moments/domain';

type Db = Prisma.TransactionClient;
export const access = (userId: string) => ({ OR: [{ userId }, { members: { some: { userId, accepted: true } } }] });
export const editAccess = (userId: string) => ({
  OR: [{ userId }, { members: { some: { userId, accepted: true, role: 'edit' } } }],
});
export async function mobileList<T extends { id: string; userId: string; shareToken: string | null }>(
  db: Db,
  userId: string,
  list: T,
) {
  const meta = await db.shoppingList.findFirst({
    where: { id: list.id, ...access(userId) },
    select: {
      user: { select: { name: true } },
      members: { include: { user: { select: { name: true } } } },
      changes: { orderBy: { revision: 'desc' }, take: 10, select: { actor: true, message: true, revision: true } },
    },
  });
  if (!meta) throw new MomentError('List no longer available.', 404);
  const owner = userId === list.userId;
  const me = meta.members.find((m) => m.userId === userId);
  const members = [
    { id: list.userId, name: meta.user.name, role: 'owner', accepted: true },
    ...meta.members
      .filter((m) => m.userId !== list.userId && (m.accepted || owner))
      .map((m) => ({ id: m.userId, name: m.user.name, role: m.role, accepted: m.accepted })),
  ];
  return {
    ...list,
    shareToken: owner ? list.shareToken : null,
    role: owner ? 'owner' : me!.role,
    members,
    alerts: me?.alerts ?? true,
    changes: meta.changes,
  };
}
export async function logChange(db: Db, id: string, userId: string, revision: number, message: string) {
  const actor = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true } });
  await db.shoppingChange.create({ data: { listId: id, actor: actor.name, revision, message } });
  await db.shoppingChange.deleteMany({ where: { listId: id, revision: { lt: revision - 40 } } });
}
const familyInput = z.object({
  action: z.enum(['invite', 'accept', 'decline', 'remove', 'role', 'alerts']),
  email: z.string().trim().email().optional(),
  target: z.string().optional(),
  role: z.enum(['edit', 'view']).default('view'),
  alerts: z.boolean().optional(),
});
export async function family(userId: string, id: string, raw: unknown) {
  const p = familyInput.parse(raw);
  const recipient = await prisma.$transaction(async (db) => {
    let email: string | undefined;
    const list = await db.shoppingList.findUnique({ where: { id }, select: { userId: true, revision: true, completedAt: true } });
    if (!list || list.completedAt) throw new MomentError('List unavailable.', 404);
    const owner = list.userId === userId;
    const key = { listId: id, userId };
    const mine = await db.shoppingMember.findUnique({ where: { listId_userId: key } });
    const deny = () => {
      throw new MomentError('Access denied.', 403);
    };
    if (p.action === 'accept' || p.action === 'decline') {
      if (!mine || mine.accepted) return deny();
      if (p.action === 'accept') await db.shoppingMember.update({ where: { listId_userId: key }, data: { accepted: true } });
      else await db.shoppingMember.delete({ where: { listId_userId: key } });
    } else if (p.action === 'alerts') {
      if (!owner && !mine?.accepted) return deny();
      await db.shoppingMember.upsert({
        where: { listId_userId: key },
        create: { ...key, accepted: true, role: 'owner', alerts: p.alerts },
        update: { alerts: p.alerts },
      });
    } else {
      if (!owner) return deny();
      if (p.action === 'invite') {
        const account = await db.user.findUnique({
          where: { email: z.string().email().parse(p.email).toLowerCase() },
          select: { id: true, emailVerifiedAt: true, email: true, deletedAt: true },
        });
        if (!account?.emailVerifiedAt || account.deletedAt || account.id === userId) throw new MomentError('Use another verified NexDo account.');
        const key = { listId: id, userId: account.id };
        const existing = await db.shoppingMember.findUnique({ where: { listId_userId: key } });
        if (existing?.accepted) throw new MomentError('Already a member.');
        if (existing && existing.role !== p.role) throw new MomentError('Change the pending invitation’s role in Members first.');
        if (!existing) {
          if ((await db.shoppingMember.count({ where: { listId: id } })) >= 21) throw new MomentError('Member limit reached.');
          await db.shoppingMember.create({ data: { ...key, role: p.role } });
        }
        email = account.email;
      } else {
        if (!p.target || p.target === userId) return deny();
        const where = { listId: id, userId: p.target };
        if (p.action === 'remove') await db.shoppingMember.deleteMany({ where });
        else await db.shoppingMember.updateMany({ where, data: { role: p.role } });
      }
    }
    const claim = await db.shoppingList.updateMany({
      where: { id, revision: list.revision },
      data: { revision: { increment: 1 } },
    });
    if (!claim.count) throw new MomentError('List changed. Try again.', 409);
    return email;
  });
  if (!recipient) return { ok: true };
  // Membership is durable before notifying. A provider failure must not undo it.
  if (emailDeliveryMocked()) return { ok: true, invitationEmail: 'unavailable' };
  try {
    await consumeLimit('shopping-invite-pair', userId + ':' + recipient, 1, 60_000);
    await consumeLimit('shopping-invite-owner', userId, 30, 86_400_000);
    await consumeLimit('shopping-invite-recipient', recipient, 10, 86_400_000);
    const content = renderEmail({
      preheader: 'Review a shopping list invitation in NexDo.',
      heading: 'Shopping list invitation',
      intro: 'Open NexDo, go to Shopping List, then My Lists to accept or decline.',
      footerNote: 'A NexDo member invited you to a shopping list.',
    });
    const result = await emailProvider.send({ to: recipient, subject: 'NexDo shopping list invitation', ...content });
    return { ok: true, invitationEmail: result.status === 'SENT' ? 'sent' : 'unavailable' };
  } catch (error) {
    const limited = error instanceof Error && error.message === 'AUTH_RATE_LIMITED';
    return { ok: true, invitationEmail: limited ? 'limited' : 'unavailable' };
  }
}

type Product = { name: string; size: string; brand?: string | null; barcode?: string | null };
export function productKey(i: Product) {
  return i.barcode || JSON.stringify([i.name, i.size, i.brand ?? ''].map((v) => v.toLowerCase().trim().replace(/\s+/g, ' ')));
}
export async function insights(userId: string, id: string) {
  const list = await prisma.shoppingList.findFirst({
    where: { id, ...access(userId) },
    select: {
      timeZone: true,
      storeName: true,
      storeZip: true,
      items: { select: { id: true, name: true, size: true, brand: true, barcode: true, chosenOffer: true } },
    },
  });
  if (!list) throw new MomentError('List unavailable.', 404);
  const trips = await prisma.shoppingList.findMany({
    where: { userId, completedAt: { not: null } },
    orderBy: { completedAt: 'desc' },
    take: 200,
    select: {
      completedAt: true,
      items: {
        where: { checked: true },
        select: {
          name: true,
          quantity: true,
          size: true,
          category: true,
          brand: true,
          barcode: true,
          favorite: true,
          favoriteAlternatives: true,
          priceCents: true,
        },
      },
    },
  });
  const month = new Intl.DateTimeFormat('en-US', { month: 'numeric', year: 'numeric', timeZone: list.timeZone });
  const now = new Date();
  const history = new Map<string, { item: (typeof trips)[number]['items'][number]; dates: number[]; price: number | null }>();
  let spending = 0;
  for (const trip of trips) {
    const time = trip.completedAt!.getTime();
    for (const item of trip.items) {
      if (month.format(time) === month.format(now)) spending += Math.round((item.priceCents ?? 0) * units(item.quantity));
      const key = productKey(item);
      const group = history.get(key) ?? { item, dates: [], price: null };
      if (group.dates.at(-1) !== time) group.dates.push(time);
      group.price ??= item.priceCents;
      history.set(key, group);
    }
  }
  const estimates: Record<string, number> = {};
  const present = new Set(list.items.map((i) => productKey(i)));
  for (const i of list.items) {
    const price = history.get(productKey(i))?.price;
    if (price != null) estimates[i.id] = price;
  }
  // Only current, user-selected, unconditional offers can replace a historical estimate.
  const source = sourceForList(list.storeName, list.storeZip);
  const selected = list.items.flatMap((i) => {
    const id = (i.chosenOffer as { id?: string } | null)?.id;
    return id ? [{ itemId: i.id, id }] : [];
  });
  const deals: Record<string, number> = {};
  let savings = 0;
  if (source && selected.length) {
    const offers = await prisma.shoppingOffer.findMany({
      where: {
        id: { in: selected.map((s) => s.id) },
        sourceId: source.id,
        source: { lastSuccessAt: { gte: new Date(+now - 48 * 3600000) } },
        startsAt: { lte: now },
        expiresAt: { gt: now },
      },
      select: { id: true, price: true, savings: true, conditions: true },
    });
    for (const { itemId, id } of selected) {
      const offer = offers.find((o) => o.id === id);
      if (!offer || offer.conditions.trim() || !offer.price || !/^\$\d{1,6}(?:\.\d\d)?$/.test(offer.price)) continue;
      deals[itemId] = Math.round(Number(offer.price.slice(1)) * 100);
      const discount = offer.savings?.match(/^\$(\d{1,6}(?:\.\d\d)?) off$/i);
      if (discount) savings += Math.round(Number(discount[1]) * 100);
    }
  }
  const suggestions = Array.from(history)
    .filter(([k]) => !present.has(k))
    .map(([, g]) => {
      const days = Math.floor((+now - g.dates[0]) / 86400000);
      const interval =
        g.dates.length > 1 ? Math.max(1, Math.round((g.dates[0] - g.dates.at(-1)!) / 86400000 / (g.dates.length - 1))) : null;
      return {
        ...g.item,
        id: randomUUID(),
        checked: false,
        notes: '',
        priceCents: null,
        days,
        interval,
        due: interval !== null && days >= interval,
      };
    })
    .sort((a, b) => Number(b.due) - Number(a.due) || Number(!!b.favorite) - Number(!!a.favorite) || a.days - b.days)
    .slice(0, 100);
  return { suggestions, estimates, spending, deals, savings };
}
function units(value: string) {
  const [n, d = '1'] = value.split('/');
  const qty = Number(n) / Number(d);
  return Number.isFinite(qty) && qty > 0 && qty <= 10000 ? qty : 1;
}
