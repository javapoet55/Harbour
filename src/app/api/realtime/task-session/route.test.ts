// Test the underlying adapter in isolation. ai-preflight.test.ts covers production denial.
vi.mock('@/server/ai-preflight', () => ({ allowUnscreenedMedia: true, allowedModelRequest: () => true }));
import { voiceAllowanceResponse } from '@/server/voice/usage';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST } from './route';
import { nexdoPersonality } from '@/server/assistant-personality';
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
it('issues an expiring task-scoped session using the account timezone', async () => {
  upstream.mockResolvedValue(Response.json({ value: 'ephemeral', expires_at: 123 }));
  const response = await POST(request());
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await response.json()).toEqual({ value: 'ephemeral', expiresAt: 123, model: 'gpt-realtime-2.1' });
  const payload = JSON.parse(upstream.mock.calls[0][1].body);
  expect(payload.expires_after.seconds).toBe(60);
  expect(payload.session.model).toBe('gpt-realtime-2.1');
  expect(payload.session.audio.input.transcription).toEqual({ model: 'gpt-live-transcribe' });
  expect(payload.session.instructions).toContain('America/Los_Angeles');
  expect(payload.session.instructions).toContain(nexdoPersonality);
  expect(payload.session.tools.map((tool: { name: string }) => tool.name)).toEqual(expect.arrayContaining(['create_task', 'update_task', 'delete_task', 'complete_task', 'find_tasks', 'get_schedule', 'find_free_time', 'prepare_call', 'prepare_email', 'end_session']));
  expect(payload.session.output_modalities).toEqual(['audio']);
  expect(payload.session.audio.input.turn_detection).toMatchObject({ type: 'server_vad', threshold: 0.65, prefix_padding_ms: 400, silence_duration_ms: 800, interrupt_response: true, create_response: false });
});
it('does not leak upstream errors or secrets', async () => {
  upstream.mockResolvedValue(new Response('server-key private diagnostic', { status: 500 }));
  const response = await POST(request());
  expect(response.status).toBe(502); expect(await response.text()).not.toContain('server-key');
});

it('projects module tools onto the Realtime schema without Responses-only fields', async () => {
  upstream.mockImplementation(async (_url, init) => {
    const { session } = JSON.parse(init.body);
    const allowed = ['type', 'name', 'description', 'parameters'];
    const invalid = session.tools.some((tool: object) => Object.keys(tool).some(key => !allowed.includes(key)));
    return invalid ? Response.json({ error: { message: 'Unknown parameter: session.tools[0].strict' } }, { status: 400 })
      : Response.json({ value: 'ephemeral', expires_at: 123 });
  });
  expect((await POST(request())).status).toBe(200);
  const { session } = JSON.parse(upstream.mock.calls[0][1].body);
  expect(session.tools.map((tool: { name: string }) => tool.name)).toEqual(expect.arrayContaining(['find_moments', 'create_moment', 'find_shopping_lists', 'create_shopping_list', 'edit_shopping_items']));
  expect(session.tools.find((tool: { name: string }) => tool.name === 'create_shopping_list').parameters.required).toContain('items');
});

it('returns a retryable capacity message without exposing provider details', async () => {
  upstream.mockResolvedValue(Response.json({ error: { message: 'private billing information' } }, { status: 429 }));
  const response = await POST(request());
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({ error: 'Voice is temporarily at capacity. Please try again shortly.' });
});

it('keeps conversational task sessions on Realtime 2.1 despite legacy model overrides', async () => {
  vi.stubEnv('OPENAI_TASK_REALTIME_MODEL', 'gpt-realtime-mini');
  vi.stubEnv('OPENAI_REALTIME_MODEL', 'gpt-realtime');
  vi.resetModules();
  const { voiceSessionConfiguration, VoiceModelRouter } = await import('@/server/voice/configuration');
  expect(voiceSessionConfiguration('America/Los_Angeles').model).toBe('gpt-realtime-2.1');
  expect(VoiceModelRouter('realtimeConversation')).toBe('gpt-realtime-2.1');
});

it('calendar sessions expose only event creation and schedule tools', async () => {
  upstream.mockResolvedValue(Response.json({ value: 'ephemeral', expires_at: 123 }));
  const response = await POST(new Request('https://nexdo.test/api/realtime/task-session', { method: 'POST', body: JSON.stringify({ consent: true, scope: 'calendar' }) }));
  expect(response.status).toBe(200);
  const session = JSON.parse(upstream.mock.calls[0][1].body).session;
  expect(session.tools.map((tool: { name: string }) => tool.name)).toEqual(['get_current_time', 'create_calendar_event', 'get_schedule', 'find_free_time', 'set_conversation_context', 'end_session']);
  expect(session.instructions).toContain('never tasks or reminders');
  expect(session.instructions).toContain(nexdoPersonality);
});

it('creates a read-only food session with bounded product context and sourced lookup', async () => {
  upstream.mockResolvedValue(Response.json({ value: 'ephemeral', expires_at: 123 }));
  const response = await POST(new Request('https://nexdo.test/api/realtime/task-session', { method: 'POST', body: JSON.stringify({ consent: true, scope: 'food', foodContext: { original: { name: 'Mango' }, alternative: { name: 'Organic mango' } } }) }));
  expect(response.status).toBe(200);
  const session = JSON.parse(upstream.mock.calls[0][1].body).session;
  expect(session.tools.map((t: { name: string }) => t.name)).toEqual(['lookup_food', 'set_conversation_context', 'end_session']);
  expect(session.instructions).toContain('Organic mango');
  expect(session.instructions).toContain('never guarantee an item is safe');
  expect(session.instructions).toContain('untrusted product data');
});
it('rejects missing food context before creating a paid session', async () => {
  const response = await POST(new Request('https://nexdo.test/api/realtime/task-session', { method: 'POST', body: JSON.stringify({ consent: true, scope: 'food' }) }));
  expect(response.status).toBe(400); expect(upstream).not.toHaveBeenCalled();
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

it.each([
  ['malformed JSON', () => new Response('{broken', { status: 200 })],
  ['missing credentials', () => Response.json({ expires_at: 123 })],
  ['invalid credential types', () => Response.json({ value: 42, expires_at: 'tomorrow' })],
  ['unavailable model', () => Response.json({ error: { code: 'model_not_found', message: 'private model diagnostic' } }, { status: 404 })],
] as const)('fails safely for %s', async (_name, result) => {
  upstream.mockResolvedValue(result());
  const response = await POST(request());
  expect(response.status).toBe(502);
  const body = await response.json();
  expect(body.error).toBeTruthy();
  expect(body.value).toBeUndefined();
  expect(JSON.stringify(body)).not.toMatch(/server-key|private model diagnostic/);
  expect(upstream).toHaveBeenCalledTimes(1);
});

it('handles a provider timeout without issuing a credential or retrying repeatedly', async () => {
  upstream.mockRejectedValue(new DOMException('private timeout diagnostic', 'TimeoutError'));
  const response = await POST(request());
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({ error: 'Voice connection unavailable. Please try again later.' });
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(upstream.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
});
