// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Authed } from './authed';
import { ExecutionCenter } from './execution-center';
import { TodayBoard } from './today-board';
vi.mock('./app-shell', () => ({ AppShell: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('./nexdo-logo', () => ({ NexdoLogo: () => null }));
vi.mock('./voice-balance', () => ({ VoiceBalance: () => null }));
vi.mock('./mobile-day', () => ({ MobileDay: () => null }));
vi.mock('./daily-plan', () => ({ DailyPlan: () => null }));
vi.mock('./focus-session', () => ({ useFocusSession: () => ({ session: null, seconds: 0, start: vi.fn() }), FocusSessionControl: () => null }));
vi.mock('./task-agent-card', () => ({ TaskAgentCard: () => null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock('@/lib/browser-zone', () => ({ browserZone: () => 'UTC', fixedZone: () => null, reconcileZone: async () => false }));

let root: Root, calls: string[], agendaTitle: string;
const day = new Date().toISOString().slice(0, 10);
const agenda = () => ({ timeZone: 'UTC', range: { days: [day] }, tasks: [], overdue: [], unscheduled: [], events: [{ id: 'e', title: agendaTitle, startAt: `${day}T00:00:00.000Z`, endAt: `${day}T00:30:00.000Z`, allDay: false }] });
const today = { day, generatedAt: '', timeZone: 'UTC', commitments: 0, appointments: 0, tasks: 0, overdue: 0, availableMinutes: 60, workingToday: true, workStart: '09:00', workEnd: '17:00', bufferMinutes: 15, timeline: [], attention: [], recommendation: { title: '', explanation: '', kind: 'settings' }, topPriority: null };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  calls = []; agendaTitle = 'Standup';
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${String(url).split('?')[0]}`);
    if (url === '/api/me') return Response.json({ user: { id: 'u', name: 'Sam', timeZone: 'UTC' } });
    if (url === '/api/notifications') return Response.json({ error: 'Invalid cron authorization.' }, { status: 401 });
    if (url.startsWith('/api/agenda')) return Response.json(agenda());
    if (url.startsWith('/api/tasks')) return Response.json({ tasks: [] });
    if (url.startsWith('/api/execution-center')) return Response.json({ counts: { approval: 1, attention: 0, waiting: 0, completed: 0, cancelled: 0 }, items: [], nextCursor: null });
    if (url.startsWith('/api/schedule-intelligence')) return Response.json(init?.method === 'POST' ? { enabled: true, recommendation: null, contextActionId: null } : { today });
    return Response.json({});
  }));
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => { act(() => root.unmount()); document.body.replaceChildren(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const count = (name: string) => calls.filter((call) => call === name).length;

it('asks for little while the home page sits open and still notices changes', async () => {
  await act(async () => root.render(<Authed><ExecutionCenter compact /><TodayBoard /></Authed>));
  await wait(1000);
  expect(document.body.textContent).toContain('1 to review');
  calls = [];
  await wait(600_000);
  // Ten quiet minutes used to take about 80 requests.
  console.info("Idle requests over ten minutes", calls.length);
  expect(calls.length).toBeLessThan(10);
  expect(count('POST /api/notifications')).toBe(0);
  expect(count('GET /api/agenda')).toBe(2);
  expect(count('GET /api/execution-center')).toBe(2);
  expect(count('GET /api/schedule-intelligence')).toBe(2);

  calls = []; agendaTitle = 'Standup moved';
  window.dispatchEvent(new Event('focus'));
  await wait(100);
  expect(count('GET /api/schedule-intelligence')).toBe(1);
  expect(count('POST /api/schedule-intelligence')).toBe(1);
});
it('keeps the full activity page refreshing every 15 seconds', async () => {
  await act(async () => root.render(<ExecutionCenter />));
  await wait(1000); calls = [];
  await wait(60_000);
  expect(count('GET /api/execution-center')).toBe(4);
});
