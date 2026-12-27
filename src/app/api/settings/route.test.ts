import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/server/db';
const session = vi.hoisted(() => ({ id: '' }));
vi.mock('@/server/session', () => ({ readSession: async () => session.id ? { userId: session.id, sessionId: null, issuedAt: new Date() } : null }));
import { PATCH } from './route';
import { GET as photoGET } from '../me/photo/route';
import { GET } from '../me/route';

const patch = (body: unknown) => PATCH(new Request('https://nexdo.test/api/settings', { method: 'PATCH', body: JSON.stringify(body) }));
describe('profile settings persistence', () => {
  let owner = ''; let other = '';
  beforeAll(async () => {
    const create = (name: string) => prisma.user.create({ data: { emailVerifiedAt: new Date(), name, email: `${name}-${Date.now()}@profile.test`, passwordHash: '', preference: { create: {} } } });
    owner = (await create('Owner')).id; other = (await create('Other')).id; session.id = owner;
  });
  afterAll(async () => { await prisma.user.deleteMany({ where: { id: { in: [owner, other] } } }); });
  it('persists account-scoped profile, photo and preferences without replacing other preferences', async () => {
    const photo = 'data:image/jpeg;base64,' + Buffer.from([255, 216, 255, 224, 0, 2, 255, 217]).toString('base64');
    expect((await patch({ name: 'Updated Name', timeZone: 'America/New_York', photo, preference: { voiceEnabled: false }, nextAction: { enabled: true, switchingThreshold: 25 } })).status).toBe(200);
    const { user } = await (await GET()).json();
    expect(user).not.toHaveProperty('photo');
    const response = await photoGET();
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.json()).toEqual({profile:{id:owner, photo}});
    session.id = other;
    expect(await (await photoGET()).json()).toEqual({profile:{id:other,photo:null}});
    session.id = owner;
    expect(user).toMatchObject({ name: 'Updated Name', timeZone: 'America/New_York', preference: { voiceEnabled: false, emailEnabled: true }, nextAction: { enabled: true, switchingThreshold: 25 } });
    expect(await prisma.user.findUnique({ where: { id: other } })).toMatchObject({ name: 'Other', photo: null });
    expect((await patch({ photo: null })).status).toBe(200);
    expect((await (await photoGET()).json()).profile.photo).toBeNull();
  });
  it('rejects invalid values atomically', async () => {
    expect((await patch({ name: 'Must not save', photo: 'data:image/svg+xml;base64,AAAA' })).status).toBe(400);
    expect((await patch({ photo: 'data:image/jpeg;base64,AAAA' })).status).toBe(400);
    expect((await patch({ photo: 'data:image/jpeg;base64,' + 'A'.repeat(350000) })).status).toBe(400);
    expect((await patch({ timeZone: 'Invalid/Zone' })).status).toBe(400);
    expect((await patch({ preference: { workStart: '18:00', workEnd: '09:00' } })).status).toBe(400);
    expect((await prisma.user.findUnique({ where: { id: owner } }))?.name).toBe('Updated Name');
  });
  it('repairs the observed zone only for the same account and rejects stale writes', async () => {
    const previousZone = 'Asia/Shanghai';
    const timeZone = 'America/Los_Angeles';
    await prisma.user.update({where:{id:owner},data:{timeZone:previousZone}});
    expect((await patch({expectedOwner:other, previousZone, timeZone})).status).toBe(409);
    const saved = await patch({expectedOwner:owner, previousZone, timeZone});
    expect(saved.status).toBe(200);
    expect((await saved.json()).profile).toMatchObject({ id: owner, timeZone, preference: expect.any(Object) });
    expect((await patch({expectedOwner:owner, previousZone, timeZone})).status).toBe(200);
    expect((await patch({expectedOwner:owner, previousZone, timeZone:'Europe/London'})).status).toBe(409);
    expect((await (await GET()).json()).user.timeZone).toBe(timeZone);
  });
  it('normalizes friendly phone input before persistence', async () => {
    expect((await patch({ preference: { phoneNumber: '(510) 555-1212' } })).status).toBe(200);
    const { user } = await (await GET()).json();
    expect(user.preference.phoneNumber).toBe('+15105551212');
    expect((await patch({ preference: { phoneNumber: null } })).status).toBe(200);
  });
  it('acknowledges the saved photo and removal without requiring a second read', async () => {
    const photo = 'data:image/jpeg;base64,' + Buffer.from([255, 216, 255, 224, 0, 2, 255, 217]).toString('base64');
    const saved = await patch({ photo });
    expect(saved.headers.get('Cache-Control')).toContain('no-store');
    expect(await saved.json()).toEqual({ ok: true, profile: { id: owner, photo } });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: owner } })).photo).toBe(photo);
    const removed = await patch({ photo: null });
    expect(await removed.json()).toEqual({ ok: true, profile: { id: owner, photo: null } });
    expect((await GET()).headers.get('Cache-Control')).toContain('no-store');
  });
  it('preserves the original opt-in date across unrelated settings saves and clears it on withdrawal', async () => {
    const preference = () => prisma.userPreference.findUniqueOrThrow({ where: { userId: owner } });
    expect((await patch({ preference: { personalizationEnabled: true } })).status).toBe(200);
    expect((await preference()).personalizationConsentAt).toBeInstanceOf(Date);
    const original = new Date('2025-01-01T00:00:00Z');
    await prisma.userPreference.update({ where: { userId: owner }, data: { personalizationConsentAt: original } });
    expect((await patch({ preference: { personalizationEnabled: true, morningSummary: false } })).status).toBe(200);
    expect((await preference()).personalizationConsentAt).toEqual(original);
    expect((await patch({ preference: { personalizationEnabled: false } })).status).toBe(200);
    expect((await preference()).personalizationConsentAt).toBeNull();
  });
  it('round trips the native settings form and rejects malformed numbers without changing other fields', async () => {
    const preference = {
      workStart: '08:30', workEnd: '17:30', workingDays: '1,3,5', quietStart: '22:00', quietEnd: '07:00',
      voiceEnabled: true, pushEnabled: false, emailEnabled: false, smsEnabled: false,
      morningSummary: false, eveningSummary: true, confirmationLevel: 'ROUTINE_AUTO', personalizationEnabled: false,
    };
    const nextAction = { enabled: false, switchingThreshold: 5 };
    expect((await patch({ preference, nextAction })).status).toBe(200);
    for (const phoneNumber of ['510ABC5551212', '+1+5105551212', '+15551234 ext 567']) {
      expect((await patch({ preference: { phoneNumber, workStart: '07:00' } })).status).toBe(400);
    }
    expect((await (await GET()).json()).user).toMatchObject({ preference, nextAction });
  });
  it('requires a signed-in session', async () => { session.id = ''; expect((await photoGET()).status).toBe(401); expect((await patch({ name: 'Denied' })).status).toBe(401); });
});
