import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const run = vi.hoisted(() => vi.fn());
vi.mock('@/server/calendar-sync-schedule', () => ({ syncDueConnections: run, syncOne: vi.fn(), replanSummary: vi.fn() }));
vi.mock('@/server/auth', () => ({ requireUser: vi.fn(async () => { throw new Error('UNAUTHENTICATED'); }) }));
import { POST } from './route';

const answer = { results: [{ id: 'c', userId: 'u', created: 0 }], replans: [], remaining: true };
beforeEach(() => { vi.stubEnv('HARBOR_CRON_SECRET', 'cron'); run.mockReset(); run.mockResolvedValue(answer); });
afterEach(() => vi.unstubAllEnvs());
const post = (init: RequestInit = {}) => POST(new Request('http://localhost/api/calendar/sync', { method: 'POST', ...init }));

it('gives the worker short batches measured from when its run began', async () => {
  const before = new Date(Date.now() - 60_000);
  const response = await post({ headers: { authorization: 'Bearer cron' }, body: JSON.stringify({ before }) });
  expect(await response.json()).toEqual(answer);
  expect(run).toHaveBeenCalledWith({ before, budgetMs: 40_000 });
});
it('gives a plain cron job, or an unusable body, one longer run over every calendar', async () => {
  for (const body of [undefined, 'not json', '{"before":"soon"}']) {
    const started = Date.now();
    expect((await post({ headers: { authorization: 'Bearer cron' }, body })).status).toBe(200);
    const [options] = run.mock.lastCall!;
    expect(options.budgetMs).toBe(240_000);
    expect(+options.before).toBeGreaterThanOrEqual(started);
  }
});
it('never runs the schedule without the secret', async () => {
  expect((await post({ headers: { authorization: 'Bearer nope' } })).status).toBe(401);
  expect(run).not.toHaveBeenCalled();
});
