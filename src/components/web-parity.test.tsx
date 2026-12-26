// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, vi, it, expect } from 'vitest';
import { Videos } from '@/app/listen/videos';
import { CalendarScreen } from './calendar-screen';
vi.mock('./voice-add', () => ({ VoiceAdd: () => null }));
vi.mock('./schedule-intelligence-card', () => ({ ScheduleIntelligenceCard: () => null }));
vi.mock('./today-board', () => ({ TaskDetailSheet: () => null }));
vi.mock('./calendar-events', () => ({ EventDetailSheet: () => null }));
vi.mock('./quick-add-sheets', () => ({ EventSheet: () => null }));
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
it('keeps the live player alongside ten videos and syncs bookmarks', async () => {
  const videos = Array.from({ length: 10 }, (_, i) => ({
    id: '1234567890' + i,
    channel: 'Channel ' + i,
    title: 'Video ' + i,
    publishedAt: new Date().toISOString(),
    views: i,
    likes: 1,
  }));
  const send = vi.fn(async (_, init) => {
    const req = JSON.parse(init.body);
    return Response.json(
      req.action === 'videos'
        ? { status: 'ready', videos }
        : { owner: req.owner, videos: req.operation === 'save' ? [videos[0]] : [] },
    );
  });
  vi.stubGlobal('fetch', send);
  await act(async () =>
    root.render(
      <Videos owner="user" interests={['markets']} library={false} live={<div>Bloomberg Live</div>} />,
    ),
  );
  expect(document.body.textContent).toContain('Bloomberg Live');
  expect(document.querySelectorAll('article')).toHaveLength(10);
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label="Bookmark Video 0"]')!.click(),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-pressed="false"]:not(article button)')!.click(),
  );
  expect(document.querySelectorAll('article')).toHaveLength(1);
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label="Remove bookmark for Video 0"]')!.click(),
  );
  expect(document.querySelectorAll('article')).toHaveLength(0);
});
it('opens Upcoming with counts and lets each day expand independently', async () => {
  const day = new Date().toISOString().slice(0, 10);
  vi.stubGlobal('fetch', async () =>
    Response.json({
      timeZone: 'UTC',
      tasks: [],
      events: [{ id: 'test', title: 'Office hours', startAt: day + 'T09:00:00Z', endAt: day + 'T10:00:00Z' }],
      unscheduled: [],
      overdue: [],
    }),
  );
  await act(async () => root.render(<CalendarScreen />));
  const days = document.querySelectorAll<HTMLButtonElement>('.web-date[aria-expanded="false"]');
  expect(days).toHaveLength(3);
  expect(days[0].textContent).toContain('1 item');
  expect(days[1].textContent).toContain('0 items');
  expect(document.body.textContent).not.toContain('Office hours');
  await act(async () => days[0].click());
  expect(document.body.textContent).toContain('Office hours');
  expect(days[1].getAttribute('aria-expanded')).toBe('false');
});
