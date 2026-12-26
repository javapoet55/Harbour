// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { refreshWhileVisible } from './visible-refresh';

let visibility = 'visible';
const back = () => { visibility = 'visible'; document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); };
beforeEach(() => { vi.useFakeTimers(); visibility = 'visible'; Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility }); });
afterEach(() => { vi.useRealTimers(); });

it('loads at once and then on schedule while visible', () => {
  const load = vi.fn(); const stop = refreshWhileVisible(load, 60_000);
  expect(load).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(180_000);
  expect(load).toHaveBeenCalledTimes(4);
  stop(); vi.advanceTimersByTime(180_000); back();
  expect(load).toHaveBeenCalledTimes(4);
});
it('does nothing while hidden and loads once on return', () => {
  const load = vi.fn(); const stop = refreshWhileVisible(load, 60_000);
  visibility = 'hidden'; vi.advanceTimersByTime(600_000);
  expect(load).toHaveBeenCalledTimes(1);
  back();
  expect(load).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(1000); back();
  expect(load).toHaveBeenCalledTimes(2);
  stop();
});
it('loads early when something is due', () => {
  let edge = Date.now() + 90_000; const load = vi.fn();
  const stop = refreshWhileVisible(load, 300_000, { due: (since) => edge > since && edge <= Date.now() });
  vi.advanceTimersByTime(60_000); expect(load).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(60_000); expect(load).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(240_000); expect(load).toHaveBeenCalledTimes(2);
  edge = 0; vi.advanceTimersByTime(60_000); expect(load).toHaveBeenCalledTimes(3);
  stop();
});
