import { afterEach, expect, it, vi } from 'vitest';
import { invalidateReads, readProfile, sharedRead } from './shared-read';

afterEach(() => { invalidateReads(); vi.unstubAllGlobals(); vi.useRealTimers(); });
it('allows a route to leave while its successor still consumes the same read', async () => {
  const fetch = vi.fn(async () => Response.json({ ok:true }));
  vi.stubGlobal('fetch', fetch);
  const controller = new AbortController();
  const old = sharedRead('/api/projects', controller.signal);
  const next = sharedRead('/api/projects');
  controller.abort();
  await expect(old).rejects.toMatchObject({name:'AbortError'});
  expect(await (await next).json()).toEqual({ok:true});
  expect(fetch).toHaveBeenCalledTimes(1);
});
it('expires the profile and discards an in-flight response after a session change', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(async () => Response.json({ user: { id:'u' } }));
  vi.stubGlobal('fetch', fetch);
  await (await readProfile()).json();
  await (await readProfile()).json();
  expect(fetch).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(60_001);
  const old = readProfile();
  invalidateReads();
  await expect(old).rejects.toMatchObject({name:'AbortError'});
  await readProfile();
  expect(fetch).toHaveBeenCalledTimes(3);
});
it('bypasses cached and pending schedule reads after a successful write', async () => {
  const { scheduleFetch } = await import('./schedule-fetch');
  let version = 1;
  const fetch = vi.fn(async () => Response.json({ version }));
  vi.stubGlobal('fetch', fetch);
  const read = () => scheduleFetch('/api/agenda?days=7', undefined, 15_000);
  expect(await (await read()).json()).toEqual({version:1});
  await read();
  expect(fetch).toHaveBeenCalledTimes(1);
  version++;
  await scheduleFetch('/api/tasks', {method:'POST'});
  expect(await (await read()).json()).toEqual({version:2});
  expect(fetch).toHaveBeenCalledTimes(3);
});
