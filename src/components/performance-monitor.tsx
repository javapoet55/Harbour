'use client';

import { hasSession } from '@/lib/shared-read';
import { useEffect, useRef } from 'react';
import { useReportWebVitals } from 'next/web-vitals';

type Screen = 'today' | 'tasks' | 'calendar';
const screens: Record<string, Screen> = { '/': 'today', '/tasks': 'tasks', '/calendar': 'calendar' };
const samples: Record<string, number> = {};
let initial = true;
let navigation: { screen: Screen; start: number } | undefined;
let requests = 0, refreshes = 0, started = 0;

function vital({ name, value }: { name: string; value: number }) {
  if (name === 'LCP' || name === 'INP') samples[name] = Math.round(value);
}

// Record once when real data (including a valid empty list) has reached a frame.
export function useContentTiming(screen: Screen, ready: boolean) {
  const start = useRef<number | null>(null);
  const reported = useRef(false);
  useEffect(() => {
    start.current = navigation?.screen === screen && performance.now() - navigation.start < 30_000
      ? navigation.start : initial && screens[location.pathname] === screen ? 0 : performance.now();
    initial = false;
    navigation = undefined;
  }, [screen]);
  useEffect(() => {
    if (!ready || reported.current || typeof requestAnimationFrame === 'undefined') return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (start.current === null || document.hidden) return;
        samples[screen] = Math.round(performance.now() - start.current);
        reported.current = true;
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, screen]);
}

export function PerformanceMonitor() {
  useReportWebVitals(vital);
  useEffect(() => {
    started = performance.now();
    const click = (event: MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
      const link = event.target instanceof Element && event.target.closest('a');
      if (!link || link.origin !== location.origin || link.target === '_blank') return;
      const screen = screens[link.pathname];
      navigation = screen ? { screen, start: performance.now() } : undefined;
    };
    const refresh = () => { refreshes++; };
    const observe = (entries: PerformanceEntry[]) => {
      for (const entry of entries) {
        if (entry.name.startsWith(location.origin + '/api/') && !entry.name.startsWith(location.origin + '/api/telemetry/')) requests++;
      }
    };
    const observer = typeof PerformanceObserver !== 'undefined'
      ? new PerformanceObserver(list => observe(list.getEntries())) : null;
    observer?.observe({ type: 'resource', buffered: true });
    const flush = () => {
      if (!document.hidden) { started = performance.now(); return; }
      if (!hasSession()) return;
      observe(observer?.takeRecords() ?? []);
      if (!requests && !refreshes && !Object.keys(samples).length) return;
      const seconds = Math.max(1, Math.round((performance.now() - started) / 1000));
      const payload = JSON.stringify({ ...samples, requests, refreshes, seconds });
      if (navigator.sendBeacon?.('/api/telemetry/performance', new Blob([payload], { type: 'application/json' }))) {
        for (const key of Object.keys(samples)) delete samples[key];
        requests = refreshes = 0;
      }
    };
    window.addEventListener('click', click, true);
    window.addEventListener('nexdo:background-refresh', refresh);
    document.addEventListener('visibilitychange', flush);
    return () => {
      observer?.disconnect();
      window.removeEventListener('click', click, true);
      window.removeEventListener('nexdo:background-refresh', refresh);
      document.removeEventListener('visibilitychange', flush);
    };
  }, []);
  return null;
}
