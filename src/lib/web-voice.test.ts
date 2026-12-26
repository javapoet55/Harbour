import { afterEach, expect, it, vi } from 'vitest';
import { approval, planDraft, saveDraft, metered, speakAI, type SpeechReplay } from './web-voice';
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

/** Just enough of a browser's audio player to follow what is played and when. */
function player(progressive: boolean) {
  const made: FakeAudio[] = []; const appended: string[] = [];
  class FakeAudio { onended?: () => void; onerror?: () => void; playbackRate = 1; played = false; paused = true;
    constructor(public src: string) { made.push(this); }
    async play() { this.played = true; this.paused = false; } pause() { this.paused = true; } }
  class FakeSource extends EventTarget { static isTypeSupported = () => progressive; readyState = 'closed'; ended?: string;
    constructor() { super(); queueMicrotask(() => { this.readyState = 'open'; this.dispatchEvent(new Event('sourceopen')); }); }
    addSourceBuffer() { const buffer = new EventTarget() as EventTarget & { appendBuffer(v: Uint8Array): void };
      buffer.appendBuffer = (v) => { appended.push(Buffer.from(v).toString()); queueMicrotask(() => buffer.dispatchEvent(new Event('updateend'))); }; return buffer; }
    endOfStream(reason = 'done') { this.readyState = 'ended'; this.ended = reason; } }
  vi.stubGlobal('Audio', FakeAudio); vi.stubGlobal('MediaSource', FakeSource);
  let url = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:${++url}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  let control!: ReadableStreamDefaultController<Uint8Array>;
  const send = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({ start(value) { control = value; } })));
  vi.stubGlobal('fetch', send);
  const part = (text: string) => control.enqueue(new TextEncoder().encode(text));
  return { made, appended, send, part, end: () => control.close(), fail: () => control.error(new Error('cut')) };
}
afterEach(() => vi.restoreAllMocks());
it('starts a reply before it has finished downloading', async () => {
  const p = player(true);
  const spoken = speakAI('Hello', 'owner', new AbortController().signal, 1.5);
  await vi.waitFor(() => expect(p.made[0]?.played).toBe(true));
  p.part('one');
  await vi.waitFor(() => expect(p.appended).toEqual(['one']));
  expect(p.made[0].playbackRate).toBe(1.5);
  p.part('two'); p.end();
  await vi.waitFor(() => expect(p.appended).toEqual(['one', 'two']));
  p.made[0].onended!();
  await spoken;
});
it('downloads the whole reply first where it cannot be played in pieces', async () => {
  const p = player(false);
  const spoken = speakAI('Hello', 'owner', new AbortController().signal);
  await vi.waitFor(() => expect(p.send).toHaveBeenCalled());
  p.part('one');
  expect(p.made).toHaveLength(0);
  p.end();
  await vi.waitFor(() => expect(p.made[0]?.played).toBe(true));
  p.made[0].onended!();
  await spoken;
});
it('resumes a paused section without asking for another reply', async () => {
  const p = player(true); const replay: SpeechReplay = {}; const pause = new AbortController();
  const first = speakAI('Hello', 'owner', pause.signal, 1, replay);
  await vi.waitFor(() => expect(p.made[0]?.played).toBe(true));
  p.part('one'); pause.abort(); await first;
  expect(p.made[0].paused).toBe(true);
  const second = speakAI('Hello', 'owner', new AbortController().signal, 1, replay);
  p.part('two'); p.end();
  await vi.waitFor(() => expect(p.made[1]?.played).toBe(true));
  p.made[1].onended!();
  await second;
  expect(p.send).toHaveBeenCalledTimes(1);
});
it('stops the download when a reply that is not kept is stopped', async () => {
  const p = player(true); const stop = new AbortController();
  const spoken = speakAI('Hello', 'owner', stop.signal);
  await vi.waitFor(() => expect(p.made[0]?.played).toBe(true));
  stop.abort(); await spoken;
  expect((p.send.mock.calls as unknown as [string, RequestInit][])[0][1].signal!.aborted).toBe(true);
});
