/** Keep due-time checks responsive, but back off routine reads after an idle minute. */
export function refreshWhileVisible(load: () => void, everyMs: number, {
  returnMs = 5000, now = true, due, idleMs = everyMs,
}: { returnMs?: number; now?: boolean; due?: (since: number) => boolean; idleMs?: number } = {}) {
  let last = Date.now(), activity = last, loaded = !now;
  const visible = () => document.visibilityState === 'visible' && navigator.onLine !== false;
  const run = () => { loaded = true; last = Date.now(); load(); };
  const active = () => { activity = Date.now(); };
  const back = () => { if (visible()) { active(); if (!loaded || Date.now() - last >= returnMs) run(); } };
  if (now && visible()) run();
  const timer = window.setInterval(() => {
    if (!visible()) return;
    const interval = Date.now() - activity > 60_000 ? idleMs : everyMs;
    if (Date.now() - last >= interval - 500 || due?.(last)) {
      window.dispatchEvent(new Event('nexdo:background-refresh'));
      run();
    }
  }, due ? Math.min(everyMs, 60_000) : everyMs);
  document.addEventListener('visibilitychange', back);
  for (const name of ['focus', 'pageshow', 'online']) window.addEventListener(name, back);
  if (idleMs > everyMs) for (const name of ['pointerdown', 'keydown']) window.addEventListener(name, active);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', back);
    for (const name of ['focus', 'pageshow', 'online']) window.removeEventListener(name, back);
    for (const name of ['pointerdown', 'keydown']) window.removeEventListener(name, active);
  };
}
