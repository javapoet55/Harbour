import { afterEach, expect, it, vi } from 'vitest';
import { POST } from './route';
const mocks = vi.hoisted(() => ({ currentUser: vi.fn(), recordWebSession: vi.fn() }));
vi.mock('@/server/auth', () => ({currentUser: mocks.currentUser}));
vi.mock('@/server/health/telemetry', () => ({release:'test', recordWebSession:mocks.recordWebSession}));
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
const body = { LCP: 230, INP: 12, today: 123, requests: 8, refreshes: 2, seconds: 600 };
const send = (payload: object, site = 'same-origin') => POST(new Request('https://example.test/api/telemetry/performance', {
  method:'POST', headers: { 'sec-fetch-site':site, 'content-length':String(JSON.stringify(payload).length) }, body:JSON.stringify(payload),
}));
it('requires enabled, same-origin, authenticated, bounded numeric samples', async () => {
  vi.stubEnv('NEXDO_HEALTH_ENABLED', 'false');
  expect((await send(body)).status).toBe(204);
  vi.stubEnv('NEXDO_HEALTH_ENABLED', 'true');
  expect((await send(body, 'cross-site')).status).toBe(403);
  expect((await send({...body, url:'/private'})).status).toBe(400);
  expect((await send({...body, requests:-1})).status).toBe(400);
  expect((await send({...body, extra:'x'.repeat(1024)})).status).toBe(413);
  expect((await send(body)).status).toBe(401);
  expect(mocks.recordWebSession).not.toHaveBeenCalled();
  mocks.currentUser.mockResolvedValue({id:'private'});
  expect((await send(body)).status).toBe(204);
  expect(mocks.recordWebSession).toHaveBeenCalledWith({...body,refreshesPerTenMinutes:2});
  expect(JSON.stringify(mocks.recordWebSession.mock.calls)).not.toContain('private');
});
