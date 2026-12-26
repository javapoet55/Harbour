import { after } from 'next/server';

const RETRY_MS = [250, 1000];

/**
 * Runs a cost or telemetry write that the caller's response must not wait for. The work starts at once;
 * the server keeps the request alive until it settles, including during a graceful shutdown. Outside a
 * request (scripts, tests) there is no response to hold back, so it finishes before this returns.
 */
export async function finishInBackground(work: Promise<unknown> | void) {
  const settled = Promise.resolve(work).then(() => undefined, () => undefined);
  try { after(() => settled); } catch { await settled; }
}

/** Tries a write again after a brief database failure. `write` must be safe to repeat (a fixed row id). */
export async function retryWrite<T>(write: () => Promise<T>, waits = RETRY_MS): Promise<T | undefined> {
  for (let attempt = 0; ; attempt += 1) {
    try { return await write(); }
    catch (error) {
      // The first try was saved and only its reply was lost.
      if (attempt > 0 && (error as { code?: string } | null)?.code === 'P2002') return undefined;
      if (attempt >= waits.length) throw error;
      await new Promise((resolve) => setTimeout(resolve, waits[attempt]));
    }
  }
}
