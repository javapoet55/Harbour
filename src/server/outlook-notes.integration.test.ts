import { expect, it, vi, afterEach } from 'vitest';
import { prisma } from './db';
import { encryptCredential } from '@/lib/credentials';
import { syncConnection, pushTaskToExternal } from './calendar-sync';
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it('reads the full Outlook body and omits it on title-only edits', async () => {
  vi.stubEnv('HARBOR_CREDENTIAL_ENCRYPTION_KEY', 'b'.repeat(64));
  const userId = (
    await prisma.user.create({
      data: { email: crypto.randomUUID() + '@example.test', name: 'Test', passwordHash: 'x' },
    })
  ).id;
  const connectionId = (
    await prisma.calendarConnection.create({
      data: {
        userId,
        provider: 'microsoft',
        calendarId: 'c',
        calendarName: 'Work',
        accountEmail: 'owner@example.test',
        writeEnabled: true,
        accessToken: encryptCredential('fixture'),
        tokenExpiresAt: new Date(Date.now() + 3600000),
      },
    })
  ).id;
  const startAt = new Date(Date.now() + 86400000),
    endAt = new Date(+startAt + 1800000);
  const id = (
    await prisma.task.create({
      data: { userId, title: 'Task', startAt, notes: 'original notes', status: 'PLANNED' },
    })
  ).id;
  const writes: any[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, opts) => {
      if (opts?.method === 'POST' || opts?.method === 'PATCH') {
        writes.push(JSON.parse(opts.body));
        return Response.json({ id: 'remote' });
      }
      return Response.json({
        value: [
          {
            id: 'remote',
            subject: 'Task',
            start: { dateTime: startAt.toISOString() },
            end: { dateTime: endAt.toISOString() },
            bodyPreview: 'edited preview',
            body: { content: 'edited preview plus full private details' },
          },
        ],
      });
    }),
  );
  await pushTaskToExternal(userId, id);
  await syncConnection(userId, connectionId);
  const t = await prisma.task.update({ where: { id }, data: { title: 'New title' } });
  expect(t.notes).toBe('edited preview plus full private details');
  await pushTaskToExternal(userId, id);
  expect(writes[1]).not.toHaveProperty('body');
  await prisma.user.delete({ where: { id: userId } });
});

import { calendarProviderFor } from '@/providers/calendar';
it('hydrates preview-only results and guards writes with a matching version', async () => {
  vi.stubEnv('HARBOR_CREDENTIAL_ENCRYPTION_KEY', 'b'.repeat(64));
  const provider = await calendarProviderFor({
    provider: 'microsoft',
    calendarId: 'c',
    accessToken: encryptCredential('fixture'),
    tokenExpiresAt: new Date(Date.now() + 3600000),
  } as Parameters<typeof calendarProviderFor>[0]);
  const startAt = new Date(),
    endAt = new Date(+startAt + 3600000);
  const body = { contentType: 'text', content: 'full notes' };
  const current = { body, '@odata.etag': 'v1' };
  const remote = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        value: [
          {
            id: 'remote',
            subject: 'Task',
            start: { dateTime: startAt.toISOString() },
            end: { dateTime: endAt.toISOString() },
            bodyPreview: 'full',
          },
        ],
      }),
    )
    .mockResolvedValueOnce(Response.json({ body }));
  vi.stubGlobal('fetch', remote);
  const { events } = await provider.list(startAt, endAt);
  expect(events[0].notes).toBe(body.content);
  const edit = { ...events[0], previousNotes: body.content, notes: 'edited' };
  for (const version of [
    { ...current, isOnlineMeeting: true },
    { ...current, body: { ...body, contentType: 'html' } },
    { ...current, body: { ...body, content: 'other' } },
    { body },
  ]) {
    remote.mockResolvedValueOnce(Response.json(version));
    await expect(provider.upsert(edit)).rejects.toThrow('OUTLOOK_NOTES_CONFLICT');
  }
  expect(remote.mock.calls.some(([, init]) => init.method === 'PATCH')).toBe(false);
  remote.mockResolvedValueOnce(Response.json(current)).mockResolvedValueOnce(Response.json({ id: 'remote' }));
  await provider.upsert(edit);
  const patch = remote.mock.calls.at(-1)![1];
  expect(patch.headers['If-Match']).toBe('v1');
  expect(JSON.parse(patch.body).body.content).toBe('edited');
});
