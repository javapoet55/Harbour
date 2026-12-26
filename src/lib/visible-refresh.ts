/**
 * Loads now, then again every `everyMs` and on returning to the page, but only while the page can be seen.
 * Returning fires several browser events at once and people flick between tabs, so a return only loads
 * again when the last load began at least `returnMs` ago. `due` can ask for an early load, checked every
 * minute. Returns what stops it.
 */
export function refreshWhileVisible(load: () => void, everyMs: number, { returnMs = 5000, now = true, due }: { returnMs?: number; now?: boolean; due?: (since: number) => boolean } = {}) {
  let last = Date.now();
  const run = () => { last = Date.now(); load(); };
  const visible = () => document.visibilityState === 'visible';
  const back = () => { if (visible() && Date.now() - last >= returnMs) run(); };
  if (now) run();
  const step = due ? Math.min(everyMs, 60_000) : everyMs;
  // Half a second of slack, so a timer that fires a touch early does not skip a whole round.
  const timer = window.setInterval(() => { if (visible() && (Date.now() - last >= everyMs - 500 || due?.(last))) run(); }, step);
  document.addEventListener('visibilitychange', back);
  window.addEventListener('focus', back);
  window.addEventListener('pageshow', back);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', back);
    window.removeEventListener('focus', back);
    window.removeEventListener('pageshow', back);
  };
}
