import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST } from './route';
import { refundAiQuota, takeAiQuota } from '@/server/ai-quota';
import { voiceAllowanceResponse } from '@/server/voice/usage';
vi.mock('@/server/auth', () => ({ requireUser: async () => ({ id: 'owner', timeZone: 'America/Los_Angeles' }) }));
vi.mock('@/server/ai-quota', () => ({ takeAiQuota: vi.fn(), refundAiQuota: vi.fn() }));
vi.mock('@/server/voice/usage', () => ({ voiceAllowanceResponse: vi.fn() }));
const upstream = vi.fn();
const task = { action: 'create', title: 'Costco milk', durationMin: 30, scheduledAt: null, question: '' };
const send = (extra = {}) => POST(new Request('https://example.test/api/voice/task-plan', {
  method: 'POST', body: JSON.stringify({ consent: true, transcript: 'Add Costco milk', ...extra }),
}));
function answer(value: unknown) {
  upstream.mockResolvedValueOnce(Response.json({ status: 'completed', output: [
    { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] },
  ] }));
}
beforeEach(() => { vi.stubEnv('OPENAI_API_KEY', 'fixture'); vi.stubGlobal('fetch', upstream); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.clearAllMocks(); });
const lunch = {
  action: 'review', title: 'Lunch', startAt: '2099-01-02T12:00:00-08:00', endAt: null,
  location: 'Cafe', notes: '', question: '',
};
it('defaults Calendar voice events to 30 minutes without a duration question', async () => {
  answer(lunch);
  const res = await send({ scope: 'calendar', transcript: 'Lunch Friday at noon' });
  expect(await res.json()).toEqual({ ...lunch, endAt: '2099-01-02T20:30:00.000Z' });
  const body = JSON.parse(upstream.mock.calls[0][1].body);
  expect(body.instructions).toContain('Never ask for a missing duration or end time');
});
it('uses elapsed minutes across midnight when a clarification supplies the start', async () => {
  answer({ ...lunch, startAt: '2099-01-02T23:50:00Z' });
  const res = await send({ scope: 'calendar', pending: 'Lunch Friday', transcript: '11:50 PM' });
  expect(await res.json()).toMatchObject({ action: 'review', endAt: '2099-01-03T00:20:00.000Z' });
});
it.each(['for an hour', 'until 1 pm'])('respects an explicit length: %s', async phrase => {
  const event = { ...lunch, endAt: '2099-01-02T13:00:00-08:00' };
  answer(event);
  const res = await send({ scope: 'calendar', transcript: 'Lunch Friday at noon ' + phrase });
  expect(await res.json()).toEqual(event);
});
it('does not default an invalid range or turn a clarification into a save', async () => {
  for (const override of [{ startAt: null }, { title: '' }, { endAt: lunch.startAt },
    { action: 'clarify', question: 'Did you mean AM or PM?' }]) {
    answer({ ...lunch, ...override });
    const res = await send({ scope: 'calendar', transcript: 'Lunch Friday at 12' });
    expect(await res.json()).toEqual({ action: 'clarify', question: expect.not.stringMatching(/duration|how long/i) });
  }
});

it('passes the actual model preflight and returns a text-only draft with the local clock', async () => {
  answer(task);
  const res = await send();
  expect(await res.json()).toEqual(task);
  expect(res.headers.get('cache-control')).toContain('no-store');
  const body = JSON.parse(upstream.mock.calls[0][1].body);
  expect(JSON.parse(body.input)).toMatchObject({ transcript: 'Add Costco milk', clock: { timeZone: 'America/Los_Angeles' } });
  expect(body.store).toBe(false);
  expect(body.tools).toBeUndefined();
});
it('rejects raw audio, missing consent, restricted context, or an exhausted account before billing', async () => {
  for (const data of [{ consent: false }, { audio: 'bytes' }, { transcript: ' ' }]) expect((await send(data)).status).toBe(400);
  for (const data of [{ transcript: 'political debate' }, { pending: 'election' }]) expect((await send(data)).status).toBe(422);
  vi.mocked(voiceAllowanceResponse).mockResolvedValueOnce(new Response('', { status: 429 }));
  expect((await send()).status).toBe(429);
  expect(upstream).not.toHaveBeenCalled();
  expect(takeAiQuota).not.toHaveBeenCalled();
});
it('resolves the iPhone transcript across the UTC date boundary without a provider call', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-21T05:24:00Z'));
  const res = await send({ realtime: true, transcript: 'Buy milk tomorrow at 11 AM' });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ...task, title: 'Buy milk', scheduledAt: '2026-12-21T19:00:00.000Z' });
  expect(takeAiQuota).not.toHaveBeenCalled();
  expect(upstream).not.toHaveBeenCalled();
  expect(await (await send({ realtime: true, transcript: 'Buy milk today at 11 AM' })).json()).toMatchObject({ action: 'clarify' });
  expect((await send({ realtime: true, transcript: 'Buy weapons tomorrow at 11 AM' })).status).toBe(422);
});

it('limits corrections to supplied context and refuses past times', async () => {
  answer({ ...task, action: 'correct' });
  expect((await send()).status).toBe(502);
  answer({ ...task, action: 'correct', scheduledAt: '2099-02-12T12:00:00-08:00' });
  expect((await send({ last: { title: task.title, durationMin: 30 }, transcript: 'Actually make that noon' })).status).toBe(200);
  answer({ ...task, scheduledAt: '2000-01-01T00:00:00Z' });
  expect(await (await send()).json()).toMatchObject({ action: 'clarify' });
});
it('rejects unsafe replies and rejects unusable plans without returning upstream details', async () => {
  answer({ ...task, title: 'political debate' });
  expect((await send()).status).toBe(422);
  for (const invalid of [{ durationMin: 0 }, { title: '' }, { action: 'delete' }, { taskId: 'foreign' }, { scheduledAt: 'noon' }]) {
    answer({ ...task, ...invalid });
    expect((await send()).status).toBe(502);
  }
  expect(refundAiQuota).not.toHaveBeenCalled();
});

it('treats Next as a prompt with no task draft, even with the previous task attached', async () => {
  const last = { title: 'App Store release', durationMin: 30 };
  for (const transcript of ['Next', 'Next task.', 'NEXT, please!', 'Please next task']) {
    const res = await send({ transcript, last, realtime: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ action: 'clarify', question: 'Of course. What would you like to add?' });
  }
  expect(upstream).not.toHaveBeenCalled();
  answer(task);
  expect(await (await send({ last, pending: 'Next', transcript: 'Buy milk next Tuesday' })).json()).toEqual(task);
  const input = JSON.parse(JSON.parse(upstream.mock.calls[0][1].body).input);
  expect(input.transcript).toBe('Buy milk next Tuesday');
  expect(input.pending).toBeUndefined();
});

it('keeps simple dictation working without a provider key and enforces the monthly allowance', async () => {
  vi.stubEnv('OPENAI_API_KEY', '');
  const simple = { realtime: true, transcript: 'Buy milk tomorrow at 11 AM' };
  expect(await (await send(simple)).json()).toMatchObject({ action: 'create', title: 'Buy milk' });
  vi.mocked(voiceAllowanceResponse).mockResolvedValueOnce(new Response('', { status: 429 }));
  expect((await send(simple)).status).toBe(429);
  expect((await send({ realtime: true, transcript: 'Make that an hour later' })).status).toBe(503);
  expect(upstream).not.toHaveBeenCalled();
});
