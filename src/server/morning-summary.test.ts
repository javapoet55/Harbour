import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from './db';
import { emailProvider } from '@/providers';
import { morningDay, runMorningSummaries } from './morning-summary';
import { POST } from '@/app/api/notifications/morning-tick/route';

const now = new Date('2026-10-10T13:00:00Z');
let userId: string;
beforeEach(async () => {
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID', 'ae671585-c210-4f49-b8f8-9047e9f38182');
  userId = (await prisma.user.create({ data: { email: `morning-${crypto.randomUUID()}@example.test`, name: 'Morning Test', passwordHash: 'unused', timeZone: 'America/Los_Angeles', preference: { create: { morningSummary: true, emailEnabled: true, workingDays: '1,2,3,4,5' } } } })).id;
  vi.spyOn(emailProvider, 'send').mockResolvedValue({ status: 'SENT', id: 'test' });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await prisma.user.delete({ where: { id: userId } });
});

describe('local morning delivery', () => {
  it.each([
    ['2026-03-08T13:00:00Z', 'America/Los_Angeles', '2026-03-08'],
    ['2026-11-01T14:00:00Z', 'America/Los_Angeles', '2026-11-01'],
    ['2026-10-10T00:15:00Z', 'Asia/Kathmandu', '2026-10-10'],
    ['2026-10-10T12:59:59Z', 'America/Los_Angeles', null],
    ['2026-10-10T14:00:00Z', 'America/Los_Angeles', null],
    ['2026-10-10T13:00:00Z', 'Invalid/Zone', null],
  ])('resolves %s in %s', (instant, zone, expected) => {
    expect(morningDay(new Date(instant), zone)).toBe(expected);
  });

  it('emails today’s tasks, events and conflicts to the current profile address, once per local day', async () => {
    await prisma.user.update({ where: { id: userId }, data: { email: `updated-${userId}@example.test` } });
    await prisma.task.create({ data: { userId, title: 'Call dentist', startAt: new Date('2026-10-10T17:00:00Z'), durationMin: 30 } });
    await prisma.calendarEvent.create({ data: { userId, title: 'Team meeting', startAt: new Date('2026-10-10T17:00:00Z'), endAt: new Date('2026-10-10T18:00:00Z') } });
    await prisma.task.create({ data: { userId, title: 'Tomorrow only', startAt: new Date('2026-10-11T17:00:00Z') } });
    expect((await runMorningSummaries(now, { userId })).sent).toBe(1);
    const email = vi.mocked(emailProvider.send).mock.calls[0][0];
    expect(email.to).toBe(`updated-${userId}@example.test`);
    expect(email.html).toContain('<h2');
    expect(email.html).toContain('Saturday, October 10');
    expect(email.html).toContain('Pacific time');
    expect(email.html).toContain('Open NexDo');
    expect(email.text).toContain('Today’s schedule');
    expect(email.text).not.toContain('0 free minutes');
    expect(email.text).toContain('Needs attention');
    expect(email.text).toContain('Call dentist');
    expect(email.text).toContain('Team meeting');
    expect(email.text).not.toContain('Tomorrow only');
    expect(email.text).toMatch(/overlap|conflict/i);
    await runMorningSummaries(new Date(+now + 60000), { userId });
    expect(emailProvider.send).toHaveBeenCalledTimes(1);
    await runMorningSummaries(new Date(+now + 86400000), { userId });
    expect(emailProvider.send).toHaveBeenCalledTimes(2);
  });

  it('renders contact numbers, escaped titles and distinct links for overlapping podcast reminders', async () => {
    const startAt = new Date('2026-10-10T19:00:00Z');
    const titles = ['Call <clinic> (650) 555-0123', 'Podcast https://example.test/one', 'Podcast https://example.test/two', 'Podcast https://example.test/one'];
    await prisma.task.createMany({ data: titles.map(title => ({ userId, title, startAt, durationMin: 30 })) });
    await runMorningSummaries(now, { userId });
    const { text, html } = vi.mocked(emailProvider.send).mock.calls[0][0];
    expect(html).toContain('href="tel:6505550123"');
    expect(html).toContain('&lt;clinic&gt;');
    expect(text).toContain('Noon — Call <clinic>');
    expect(text).toContain('3 overlapping podcast reminders, 2 episodes.');
    expect(html?.match(/href="https:\/\/example\.test\/one"/g)).toHaveLength(1);
  });

  it('renders an empty schedule without an attention panel', async () => {
    await runMorningSummaries(now, { userId });
    const { html } = vi.mocked(emailProvider.send).mock.calls[0][0];
    expect(html).toContain('Nothing scheduled today.');
    expect(html).not.toContain('Needs attention');
  });

  it('delivers once across cloned environments and repeated production ticks', async () => {
    for (const environment of ['ceec0fbd-99c0-4999-b8d4-1c22b4d84691', '87ef667d-83c1-4e44-b999-da36996d4cfd', 'preview', '']) {
      vi.stubEnv('RAILWAY_ENVIRONMENT_ID', environment);
      expect(await runMorningSummaries(now, { userId })).toEqual({ sent: 0, skipped: 0, failed: 0 });
    }
    expect(await prisma.userMemory.count({ where: { userId, source: 'morning-summary' } })).toBe(0);
    expect(emailProvider.send).not.toHaveBeenCalled();
    vi.stubEnv('RAILWAY_ENVIRONMENT_ID', 'ae671585-c210-4f49-b8f8-9047e9f38182');
    await Promise.all([runMorningSummaries(now, { userId }), runMorningSummaries(now, { userId })]);
    expect(emailProvider.send).toHaveBeenCalledTimes(1);
  });

  it.each(['morningSummary', 'emailEnabled'] as const)('honors disabled %s', async field => {
    await prisma.userPreference.update({ where: { userId }, data: { [field]: false } });
    await runMorningSummaries(now, { userId });
    expect(emailProvider.send).not.toHaveBeenCalled();
  });

  it('does not send outside the window or to deleted accounts', async () => {
    await runMorningSummaries(new Date(+now - 1), { userId });
    await prisma.user.update({ where: { id: userId }, data: { deletedAt: now } });
    await runMorningSummaries(now, { userId });
    expect(emailProvider.send).not.toHaveBeenCalled();
  });

  it('claims concurrent delivery only once', async () => {
    await Promise.all([runMorningSummaries(now, { userId }), runMorningSummaries(now, { userId })]);
    expect(emailProvider.send).toHaveBeenCalledTimes(1);
  });

  it('retries a definitive provider rejection after five minutes', async () => {
    vi.mocked(emailProvider.send).mockResolvedValueOnce({ status: 'FAILED', id: 'rejected', providerStatus: 429 });
    await runMorningSummaries(now, { userId });
    await runMorningSummaries(new Date(+now + 60000), { userId });
    expect(emailProvider.send).toHaveBeenCalledTimes(1);
    await runMorningSummaries(new Date(+now + 300000), { userId });
    expect(emailProvider.send).toHaveBeenCalledTimes(2);
  });

  it('does not replay an ambiguous network outcome', async () => {
    vi.mocked(emailProvider.send).mockRejectedValueOnce(new Error('connection lost'));
    await runMorningSummaries(now, { userId });
    await runMorningSummaries(new Date(+now + 300000), { userId });
    expect(emailProvider.send).toHaveBeenCalledTimes(1);
  });

  it('rejects unauthenticated scheduler calls', async () => {
    expect((await POST(new Request('https://example.test/api/notifications/morning-tick', { method: 'POST' }))).status).toBe(401);
    expect(emailProvider.send).not.toHaveBeenCalled();
  });
});
