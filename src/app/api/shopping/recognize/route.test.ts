import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { takeAiQuota, refundAiQuota } from '@/server/ai-quota';
vi.mock('@/server/ai-api-costs', () => ({ recordApiReceipt: vi.fn(), apiCostOperation: () => true }));
import { POST } from './route';
vi.mock('@/server/ai-quota', () => ({ takeAiQuota: vi.fn(), refundAiQuota: vi.fn() })); // The daily quota has its own tests.
const auth = vi.hoisted(() => ({ requireUser: vi.fn() }));
vi.mock('@/server/auth', () => auth);
const upstream = vi.fn();
const observations = { labels: ['milk'], text: ['Example Dairy', 'Whole Milk', '1 gallon', 'Organic'] };
const request = (overrides = {}) => new Request('https://test/api/shopping/recognize', { method: 'POST', body: JSON.stringify({ ...observations, consent: true, ...overrides }) });
const result = { name: 'Whole Milk', brand: 'Example Dairy', size: '1 gallon', notes: 'Organic', category: 'Dairy & Eggs', confidence: 'high' };
const answer = (value = result) => Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] }] });
beforeEach(() => { vi.clearAllMocks(); vi.stubEnv('NEXDO_HEALTH_ENABLED', 'false'); auth.requireUser.mockResolvedValue({ id: crypto.randomUUID() }); upstream.mockReset(); vi.stubGlobal('fetch', upstream); vi.stubEnv('OPENAI_API_KEY', 'secret'); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
it('requires authentication and permission before sending observations', async () => {
  expect((await POST(request({ consent: false }))).status).toBe(400);
  auth.requireUser.mockRejectedValue(new Error('UNAUTHENTICATED'));
  expect((await POST(request())).status).toBe(401);
  expect(upstream).not.toHaveBeenCalled();
});
it('guides older iPhones to update without forwarding a JPEG or spending quota', async () => {
  const response = await POST(request({ imageData: '/9j/AA==', labels: undefined, text: undefined }));
  expect(response.status).toBe(403);
  const body = await response.json();
  expect(body.code).toBe('AI_UNSCREENED_INPUT');
  expect(body.error).toContain('Update NexDo');
  expect(body.error).not.toContain('Listen');
  expect(takeAiQuota).not.toHaveBeenCalled();
  expect(upstream).not.toHaveBeenCalled();
});
it('rejects raw images, unknown fields and oversized or empty observations before quota', async () => {
  expect((await POST(request({ imageData: '/9j/AA==' }))).status).toBe(403);
  expect((await POST(request({ imageData: 'a'.repeat(93000) }))).status).toBe(413);
  expect((await POST(request({ file: 'x' }))).status).toBe(400);
  expect((await POST(request({ labels: ['a'.repeat(161)] }))).status).toBe(400);
  expect((await POST(request({ text: [], labels: [] }))).status).toBe(422);
  expect(takeAiQuota).not.toHaveBeenCalled();
  expect(upstream).not.toHaveBeenCalled();
});
it('screens labels and OCR with production policy before quota or network', async () => {
  expect((await POST(request({ labels: ['weapons'] }))).status).toBe(422);
  expect((await POST(request({ text: ['election'] }))).status).toBe(422);
  expect((await POST(request({ text: ['data:image/jpeg;base64,/9j/AA=='] }))).status).toBe(422);
  expect(takeAiQuota).not.toHaveBeenCalled();
  expect(upstream).not.toHaveBeenCalled();
});
it('returns editable details and sends only observations in a non-stored text request', async () => {
  upstream.mockResolvedValue(answer());
  const response = await POST(request());
  expect(response.status).toBe(200); expect(await response.json()).toEqual(result);
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  const body = JSON.parse(upstream.mock.calls[0][1].body);
  expect(body.store).toBe(false);
  expect(JSON.parse(body.input)).toEqual(observations);
  expect(body.text.format.strict).toBe(true);
  expect(takeAiQuota).toHaveBeenCalledTimes(1);
  expect(refundAiQuota).not.toHaveBeenCalled();
});
it('identifies a keyboard from iPhone object labels alone', async () => {
  upstream.mockResolvedValue(answer({ ...result, name: 'Keyboard', category: 'Other' }));
  const response = await POST(request({ labels: ['computer keyboard'], text: [] }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ name: 'Keyboard', category: 'Other', brand: '', size: '', notes: '' });
});
it('can suggest a computer mouse from labels without fabricating brand or size', async () => {
  upstream.mockResolvedValue(answer({ ...result, name: 'Computer mouse', category: 'Other', confidence: 'medium' }));
  const res = await POST(request({ labels: ['computer mouse'], text: [] }));
  expect(await res.json()).toMatchObject({ name: 'Computer mouse', category: 'Other', brand: '', size: '', notes: '' });
});
it('does not accept partial words or quantities as evidence', async () => {
  upstream.mockResolvedValue(answer({ ...result, brand: 'Apple', size: '2 oz', notes: 'Organic' }));
  const res = await POST(request({ text: ['Pineapple 12 oz', 'Organic beverage'] }));
  expect(await res.json()).toMatchObject({ brand: '', size: '', notes: 'Organic' });
});
it('does not autofill ambiguous photos', async () => {
  upstream.mockResolvedValue(answer({ ...result, confidence: 'low' }));
  expect((await POST(request())).status).toBe(422);
  expect(refundAiQuota).toHaveBeenCalledTimes(1);
});
it('rejects invalid provider fields and incomplete or refused responses', async () => {
  upstream.mockResolvedValueOnce(answer({ ...result, category: 'Invented' }))
    .mockResolvedValueOnce(Response.json({ status: 'incomplete', output: [] }))
    .mockResolvedValueOnce(Response.json({ status: 'completed', output: [{ content: [{ type: 'refusal' }] }] }));
  for (let i = 0; i < 3; i++) expect((await POST(request())).status).toBe(502);
});
it('handles unconfigured service and hides provider diagnostics', async () => {
  vi.stubEnv('OPENAI_API_KEY', ''); expect((await POST(request())).status).toBe(503);
  vi.stubEnv('OPENAI_API_KEY', 'secret'); upstream.mockResolvedValue(new Response('secret diagnostics', { status: 500 }));
  const response = await POST(request()); expect(response.status).toBe(502); expect(await response.text()).not.toContain('secret');
});
it('bounds repeated requests and releases the busy flag after failures', async () => {
  upstream.mockRejectedValue(new Error('timeout'));
  for (let i = 0; i < 30; i++) expect((await POST(request())).status).toBe(502);
  expect((await POST(request())).status).toBe(429);
  expect(upstream).toHaveBeenCalledTimes(30);
});
it('rejects concurrent recognition for the same user', async () => {
  let finish!: (response: Response) => void;
  upstream.mockImplementation(() => new Promise<Response>(resolve => { finish = resolve; }));
  const first = POST(request());
  await vi.waitFor(() => expect(upstream).toHaveBeenCalledTimes(1));
  expect((await POST(request())).status).toBe(429);
  finish(answer());
  expect((await first).status).toBe(200);
});
