import { expect, it, vi } from 'vitest';
import { GET } from './route';
const extra = vi.hoisted(() => vi.fn(async () => []));
vi.mock('@/server/auth', () => ({ requireUser: async () => ({id:'user',timeZone:'UTC'}) }));
vi.mock('@/server/agenda', () => ({
  snapshotForRange: async () => ({range:{days:['2026-12-25']},tasks:[],events:[],overdue:[]}),
  highPriority:extra, unscheduledTasks:extra, waitingTasks:extra,
}));
it('skips extras and replaces unchanged native agendas with a 304 while preserving the old wire format', async () => {
  const read = (version?:string) => GET(new Request('https://example.test/api/agenda?days=5', {
    headers:version ? {'x-nexdo-agenda-version':version} : {},
  }));
  const first = await (await read('initial')).json();
  expect(first.syncVersion).toBeTruthy();
  const again = await read(first.syncVersion);
  expect(again.status).toBe(304);
  expect(await again.text()).toBe('');
  expect(extra).not.toHaveBeenCalled();
  expect(await (await read()).json()).toMatchObject({waiting:[],unscheduled:[],important:[]});
  expect(extra).toHaveBeenCalledTimes(3);
});
