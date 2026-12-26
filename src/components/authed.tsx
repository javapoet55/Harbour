'use client';

import { useEffect, useState } from 'react';
import { AppShell } from './app-shell';
import { NexdoLogo } from './nexdo-logo';
import { browserZone, fixedZone, reconcileZone } from '@/lib/browser-zone';
import { readCachedProfile, writeCachedProfile } from '@/lib/profile-cache';

export function Authed({ children }: { children: React.ReactNode }) {
  const [name, setName] = useState<string | null>(() => {
    const cached = readCachedProfile();
    return cached.name?.trim() || 'You';
  });
  const [userId, setUserId] = useState('');

  const [zoneWarning, warn] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let running = false;
    let lastDevice: string | undefined;
    async function loadMe() {
      if (running || document.hidden) return;
      running = true;
      try {
        const response = await fetch('/api/me', { cache: 'no-store', signal });
        if (!response.ok) return;
        const { user } = await response.json();
        if (signal.aborted || !user?.id || document.hidden) return;
        setName(user.name ?? 'You');
        setUserId(user.id);
        const device = browserZone();
        const zone = fixedZone(user.id) ?? device;
        if (!zone) { warn('Device time zone unavailable. Check Settings.'); return; }
        const changed = await reconcileZone(user, zone, signal);
        if (signal.aborted) return;
        lastDevice = device;
        warn('');
        if (changed) {
          writeCachedProfile({ name: user.name, timeZone: zone });
          window.dispatchEvent(new CustomEvent('harbor:zone-changed', { detail: zone }));
        }
      } catch {
        if (!signal.aborted) { lastDevice = undefined; warn('Could not check your time zone. Reconnect to retry.'); }
      } finally { running = false; }
    }
    const tick = () => {
      void fetch('/api/notifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'tick' }),
      });
    };
    const onProfileUpdated = (event: Event) => {
      const latest = readCachedProfile();
      const detail = (event as CustomEvent<{ name?: string; timeZone?: string }>).detail;
      if (detail?.name) {
        setName(detail.name);
        return;
      }
      if (latest.name) {
        setName(latest.name);
        return;
      }
      void loadMe();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== 'harbor:profile-cache:v1') return;
      const next = event.newValue ? readCachedProfile() : {};
      if (next.name) setName(next.name);
    };

    void loadMe().then(() => { if (!signal.aborted) tick(); });
    const id = window.setInterval(() => {
      if (!document.hidden && (!lastDevice || browserZone() !== lastDevice)) void loadMe();
      tick();
    }, 60_000);
    window.addEventListener('online', loadMe);
    document.addEventListener('visibilitychange', loadMe);
    window.addEventListener('harbor:profile-updated', onProfileUpdated);
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', loadMe);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', loadMe);
      window.removeEventListener('online', loadMe);
      window.clearInterval(id);
      window.removeEventListener('harbor:profile-updated', onProfileUpdated);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', loadMe);
    };
  }, []);
  if (!name) return <div className="nexdo-app-loading" role="status"><NexdoLogo priority /><p>Opening Nexdo…</p></div>;
  return <AppShell userName={name} userId={userId}>{zoneWarning && <p role="status">{zoneWarning}</p>}{children}</AppShell>;
}
