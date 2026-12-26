import { afterEach, expect, it, vi } from 'vitest';
const run = vi.hoisted(() => vi.fn(async () => ({ due: 0, done: 0, failed: 0, busy: 0 })));
vi.mock('@/server/task-follow-ups', () => ({ runDueTaskFollowUps: run }));
import { POST } from './route';

afterEach(() => vi.unstubAllEnvs());
it('runs only for the cron secret', async () => {
  const call = (authorization?: string) => POST(new Request('http://localhost/api/tasks/follow-ups/tick', { method: 'POST', headers: authorization ? { authorization } : {} }));
  expect((await call('Bearer ')).status).toBe(401); // No secret configured.
  vi.stubEnv('HARBOR_CRON_SECRET', 'cron-secret');
  expect((await call()).status).toBe(401);
  expect((await call('Bearer cron-wrong!')).status).toBe(401);
  expect(run).not.toHaveBeenCalled();
  expect((await call('Bearer cron-secret')).status).toBe(200);
  expect(run).toHaveBeenCalledTimes(1);
});
