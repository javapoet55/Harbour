import { z } from 'zod';
import { calendarPlan, moveAppointment, type Appointment } from '../../mobile/src/voice/calendarPlan';

export const ownerHeaders = (owner: string) => ({
  'Content-Type': 'application/json',
  'X-Nexdo-Owner': owner,
});
export async function voicePost(path: string, owner: string, body: object, signal: AbortSignal) {
  const res = await fetch(path, {
    method: 'POST',
    headers: ownerHeaders(owner),
    body: JSON.stringify(body),
    signal,
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.error || 'Request failed. Try again.');
  return data;
}

// The same receipt ID makes retries idempotent. Include recognition and playback,
// but exclude time spent reviewing a draft or typing.
export async function metered<T>(owner: string, control: AbortController, run: () => Promise<T>) {
  const { signal } = control;
  const res = await fetch('/api/voice/usage', { cache: 'no-store', signal, headers: ownerHeaders(owner) });
  const usage = await res.json();
  if (!res.ok || !(usage.remainingSeconds > 0))
    throw Error(usage.error || 'Voice minutes unavailable. Please type instead.');
  const sessionId = crypto.randomUUID();
  const start = performance.now();
  const timer = setTimeout(() => control.abort(), usage.remainingSeconds * 1000);
  try {
    const result = await run();
    signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
    const durationSeconds = Math.min(usage.remainingSeconds, Math.ceil((performance.now() - start) / 1000));
    if (durationSeconds) {
      const body = JSON.stringify({ sessionId, durationSeconds });
      const send = () =>
        fetch('/api/voice/usage', { method: 'POST', headers: ownerHeaders(owner), body, keepalive: true });
      void send()
        .catch(send)
        .catch(() => undefined);
    }
  }
}

export type SpeechReplay = {
  text?: string; owner?: string; audio?: HTMLAudioElement;
  /** A stopped reply that is still downloading, so resuming waits for it instead of asking for another. */
  loading?: { text: string; owner: string; done: Promise<unknown> };
  /** The reader is gone: nothing more is kept. */
  closed?: boolean;
};

const SPEECH_TYPE = 'audio/mpeg';
const canPlayWhileLoading = () => typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(SPEECH_TYPE);

/** Plays an MP3 as it downloads. `whole` settles with the full recording, or rejects if it was cut short. */
function playWhileLoading(body: ReadableStream<Uint8Array<ArrayBuffer>>, stopped: AbortSignal) {
  const source = new MediaSource();
  const audio = new Audio(URL.createObjectURL(source));
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const once = (target: EventTarget, type: string) => new Promise<void>((resolve, reject) => {
    target.addEventListener(type, () => resolve(), { once: true });
    target.addEventListener('error', () => reject(Error('Could not play the reply.')), { once: true });
  });
  const whole = (async () => {
    const reader = body.getReader();
    // Playback may be stopped at any point; the download carries on so the reply can be replayed.
    let buffer: SourceBuffer | null = null;
    const playing = () => source.readyState === 'open';
    try {
      if (!playing() && !stopped.aborted) await Promise.race([once(source, 'sourceopen'), once(stopped, 'abort')]);
      if (playing()) buffer = source.addSourceBuffer(SPEECH_TYPE);
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        parts.push(value);
        if (buffer && playing()) { const added = once(buffer, 'updateend'); buffer.appendBuffer(value); await added; }
      }
      if (playing()) source.endOfStream();
      return new Blob(parts, { type: SPEECH_TYPE });
    } catch (error) {
      void reader.cancel().catch(() => undefined);
      if (playing()) source.endOfStream('network'); // Surfaces as a playback error once what arrived has played.
      throw error;
    }
  })();
  return { audio, whole };
}

export async function speakAI(
  text: string,
  owner: string,
  signal: AbortSignal,
  rate = 1,
  replay?: SpeechReplay,
) {
  signal.throwIfAborted();
  const same = (value?: { text?: string; owner?: string }) => value?.text === text && value.owner === owner;
  if (replay?.loading && same(replay.loading)) {
    await Promise.race([replay.loading.done, new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))]);
    signal.throwIfAborted();
  }
  const cached = same(replay) ? replay?.audio : undefined;
  const remember = (blob: Blob) => {
    const audio = new Audio(URL.createObjectURL(blob));
    if (replay?.closed) URL.revokeObjectURL(audio.src);
    else if (replay) {
      if (replay.audio) URL.revokeObjectURL(replay.audio.src);
      Object.assign(replay, { text, owner, audio });
    }
    return audio;
  };
  let finishing: Promise<unknown> | undefined;
  async function load() {
    const download = new AbortController();
    let started = false;
    // Stopping a reply that can be replayed lets it finish downloading: asking again would use another
    // of the day's spoken replies.
    const stop = () => { if (!started || !replay) download.abort(signal.reason); };
    signal.addEventListener('abort', stop, { once: true });
    const res = await fetch('/api/speech', {
      method: 'POST',
      headers: ownerHeaders(owner),
      body: JSON.stringify({ text }),
      signal: download.signal,
    });
    if (!res.ok) throw Error((await res.json()).error || 'Audio unavailable.');
    if (!res.body || !canPlayWhileLoading()) {
      const blob = await res.blob();
      signal.throwIfAborted();
      return remember(blob);
    }
    started = true;
    const { audio, whole } = playWhileLoading(res.body, signal);
    const done = whole.then((blob) => { if (replay) remember(blob); }).catch(() => undefined)
      .finally(() => { if (replay?.loading?.done === done) replay.loading = undefined; });
    if (replay) replay.loading = { text, owner, done };
    finishing = done;
    return audio;
  }
  const audio = cached ?? (await load());
  audio.playbackRate = rate;
  let stop = () => audio.pause();
  try {
    await new Promise<void>((resolve, reject) => {
      audio.onended = () => resolve();
      audio.onerror = () => reject(Error('Could not play the reply.'));
      stop = () => {
        audio.pause();
        resolve();
      };
      signal.addEventListener('abort', stop, { once: true });
      signal.throwIfAborted();
      void audio.play().catch(reject);
    });
  } finally {
    signal.removeEventListener('abort', stop);
    audio.onended = audio.onerror = null;
    audio.pause();
    if (!replay || finishing) URL.revokeObjectURL(audio.src);
  }
}

const taskPlan = z.discriminatedUnion('action', [
  z.object({ action: z.literal('finish') }),
  z.object({ action: z.literal('clarify'), question: z.string().trim().min(1) }),
  z.object({
    action: z.enum(['create', 'correct']),
    title: z.string().trim().min(1).max(200),
    scheduledAt: z.string().datetime({ offset: true }).nullable(),
    durationMin: z.number().int().min(1).max(1440),
  }),
]);
type Task = { title: string; scheduledAt: string | null; durationMin: number };
type Event = Appointment;
export type Draft = {
  sessionId: string;
  callId: string;
  item: Event | Task;
  conflict?: string;
  duplicate?: boolean;
  options?: Event[];
};
export function planDraft(data: unknown, calendar: boolean, now = Date.now(), previous?: Draft['item']) {
  if (calendar) return calendarPlan(data, now);
  const plan = taskPlan.parse(data);
  if (plan.action === 'clarify' || plan.action === 'finish') return plan;
  const { title, durationMin } = plan;
  const scheduledAt =
    plan.scheduledAt ??
    (plan.action === 'correct' && previous && 'scheduledAt' in previous ? previous.scheduledAt : null);
  if (scheduledAt && Date.parse(scheduledAt) <= now) throw Error('Choose a future time.');
  return { action: 'review' as const, event: { title, scheduledAt, durationMin } };
}

export function approval(words: string, draft: Draft) {
  const value = words
    .toLowerCase()
    .trim()
    .replace(/[.!?]+$/, '');
  if (draft.duplicate) return false;
  return draft.conflict
    ? /^(yes )?save (it )?anyway( please)?$/.test(value)
    : /^(save|save it|confirm|save event|save task)$/.test(value);
}

export async function saveDraft(owner: string, draft: Draft, signal: AbortSignal) {
  const { item, sessionId, callId } = draft;
  if (draft.duplicate) throw Error('Choose another time.');
  const calendar = 'startAt' in item;
  const body = {
    consent: true,
    sessionId,
    callId,
    scope: calendar ? 'calendar' : 'general',
    name: calendar ? 'create_calendar_event' : 'create_task',
    arguments: { ...item, ...(draft.conflict ? { allowScheduleConflict: true } : {}) },
  };
  const tool = '/api/realtime/tool';
  const unscheduled = !calendar && !item.scheduledAt;
  const result = unscheduled
    ? await voicePost(
        '/api/tasks',
        owner,
        { title: item.title, durationMin: item.durationMin, idempotencyKey: callId },
        signal,
      )
    : await voicePost(tool, owner, body, signal).catch(() => {
        signal.throwIfAborted();
        return voicePost(tool, owner, { ...body, verifyOnly: true }, signal);
      });
  if (result.duplicate || result.requiresConfirmation) {
    const options = calendar
      ? (result.alternatives || [])
          .flatMap((v: string) => moveAppointment(item, Date.parse(v)) ?? [])
          .slice(0, 2)
      : [];
    return {
      blocked: {
        ...draft,
        duplicate: !!result.duplicate,
        options,
        conflict: result.duplicate
          ? 'Already on your schedule. Choose another time.'
          : result.warnings?.join(' ') || 'This overlaps your schedule.',
      } as Draft,
    };
  }
  const row = calendar ? result.event : result.task;
  if (
    (!unscheduled && result.success !== true) ||
    !row?.id ||
    row.title !== item.title ||
    (calendar
      ? Date.parse(row.startAt) !== Date.parse(item.startAt) ||
        Date.parse(row.endAt) !== Date.parse(item.endAt)
      : row.durationMin !== item.durationMin ||
        (item.scheduledAt && Date.parse(row.startAt) !== Date.parse(item.scheduledAt)))
  )
    throw Error(result.error || 'Save unconfirmed. Check your schedule before retrying.');
  return { message: result.warnings?.join(' ') || (calendar ? 'Event saved.' : 'Task saved.') };
}
