import { expect, it, vi } from 'vitest';
import { POST as session } from './realtime/task-session/route';
import { POST as dictation } from './realtime/transcription-session/route';
import { POST as photo } from './shopping/recognize/route';
import { POST as upload } from './transcribe/route';
import { takeAiQuota } from '@/server/ai-quota';
vi.mock('@/server/auth', () => ({ requireUser: async () => ({id: 'user'}) }));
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
    expect(fetch).not.toHaveBeenCalled();
    expect(takeAiQuota).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
});
