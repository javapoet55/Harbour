'use client';
import { useEffect, useState } from 'react';

export function VoiceBalance() {
  const [balance, show] = useState('Checking voice minutes…');
  const [version, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const load = () =>
      fetch('/api/voice/usage', { cache: 'no-store', signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) throw Error();
          const { remainingSeconds, limitMinutes } = await response.json();
          if (!Number.isFinite(remainingSeconds) || !limitMinutes) throw Error();
          if (!controller.signal.aborted)
            show(
              Math.floor(remainingSeconds / 60) +
                ' min ' +
                (remainingSeconds % 60) +
                ' sec of ' +
                limitMinutes +
                ' min remaining this month',
            );
        })
        .catch(() => {
          if (!controller.signal.aborted) show('Voice usage unavailable.');
        });
    void load();
    window.addEventListener('focus', load);
    return () => {
      controller.abort();
      window.removeEventListener('focus', load);
    };
  }, [version]);
  return (
    <div className="web-day-card">
      <span role="status">{balance}</span>
      <button type="button" onClick={() => retry((v) => v + 1)}>
        Refresh usage
      </button>
    </div>
  );
}
