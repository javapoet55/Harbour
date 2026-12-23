import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { prisma } from '@/server/db';
import { POST as reply } from './route';
import { POST as plan } from '../task-plan/route';
import { recordVoiceTokens } from '@/server/voice/tokens';
import { refundAiQuota, takeAiQuota } from '@/server/ai-quota';
import { voiceAllowanceResponse } from '@/server/voice/usage';

const mock = vi.hoisted(() => ({
  connect: vi.fn(), send: vi.fn(), close: vi.fn(), events: [] as object[],
  user: { id: 'owner', name: 'John Smith', timeZone: 'America/Los_Angeles', preference: { voiceEnabled: true } },
}));
vi.mock('ws', async () => {
  const { EventEmitter } = await import('node:events');
  return { default: class extends EventEmitter {
    constructor(...args: unknown[]) {
      super();
      mock.connect(...args);
      queueMicrotask(() => this.emit('open'));
    }
    send(data: string) {
      mock.send(JSON.parse(data));
      for (const event of mock.events) this.emit('message', Buffer.from(JSON.stringify(event)));
    }
    close() { mock.close(); this.emit('close'); }
  } };
});
vi.mock('@/server/auth', () => ({ requireUser: async () => mock.user }));
vi.mock('@/server/voice/tokens', () => ({ recordVoiceTokens: vi.fn(async () => {}) }));
vi.mock('@/server/ai-quota', () => ({ takeAiQuota: vi.fn(), refundAiQuota: vi.fn() }));
vi.mock('@/server/voice/usage', () => ({ voiceAllowanceResponse: vi.fn() }));

const line = 'Hi John! What task can I create for you? Please include the due date and time.';
const request = (data: object, signal?: AbortSignal) => new Request('https://example.test/api/voice/task-reply', {
  method: 'POST', body: JSON.stringify({ consent: true, ...data }), signal,
});
const speak = (extra = {}) => reply(request({ text: line, ...extra }));
const draft = (extra = {}) => plan(request({ realtime: true, transcript: 'Buy milk tomorrow at noon', ...extra }));
const done = (output: object[], status = 'completed') => ({ type: 'response.done', response: {
  id: 'resp_01', status, output, usage: { input_tokens: 8, output_tokens: 20, total_tokens: 28, output_token_details: { audio_tokens: 18 } },
} });
const delta = { type: 'response.output_audio.delta', delta: Buffer.alloc(2400, 1).toString('base64') };
const message = { type: 'message', content: [{ type: 'output_audio', transcript: line }] };
const task = { action: 'create', title: 'Buy milk', durationMin: 30, scheduledAt: '2099-05-05T12:00:00-07:00', question: '' };
const call = { type: 'function_call', name: 'draft_task', arguments: JSON.stringify(task) };
beforeEach(async () => {
  vi.stubEnv('OPENAI_API_KEY', 'fixture');
  mock.events = [];
  mock.user.name = 'John Smith';
  mock.user.preference.voiceEnabled = true;
  await owner();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  await prisma.user.deleteMany({ where: { id: { in: accounts.splice(0) } } });
});

it('ends the Build 43 session for “I’m done for now” without planning or modifying another task', async () => {
  // A failed planner must not prevent a sign-off after a save or a clarification.
  mock.events = [{ type: 'error', error: { code: 'content_filter' } }];
  const last = { title: task.title, durationMin: task.durationMin, scheduledAt: task.scheduledAt };
  for (const transcript of ["I'm done for now", "I’m done for now.", "No, I'm done for now, thanks!",
    "I am done for now", "That's all for now.", "Nothing else for now, thank you."]) {
    const res = await draft({ transcript, last });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ action: 'finish' });
  }
  const pending = 'Buy bread tomorrow at six';
  expect(await (await draft({ transcript: "I'm done for now", last, pending })).json()).toEqual({ action: 'finish' });
  expect(mock.connect).not.toHaveBeenCalled();
  expect(recordVoiceTokens).not.toHaveBeenCalled();
});

it('leaves task text, corrections and clarification answers with the planner', async () => {
  const clarify = { ...task, action: 'clarify', title: '', question: 'What time would you like?' };
  mock.events = [done([{ ...call, arguments: JSON.stringify(clarify) }])];
  const transcripts = ["Tell Sam I'm done for now", "I'm done for now, but add milk", 'No, make that noon',
    'No', 'Finish the report', "I'm not done for now", 'Done', "That's it"];
  for (const transcript of transcripts) {
    const res = await draft({ transcript, pending: 'Buy bread at six' });
    expect(await res.json()).toEqual(clarify);
  }
  expect(mock.connect).toHaveBeenCalledTimes(transcripts.length);
});

it('uses the Realtime voice on the server and plays only complete 24 kHz audio', async () => {
  mock.events = [delta, delta, done([message])];
  const res = await speak();
  expect(res.headers.get('content-type')).toBe('audio/wav');
  expect(res.headers.get('cache-control')).toContain('no-store');
  const wav = Buffer.from(await res.arrayBuffer());
  expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
  expect(wav.readUInt32LE(24)).toBe(24000);
  expect(wav.readUInt32LE(40)).toBe(4800);
  expect(mock.connect).toHaveBeenCalledWith('wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1',
    expect.objectContaining({ headers: { Authorization: 'Bearer fixture' } }));
  expect(mock.send).toHaveBeenCalledWith({ type: 'response.create', response: expect.objectContaining({
    conversation: 'none', output_modalities: ['audio'], tools: [],
    instructions: expect.stringContaining('warm, polite and conversational'),
    audio: { output: { voice: 'marin', format: { type: 'audio/pcm', rate: 24000 } } },
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: JSON.stringify({ line }) }] }],
  }) });
  expect(recordVoiceTokens).toHaveBeenCalledWith(mock.user.id, expect.objectContaining({ totalTokens: 28, breakdown: expect.objectContaining({ audioOutput: 18 }) }));
  expect(mock.close).toHaveBeenCalledOnce();
});

it('screens both paths before connecting and respects consent, quotas and settings', async () => {
  for (const data of [{ consent: false }, { audio: 'bytes' }, { text: '' }, { tool: 'delete_task' }])
    expect((await speak(data)).status).toBe(400);
  for (const text of ['political debate', 'data:audio/wav;base64,AAAA'])
    expect((await speak({ text })).status).toBe(422);
  expect((await draft({ pending: 'election' })).status).toBe(422);
  expect((await draft({ audio: 'bytes' })).status).toBe(400);
  vi.mocked(voiceAllowanceResponse).mockResolvedValueOnce(new Response('', { status: 429 }));
  expect((await speak()).status).toBe(429);
  mock.user.preference.voiceEnabled = false;
  expect((await speak()).status).toBe(403);
  expect(mock.connect).not.toHaveBeenCalled();
  expect(takeAiQuota).not.toHaveBeenCalled();
});

it('discards partial, interrupted, restricted and canceled replies without repeating the request', async () => {
  for (const events of [[delta, done([message], 'incomplete')], [done([message])], [delta, { type: 'error' }],
    [delta, done([{ type: 'message', content: [{ type: 'output_audio', transcript: 'election' }] }])]]) {
    mock.events = events;
    expect((await speak()).status).toBe(502);
  }
  expect(mock.close).toHaveBeenCalledTimes(4);
  expect((await reply(request({ text: line }, AbortSignal.abort()))).status).toBe(502);
  expect(mock.connect).toHaveBeenCalledTimes(4);
  expect(refundAiQuota).not.toHaveBeenCalled();
  mock.events = [delta, done([message])];
  expect((await speak()).status).toBe(200);
  expect(mock.connect).toHaveBeenCalledTimes(5);
});

it('forces a draft only and validates the same task schema, timezone, and correction scope', async () => {
  mock.events = [done([call])];
  expect(await (await draft()).json()).toEqual(task);
  const { response } = mock.send.mock.calls[0][0];
  expect(response.tool_choice).toEqual({ type: 'function', name: 'draft_task' });
  expect(response.tools).toHaveLength(1);
  expect(JSON.parse(response.input[0].content[0].text).clock.timeZone).toBe('America/Los_Angeles');
  for (const output of [[call, call], [{ ...call, name: 'create_task' }],
    [{ ...call, arguments: JSON.stringify({ ...task, taskId: 'other' }) }],
    [{ ...call, arguments: JSON.stringify({ ...task, action: 'correct' }) }]]) {
    mock.events = [done(output)];
    expect((await draft()).status).toBe(502);
  }
});

it('accepts one completed draft with reasoning metadata and rejects incomplete calls', async () => {
  mock.events = [done([{ type: 'reasoning' }, { ...call, status: 'completed' }])];
  expect(await (await draft()).json()).toEqual(task);
  mock.events = [done([{ ...call, status: 'incomplete' }])];
  const invalid = await draft();
  expect(invalid.status).toBe(502);
  expect(await invalid.json()).toEqual({ error: 'I couldn’t confirm the task details. Nothing was saved. Please say the full task again.' });
});

it('uses one screened structured fallback on a transport error, never on duplicate calls', async () => {
  const responses = vi.fn().mockResolvedValueOnce(Response.json({ status: 'completed', output: [
    { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(task) }] },
  ] }));
  vi.stubGlobal('fetch', responses);
  mock.events = [{ type: 'error' }];
  expect(await (await draft()).json()).toEqual(task);
  expect(takeAiQuota).not.toHaveBeenCalled();
  expect(refundAiQuota).not.toHaveBeenCalled();
  expect(responses.mock.calls[0][0]).toBe('https://api.openai.com/v1/responses');
  mock.events = [done([call, call])];
  expect((await draft()).status).toBe(502);
  mock.events = [{ type: 'error', error: { code: 'content_policy_violation' } }];
  expect((await draft()).status).toBe(502);
  mock.events = [done([call], 'incomplete')];
  expect((await draft()).status).toBe(502);
  expect(responses).toHaveBeenCalledOnce();
});

it('allows more than ten task replies without debiting the daily speech quota or caching task text', async () => {
  mock.events = [delta, done([message])];
  for (let i = 0; i < 12; i++) expect((await speak({ text: 'Added milk.' })).status).toBe(200);
  expect(mock.connect).toHaveBeenCalledTimes(12);
  expect(voiceAllowanceResponse).toHaveBeenCalledTimes(12);
  expect(takeAiQuota).not.toHaveBeenCalled();
});

const accounts: string[] = [];
async function owner() {
  const id = crypto.randomUUID();
  mock.user.id = id;
  await prisma.user.create({ data: { id, name: mock.user.name, email: id + '@example.test', passwordHash: 'test' } });
  accounts.push(id);
}

it('reuses a complete welcome for the same account only and rechecks limits and permissions on hits', async () => {
  mock.events = [delta, done([message])];
  const first = await (await speak()).arrayBuffer();
  expect(await (await speak()).arrayBuffer()).toEqual(first);
  expect(mock.connect).toHaveBeenCalledOnce();
  expect(recordVoiceTokens).toHaveBeenCalledOnce();
  expect(voiceAllowanceResponse).toHaveBeenCalledTimes(2);
  vi.mocked(voiceAllowanceResponse).mockResolvedValueOnce(Response.json({ code: 'VOICE_MONTHLY_LIMIT_REACHED' }, { status: 429 }));
  const limited = await speak();
  expect(limited.status).toBe(429);
  expect(await limited.json()).toEqual({ code: 'VOICE_MONTHLY_LIMIT_REACHED' });
  expect((await speak({ consent: false })).status).toBe(400);
  mock.user.preference.voiceEnabled = false;
  expect((await speak()).status).toBe(403);
  expect(mock.connect).toHaveBeenCalledOnce();
  mock.user.preference.voiceEnabled = true;
  await owner();
  expect((await speak()).status).toBe(200);
  expect(mock.connect).toHaveBeenCalledTimes(2);
  mock.user.name = 'Jane Smith';
  mock.events = [delta, done([{ ...message, content: [{ type: 'output_audio', transcript: line.replace('John', 'Jane') }] }])];
  expect((await speak({ text: line.replace('John', 'Jane') })).status).toBe(200);
  expect(mock.connect).toHaveBeenCalledTimes(3);
  expect(takeAiQuota).not.toHaveBeenCalled();
});

it('expires greetings after 30 days and never caches a line for a different name', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  mock.events = [delta, done([message])];
  const start = Date.now();
  vi.setSystemTime(start);
  for (let i = 0; i < 2; i++) await speak({ text: line.replace('John', 'Someone') });
  await speak();
  await speak();
  expect(mock.connect).toHaveBeenCalledTimes(3);
  vi.setSystemTime(start + 30 * 86400000 - 1);
  await speak();
  expect(mock.connect).toHaveBeenCalledTimes(3);
  vi.setSystemTime(start + 30 * 86400000);
  await speak();
  expect(mock.connect).toHaveBeenCalledTimes(4);
});

it('recovers an empty completed turn but never retries a refusal or a malformed draft', async () => {
  const responses = vi.fn().mockResolvedValueOnce(Response.json({ status: 'completed', output: [
    { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(task) }] },
  ] }));
  vi.stubGlobal('fetch', responses);
  mock.events = [done([{ type: 'reasoning' }])];
  expect(await (await draft()).json()).toEqual(task);
  for (const output of [[{ type: 'message', content: [{ type: 'refusal' }] }], [{ ...call, arguments: 'bad' }]]) {
    mock.events = [done(output)];
    expect((await draft()).status).toBe(502);
  }
  expect(responses).toHaveBeenCalledOnce();
});

it('asks for a fresh task on a fragment, then resolves the repeated task and PM without a model call', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-23T07:25:00Z'));
  mock.events = [done([{ type: 'message', content: [{ type: 'output_text', text: 'What?' }] }])];
  const repeat = await draft({ transcript: 'Adal' });
  expect(repeat.status).toBe(200);
  expect(await repeat.json()).toEqual({ action: 'clarify', resetPending: true, question: 'Could you repeat the full task?' });
  const task = 'Read book tomorrow at 11:30';
  for (const pending of [undefined, 'Adal']) {
    expect(await (await draft({ transcript: task, pending })).json()).toMatchObject({
      action: 'clarify', question: 'Did you mean 11:30 AM or 11:30 PM?',
    });
  }
  expect(await (await draft({ transcript: 'PM', pending: task })).json()).toMatchObject({
    action: 'create', title: 'Read book', scheduledAt: '2026-12-24T07:30:00.000Z',
  });
  expect(mock.connect).not.toHaveBeenCalled();
});

it('discards a text-only answer instead of treating it as a task or a service outage', async () => {
  const responses = vi.fn();
  vi.stubGlobal('fetch', responses);
  const text = { type: 'message', status: 'completed', content: [{ type: 'output_text', text: 'What task?' }] };
  mock.events = [done([{ type: 'reasoning' }, text])];
  const result = await draft();
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ action: 'clarify', resetPending: true, question: 'Could you repeat the full task?' });
  for (const output of [[{ ...text, status: 'incomplete' }], [text, call, call], [text, { ...call, name: 'other' }]]) {
    mock.events = [done(output)];
    expect((await draft()).status).toBe(502);
  }
  expect(responses).not.toHaveBeenCalled();
});

it('handles a second independent spoken task and its clarification without losing the prior task', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-21T07:41:59Z'));
  const last = { title: 'Call Maya', durationMin: 30 };
  const pending = 'Buy groceries tomorrow at six';
  expect(await (await draft({ transcript: pending, last })).json()).toMatchObject({ action: 'clarify' });
  expect(await (await draft({ pending, last, transcript: 'six PM' })).json()).toMatchObject({
    action: 'create', title: 'Buy groceries', scheduledAt: '2026-12-22T02:00:00.000Z',
  });
  expect(mock.connect).not.toHaveBeenCalled();
  mock.events = [done([{ ...call, arguments: JSON.stringify({ ...task, action: 'correct' }) }])];
  expect(await (await draft({ last, transcript: 'Actually make that tomorrow at six PM' })).json())
    .toMatchObject({ action: 'correct' });
  expect(mock.connect).toHaveBeenCalledOnce();
});

it('reuses exact Marin clips across accounts, with one generation for concurrent misses', async () => {
  const phrases = ['Did you mean 11:30 AM or 11:30 PM?', 'Did you mean 6 AM or 6 PM?',
    'Could you repeat the full task?', 'Saved. Anything else to add?', 'Updated. Anything else to add?',
    'Anything else to add?', 'You’re all set.', 'Of course. What would you like to add?'];
  for (const text of phrases) {
    mock.events = [delta, done([{ ...message, content: [{ type: 'output_audio', transcript: text.replace('’', "'") }] }])];
    const [a, b] = await Promise.all([speak({ text }), speak({ text })]);
    expect(a.status).toBe(200);
    const bytes = await a.arrayBuffer();
    expect(await b.arrayBuffer()).toEqual(bytes);
    mock.user.id = crypto.randomUUID();
    expect(await (await speak({ text })).arrayBuffer()).toEqual(bytes);
  }
  expect(mock.connect).toHaveBeenCalledTimes(phrases.length);
  expect(recordVoiceTokens).toHaveBeenCalledTimes(phrases.length);
  expect(voiceAllowanceResponse).toHaveBeenCalledTimes(3 * phrases.length);
  vi.mocked(voiceAllowanceResponse).mockResolvedValueOnce(new Response('', { status: 429 }));
  expect((await speak({ text: phrases[0] })).status).toBe(429);
  expect((await speak({ text: phrases[0], consent: false })).status).toBe(400);
  mock.user.preference.voiceEnabled = false;
  expect((await speak({ text: phrases[0] })).status).toBe(403);
  expect(mock.connect).toHaveBeenCalledTimes(phrases.length);
});

it('never stores a mismatched generation as a personalized greeting', async () => {
  mock.events = [delta, done([{ ...message, content: [{ type: 'output_audio', transcript: 'Hi someone else!' }] }])];
  expect((await speak()).status).toBe(502);
  expect(await prisma.taskVoiceClip.count({ where: { userId: mock.user.id } })).toBe(0);
  mock.events = [delta, done([message])];
  expect((await speak()).status).toBe(200);
  expect(mock.connect).toHaveBeenCalledTimes(2);
});

it('reuses the original WAV per clock time and expires it after 30 days', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const start = Date.now();
  vi.setSystemTime(start);
  const ask = async (transcript: string) => (await (await draft({ transcript })).json()).question;
  const first = await ask('Read book tomorrow at 11:35');
  const second = await ask('Call Sam today at 11:36');
  const generate = (transcript: string, sample: number) => {
    mock.events = [{ ...delta, delta: Buffer.alloc(2400, sample).toString('base64') },
      done([{ ...message, content: [{ type: 'output_audio', transcript }] }])];
  };
  generate('Did you mean eleven thirty-five a.m. or eleven thirty-five p.m.?', 1);
  const original = await speak({ text: first });
  expect(original.status).toBe(200);
  const audio = Buffer.from(await original.arrayBuffer());
  expect(audio.subarray(44)).toEqual(Buffer.alloc(2400, 1));
  generate('Did you mean 11:36A.M. or 11:36 P.M.?', 2);
  const other = await speak({ text: second });
  expect(other.status).toBe(200);
  expect(Buffer.from(await other.arrayBuffer()).subarray(44)).toEqual(Buffer.alloc(2400, 2));
  await owner();
  const again = await ask('Buy milk today at 11:35');
  vi.setSystemTime(start + 30 * 86400000 - 1);
  expect(Buffer.from(await (await speak({ text: again })).arrayBuffer())).toEqual(audio);
  expect(mock.connect).toHaveBeenCalledTimes(2);
  expect(recordVoiceTokens).toHaveBeenCalledTimes(2);
  vi.setSystemTime(start + 30 * 86400000);
  generate(first, 3);
  expect(Buffer.from(await (await speak({ text: again })).arrayBuffer()).subarray(44)).toEqual(Buffer.alloc(2400, 3));
  expect(mock.connect).toHaveBeenCalledTimes(3);
});

it('never shares task-specific, invalid or mixed-time questions', async () => {
  for (const text of ['Did you mean 6 AM or 6 PM? Call Sam', 'Did you mean 0 AM or 0 PM?',
    'Did you mean 13 AM or 13 PM?', 'Did you mean 4:60 AM or 4:60 PM?', 'Did you mean 4 AM or 5 PM?']) {
    mock.events = [delta, done([{ ...message, content: [{ type: 'output_audio', transcript: text }] }])];
    mock.connect.mockClear();
    for (let i = 0; i < 2; i++) expect((await speak({ text })).status).toBe(200);
    expect(mock.connect).toHaveBeenCalledTimes(2);
  }
});

it('rejects a wrong time or extra words before storing a clarification', async () => {
  const text = 'Did you mean 12:05 AM or 12:05 PM?';
  for (const transcript of [text.replace('05 PM', '06 PM'), text.replace('AM', 'PM'), text + ' Buy milk.']) {
    mock.events = [delta, done([{ ...message, content: [{ type: 'output_audio', transcript }] }])];
    expect((await speak({ text })).status).toBe(502);
  }
  const transcript = 'Did you mean twelve oh five AM or twelve oh five PM?';
  mock.events = [delta, done([{ ...message, content: [{ type: 'output_audio', transcript }] }])];
  for (let i = 0; i < 2; i++) expect((await speak({ text })).status).toBe(200);
  expect(mock.connect).toHaveBeenCalledTimes(4);
});
