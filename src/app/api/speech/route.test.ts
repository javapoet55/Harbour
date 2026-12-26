import { voiceAllowanceResponse } from '@/server/voice/usage';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { requireUser } from '@/server/auth';
import { refundAiQuota } from '@/server/ai-quota';
import { POST } from './route';
import { nexdoPersonality } from '@/server/assistant-personality';
vi.mock('@/server/ai-quota', () => ({ takeAiQuota: vi.fn(), refundAiQuota: vi.fn() })); // The daily quota has its own tests.

vi.mock('@/server/auth', () => ({ requireUser: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetAllMocks(); });
const request = (text: unknown) => new Request('https://harbour.test/api/speech', {
  method: 'POST', body: JSON.stringify({ text }), headers: { 'Content-Type': 'application/json' },
});

it('requires authentication before calling the speech provider', async () => {
  vi.mocked(requireUser).mockRejectedValue(new Error('UNAUTHENTICATED'));
  const provider = vi.fn(); vi.stubGlobal('fetch', provider);
  expect((await POST(request('Hello'))).status).toBe(401);
  expect(provider).not.toHaveBeenCalled();
});

it('honors disabled spoken replies without calling OpenAI', async () => {
  vi.mocked(requireUser).mockResolvedValue({ preference: { voiceEnabled: false } } as Awaited<ReturnType<typeof requireUser>>);
  const provider = vi.fn(); vi.stubGlobal('fetch', provider);
  expect((await POST(request('Hello'))).status).toBe(403);
  expect(provider).not.toHaveBeenCalled();
});

it('rejects invalid or oversized input without provider usage', async () => {
  const provider = vi.fn(); vi.stubGlobal('fetch', provider);
  for (const text of ['', 12, 'a'.repeat(4001)]) expect((await POST(request(text))).status).toBe(400);
  expect(provider).not.toHaveBeenCalled();
});

it('returns private MP3 audio and sends the key only to OpenAI', async () => {
  vi.stubEnv('OPENAI_API_KEY', 'test-secret');
  const provider = vi.fn().mockResolvedValue(new Response(new Uint8Array([73, 68, 51])));
  vi.stubGlobal('fetch', provider);
  const result = await POST(request('Hello from Harbour.'));
  expect(result.headers.get('Content-Type')).toBe('audio/mpeg');
  expect(result.headers.get('Cache-Control')).toContain('no-store');
  expect(await result.text()).toBe('ID3');
  const [url, options] = provider.mock.calls[0];
  expect(url).toBe('https://api.openai.com/v1/audio/speech');
  expect(options.headers.Authorization).toBe('Bearer test-secret');
  expect(JSON.parse(options.body)).toMatchObject({ model: 'gpt-4o-mini-tts', voice: 'coral' });
  expect(JSON.parse(options.body).instructions).toBe(nexdoPersonality);
});

it('handles missing credentials and redacts provider errors', async () => {
  vi.stubEnv('OPENAI_API_KEY', '');
  expect((await POST(request('Hello'))).status).toBe(503);
  vi.stubEnv('OPENAI_API_KEY', 'test-secret');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('private provider detail', { status: 429 })));
  const result = await POST(request('Hello'));
  expect(result.status).toBe(502);
  expect(await result.text()).not.toContain('private provider detail');
});

vi.mock('@/server/voice/usage', () => ({ voiceAllowanceResponse: vi.fn().mockResolvedValue(null) }));
it('blocks exhausted monthly allowance before contacting the provider', async () => {
  vi.mocked(requireUser).mockResolvedValue({ id: 'exhausted', timeZone: 'America/Los_Angeles' } as never);
  vi.mocked(voiceAllowanceResponse).mockResolvedValueOnce(Response.json({ code: 'VOICE_MONTHLY_LIMIT_REACHED' }, { status: 429 }));
  vi.stubEnv('OPENAI_API_KEY', 'test-key');
  const provider = vi.fn(); vi.stubGlobal('fetch', provider);
  const response = await POST(request('Hello'));
  expect(response.status).toBe(429);
  expect(await response.json()).toMatchObject({ code: 'VOICE_MONTHLY_LIMIT_REACHED' });
  expect(voiceAllowanceResponse).toHaveBeenCalledWith('exhausted', 'America/Los_Angeles');
  expect(provider).not.toHaveBeenCalled();
});

beforeEach(() => { vi.mocked(requireUser).mockResolvedValue({ id: 'voice-user', timeZone: 'America/Los_Angeles' } as Awaited<ReturnType<typeof requireUser>>); });

it('does not start paid voice when the allowance lookup fails', async () => {
  vi.mocked(requireUser).mockResolvedValue({ id: 'voice-user', timeZone: 'America/Los_Angeles' } as never);
  vi.mocked(voiceAllowanceResponse).mockRejectedValueOnce(new Error('database unavailable'));
  vi.stubEnv('OPENAI_API_KEY', 'test-key');
  const provider = vi.fn(); vi.stubGlobal('fetch', provider);
  const response = await POST(request('Hello'));
  expect(response.status).toBeGreaterThanOrEqual(500);
  expect(provider).not.toHaveBeenCalled();
});

const delta = (text: string) => `data: ${JSON.stringify({ type: 'speech.audio.delta', audio: Buffer.from(text).toString('base64') })}\n\n`;
const finished = `data: ${JSON.stringify({ type: 'speech.audio.done', usage: { input_tokens: 1, output_tokens: 1 } })}\n\n`;
function provider() {
  let control!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(value) { control = value; } });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { headers: { 'content-type': 'text/event-stream' } })));
  const encoder = new TextEncoder();
  return { send: (text: string) => control.enqueue(encoder.encode(text)), end: () => control.close() };
}
it('sends the first audio on before the provider has finished speaking', async () => {
  vi.stubEnv('OPENAI_API_KEY', 'test-secret');
  const speech = provider();
  speech.send(delta('one'));
  const response = await POST(request('Hello'));
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  expect(Buffer.from((await reader.read()).value!).toString()).toBe('one');
  speech.send(delta('two') + finished); speech.end();
  expect(Buffer.from((await reader.read()).value!).toString()).toBe('two');
  expect((await reader.read()).done).toBe(true);
});
it('answers with an error and gives the reply back when no audio arrives', async () => {
  vi.stubEnv('OPENAI_API_KEY', 'test-secret');
  const speech = provider();
  speech.send('data: {"type":"error"}\n\n'); speech.end();
  expect((await POST(request('Hello'))).status).toBe(502);
  expect(refundAiQuota).toHaveBeenCalledTimes(1);
});
it('breaks off, never ends normally, when the speech is cut short', async () => {
  vi.stubEnv('OPENAI_API_KEY', 'test-secret');
  const speech = provider();
  speech.send(delta('one')); speech.end();
  const response = await POST(request('Hello'));
  await expect(response.arrayBuffer()).rejects.toThrow('Incomplete');
});
