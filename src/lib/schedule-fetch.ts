'use client';
import { readProfile, sharedRead, invalidateSchedule } from './shared-read';
/** Retry only a schedule rejection, after showing its concrete warnings. */
export async function scheduleFetch(input: RequestInfo | URL, init?: RequestInit, ttl = 0): Promise<Response> {
  if (typeof input === 'string' && !init?.method && !init?.headers) {
    if (input === '/api/me') return readProfile(init?.signal);
    if (input.startsWith('/api/weather?')) return sharedRead(input, init?.signal, 300_000);
    if (input.startsWith('/api/agenda?')) return sharedRead(input, init?.signal, ttl);
  }
  const response = await fetch(input, init);
  if (response.ok && init?.method && init.method !== 'GET') invalidateSchedule();
  if (response.status !== 409) return response;
  const payload = await response.clone().json().catch(() => null);
  if (payload?.code !== 'SCHEDULE_WARNING' || !Array.isArray(payload.warnings)) return response;
  if (!window.confirm(`${payload.warnings.join('\n\n')}\n\nSave this time anyway?`)) return response;
  const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
  const retry = await fetch(input, { ...init, body: JSON.stringify({ ...body, allowScheduleConflict: true }) });
  if (retry.ok) invalidateSchedule();
  return retry;
}
