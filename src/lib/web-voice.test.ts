import { afterEach, expect, it, vi } from 'vitest';
import { approval, planDraft, saveDraft, metered } from './web-voice';
const item = {
  title: 'Groceries',
  startAt: '2099-12-25T09:00:00Z',
  endAt: '2099-12-25T09:30:00Z',
  location: '',
  notes: '',
};
const draft = { sessionId: 'session', callId: 'call', item };
const signal = new AbortController().signal;
afterEach(() => vi.unstubAllGlobals());
it('requires specific approval and never overrides duplicates', () => {
  const blocked = { ...draft, conflict: 'Busy' };
  expect(approval('save', draft)).toBe(true);
  for (const text of ['yes', 'save', 'do not save anyway']) expect(approval(text, blocked)).toBe(false);
  expect(approval('Save anyway.', blocked)).toBe(true);
  expect(approval('Save anyway.', { ...blocked, duplicate: true })).toBe(false);
});
it('discards planner authorizations and refuses invalid times', () => {
  expect(planDraft({ ...item, action: 'review', allowScheduleConflict: true }, true)).toEqual({
    action: 'review',
    event: item,
  });
  expect(() => planDraft({ ...item, action: 'review', endAt: item.startAt }, true)).toThrow();
  expect(() =>
    planDraft(
      { action: 'create', title: 'task', scheduledAt: '2000-01-01T00:00:00Z', durationMin: 30 },
      false,
    ),
  ).toThrow();
});
it('verifies the same receipt after a lost response without issuing another create', async () => {
  const send = vi
    .fn()
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce(Response.json({ success: true, event: { ...item, id: 'new' } }));
  vi.stubGlobal('fetch', send);
  await expect(saveDraft('owner', draft, signal)).resolves.toEqual({ message: 'Event saved.' });
  const [, request] = send.mock.calls[1];
  expect(request.headers['X-Nexdo-Owner']).toBe('owner');
  expect(JSON.parse(request.body)).toEqual({ ...JSON.parse(send.mock.calls[0][1].body), verifyOnly: true });
});
it('rejects a mismatched save and offers another slot without changing duration', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ success: true, event: { ...item, id: 'id', title: 'wrong' } }))
      .mockResolvedValueOnce(
        Response.json({ requiresConfirmation: true, alternatives: ['2099-12-25T10:00:00Z'] }),
      ),
  );
  await expect(saveDraft('owner', draft, signal)).rejects.toThrow(/unconfirmed/);
  const { blocked } = await saveDraft('owner', draft, signal);
  expect(blocked?.options?.[0].endAt).toBe('2099-12-25T10:30:00.000Z');
});
it('does not start voice when the shared allowance is exhausted', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ remainingSeconds: 0 })));
  const start = vi.fn();
  await expect(metered('owner', new AbortController(), start)).rejects.toThrow();
  expect(start).not.toHaveBeenCalled();
});

it('preserves the prior time for a task correction with no time change', () => {
  const task = { title: 'Milk', scheduledAt: item.startAt, durationMin: 20 };
  expect(
    planDraft(
      { action: 'correct', title: 'Almond milk', scheduledAt: null, durationMin: 20 },
      false,
      0,
      task,
    ),
  ).toEqual({ action: 'review', event: { ...task, title: 'Almond milk' } });
});
