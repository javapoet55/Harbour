import { expect, it, vi } from 'vitest';
import { POST as plan } from './voice/task-plan/route';
import { POST as session } from './realtime/task-session/route';
import { POST as dictation } from './realtime/transcription-session/route';
import { POST as photo } from './shopping/recognize/route';
import { POST as upload } from './transcribe/route';
import { takeAiQuota } from '@/server/ai-quota';
vi.mock('@/server/auth', () => ({ requireUser: async () => ({id: 'user', timeZone: 'America/Los_Angeles'}) }));
vi.mock('@/server/voice/usage', () => ({ voiceAllowanceResponse: vi.fn() }));
vi.mock('@/server/ai-api-costs', () => ({ recordApiReceipt: vi.fn(), apiCostOperation: () => true }));
vi.mock('@/server/ai-quota', () => ({takeAiQuota:vi.fn(), refundAiQuota:vi.fn()}));

it('rejects raw uploads and live sessions before quota or credentials even with consent', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  vi.stubEnv('OPENAI_API_KEY', 'fixture');
  try {
    for (const post of [session, dictation, photo, upload]) {
      const body = post === photo ? { consent: true, imageData: '/9j/AA==', labels: ['mouse'], text: [] } : { consent: true };
      const response = await post(new Request('https://example.org', {method:'POST', body:JSON.stringify(body)}));
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({code:'AI_UNSCREENED_INPUT'});
    }
    const shopping = await dictation(new Request('https://example.org', {
      method: 'POST', body: JSON.stringify({ consent: true, scope: 'shopping' }),
    }));
    expect(shopping.status).toBe(403);
    const legacy = await shopping.json();
    expect(legacy.code).toBe('AI_UNSCREENED_INPUT');
    expect(legacy.error).toContain('keyboard microphone');
    expect(legacy.error).not.toContain('Listen');
    const calendar = await session(new Request('https://example.org', {
      method: 'POST', body: JSON.stringify({ consent: true, scope: 'calendar' }),
    }));
    expect(calendar.status).toBe(403);
    const refusal = await calendar.json();
    expect(refusal.code).toBe('AI_UNSCREENED_INPUT');
    expect(refusal.error).toContain('Calendar');
    expect(refusal.error).not.toContain('Listen');
    expect(fetch).not.toHaveBeenCalled();
    expect(takeAiQuota).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
});

it('screens Calendar dictation and returns only a review draft, never a task or a credential', async () => {
  const upstream = vi.fn();
  vi.stubGlobal('fetch', upstream);
  vi.stubEnv('OPENAI_API_KEY', 'fixture');
  const send = (extra = {}) => plan(new Request('https://example.org/api/voice/task-plan', {
    method: 'POST', body: JSON.stringify({
      consent: true, scope: 'calendar', transcript: 'Dentist tomorrow at 11 AM for 30 minutes', ...extra,
    }),
  }));
  const event = { action: 'review', title: 'Dentist', location: 'Downtown', notes: '', question: '',
    startAt: '2099-01-01T11:00:00-08:00', endAt: '2099-01-01T11:30:00-08:00' };
  function answer(value: unknown) {
    upstream.mockResolvedValueOnce(Response.json({ status: 'completed', output: [
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] },
    ] }));
  }
  try {
    for (const extra of [{ consent: false }, { audio: 'bytes' }, { realtime: true }]) {
      expect((await send(extra)).status).toBe(400);
    }
    expect((await send({ pending: 'election' })).status).toBe(422);
    expect(upstream).not.toHaveBeenCalled();
    answer(event);
    expect(await (await send()).json()).toEqual(event);
    const body = JSON.parse(upstream.mock.calls[0][1].body);
    expect(body.text.format.name).toBe('calendar_plan');
    expect(body.tools).toBeUndefined();
    expect(body.store).toBe(false);
    expect(JSON.parse(body.input).clock.timeZone).toBe('America/Los_Angeles');
    answer({ ...event, endAt: null });
    // A missing duration defaults to 30 minutes and still must go through review.
    expect(await (await send({ transcript: 'Dentist tomorrow at 11 AM' })).json()).toEqual({
      ...event, endAt: new Date(event.endAt).toISOString(),
    });
    answer({ ...event, startAt: event.endAt });
    expect(await (await send()).json()).toMatchObject({ action: 'clarify' });
    answer({ ...event, allowScheduleConflict: true });
    expect((await send()).status).toBe(502);
  } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
});
