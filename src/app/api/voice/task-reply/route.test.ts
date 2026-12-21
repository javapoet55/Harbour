import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST as reply } from './route';
import { POST as plan } from '../task-plan/route';
import { recordVoiceTokens } from '@/server/voice/tokens';
import { refundAiQuota, takeAiQuota } from '@/server/ai-quota';
import { voiceAllowanceResponse } from '@/server/voice/usage';

const mock = vi.hoisted(() => ({
  connect: vi.fn(), send: vi.fn(), close: vi.fn(), events: [] as object[],
  user: { id: 'owner', timeZone: 'America/Los_Angeles', preference: { voiceEnabled: true } },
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
beforeEach(() => {
  vi.stubEnv('OPENAI_API_KEY', 'fixture');
  mock.events = [];
  mock.user.preference.voiceEnabled = true;
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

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
    audio: { output: { voice: 'marin', format: { type: 'audio/pcm', rate: 24000 } } },
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: JSON.stringify({ line }) }] }],
  }) });
  expect(recordVoiceTokens).toHaveBeenCalledWith('owner', expect.objectContaining({ totalTokens: 28, breakdown: expect.objectContaining({ audioOutput: 18 }) }));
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
  expect(refundAiQuota).toHaveBeenCalledTimes(5);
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
