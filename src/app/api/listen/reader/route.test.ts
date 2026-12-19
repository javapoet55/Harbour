import { beforeEach, afterEach, it, vi, expect } from 'vitest';
import { POST } from './route';
import { splitText } from '@/lib/use-reader';

const mocks = vi.hoisted(() => ({
  speak: vi.fn(),
  used: vi.fn(),
  usage: vi.fn(),
  read: vi.fn(),
  fetch: vi.fn(),
  take: vi.fn(),
  refund: vi.fn(),
  data: vi.fn(),
}));
vi.mock('@/server/listen', () => ({ speak: mocks.speak }));
vi.mock('@/server/voice/usage', () => ({ currentVoiceUsage: mocks.usage, recordVoiceUsage: mocks.used }));
vi.mock('@/server/auth', () => ({
  requireUser: async () => ({
    id: 'owner',
    preference: { personalizationEnabled: true, personalizationConsentAt: new Date() },
  }),
}));
vi.mock('@/server/health/telemetry', () => ({
  healthRoute: (_: string, handler: unknown) => handler,
  observedFetch: mocks.fetch,
}));
vi.mock('@/server/listen-discovery', () => ({ discoveryData: mocks.data }));
vi.mock('@/server/listen-article', () => ({ fetchArticle: mocks.read, ArticleError: class extends Error {} }));
vi.mock('@/server/ai-quota', () => ({
  takeAiQuota: mocks.take,
  refundAiQuota: mocks.refund,
  AiQuotaError: class extends Error {},
  aiQuotaResponse: vi.fn(),
}));
vi.mock('@/lib/http', () => ({ jsonError: () => Response.json({ error: 'Unexpected' }, { status: 500 }) }));
const id = 'a'.repeat(64);
const call = (mode: string, extra = {}) =>
  POST(
    new Request('https://example.org/api/listen/reader', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, mode, ...extra }),
    }),
  );
beforeEach(() => {
  vi.stubEnv('OPENAI_API_KEY', 'fixture');
  mocks.data.mockResolvedValue({
    saved: [],
    feeds: [{ items: [{ id, kind: 'article', url: 'https://example.org/source' }] }],
  });
  mocks.read.mockResolvedValue({ text: 'Article text' });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
it('rejects arbitrary URLs and unavailable picks before fetching', async () => {
  expect((await call('article', { url: 'https://example.org' })).status).toBe(400);
  expect((await call('article', { id: 'b'.repeat(64) })).status).toBe(404);
  expect(mocks.read).not.toHaveBeenCalled();
});
it('delivers text only without voice or GPT requests', async () => {
  const res = await call('article');
  expect(await res.json()).toEqual({ text: 'Article text', owner: 'owner' });
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.take).not.toHaveBeenCalled();
});
it('generates a brief with a separate allowance', async () => {
  mocks.fetch.mockResolvedValue(
    Response.json({
      status: 'completed',
      output: [
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: JSON.stringify({ summary: 'Brief', why: 'Relevance', task: 'Compare options' }),
            },
          ],
        },
      ],
    }),
  );
  expect(await (await call('brief')).json()).toMatchObject({ text: 'Brief\n\nRelevance' });
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
  expect(mocks.take.mock.calls[0][1]).toBe('listen_brief');
});
it('refunds failed quick briefs', async () => {
  mocks.fetch.mockResolvedValue(new Response(null, { status: 503 }));
  expect((await call('brief')).status).toBe(502);
  expect(mocks.refund).toHaveBeenCalledOnce();
});
it('preserves long multilingual content across speech sections', () => {
  const text = 'உங்கள் செய்திகள். Hello! 🕒 '.repeat(300);
  const parts = splitText(text, 210);
  expect(parts.every((p) => p.length <= 210)).toBe(true);
  expect(parts.join('').replace(/\s/g, '')).toBe(text.replace(/\s/g, ''));
});

it('keeps local reading available while refusing an AI brief of restricted text', async () => {
  mocks.read.mockResolvedValue({ text: 'Election results' });
  expect((await call('article')).status).toBe(200);
  expect((await call('brief')).status).toBe(422);
  expect(mocks.take).not.toHaveBeenCalled();
  expect(mocks.fetch).not.toHaveBeenCalled();
});

const generate = (why = 'This may reduce booking delays.') =>
  Response.json({
    status: 'completed',
    output: [
      {
        type: 'message',
        content: [
          {
            type: 'output_text',
            text: JSON.stringify({
              summary: 'Scheduling has changed.',
              why,
              task: 'Compare booking workflows',
            }),
          },
        ],
      },
    ],
  });
it.each([30, 60, 180])(
  'creates a personal %i second recording for an ordinary signed-in user',
  async (seconds) => {
    mocks.data.mockResolvedValue({
      saved: [],
      feeds: [{ items: [{ id, kind: 'article', url: 'https://example.org/source' }] }],
      radioProfile: { focus: 'Voice AI', role: 'Founder', sources: 'Never include this', time: '11:00' },
    });
    mocks.fetch.mockResolvedValueOnce(generate());
    mocks.usage.mockResolvedValue({ remainingSeconds: 6000 });
    mocks.speak.mockResolvedValue(Buffer.alloc(16000, 1));
    const res = await call('brief', { seconds, voice: seconds === 180 ? 'ash' : 'coral' });
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await res.json();
    expect(body).toMatchObject({
      owner: 'owner',
      personal: true,
      seconds,
      task: 'Compare booking workflows',
      why: 'This may reduce booking delays.',
    });
    expect(Buffer.from(body.mp3, 'base64')).toHaveLength(16000);
    const payload = JSON.parse(mocks.fetch.mock.calls[0][1].body);
    expect(payload.instructions).toContain('about ' + seconds + ' seconds');
    expect(JSON.parse(payload.input).audience).toEqual({ focus: 'Voice AI', role: 'Founder' });
    expect(mocks.speak.mock.calls[0][1]).toBe(seconds === 180 ? 'B' : 'A');
    expect(mocks.speak.mock.calls[0][2]).toBe(body.text);
    expect(mocks.used).toHaveBeenCalledOnce();
  },
);
it('rejects invalid durations before fetching or charging', async () => {
  expect((await call('brief', { seconds: 600 })).status).toBe(400);
  expect((await call('article', { seconds: 60 })).status).toBe(400);
  expect(mocks.read).not.toHaveBeenCalled();
  expect(mocks.take).not.toHaveBeenCalled();
});
it('blocks restricted model output before speaking and refunds the brief', async () => {
  mocks.fetch.mockResolvedValueOnce(generate('Election results'));
  expect((await call('brief', { seconds: 30 })).status).toBe(422);
  expect(mocks.speak).not.toHaveBeenCalled();
  expect(mocks.refund).toHaveBeenCalledOnce();
});
it('retains the transcript when voice minutes are insufficient', async () => {
  mocks.fetch.mockResolvedValueOnce(generate());
  mocks.usage.mockResolvedValue({ remainingSeconds: 31 });
  const body = await (await call('brief', { seconds: 180 })).json();
  expect(body.personal).toBe(false);
  expect(body.voiceNotice).toMatch(/minutes/);
  expect(body.text).toContain('Scheduling');
  expect(mocks.speak).not.toHaveBeenCalled();
  expect(mocks.used).not.toHaveBeenCalled();
});
it('keeps tasks and questions usable after a speech failure', async () => {
  mocks.fetch.mockResolvedValueOnce(generate());
  mocks.usage.mockResolvedValue({ remainingSeconds: 360 });
  mocks.speak.mockRejectedValueOnce(Error('offline'));
  const body = await (await call('brief', { seconds: 60 })).json();
  expect(body.voiceNotice).toMatch(/unavailable/);
  expect(body.task).toBe('Compare booking workflows');
  expect(mocks.used).not.toHaveBeenCalled();
});
