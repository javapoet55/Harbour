import { expect, it, vi } from 'vitest';
const request = vi.hoisted(() => ({ after: vi.fn() }));
vi.mock('next/server', () => ({ after: request.after }));
import { finishInBackground, retryWrite } from './background-write';

it('lets the response go first, and keeps the request alive until the write settles', async () => {
  let kept: (() => Promise<void>) | undefined, save = () => {};
  request.after.mockImplementationOnce((work) => { kept = work; });
  await finishInBackground(new Promise<void>((resolve) => { save = resolve; }));
  let settled = false;
  const waiting = kept!().then(() => { settled = true; });
  await Promise.resolve();
  expect(settled).toBe(false);
  save();
  await waiting;
  expect(settled).toBe(true);
});

it('finishes the write before returning where there is no response to hold back', async () => {
  request.after.mockImplementation(() => { throw new Error('outside a request scope'); });
  let saved = false;
  await finishInBackground(new Promise<void>((resolve) => setTimeout(() => { saved = true; resolve(); }, 5)));
  expect(saved).toBe(true);
  await expect(finishInBackground(Promise.reject(new Error('offline')))).resolves.toBeUndefined();
});

it('retries a brief failure and never counts one write twice', async () => {
  const write = vi.fn().mockRejectedValueOnce(new Error('connection reset')).mockResolvedValue('saved');
  await expect(retryWrite(write, [0, 0])).resolves.toBe('saved');
  expect(write).toHaveBeenCalledTimes(2);
  // The first try reached the database; only its reply was lost.
  const saved = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockRejectedValue({ code: 'P2002' });
  await expect(retryWrite(saved, [0, 0])).resolves.toBeUndefined();
  const broken = vi.fn().mockRejectedValue(new Error('offline'));
  await expect(retryWrite(broken, [0, 0])).rejects.toThrow('offline');
  expect(broken).toHaveBeenCalledTimes(3);
});
