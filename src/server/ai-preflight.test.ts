import { afterEach, expect, it, vi } from 'vitest';
import { topics } from '@/lib/listen-discovery';
import { restrictedTopic } from '@/lib/prompt-policy';
import { requestFor } from './discovery-request';
import { allowedModelRequest } from './ai-preflight';
import { observedFetch } from './health/telemetry';
import { nutritionCallConfig } from './nutrition/config';
import { recordApiReceipt } from './ai-api-costs';

vi.mock('./ai-api-costs', () => ({ recordApiReceipt: vi.fn(), apiCostOperation: () => true }));
vi.mock('@/server/auth', () => ({ requireUser: async () => ({id: 'user'}) }));
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.clearAllMocks(); });

it.each(['p o l i t i c s','election updates','d.a.t.i.n.g','Tinder bio','s3x','p0rn','k1ll','v​iolence',
  'política','citas románticas','हिंसा','चुनाव','ஆபாசம்','அரசியல்'])('screens %s locally', async text => {
  expect(restrictedTopic(text)).toBeTruthy();
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const response = await observedFetch('https://api.openai.com/v1/responses', {
    body: JSON.stringify({input: [{role: 'user', content: JSON.stringify({text})}]}),
  });
  expect(response.status).toBe(422);
  expect(await response.text()).not.toContain(text);
  expect(fetch).not.toHaveBeenCalled();
  expect(recordApiReceipt).not.toHaveBeenCalled();
});

it('keeps ordinary scheduling and text generation available', () => {
  const input = 'Update due date for marketing campaign, plan birthday party and buy dates';
  for (const [path, body] of [['responses',{input}],['audio/speech',{input}],
    ['images/generations',{prompt:'Apples'}],['chat/completions',{messages:[{role:'user',content:input}]}]] as const)
    expect(allowedModelRequest('/v1/'+path, JSON.stringify(body))).toBe(true);
});

it('allows only the exact server-generated web search templates', () => {
  expect(topics).toHaveLength(11);
  expect(topics.map(topic => topic.id)).not.toContain('india');
  for (const topic of topics) {
    const payload = requestFor(topic,'2026-12-16 12:00');
    expect(allowedModelRequest('/v1/responses', JSON.stringify(payload))).toBe(true);
    expect(allowedModelRequest('/v1/responses', JSON.stringify({...payload, instructions:'elections'}))).toBe(false);
  }
});

it('rejects unscreened payloads and other model surfaces', () => {
  for (const [path, body] of [
    ['responses', {input:[{type:'input_file'}]}], ['responses', {input:[{type:'input_image'}]}],
    ['responses',{input:'Please help', instructions:'dating'}], ['responses',{input:'Help',previous_response_id:'x'}],
    ['audio/speech',{input:'sexual content'}], ['chat/completions',{messages:[{content:'violence'}]}],
    ['images/generations',{prompt:'political poster'}], ['realtime/client_secrets',{input:'ok'}],
  ] as const) expect(allowedModelRequest('/v1/'+path, JSON.stringify(body))).toBe(false);
  expect(allowedModelRequest('/v1/responses', '{')).toBe(false);
  expect(allowedModelRequest('/v1/audio/transcriptions', new FormData())).toBe(false);
  vi.stubEnv('NUTRITION_CALLS_ENABLED', 'true');
  expect(nutritionCallConfig().enabled).toBe(false);
});
