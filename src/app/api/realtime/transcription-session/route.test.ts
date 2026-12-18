// Test the underlying adapter in isolation. ai-preflight.test.ts covers production denial.
vi.mock('@/server/ai-preflight', () => ({ allowUnscreenedMedia: true, allowedModelRequest: () => true }));
import { voiceAllowanceResponse } from '@/server/voice/usage';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST } from './route';
vi.mock('@/server/ai-quota', () => ({ takeAiQuota: vi.fn(), refundAiQuota: vi.fn() })); // The daily quota has its own tests.
const auth = vi.hoisted(() => ({ requireUser: vi.fn() }));
vi.mock('@/server/auth', () => auth);
const upstream = vi.fn();
const request = (consent = true) => new Request('https://nexdo.test/api/realtime/task-session', { method: 'POST', body: JSON.stringify({ consent }) });
beforeEach(() => {
  auth.requireUser.mockReset().mockResolvedValue({ id: 'voice-user', timeZone: 'America/Los_Angeles' });
  upstream.mockReset(); vi.stubGlobal('fetch', upstream); vi.stubEnv('OPENAI_API_KEY', 'server-key');
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
it('requires login before requesting a paid session', async () => {
  auth.requireUser.mockRejectedValue(new Error('UNAUTHENTICATED'));
  expect((await POST(request())).status).toBe(401); expect(upstream).not.toHaveBeenCalled();
});
it('requires voice consent', async () => {
  expect((await POST(request(false))).status).toBe(400); expect(upstream).not.toHaveBeenCalled();
});
it('returns a configured error when no server key exists', async () => {
  vi.stubEnv('OPENAI_API_KEY', '');
  expect((await POST(request())).status).toBe(503); expect(upstream).not.toHaveBeenCalled();
});
it('issues an expiring continuous transcription session with a VAD-compatible model', async () => {
  upstream.mockResolvedValue(Response.json({ value: 'ephemeral', expires_at: 123 }));
  const response = await POST(request());
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await response.json()).toEqual({ value: 'ephemeral', expiresAt: 123, model: 'gpt-4o-transcribe' });
  const payload = JSON.parse(upstream.mock.calls[0][1].body);
  expect(payload.expires_after.seconds).toBe(60);
  expect(payload.session.type).toBe('transcription');
  expect(payload.session.tools).toBeUndefined();
  expect(payload.session.audio.input.turn_detection).toEqual({ type: 'server_vad', threshold: 0.65, silence_duration_ms: 800, prefix_padding_ms: 400 });
  expect(payload.session.model).toBeUndefined();
  expect(payload.session.audio.input.transcription).toEqual({ model: 'gpt-4o-transcribe' });
});
it('does not leak upstream errors or secrets', async () => {
  upstream.mockResolvedValue(new Response('server-key private diagnostic', { status: 500 }));
  const response = await POST(request());
  expect(response.status).toBe(502); expect(await response.text()).not.toContain('server-key');
});

it('uses English grocery guidance for shopping without changing general dictation', async () => {
  upstream.mockResolvedValue(Response.json({value:'ephemeral',expires_at:123}));
  const response=await POST(new Request('https://nexdo.test/api/realtime/transcription-session',{method:'POST',body:JSON.stringify({consent:true,scope:'shopping'})}));
  expect(response.status).toBe(200);
  const input=JSON.parse(upstream.mock.calls[0][1].body).session.audio.input;
  expect(input.transcription.language).toBe('en');
  expect(input.transcription.prompt).toContain('English');
  expect(input.transcription.prompt).toContain('quantities');
  expect(input.noise_reduction.type).toBe('near_field');
});

vi.mock('@/server/voice/usage', () => ({ voiceAllowanceResponse: vi.fn().mockResolvedValue(null) }));
it('blocks exhausted monthly allowance before contacting the provider', async () => {
  auth.requireUser.mockResolvedValue({ id: 'exhausted', timeZone: 'America/Los_Angeles' } as never);
  vi.mocked(voiceAllowanceResponse).mockResolvedValueOnce(Response.json({ code: 'VOICE_MONTHLY_LIMIT_REACHED' }, { status: 429 }));
  vi.stubEnv('OPENAI_API_KEY', 'test-key');
  const provider = vi.fn(); vi.stubGlobal('fetch', provider);
  const response = await POST(request());
  expect(response.status).toBe(429);
  expect(await response.json()).toMatchObject({ code: 'VOICE_MONTHLY_LIMIT_REACHED' });
  expect(voiceAllowanceResponse).toHaveBeenCalledWith('exhausted', 'America/Los_Angeles');
  expect(provider).not.toHaveBeenCalled();
});

it('does not start paid voice when the allowance lookup fails', async () => {
  auth.requireUser.mockResolvedValue({ id: 'voice-user', timeZone: 'America/Los_Angeles' } as never);
  vi.mocked(voiceAllowanceResponse).mockRejectedValueOnce(new Error('database unavailable'));
  vi.stubEnv('OPENAI_API_KEY', 'test-key');
  const provider = vi.fn(); vi.stubGlobal('fetch', provider);
  const response = await POST(request());
  expect(response.status).toBeGreaterThanOrEqual(500);
  expect(provider).not.toHaveBeenCalled();
});
