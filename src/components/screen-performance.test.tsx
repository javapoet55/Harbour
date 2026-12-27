// @vitest-environment jsdom
import { Authed } from './authed';
import { invalidateReads } from '@/lib/shared-read';
vi.mock('./app-shell', () => ({ AppShell: ({ children }: { children: React.ReactNode }) => children }));
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const drawn = vi.hoisted(() => ({ rows: 0 }));
// Every open row asks for its reminder label once each time it is drawn.
vi.mock('@/lib/task-list', async (original) => {
  const real = await original<typeof import('@/lib/task-list')>();
  return { ...real, lifeReminderLabel: (type?: string | null) => { drawn.rows++; return real.lifeReminderLabel(type); } };
});
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock('./voice-add', () => ({ VoiceAdd: () => null }));
vi.mock('./daily-plan', () => ({ DailyPlan: () => null }));
vi.mock('./schedule-intelligence-card', () => ({ ScheduleIntelligenceCard: () => null }));
vi.mock('./task-agent-card', () => ({ TaskAgentCard: () => null }));
vi.mock('./focus-session', () => ({ useFocusSession: () => ({ session: null, seconds: 0, start: vi.fn() }), FocusSessionControl: () => null }));
import { CalendarScreen } from './calendar-screen';
import { TasksScreen } from './tasks-screen';
import { TodayBoard } from './today-board';

let root: Root, calls: string[], wide: boolean, turned: (() => void) | undefined;
const day = new Date().toISOString().slice(0, 10);
const shift = (from: string, days: number) => new Date(Date.parse(from) + days * 86_400_000).toISOString().slice(0, 10);
const tasks = Array.from({ length: 200 }, (_, i) => ({ id: 't' + i, title: 'Task ' + i, status: 'PLANNED', priority: 'NORMAL', durationMin: 30, startAt: null, dueAt: null, createdAt: '', subtasks: [] }));
const done = { ...tasks[0], id: 'done', title: 'Sent the invoice', status: 'COMPLETED', completedAt: new Date().toISOString() };
let stableHistory = false;
let releaseHistory: (() => void) | undefined;
beforeEach(() => {
  invalidateReads();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  calls = []; wide = true; stableHistory = false; releaseHistory = undefined;
  vi.stubGlobal('matchMedia', () => ({ get matches() { return wide; }, addEventListener: (_: string, changed: () => void) => { turned = changed; }, removeEventListener: () => {} }));
  HTMLDialogElement.prototype.showModal = vi.fn(); HTMLDialogElement.prototype.close = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(input, 'http://localhost'); calls.push(url.pathname + url.search);
    if (url.pathname === '/api/tasks') {
      const history = { total: 1, latest: done.completedAt, labels: 'x' + (stableHistory ? 'same' : calls.length) };
      if (url.searchParams.get('scope') === 'history') { await new Promise<void>((resolve) => { releaseHistory = resolve; }); return Response.json({ tasks: [done], nextCursor: null, history }); }
      return Response.json(url.searchParams.get('scope') === 'active' ? { timeZone: 'UTC', tasks, history } : { timeZone: 'UTC', tasks: [...tasks, done] });
    }
    if (url.pathname === '/api/agenda') {
      const from = url.searchParams.get('from') ?? day;
      return Response.json({ timeZone: 'UTC', range: { from, to: from, days: Array.from({ length: Number(url.searchParams.get('days')) }, (_, i) => shift(from, i)) }, tasks: [], events: [], overdue: [], unscheduled: [], waiting: [], important: [] });
    }
    if (url.pathname === '/api/me') return Response.json({ user: { id: 'u', name: 'Sam' } });
    if (url.pathname === '/api/weather') return Response.json({ current: { temperature_2m: 60, weather_code: 0 } });
    return Response.json({ projects: [], notes: [], reminders: [], today: null });
  }));
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => { act(() => root.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals(); });
const type = (label: string, value: string) => act(async () => {
  const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const press = (name: string) => act(async () => { [...document.querySelectorAll('button')].find((button) => (button.getAttribute('aria-label') ?? button.textContent) === name)!.click(); });
const agendas = () => calls.filter((call) => call.startsWith('/api/agenda'));

it('draws no task rows while a new task is typed, and only matches while searching', async () => {
  await act(async () => root.render(<TasksScreen />));
  await act(async () => releaseHistory?.());
  expect(document.querySelectorAll('.tk-row')).toHaveLength(200);
  drawn.rows = 0;
  for (const text of ['B', 'Bu', 'Buy']) await type('Add a task', text);
  console.info('rows drawn for three letters in Add a task:', drawn.rows);
  expect(drawn.rows).toBe(0);
  await press('Folders'); await press('Tasks');
  expect(document.querySelector<HTMLInputElement>('input[aria-label="Add a task"]')!.value).toBe('Buy');
  await press('Search tasks'); drawn.rows = 0;
  await type('Search tasks', 'Task 19');
  expect(document.querySelectorAll('.tk-row')).toHaveLength(11);
  expect(drawn.rows).toBe(0);
});

it('keeps row actions working on the current state', async () => {
  await act(async () => root.render(<TasksScreen />));
  await act(async () => releaseHistory?.());
  await press('More actions for Task 5');
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
  await press('More actions for Task 6');
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
  await press('Mark complete');
  expect(calls).toContain('/api/tasks/t6');
});

it('counts nothing from completed tasks until they have loaded', async () => {
  const completed = () => document.querySelector('[data-tone="done"] strong')!.textContent;
  await act(async () => root.render(<TasksScreen />));
  expect(document.querySelectorAll('.tk-row')).toHaveLength(200);
  expect(completed()).toBe('–');
  await press('Show completed tasks');
  expect(document.body.textContent).toContain('Loading completed tasks…');
  expect(document.body.textContent).not.toContain('Nothing here');
  await act(async () => releaseHistory!());
  expect(completed()).toBe('1');
  expect(document.body.textContent).toContain('Sent the invoice');
});

it('opens the calendar with one request, and shows a range seen before at once', async () => {
  await act(async () => root.render(<CalendarScreen />));
  expect(document.querySelectorAll('.web-date')).toHaveLength(3);
  expect(agendas()).toEqual(['/api/agenda?days=3']);
  await press('Week'); await press('Next week');
  const before = agendas().length;
  // The answer never comes: only the kept range can be what is shown.
  const answer = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => { await answer(input, init); return new Promise(() => {}); });
  await press('Previous week');
  expect(agendas()).toHaveLength(before + 1);
  expect(document.body.textContent).not.toContain('Loading your calendar…');
});

it('builds only the Today layout on screen, so weather loads once', async () => {
  const weather = () => calls.filter((call) => call.startsWith('/api/weather')).length;
  await act(async () => root.render(<TodayBoard />));
  expect(document.querySelector('.md-dash')).toBeTruthy();
  expect(document.querySelector('.mobile-day')).toBeNull();
  expect(weather()).toBe(1);
  wide = false; await act(async () => turned!());
  expect(document.querySelector('.mobile-day')).toBeTruthy();
  // Turning the screen back finds the dashboard as it was left.
  expect(document.querySelector('.md-dash')).toBeTruthy();
});

it('shares the authenticated profile and weather through five rounds of route remounts', async () => {
  stableHistory = true;
  for (let i = 0; i < 15; i++) {
    await act(async () => root.render(<Authed key={i}>{[<TodayBoard key="day"/>, <TasksScreen key="tasks"/>, <CalendarScreen key="calendar"/>][i % 3]}</Authed>));
    await act(async () => { releaseHistory?.(); releaseHistory = undefined; });
  }
  expect(calls.filter(path => path.startsWith('/api/tasks?scope=active'))).toHaveLength(1);
  expect(calls.filter(path => path.startsWith('/api/tasks?scope=history'))).toHaveLength(1);
  expect(calls.filter(path => path === '/api/projects')).toHaveLength(1);
  expect(calls.filter(path => path.startsWith('/api/agenda?')).length).toBeLessThanOrEqual(2);
  expect(calls.filter(path => path === '/api/me')).toHaveLength(1);
  expect(calls.filter(path => path.startsWith('/api/notifications'))).toHaveLength(0);
  expect(calls.filter(path => path.startsWith('/api/weather'))).toHaveLength(1);
});
