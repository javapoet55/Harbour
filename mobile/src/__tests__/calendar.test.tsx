import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { Alert, Platform, StyleSheet } from 'react-native';

import { ApiError } from '../api/client';
import type { Agenda, NexdoTask } from '../api/types';
import { resetRevisions } from '../query/taskRevision';
import { googleConnectStartUrl, parseGoogleCallback, CONNECT_CALLBACK_SCHEME } from '../query/useCalendar';
import { useCalendarNotice } from '../store/calendarNotice';
import { useSession } from '../store/session';
import { palettes } from '../theme';

const mockPush = jest.fn();
const mockBack = jest.fn();
jest.mock('expo-router', () => {
  const { useEffect } = require('react') as typeof import('react');
  return {
    router: { push: (...args: unknown[]) => mockPush(...args), replace: jest.fn(), back: (...args: unknown[]) => mockBack(...args) },
    useLocalSearchParams: () => ({}),
    useFocusEffect: (effect: () => void | (() => void)) => useEffect(effect, [effect]),
  };
});

// The phone's calendars (Phase 13 Calendar run): no access unless a test grants it.
const mockCalendarPermissions = jest.fn();
const mockDeviceCalendars = jest.fn();
const mockDeviceEvents = jest.fn();
jest.mock('expo-calendar/legacy', () => ({
  EntityTypes: { EVENT: 'event' },
  EventStatus: { CANCELED: 'canceled' },
  getCalendarPermissionsAsync: (...args: unknown[]) => mockCalendarPermissions(...args),
  requestCalendarPermissionsAsync: jest.fn(async () => ({ status: 'granted', canAskAgain: true, granted: true })),
  getCalendarsAsync: (...args: unknown[]) => mockDeviceCalendars(...args),
  getEventsAsync: (...args: unknown[]) => mockDeviceEvents(...args),
}));

jest.mock('expo-crypto', () => ({
  ...jest.requireActual('expo-crypto'),
  randomUUID: () => '11111111-2222-3333-4444-555555555555',
}));

const mockTasks = jest.fn();
const mockAgenda = jest.fn();
const mockIntelligence = jest.fn();
const mockCreateEvent = jest.fn();
const mockConnections = jest.fn();
jest.mock('../api', () => ({
  ...jest.requireActual('../api'),
  endpoints: {
    tasks: (...args: unknown[]) => mockTasks(...args),
    agenda: (...args: unknown[]) => mockAgenda(...args),
    scheduleIntelligence: (...args: unknown[]) => mockIntelligence(...args),
    createCalendarEvent: (...args: unknown[]) => mockCreateEvent(...args),
    calendarConnections: (...args: unknown[]) => mockConnections(...args),
  },
}));

import Calendar, { creationTitlesFit } from '../../app/(tabs)/calendar';
import NewCalendarEvent from '../../app/calendar/event/new';
import { deviceCalendarSelection } from '../features/calendar/deviceCalendarSelection';
import { momentsStore } from '../features/moments/store';
import { moment } from '../features/moments/testFixtures';

const ZONE = 'Asia/Kolkata';
/** 2026-09-16 09:00 in Asia/Kolkata (a Wednesday). */
const NOW = Date.parse('2026-09-16T03:30:00.000Z');

function task(overrides: Partial<NexdoTask> & { id: string }): NexdoTask {
  return { title: 'A task', status: 'PLANNED', priority: 'NORMAL', durationMin: 30, ...overrides };
}

function atLocal(ymd: string, hm = '10:00'): string {
  const [hour, minute] = hm.split(':').map(Number);
  return new Date(Date.parse(`${ymd}T00:00:00.000Z`) - 5.5 * 3_600_000 + (hour * 60 + minute) * 60_000).toISOString();
}

const DAYS = ['2026-09-16', '2026-09-17', '2026-09-18', '2026-09-19', '2026-09-20', '2026-09-21', '2026-09-22'];

const AGENDA: Agenda = {
  timeZone: ZONE,
  // A wide range so every mode's request is satisfied by the same fixture.
  range: { days: [...DAYS, '2026-08-30', '2026-09-14', '2026-09-15', '2026-10-10'] },
  tasks: [
    task({ id: 't1', title: 'Pack boxes', startAt: atLocal('2026-09-16', '14:00') }),
    task({ id: 't2', title: 'Ship the deck', dueAt: atLocal('2026-09-16', '17:00') }),
    task({ id: 't3', title: 'Critical fix', critical: true, startAt: atLocal('2026-09-17', '09:00') }),
  ],
  events: [{ id: 'e1', title: 'Standup', startAt: atLocal('2026-09-16', '09:30'), endAt: atLocal('2026-09-16', '10:00') }],
  overdue: [],
};

function wrap(node: React.ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

async function renderCalendar() {
  const view = await wrap(<Calendar />);
  await waitFor(() => expect(screen.getByTestId('calendar-summary')).toBeTruthy());
  return view;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
  resetRevisions();
  useCalendarNotice.setState({ notice: null });
  useSession.setState({ status: 'signedIn', profile: { id: 'u1', name: 'Sri Ram', email: 'a@b.com', timeZone: ZONE } });
  mockTasks.mockResolvedValue({ tasks: AGENDA.tasks, timeZone: ZONE });
  mockAgenda.mockResolvedValue(AGENDA);
  mockIntelligence.mockRejectedValue(new Error('unavailable'));
  // Google is connected unless a test says otherwise, so the connect offer stays away.
  mockConnections.mockResolvedValue({ connections: [{ id: 'g', provider: 'google', status: 'active', writeEnabled: true }] });
  mockCalendarPermissions.mockReset().mockResolvedValue({ status: 'undetermined', canAskAgain: true, granted: false });
  mockDeviceCalendars.mockReset().mockResolvedValue([]);
  mockDeviceEvents.mockReset().mockResolvedValue([]);
  deviceCalendarSelection.setState({ owner: null, selection: null, loaded: false, revision: 0 });
  momentsStore.setState({ owner: null, snapshot: null, route: null, routedPlanID: null });
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

afterEach(() => jest.useRealTimers());

const CONFLICT = {
  id: 'overloaded',
  label: 'Overloaded day',
  title: 'Three tasks overlap at 2 PM',
  explanation: 'Too much work.',
  recommendedAction: 'Move one.',
  kind: 'OVERLOADED_DAY',
};

function intelligenceToday(attention: (typeof CONFLICT)[], counts: { appointments?: number; tasks?: number } = {}) {
  return {
    today: {
      day: '2026-09-16',
      timeZone: ZONE,
      commitments: 1,
      appointments: counts.appointments ?? 1,
      tasks: counts.tasks ?? 2,
      overdue: 0,
      availableMinutes: 463,
      timeline: [],
      attention,
      recommendation: { title: 'Protect the morning', explanation: 'An explanation Swift no longer shows.', kind: 'FOCUS' },
    },
  };
}

/** `intelligence` (CalendarView.swift:262-290) and `reviewableConflicts` (:255-261). */
describe('Schedule Intelligence', () => {
  it('asks to review conflicts only when there are reviewable ones', async () => {
    mockIntelligence.mockResolvedValue(intelligenceToday([CONFLICT, { ...CONFLICT, id: 'overdue' }]));
    await renderCalendar();
    await waitFor(() => expect(screen.getByTestId('calendar-intelligence-heading')).toHaveTextContent('Review schedule conflicts'));
    expect(screen.getByTestId('calendar-conflicts')).toBeTruthy();
    // Singular for one (iOS c8da5cb; Android ahead of iOS).
    expect(screen.getByText('1 calendar commitment today · 7 hours 43 minutes of usable time remain')).toBeTruthy();
    expect(screen.queryByText('Protect the morning')).toBeNull();
    expect(screen.queryByText('An explanation Swift no longer shows.')).toBeNull();
  });

  it('says "Your schedule today" with no conflicts to review, and hides the button', async () => {
    mockIntelligence.mockResolvedValue(intelligenceToday([{ ...CONFLICT, id: 'overdue' }, { ...CONFLICT, id: 'dependency:t1' }]));
    await renderCalendar();
    await waitFor(() => expect(screen.getByTestId('calendar-intelligence-heading')).toHaveTextContent('Your schedule today'));
    expect(screen.queryByTestId('calendar-conflicts')).toBeNull();
  });

  it('says "Your schedule is clear" on an empty day', async () => {
    mockIntelligence.mockResolvedValue(intelligenceToday([], { appointments: 0, tasks: 0 }));
    await renderCalendar();
    await waitFor(() => expect(screen.getByTestId('calendar-intelligence-heading')).toHaveTextContent('Your schedule is clear'));
  });
});

/** `CalendarView.body` (ios/App/CalendarView.swift:72-176), section by section. */
describe('Calendar tab', () => {
  it('renders the header copy and the three modes', async () => {
    await renderCalendar();

    expect(screen.getByText('Calendar')).toBeTruthy();
    expect(screen.getByText('Plan your time. Make it happen.')).toBeTruthy();
    for (const mode of ['Schedule', 'Week', 'Month']) {
      expect(screen.getByTestId(`calendar-mode-${mode}`)).toBeTruthy();
    }
    expect(screen.getByTestId('calendar-mode-Schedule').props.accessibilityState.selected).toBe(true);
  });

  it('merges tasks and events into the day, ordered by time', async () => {
    await renderCalendar();

    await waitFor(() => expect(screen.getByText('Standup')).toBeTruthy());
    expect(screen.getByText('Pack boxes')).toBeTruthy();
    // A deadline task reads "Due", a scheduled one its duration.
    expect(screen.getByText('Task deadline')).toBeTruthy();
    // Two scheduled tasks in range share this detail line, so match all of them.
    expect(screen.getAllByText('30 min · Task').length).toBeGreaterThan(0);
    expect(screen.getByText('30 min · Event')).toBeTruthy();
  });

  it('labels today and tomorrow relatively in Schedule mode', async () => {
    await renderCalendar();
    await waitFor(() => expect(screen.getByText('Today · Wed, Sep 16')).toBeTruthy());
    expect(screen.getByText('Tomorrow · Thu, Sep 17')).toBeTruthy();
  });

  it('shows three days by default and seven when the range changes', async () => {
    await renderCalendar();
    expect(mockAgenda).toHaveBeenCalledWith(3, '2026-09-16');

    await fireEvent.press(screen.getByTestId('calendar-range'));
    await fireEvent.press(screen.getByTestId('calendar-range-Next 7 days'));

    await waitFor(() => expect(mockAgenda).toHaveBeenCalledWith(7, '2026-09-16'));
  });

  it('switches to the Monday-first week when "This week" is chosen', async () => {
    await renderCalendar();

    await fireEvent.press(screen.getByTestId('calendar-range'));
    await fireEvent.press(screen.getByTestId('calendar-range-This week'));

    await waitFor(() => expect(mockAgenda).toHaveBeenCalledWith(7, '2026-09-14'));
  });

  it('shows the summary card with item and deadline counts', async () => {
    await renderCalendar();
    // Two items on the 16th plus one on the 17th, and one deadline.
    await waitFor(() => expect(screen.getByText('4 items · 1 deadline')).toBeTruthy());
  });

  it('counts overdue tasks overall by Today’s rule, and its clock ticks (QA M-01, §67)', async () => {
    jest.setSystemTime(Date.parse(atLocal('2026-09-16', '05:00')));
    const tasks = [
      task({ id: 'early', title: 'Early task', startAt: atLocal('2026-09-16', '05:31') }),
      task({ id: 'night', title: 'Night task', startAt: atLocal('2026-09-16', '23:00') }),
    ];
    mockTasks.mockResolvedValue({ tasks, timeZone: ZONE });
    mockAgenda.mockResolvedValue({ ...AGENDA, tasks });
    await renderCalendar();
    await waitFor(() => expect(screen.getByText(/^0 overdue tasks overall/)).toBeTruthy());
    expect(screen.queryByText('Overdue')).toBeNull();

    // Still open at 6:00 AM: the 5:31 task is overdue here as on Today; the 11 PM one isn't.
    await act(async () => {
      jest.setSystemTime(Date.parse(atLocal('2026-09-16', '06:00')));
      jest.advanceTimersByTime(60_000);
    });
    await waitFor(() => expect(screen.getByText(/^1 overdue tasks overall/)).toBeTruthy());
    expect(screen.getByTestId('calendar-row-task:early').props.accessibilityLabel).toContain('Early task');
    expect(within(screen.getByTestId('calendar-row-task:early')).getByText('Overdue')).toBeTruthy();
    expect(within(screen.getByTestId('calendar-row-task:night')).queryByText('Overdue')).toBeNull();
  });

  it('opens a task from a row and Appointment details from an event row', async () => {
    await renderCalendar();
    await waitFor(() => expect(screen.getByTestId('calendar-row-task:t1')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('calendar-row-task:t1'));
    expect(mockPush).toHaveBeenCalledWith('/task/t1');

    // `CalendarEventDetailsView(event:fallbackTimeZone: zone)` (CalendarView.swift:177-181).
    await fireEvent.press(screen.getByTestId('calendar-row-event:e1'));
    expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/calendar/event/[id]', params: { id: 'e1', zone: ZONE } });
    expect(screen.queryByText('Calendar commitment')).toBeNull();
  });

  /** `daySection` (CalendarView.swift:402-440): an empty day in the rolling range is a disclosure. */
  it('collapses an empty day until its header is tapped', async () => {
    await renderCalendar();
    const header = screen.getByTestId('calendar-day-header-2026-09-18');
    expect(header.props.accessibilityValue).toEqual({ text: 'Collapsed' });
    expect(header.props.accessibilityHint).toBe('Double tap to expand this day');
    expect(screen.queryByText('Nothing scheduled. Room to breathe.')).toBeNull();

    await fireEvent.press(header);

    expect(screen.getByText('Nothing scheduled. Room to breathe.')).toBeTruthy();
    expect(screen.getByTestId('calendar-day-header-2026-09-18').props.accessibilityValue).toEqual({ text: 'Expanded' });
    await fireEvent.press(screen.getByTestId('calendar-day-header-2026-09-18'));
    expect(screen.queryByText('Nothing scheduled. Room to breathe.')).toBeNull();
  });

  it('marks a completed event row Completed outside the Completed filter too', async () => {
    mockAgenda.mockResolvedValue({ ...AGENDA, events: [{ ...AGENDA.events[0], completedAt: '2026-09-16T04:30:00.000Z' }] });
    await renderCalendar();
    await waitFor(() => expect(screen.getByText('Standup')).toBeTruthy());
    expect(screen.getByText('Completed')).toBeTruthy();
  });

  /** The backlog disclosure's label (CalendarView.swift:109-123): the count in an indigo circle. */
  it('labels the backlog with its count badge', async () => {
    await renderCalendar();
    const backlog = screen.getByTestId('calendar-backlog');
    expect(backlog.props.accessibilityLabel).toMatch(/^Unscheduled & overdue, \d+ tasks$/);
    expect(screen.getByText('Unscheduled & overdue')).toBeTruthy();
    expect(screen.getByTestId('calendar-backlog-count')).toBeTruthy();
  });

  it('routes the creation cards', async () => {
    await renderCalendar();

    await fireEvent.press(screen.getByTestId('calendar-add-manual'));
    expect(mockPush).toHaveBeenCalledWith('/calendar/event/new');

    await fireEvent.press(screen.getByTestId('calendar-add-voice'));
    expect(mockPush).toHaveBeenCalledWith('/calendar/voice');
  });
});

describe('Calendar Week and Month modes', () => {
  it('shows a Monday-first week grid and a single day beneath it', async () => {
    await renderCalendar();
    await fireEvent.press(screen.getByTestId('calendar-mode-Week'));

    await waitFor(() => expect(screen.getByTestId('calendar-day-2026-09-14')).toBeTruthy());
    expect(screen.getByText('MON')).toBeTruthy();
    expect(screen.getByTestId('calendar-nav-label').props.children).toBe('Sep 14 – Sep 20, 2026');
    // The mode change refetches for the new range, so the summary appears once that lands.
    await waitFor(() => expect(screen.getByTestId('calendar-week-summary')).toBeTruthy());
  });

  it('shows a Sunday-first month grid', async () => {
    await renderCalendar();
    await fireEvent.press(screen.getByTestId('calendar-mode-Month'));

    await waitFor(() => expect(screen.getByTestId('calendar-nav-label').props.children).toBe('September 2026'));
    expect(screen.getByText('SUN')).toBeTruthy();
    // September 2026 starts on a Tuesday, so the grid opens on 30 August.
    expect(screen.getByTestId('calendar-day-2026-08-30')).toBeTruthy();
  });

  it('moves a week and a month with the arrows, and Today returns', async () => {
    await renderCalendar();
    await fireEvent.press(screen.getByTestId('calendar-mode-Week'));
    await waitFor(() => expect(screen.getByTestId('calendar-previous')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('calendar-next'));
    await waitFor(() => expect(screen.getByTestId('calendar-nav-label').props.children).toBe('Sep 21 – Sep 27, 2026'));

    await fireEvent.press(screen.getByTestId('calendar-today'));
    await waitFor(() => expect(screen.getByTestId('calendar-nav-label').props.children).toBe('Sep 14 – Sep 20, 2026'));
  });

  it('selects a day and shows only that day', async () => {
    await renderCalendar();
    await fireEvent.press(screen.getByTestId('calendar-mode-Week'));
    await waitFor(() => expect(screen.getByTestId('calendar-day-2026-09-17')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('calendar-day-2026-09-17'));

    await waitFor(() => expect(screen.getByText('Critical fix')).toBeTruthy());
    expect(screen.queryByText('Pack boxes')).toBeNull();
  });
});

describe('Calendar filters and search', () => {
  it('hides events when the events filter is off', async () => {
    await renderCalendar();
    await waitFor(() => expect(screen.getByText('Standup')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('calendar-filters'));
    await fireEvent.press(screen.getByTestId('filter-events'));

    await waitFor(() => expect(screen.queryByText('Standup')).toBeNull());
    expect(screen.getByText('Pack boxes')).toBeTruthy();
  });

  it('critical-only hides events entirely, matching Swift', async () => {
    await renderCalendar();
    await fireEvent.press(screen.getByTestId('calendar-filters'));
    await fireEvent.press(screen.getByTestId('filter-critical'));

    await waitFor(() => expect(screen.queryByText('Standup')).toBeNull());
    expect(screen.queryByText('Pack boxes')).toBeNull();
    expect(screen.getByText('Critical fix')).toBeTruthy();
  });

  it('completed-only clears critical-only', async () => {
    await renderCalendar();
    await fireEvent.press(screen.getByTestId('calendar-filters'));
    await fireEvent.press(screen.getByTestId('filter-critical'));
    await waitFor(() => expect(screen.getByTestId('filter-critical').props.accessibilityState.checked).toBe(true));

    await fireEvent.press(screen.getByTestId('filter-completed'));

    await waitFor(() => expect(screen.getByTestId('filter-critical').props.accessibilityState.checked).toBe(false));
  });

  it('shows the filtered empty copy rather than the clear-day copy', async () => {
    await renderCalendar();
    await fireEvent.press(screen.getByTestId('calendar-filters'));
    await fireEvent.press(screen.getByTestId('filter-tasks'));
    await fireEvent.press(screen.getByTestId('filter-events'));

    // Every day is empty now, so each starts collapsed; open one.
    await fireEvent.press(screen.getByTestId('calendar-day-header-2026-09-16'));
    await waitFor(() => expect(screen.getAllByText('No items match your filters.').length).toBeGreaterThan(0));
    expect(screen.queryByText('Nothing scheduled. Room to breathe.')).toBeNull();
  });

  it('resets every filter', async () => {
    await renderCalendar();
    await fireEvent.press(screen.getByTestId('calendar-filters'));
    await fireEvent.press(screen.getByTestId('filter-tasks'));
    // The menu stays open, so Reset is reachable without re-opening it.
    await fireEvent.press(screen.getByTestId('filter-reset'));

    await waitFor(() => expect(screen.getByText('Pack boxes')).toBeTruthy());
  });

  it('searches across events and tasks in the visible range', async () => {
    await renderCalendar();

    await fireEvent.press(screen.getByTestId('calendar-search-open'));
    await fireEvent.changeText(screen.getByTestId('calendar-search-input'), 'pack');

    await waitFor(() => expect(screen.queryByText('Standup')).toBeNull());
    expect(screen.getByText('Pack boxes')).toBeTruthy();
  });

  it('shows the no-results copy', async () => {
    await renderCalendar();
    await fireEvent.press(screen.getByTestId('calendar-search-open'));
    await fireEvent.changeText(screen.getByTestId('calendar-search-input'), 'zzzz');

    await waitFor(() => expect(screen.getByTestId('calendar-no-results')).toBeTruthy());
  });
});

describe('Calendar renders no invented section', () => {
  it('has no connect or sync controls — those live in Profile, Phase 7', async () => {
    await renderCalendar();

    expect(screen.queryByText('Connect Google Calendar')).toBeNull();
    expect(screen.queryByText('Synchronize now')).toBeNull();
    expect(screen.queryByText('Calendars & Privacy')).toBeNull();
  });

  it('has none of the sections a brief-first port would have invented', async () => {
    await renderCalendar();

    for (const invented of ['Day', 'Agenda', 'Year', 'Attendees', 'Add guests', 'My calendars']) {
      expect(screen.queryByText(invented)).toBeNull();
    }
  });
});

/** `CalendarEventEditor` (CalendarView.swift:518-588). */
describe('Calendar event editor', () => {
  it('renders exactly Swift’s field set', async () => {
    await wrap(<NewCalendarEvent />);

    expect(screen.getByLabelText('Event title')).toBeTruthy();
    expect(screen.getByPlaceholderText('Type Event Title here')).toBeTruthy();
    expect(screen.getByText('Wednesday, Sep 16, 2026')).toBeTruthy();
    expect(screen.getByTestId('event-start-value')).toHaveTextContent('10:00 AM');
    expect(screen.getByTestId('event-end-value')).toHaveTextContent('10:30 AM');
    expect(screen.getByTestId('event-duration-30').props.accessibilityState.selected).toBe(true);
    expect(screen.getByText('Never')).toBeTruthy();
    expect(screen.getByText('Add location')).toBeTruthy();
    expect(screen.getByText('Add notes')).toBeTruthy();
    expect(screen.queryByTestId('event-notes')).toBeNull();
    // Swift has no all-day toggle, no attendees, no calendar picker.
    expect(screen.queryByText('All day')).toBeNull();
    expect(screen.queryByText('Attendees')).toBeNull();
    expect(screen.queryByText('Calendar')).toBeNull();
  });

  it('shows end time before the calendar and retains it when changing the end date', async () => {
    await wrap(<NewCalendarEvent />);
    await fireEvent.press(screen.getByTestId('event-end'));
    const controls = screen.getAllByTestId(/^(event-minute-plus|calendar-month)$/);
    expect(controls.map((node) => node.props.testID)).toEqual(['event-minute-plus', 'calendar-month']);
    await fireEvent.press(screen.getByTestId('event-minute-plus'));
    await fireEvent.press(screen.getByTestId('calendar-day-2026-09-17'));
    await fireEvent.press(screen.getByTestId('event-picker-done'));
    expect(screen.getByTestId('event-end-value')).toHaveTextContent('10:31 AM');
    expect(screen.getByText('Sep 17, 2026')).toBeTruthy();
    expect(screen.getByTestId('event-start-value')).toHaveTextContent('10:00 AM');
  });

  it('keeps the chosen duration when moving the start across midnight', async () => {
    await wrap(<NewCalendarEvent />);
    await fireEvent.press(screen.getByTestId('event-duration-15'));
    expect(screen.getByTestId('event-end-value')).toHaveTextContent('10:15 AM');
    await fireEvent.press(screen.getByTestId('event-duration-60'));
    await fireEvent.press(screen.getByTestId('event-start'));
    await fireEvent.press(screen.getByTestId('event-time-47'));
    await fireEvent.press(screen.getByTestId('event-picker-done'));
    expect(screen.getByTestId('event-end-value')).toHaveTextContent('12:30 AM');
    expect(screen.getByText('Sep 17, 2026')).toBeTruthy();
    expect(screen.getByTestId('event-duration-60').props.accessibilityState.selected).toBe(true);
  });

  it('keeps custom minutes and optional notes through collapse and submission', async () => {
    mockCreateEvent.mockResolvedValue({ success: true });
    await wrap(<NewCalendarEvent />);
    await fireEvent.changeText(screen.getByTestId('event-title'), 'Grocery shopping');
    await fireEvent.press(screen.getByTestId('event-duration-0'));
    await fireEvent.press(screen.getByTestId('event-minute-plus'));
    await fireEvent.press(screen.getByTestId('event-picker-done'));
    expect(screen.getByTestId('event-duration-0').props.accessibilityState.selected).toBe(true);
    await fireEvent.press(screen.getByTestId('event-toggle-notes'));
    await fireEvent.changeText(screen.getByTestId('event-notes'), 'Bring bags');
    await fireEvent.press(screen.getByTestId('event-toggle-notes'));
    expect(screen.getByText('Bring bags')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('event-create'));
    await waitFor(() => expect(mockCreateEvent).toHaveBeenCalledTimes(1));
    expect(mockCreateEvent.mock.calls[0][0]).toMatchObject({
      endAt: new Date(NOW + 5_460_000).toISOString(), notes: 'Bring bags',
    });
  });

  it('keeps Create Event disabled until there is a title', async () => {
    await wrap(<NewCalendarEvent />);
    expect(screen.getByTestId('event-create').props.accessibilityState.disabled).toBe(true);

    await fireEvent.changeText(screen.getByTestId('event-title'), '   ');
    await waitFor(() => expect(screen.getByTestId('event-create').props.accessibilityState.disabled).toBe(true));

    await fireEvent.changeText(screen.getByTestId('event-title'), 'Dentist');
    await waitFor(() => expect(screen.getByTestId('event-create').props.accessibilityState.disabled).toBe(false));
  });

  it('says why Create Event is disabled when Ends is before Starts', async () => {
    await wrap(<NewCalendarEvent />);
    await fireEvent.changeText(screen.getByTestId('event-title'), 'Dentist');
    expect(screen.queryByText('The end time must be after the start time.')).toBeNull();

    // Midnight on the start's day, hours before the default start.
    await fireEvent.press(screen.getByTestId('event-end'));
    await fireEvent.press(screen.getByTestId('event-time-0'));

    await waitFor(() => expect(screen.getByTestId('event-end-error')).toBeTruthy());
    expect(screen.getByText('The end time must be after the start time.')).toBeTruthy();
    expect(screen.getByTestId('event-create').props.accessibilityState.disabled).toBe(true);

    // A later end clears it.
    await fireEvent.press(screen.getByTestId('event-time-47'));
    await waitFor(() => expect(screen.queryByTestId('event-end-error')).toBeNull());
    expect(screen.getByTestId('event-create').props.accessibilityState.disabled).toBe(false);
  });

  it('submits the exact body the route accepts, with no repeat key', async () => {
    mockCreateEvent.mockResolvedValue({ success: true });
    await wrap(<NewCalendarEvent />);

    await fireEvent.changeText(screen.getByTestId('event-title'), '  Dentist  ');
    await fireEvent.press(screen.getByTestId('event-toggle-location'));
    await fireEvent.changeText(screen.getByTestId('event-location'), 'Clinic');
    await fireEvent.press(screen.getByTestId('event-create'));

    await waitFor(() => expect(mockCreateEvent).toHaveBeenCalled());
    const body = mockCreateEvent.mock.calls[0][0] as Record<string, unknown>;
    expect(body).toEqual({
      requestId: '11111111-2222-3333-4444-555555555555',
      title: 'Dentist',
      notes: '',
      location: 'Clinic',
      // Defaults: now + 1 hour, now + 90 minutes.
      startAt: new Date(NOW + 3_600_000).toISOString(),
      endAt: new Date(NOW + 5_400_000).toISOString(),
    });
    // The route's schema is `.strict()`, so a stray `repeat` would be a 400.
    expect('repeat' in body).toBe(false);
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
  });

  it('includes the repeat block once a frequency is chosen', async () => {
    mockCreateEvent.mockResolvedValue({ success: true });
    await wrap(<NewCalendarEvent />);

    await fireEvent.changeText(screen.getByTestId('event-title'), 'Standup');
    await fireEvent.press(screen.getByTestId('event-repeat'));
    await fireEvent.press(screen.getByTestId('event-repeat-weekly'));
    await fireEvent.press(screen.getByTestId('event-create'));

    await waitFor(() => expect(mockCreateEvent).toHaveBeenCalled());
    const body = mockCreateEvent.mock.calls[0][0] as { repeat?: { frequency: string; until: string; weekdays: number[] } };
    expect(body.repeat).toEqual({ frequency: 'weekly', until: '2026-12-15', weekdays: [] });
  });

  it('requires at least one weekday for the weekdays frequency', async () => {
    await wrap(<NewCalendarEvent />);
    await fireEvent.changeText(screen.getByTestId('event-title'), 'Gym');
    await fireEvent.press(screen.getByTestId('event-repeat'));
    await fireEvent.press(screen.getByTestId('event-repeat-weekdays'));

    await waitFor(() => expect(screen.getByTestId('event-create').props.accessibilityState.disabled).toBe(true));

    await fireEvent.press(screen.getByTestId('event-weekday-1'));
    await waitFor(() => expect(screen.getByTestId('event-create').props.accessibilityState.disabled).toBe(false));
  });

  it('sends the chosen weekdays sorted', async () => {
    mockCreateEvent.mockResolvedValue({ success: true });
    await wrap(<NewCalendarEvent />);
    await fireEvent.changeText(screen.getByTestId('event-title'), 'Gym');
    await fireEvent.press(screen.getByTestId('event-repeat'));
    await fireEvent.press(screen.getByTestId('event-repeat-weekdays'));
    await fireEvent.press(screen.getByTestId('event-weekday-5'));
    await fireEvent.press(screen.getByTestId('event-weekday-1'));
    await fireEvent.press(screen.getByTestId('event-create'));

    await waitFor(() => expect(mockCreateEvent).toHaveBeenCalled());
    const body = mockCreateEvent.mock.calls[0][0] as { repeat?: { weekdays: number[] } };
    expect(body.repeat?.weekdays).toEqual([1, 5]);
  });

  /** `scheduleRequest` (NexdoApp.swift:73-85), shared with task writes. */
  it('prompts on SCHEDULE_WARNING and retries with the override and the SAME requestId', async () => {
    const warning = new ApiError({
      status: 409,
      code: 'SCHEDULE_WARNING',
      message: 'That slot is taken.',
      warnings: ['That slot overlaps “Standup”.'],
    });
    mockCreateEvent.mockRejectedValueOnce(warning).mockResolvedValueOnce({ success: true });
    await wrap(<NewCalendarEvent />);

    await fireEvent.changeText(screen.getByTestId('event-title'), 'Dentist');
    await fireEvent.press(screen.getByTestId('event-create'));

    await waitFor(() =>
      expect(Alert.alert).toHaveBeenCalledWith('Review this time', 'That slot overlaps “Standup”.', expect.anything()),
    );

    const buttons = (Alert.alert as unknown as jest.Mock).mock.calls[0][2] as { text: string; onPress?: () => void }[];
    buttons.find((each) => each.text === 'Save anyway')?.onPress?.();

    await waitFor(() => expect(mockCreateEvent).toHaveBeenCalledTimes(2));
    const retry = mockCreateEvent.mock.calls[1][0] as Record<string, unknown>;
    expect(retry.allowScheduleConflict).toBe(true);
    // The same requestId, or the server would create a second series.
    expect(retry.requestId).toBe('11111111-2222-3333-4444-555555555555');
  });

  it('abandons on "Keep previous schedule", with no second request', async () => {
    mockCreateEvent.mockRejectedValueOnce(
      new ApiError({ status: 409, code: 'SCHEDULE_WARNING', message: 'Taken.', warnings: ['Overlaps.'] }),
    );
    await wrap(<NewCalendarEvent />);
    await fireEvent.changeText(screen.getByTestId('event-title'), 'Dentist');
    await fireEvent.press(screen.getByTestId('event-create'));

    await waitFor(() => expect(Alert.alert).toHaveBeenCalled());
    const buttons = (Alert.alert as unknown as jest.Mock).mock.calls[0][2] as { text: string; onPress?: () => void }[];
    buttons.find((each) => each.text === 'Keep previous schedule')?.onPress?.();

    await waitFor(() => expect(mockCreateEvent).toHaveBeenCalledTimes(1));
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('surfaces a server error without closing', async () => {
    mockCreateEvent.mockRejectedValue(new ApiError({ status: 400, message: 'Choose a future start and an end within seven days.' }));
    await wrap(<NewCalendarEvent />);
    await fireEvent.changeText(screen.getByTestId('event-title'), 'Dentist');
    await fireEvent.press(screen.getByTestId('event-create'));

    await waitFor(() => expect(screen.getByTestId('event-failure')).toBeTruthy());
    expect(mockBack).not.toHaveBeenCalled();
  });
});

/** The server writes Nexdo events to the connected calendar and reports it as `calendarPush`. */
describe('Calendar write-back note', () => {
  async function saveEvent(response: Record<string, unknown>) {
    mockCreateEvent.mockResolvedValue(response);
    await wrap(<NewCalendarEvent />);
    await fireEvent.changeText(screen.getByTestId('event-title'), 'Dentist');
    await fireEvent.press(screen.getByTestId('event-create'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
  }

  it('shows where a New Event went, with the calendar name, then clears itself', async () => {
    await saveEvent({
      success: true,
      calendarPush: { status: 'pushed', total: 1, succeeded: 1, calendarName: 'sri@example.com' },
      message: 'Saved in Nexdo and added it to your connected calendar. No invitations were sent.',
    });
    await renderCalendar();

    expect(screen.getByTestId('calendar-push-message')).toHaveTextContent('Saved in Nexdo and added it to your connected calendar. No invitations were sent.');
    expect(screen.getByTestId('calendar-push-calendar')).toHaveTextContent('sri@example.com');
    expect(screen.queryByTestId('calendar-push-warning')).toBeNull();

    await act(() => jest.advanceTimersByTime(6000));
    expect(screen.queryByTestId('calendar-push-note')).toBeNull();
  });

  it('keeps a failed write on screen with its warnings until dismissed', async () => {
    const message = 'Saved 2 events in Nexdo; 1 reached your connected calendar and 1 did not.';
    await saveEvent({
      success: true,
      occurrenceCount: 2,
      calendarPush: { status: 'partial', total: 2, succeeded: 1, calendarName: 'Work' },
      message,
      warnings: [message, 'Calendar authorization expired; reconnect the account.'],
    });
    await renderCalendar();

    expect(screen.getByTestId('calendar-push-message')).toHaveTextContent(message);
    // The repeated message is not listed twice; the other warning is.
    expect(screen.getAllByTestId('calendar-push-warning').map((node) => node.props.children)).toEqual(['Calendar authorization expired; reconnect the account.']);
    await act(() => jest.advanceTimersByTime(60_000));
    expect(screen.getByTestId('calendar-push-note')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('calendar-push-dismiss'));
    await waitFor(() => expect(screen.queryByTestId('calendar-push-note')).toBeNull());
  });

  it('shows nothing for a server without write-back', async () => {
    await saveEvent({ success: true });
    await renderCalendar();
    expect(screen.queryByTestId('calendar-push-note')).toBeNull();
  });

  it('does not show one account’s note to another', async () => {
    await saveEvent({ success: true, calendarPush: { status: 'not_connected', total: 0, succeeded: 0 }, message: 'Saved in Nexdo only. No connected calendar is set to receive Nexdo events.' });
    useSession.setState({ status: 'signedIn', profile: { id: 'u2', name: 'Other', email: 'o@b.com', timeZone: ZONE } });
    await renderCalendar();
    expect(screen.queryByTestId('calendar-push-note')).toBeNull();
  });
});

/**
 * `CalendarOAuthCoordinator.connectGoogle` (ios/App/ProfileView.swift:10-30).
 *
 * The connect BUTTON and the token handshake are tested with the settings screen in account.test.tsx;
 * these are the pure helpers.
 */
describe('Google connect helpers', () => {
  it('builds the start URL as `calendarConnectURL` does, carrying the connect token (3a26c52)', () => {
    expect(googleConnectStartUrl('https://app.nexdoapp.com', 'tok+/=')).toBe(
      'https://app.nexdoapp.com/api/calendar/oauth/google/start?native=1&connect_token=tok%2B%2F%3D',
    );
  });

  it('uses the callback scheme the Swift session registers', () => {
    expect(CONNECT_CALLBACK_SCHEME).toBe('nexdo');
  });

  it('treats no callback as a quiet cancel (27798c5)', () => {
    expect(parseGoogleCallback(null)).toEqual({ kind: 'cancelled' });
    expect(parseGoogleCallback('')).toEqual({ kind: 'cancelled' });
  });

  it('treats calendar=error as a failure', () => {
    expect(parseGoogleCallback('nexdo://calendar-connected?calendar=error')).toEqual({
      kind: 'failed',
      // Swift's fallback is `?? "authorization failed"`, with no trailing period.
      message: 'Google Calendar connection failed: authorization failed',
    });
  });

  it('treats ANY detail parameter as a failure, quoting it', () => {
    expect(parseGoogleCallback('nexdo://calendar-connected?calendar=error&detail=Unable%20to%20read%20Google%20account%20calendar')).toEqual({
      kind: 'failed',
      message: 'Google Calendar connection failed: Unable to read Google account calendar',
    });
    expect(parseGoogleCallback('nexdo://calendar-connected?detail=access_denied')).toEqual({
      kind: 'failed',
      message: 'Google Calendar connection failed: access_denied',
    });
  });

  it('treats a clean callback as connected', () => {
    expect(parseGoogleCallback('nexdo://calendar-connected?calendar=google-connected')).toEqual({ kind: 'connected' });
  });
});

/** docs/android-polish.md §10: the Calendar screen on Android. */
describe('Calendar on Android', () => {
  const light = palettes.light;
  const flat = (testID: string) => StyleSheet.flatten(screen.getByTestId(testID).props.style);
  const group = { backgroundColor: light.fieldSurface, borderWidth: 1, borderColor: light.fieldBorder };
  const layout = (width: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width, height: 20 } } });

  beforeEach(() => jest.replaceProperty(Platform, 'OS', 'android'));
  afterEach(() => jest.restoreAllMocks());

  it('spaces each day: 20 above the header, 8 below, and 24 under an empty day', async () => {
    await renderCalendar();
    expect(flat('calendar-day-2026-09-16')).toMatchObject({ paddingTop: 20 });
    expect(flat('calendar-day-header-2026-09-16')).toMatchObject({ paddingBottom: 8 });
    await fireEvent.press(screen.getByTestId('calendar-day-header-2026-09-18'));
    const empty = screen.getAllByText('Nothing scheduled. Room to breathe.')[0];
    expect(StyleSheet.flatten(empty.props.style)).toMatchObject({ paddingBottom: 24, color: light.secondary });
  });

  it('draws the summary, Schedule Intelligence and backlog cards as the shared group', async () => {
    await renderCalendar();
    expect(flat('calendar-summary')).toMatchObject(group);
    expect(flat('calendar-intelligence')).toMatchObject(group);
    expect(flat('calendar-backlog-card')).toMatchObject(group);
  });

  it('lets "Review conflicts" shrink and wrap instead of being clipped', async () => {
    mockIntelligence.mockResolvedValue(intelligenceToday([CONFLICT]));
    await renderCalendar();
    await waitFor(() => expect(screen.getByTestId('calendar-conflicts')).toBeTruthy());
    expect(flat('calendar-conflicts')).toMatchObject({ flexShrink: 1, maxWidth: '50%' });
    expect(StyleSheet.flatten(screen.getByText('Review conflicts').props.style)).toMatchObject({ textAlign: 'right' });
    expect(screen.getByText('Review conflicts').props.numberOfLines).toBeUndefined();
  });

  it('keeps the creation cards two-up only while both titles fit on one line', async () => {
    await renderCalendar();
    const measure = async (row: number, voice: number, manual: number) => {
      await fireEvent(screen.getByTestId('calendar-creation-row'), 'layout', layout(row));
      await fireEvent(screen.getByTestId('calendar-creation-measure-voice', { includeHiddenElements: true }), 'layout', layout(voice));
      await fireEvent(screen.getByTestId('calendar-creation-measure-manual', { includeHiddenElements: true }), 'layout', layout(manual));
    };
    await measure(340, 70, 76);
    expect(flat('calendar-creation-row')).toMatchObject({ flexDirection: 'row' });
    expect(screen.getByText('Add Manually').props.adjustsFontSizeToFit).toBe(false);

    await measure(260, 70, 76);
    expect(flat('calendar-creation-row')).toMatchObject({ flexDirection: 'column', gap: 12 });
    expect(flat('calendar-add-manual')).toMatchObject({ flex: 0, alignSelf: 'stretch' });
  });
});

describe('creationTitlesFit', () => {
  it('fits two-up when each title fits half the row less the padding, border, icon and gap', () => {
    // (340 - 10) / 2 - 16 - 2 - 38 - 8 = 101
    expect(creationTitlesFit({ row: 340, voice: 101, manual: 101 })).toBe(true);
    expect(creationTitlesFit({ row: 340, voice: 101, manual: 102 })).toBe(false);
    expect(creationTitlesFit({ row: 0, voice: 70, manual: 76 })).toBe(true);
  });
});


/**
 * Phase 13 Calendar run (§37 item 4): the phone's events beside the server's, Moment rows, the one
 * day index, the header gear, the filters entry and the failure copy (CalendarView.swift, bb57e09 /
 * bdb68ce / b61801c).
 */
describe('Calendar tab, Phase 13', () => {
  const DEVICE_EVENT = {
    id: 'ev1',
    calendarId: 'cal1',
    title: 'Dussehra',
    startDate: atLocal('2026-09-16', '11:00'),
    endDate: atLocal('2026-09-16', '11:30'),
    allDay: false,
    timeZone: ZONE,
    status: 'confirmed',
  };

  function grantDeviceCalendar(events: (typeof DEVICE_EVENT)[] = [DEVICE_EVENT]) {
    mockCalendarPermissions.mockResolvedValue({ status: 'granted', canAskAgain: true, granted: true });
    mockDeviceCalendars.mockResolvedValue([{ id: 'cal1', title: 'Calendar', source: { name: 'Default' } }]);
    mockDeviceEvents.mockResolvedValue(events);
  }

  it('shows the phone’s events beside the server’s, with the provider icon, and opens their details', async () => {
    grantDeviceCalendar();
    await renderCalendar();
    await waitFor(() => expect(screen.getByText('Dussehra')).toBeTruthy());
    expect(screen.getByText('Standup')).toBeTruthy();
    expect(screen.getAllByText('30 min · Event')).toHaveLength(2);
    expect(screen.getByLabelText('Apple Calendar')).toBeTruthy();
    expect(mockDeviceEvents).toHaveBeenCalled();
    // Padded one day before and two after the visible range (`:634-636`).
    const [, start, end] = mockDeviceEvents.mock.calls[0] as [string[], Date, Date];
    expect(start.toISOString()).toBe('2026-09-14T18:30:00.000Z');
    expect(end.toISOString()).toBe('2026-09-19T18:30:00.000Z');
    // `apple-device:<calendarID>:<eventID>:<start>` (DeviceCalendarEvent.swift), the start as Swift prints its seconds.
    const row = screen.getAllByTestId(/^calendar-row-event:apple-device:cal1:ev1:\d+(\.\d+)?$/);
    expect(row).toHaveLength(1);
    await fireEvent.press(row[0]);
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/calendar/event/[id]', params: { id: expect.stringMatching(/^apple-device:cal1:ev1:\d+(\.\d+)?$/), zone: ZONE } });
  });

  it('reads nothing from the phone without calendar access', async () => {
    await renderCalendar();
    expect(mockDeviceEvents).not.toHaveBeenCalled();
    expect(screen.queryByText('Dussehra')).toBeNull();
  });

  it('shows a Moment as an all-day row with its icon and "<type> · Moment", and opens the moment', async () => {
    momentsStore.setState({
      owner: 'o',
      snapshot: { moments: [moment({ id: 'm1', title: 'Parity Birthday', occurrenceDate: '2026-09-17', yearly: false })], emailAccount: null, emailConfigured: false, automaticEmailEnabled: false },
    });
    await renderCalendar();
    expect(screen.getByText('Parity Birthday')).toBeTruthy();
    expect(screen.getByText('Birthday · Moment')).toBeTruthy();
    expect(screen.getByLabelText('Moment')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('calendar-row-event:moment:m1:2026-09-17'));
    expect(momentsStore.getState().route?.id).toBe('m1');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('files every item once per load: a day pick is a lookup, not a re-bucketing', async () => {
    const spy = jest.spyOn(require('../features/calendar/dayIndex'), 'buildCalendarDayIndex');
    await renderCalendar();
    const built = spy.mock.calls.length;
    expect(built).toBeGreaterThanOrEqual(1);
    await fireEvent.press(screen.getByTestId('calendar-mode-Week'));
    await waitFor(() => expect(screen.getByTestId('calendar-week-summary')).toBeTruthy());
    const afterMode = spy.mock.calls.length;
    await fireEvent.press(screen.getByTestId('calendar-day-2026-09-18'));
    await waitFor(() => expect(screen.getByTestId('calendar-week-summary')).toHaveTextContent('Your Friday0 items'));
    // Picking another day of the same range rebuilds nothing.
    expect(spy.mock.calls.length).toBe(afterMode);
    spy.mockRestore();
  });

  it('drops "· 0 min planned" from the Week card when nothing is planned', async () => {
    await renderCalendar();
    await fireEvent.press(screen.getByTestId('calendar-mode-Week'));
    await waitFor(() => expect(screen.getByTestId('calendar-week-summary')).toHaveTextContent('Your Wednesday3 items · 30 min planned'));
    await fireEvent.press(screen.getByTestId('calendar-day-2026-09-18'));
    await waitFor(() => expect(screen.getByTestId('calendar-week-summary')).toHaveTextContent('Your Friday0 items'));
    expect(screen.getByTestId('calendar-week-summary')).not.toHaveTextContent('min planned');
  });

  it('the gear opens Settings at Calendars & Privacy', async () => {
    await renderCalendar();
    await fireEvent.press(screen.getByTestId('calendar-settings'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/account/settings', params: { calendars: '1' } });
  });

  it('the filters menu offers the phone’s calendars, above Reset filters', async () => {
    await renderCalendar();
    await fireEvent.press(screen.getByTestId('calendar-filters'));
    expect(screen.getByTestId('filter-phone-calendars')).toHaveTextContent('Apple calendars…');
    const order = screen.getAllByTestId(/^filter-(critical|phone-calendars|reset)$/).map((node) => node.props.testID);
    expect(order).toEqual(['filter-critical', 'filter-phone-calendars', 'filter-reset']);
    await fireEvent.press(screen.getByTestId('filter-phone-calendars'));
    expect(mockPush).toHaveBeenCalledWith('/account/phone-calendars');
    expect(screen.queryByTestId('filter-reset')).toBeNull();
  });

  it('says the online calendars could not refresh, and keeps the phone’s events on screen', async () => {
    mockAgenda.mockRejectedValue(new ApiError({ status: 0, code: 'NETWORK', message: 'offline' }));
    grantDeviceCalendar();
    await wrap(<Calendar />);
    await waitFor(() => expect(screen.getByTestId('calendar-failure')).toHaveTextContent('Couldn’t refresh online calendars and tasks. Available calendar data is still shown.'));
    await waitFor(() => expect(screen.getByText('Dussehra')).toBeTruthy());
    expect(screen.queryByText('Standup')).toBeNull();
  });

  it('says only that the online calendars could not refresh when there is nothing to show', async () => {
    mockAgenda.mockRejectedValue(new ApiError({ status: 0, code: 'NETWORK', message: 'offline' }));
    await wrap(<Calendar />);
    await waitFor(() => expect(screen.getByTestId('calendar-failure')).toHaveTextContent('Couldn’t refresh online calendars and tasks.'));
    expect(screen.getByTestId('calendar-failure')).not.toHaveTextContent('still shown');
    expect(screen.queryByTestId('calendar-summary')).toBeNull();
  });

  it('on Android says Phone calendar and Phone calendars… (§33)', async () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'android');
    try {
      grantDeviceCalendar();
      await renderCalendar();
      await waitFor(() => expect(screen.getByLabelText('Phone calendar')).toBeTruthy());
      await fireEvent.press(screen.getByTestId('calendar-filters'));
      expect(screen.getByTestId('filter-phone-calendars')).toHaveTextContent('Phone calendars…');
    } finally {
      platform.restore();
    }
  });
});

/**
 * "Connect your calendar" (CalendarView.swift:215-324, fbce45b). No capture exists; this follows the source.
 * When it shows is pinned in features/calendar/__tests__/connectOffer.test.tsx.
 */
describe('Calendar connect offer', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    mockConnections.mockResolvedValue({ connections: [] });
  });

  it('offers to connect when nothing is connected and the phone calendars are not readable', async () => {
    await renderCalendar();
    await waitFor(() => expect(screen.getByTestId('calendar-connect-prompt')).toBeTruthy());
    expect(screen.getByText('Connect your calendar')).toBeTruthy();
  });

  it('opens Settings at the calendars card from Yes, connect calendar', async () => {
    await renderCalendar();
    await waitFor(() => expect(screen.getByTestId('calendar-connect-prompt-yes')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('calendar-connect-prompt-yes'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/account/settings', params: { calendars: '1' } });
    expect(screen.queryByTestId('calendar-connect-prompt')).toBeNull();
  });

  it('closes on Not now, without going anywhere', async () => {
    await renderCalendar();
    await waitFor(() => expect(screen.getByTestId('calendar-connect-prompt-dismiss')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('calendar-connect-prompt-dismiss'));
    expect(screen.queryByTestId('calendar-connect-prompt')).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('stays away when a calendar is connected', async () => {
    mockConnections.mockResolvedValue({ connections: [{ id: 'g', provider: 'google', status: 'active', writeEnabled: true }] });
    await renderCalendar();
    await waitFor(() => expect(mockConnections).toHaveBeenCalled());
    expect(screen.queryByTestId('calendar-connect-prompt')).toBeNull();
  });

  it.each([
    ['ios', 'Connect your Google, Apple or Outlook calendar to sync your tasks and calendar events.', 'Apple Calendar displays your selected events in NexDo. Google and Outlook sync options are available in Settings.'],
    ['android', 'Connect your Google, phone or Outlook calendar to sync your tasks and calendar events.', 'Phone calendar displays your selected events in NexDo. Google and Outlook sync options are available in Settings.'],
  ] as const)('says Swift’s copy on %s, with the phone calendar named for the platform', async (os, body, footnote) => {
    jest.replaceProperty(Platform, 'OS', os);
    await renderCalendar();
    await waitFor(() => expect(screen.getByText(body)).toBeTruthy());
    expect(screen.getByText(footnote)).toBeTruthy();
    expect(screen.getByText('Not now')).toBeTruthy();
    jest.restoreAllMocks();
  });

  it('closes on a tap outside on Android', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await renderCalendar();
    await waitFor(() => expect(screen.getByTestId('calendar-connect-prompt-scrim', { includeHiddenElements: true })).toBeTruthy());
    await fireEvent.press(screen.getByTestId('calendar-connect-prompt-scrim', { includeHiddenElements: true }));
    expect(screen.queryByTestId('calendar-connect-prompt')).toBeNull();
    jest.restoreAllMocks();
  });
});

it('remembers Yes, connect calendar as an answer, so the offer does not return (§57)', async () => {
  await AsyncStorage.clear();
  mockConnections.mockResolvedValue({ connections: [] });
  await renderCalendar();
  await waitFor(() => expect(screen.getByTestId('calendar-connect-prompt-yes')).toBeTruthy());
  await fireEvent.press(screen.getByTestId('calendar-connect-prompt-yes'));
  await waitFor(async () => expect(await AsyncStorage.getItem('nexdo.calendarConnectOffer.answered.u1')).toBe('true'));
});

/** A component made inside render is a new type each time, so React throws its views away on every keystroke. */
describe('Calendar keeps its views', () => {
  it('leaves the search field, filter button and creation cards mounted while the screen redraws', async () => {
    mockIntelligence.mockResolvedValue(intelligenceToday([CONFLICT]));
    await renderCalendar();
    await waitFor(() => expect(screen.getByTestId('calendar-intelligence-heading')).toHaveTextContent('Review schedule conflicts'));
    const filters = screen.getByTestId('calendar-filters');
    const card = screen.getByTestId('calendar-intelligence');

    // Compared here rather than by `toBe`, which would print both trees when it fails.
    await fireEvent.press(screen.getByTestId('calendar-search-open'));
    const field = await screen.findByTestId('calendar-search-input', {}, { timeout: 5000 });
    expect(screen.getByTestId('calendar-intelligence') === card).toBe(true);

    let remounts = 0;
    let shown = screen.getByTestId('calendar-filters');
    for (const term of ['p', 'pa', 'pac', 'pack']) {
      await fireEvent.changeText(screen.getByTestId('calendar-search-input'), term);
      if (screen.getByTestId('calendar-filters') !== shown) remounts += 1;
      shown = screen.getByTestId('calendar-filters');
    }
    expect(remounts).toBe(0);
    expect(shown === filters).toBe(true);
    expect(screen.getByTestId('calendar-search-input') === field).toBe(true);
  });
});
