'use client';
import { writeCachedProfile } from './profile-cache';

// Only explicitly opted-in, same-origin JSON reads. Each caller owns its response
// and cancellation, so a route unmount cannot cancel the next route's read.
const pending = new Map<string, Promise<Response>>();
const recent = new Map<string, { response: Response; until: number }>();
let generation = 0;
let owner = '';
export const hasSession = () => !!owner;
export const currentOwner = () => (recent.get('/api/me')?.until ?? 0) > Date.now() ? owner : '';
export const sessionGeneration = () => generation;
export const routeReuseMs = 15_000;

export function invalidateSchedule() {
  for (const map of [pending, recent]) {
    for (const path of map.keys()) if (/^\/api\/(tasks|agenda|projects)\b/.test(path)) map.delete(path);
  }
}

export function invalidateReads() {
  owner = '';
  generation++;
  pending.clear();
  recent.clear();
}

export function sessionChanged() {
  invalidateReads();
  writeCachedProfile({});
  try { localStorage.setItem('nexdo:session-change', crypto.randomUUID()); } catch { /* Private storage. */ }
}

export async function sharedRead(path: string, signal?: AbortSignal | null, ttl = 0) {
  signal?.throwIfAborted();
  const cached = recent.get(path);
  if (ttl && cached && cached.until > Date.now() && cached.until - Date.now() <= ttl) return cached.response.clone();
  recent.delete(path);
  const started = generation;
  let request = pending.get(path);
  if (!request) {
    request = fetch(path, { cache: 'no-store' }).then(async response => {
      // Publish a confirmed identity only if this session is still current.
      const value = response.ok && path === '/api/me' ? await response.clone().json() : null;
      if (started !== generation || pending.get(path) !== request) throw new DOMException('Session changed', 'AbortError');
      if (path === '/api/me' && response.ok) {
        if (owner && owner !== value?.user?.id) invalidateSchedule();
        owner = value?.user?.id ?? '';
      }
      if (response.status === 401) invalidateReads();
      if (response.ok && ttl > 0) {
        if (recent.size >= 12) recent.delete(recent.keys().next().value!);
        recent.set(path, { response, until: Date.now() + ttl });
      }
      return response;
    }).finally(() => { if (pending.get(path) === request) pending.delete(path); });
    pending.set(path, request);
  }
  const response = await request;
  signal?.throwIfAborted();
  return response.clone();
}

export const readProfile = (signal?: AbortSignal | null) => sharedRead('/api/me', signal, 60_000);

// Scheduler configuration is server-owned. Never probe the cron endpoint on a
// production deployment, including during rolling upgrades from older APIs.
let lastTick = -Infinity;
let schedulerDetected = false;
export function tickIfNeeded(enabled: boolean) {
  if (!enabled || schedulerDetected || document.hidden || Date.now() - lastTick < 60_000) return;
  lastTick = Date.now();
  void fetch('/api/notifications', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'tick' }),
  }).then(response => { if (response.status === 401) schedulerDetected = true; }).catch(() => {});
}
