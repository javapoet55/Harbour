import { afterEach, expect, it, vi } from 'vitest';
import { browserZone, fixedZone, setFixedZone, reconcileZone } from './browser-zone';

const user = {id:'owner', timeZone:'Asia/Shanghai'};
const signal = new AbortController().signal;
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('uses the browser IANA identifier and does not invent a fallback', () => {
  expect(browserZone()).toEqual(Intl.DateTimeFormat().resolvedOptions().timeZone);
  vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(() => { throw new Error(); });
  expect(browserZone()).toBeUndefined();
});
it('leaves an unchanged or unavailable time zone alone', async () => {
  const send = vi.fn();
  vi.stubGlobal('fetch', send);
  for(const zone of [user.timeZone, undefined]) expect(await reconcileZone(user, zone, signal)).toBe(false);
  expect(send).not.toHaveBeenCalled();
});
it('changes only the current account’s observed zone and surfaces conflicts', async () => {
  const send = vi.fn().mockResolvedValueOnce({ok:true}).mockResolvedValueOnce({ok:false});
  vi.stubGlobal('fetch',send);
  const zone = 'America/Los_Angeles';
  expect(await reconcileZone(user,zone,signal)).toBe(true);
  expect(JSON.parse(send.mock.calls[0][1].body)).toEqual({timeZone:zone, previousZone:user.timeZone, expectedOwner:user.id});
  await expect(reconcileZone(user,zone,signal)).rejects.toThrow();
});
it('isolates manual overrides by account and supports switching back to automatic', () => {
  const data = new Map<string,string>();
  vi.stubGlobal('localStorage',{getItem:data.get.bind(data),setItem:data.set.bind(data),removeItem:data.delete.bind(data)});
  setFixedZone('a','Europe/London');
  expect(fixedZone('a')).toBe('Europe/London');
  expect(fixedZone('b')).toBeUndefined();
  setFixedZone('a');
  expect(fixedZone('a')).toBeUndefined();
});
