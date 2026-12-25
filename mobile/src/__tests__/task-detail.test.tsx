import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { randomUUID } from 'expo-crypto';
import * as Notifications from 'expo-notifications';
import { Alert, Platform, StyleSheet } from 'react-native';

import { scheduledWork, useCoordinator } from '../actions/coordinator';
import type { NexdoProject, NexdoTask } from '../api/types';
import { resetRevisions } from '../query/taskRevision';
import { useFocus } from '../store/focus';
import { useSession } from '../store/session';
import { FixedScheme, palettes } from '../theme';

const mockBack = jest.fn();
const mockParams = jest.fn(() => ({ id: 't1' }) as Record<string, string>);
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: (...args: unknown[]) => mockBack(...args) },
  useLocalSearchParams: () => mockParams(),
}));

const mockedNotifications = Notifications as unknown as Record<string, jest.Mock>;
const fileStore = (jest.requireMock('expo-file-system') as { __store: Map<string, string> }).__store;

const mockDelete = jest.fn();
const mockTasks = jest.fn();
const mockProjects = jest.fn();
const mockUpdateTask = jest.fn();
jest.mock('../api', () => ({
  ...jest.requireActual('../api'),
  endpoints: {
    deleteTask: (...args: unknown[]) => mockDelete(...args),
    tasks: (...args: unknown[]) => mockTasks(...args),
    projects: (...args: unknown[]) => mockProjects(...args),
    updateTask: (...args: unknown[]) => mockUpdateTask(...args),
  },
}));

// Task Details mounts `TaskAgentCard` first (TaskDetailsView.swift:39); no business research here.
jest.mock('../api/taskAgent', () => ({
  taskAgentApi: { load: jest.fn(async () => ({ run: null, intent: null })), update: jest.fn() },
}));

import TaskDetail from '../../app/task/[id]';

const ZONE = 'Asia/Kolkata';
/** 2026-09-16 09:00 in Asia/Kolkata. */
const NOW = Date.parse('2026-09-16T03:30:00.000Z');

function task(overrides: Partial<NexdoTask> = {}): NexdoTask {
  return {
    id: 't1',
    title: 'Kitchen',
    status: 'PLANNED',
    priority: 'NORMAL',
    durationMin: 30,
    startAt: '2026-09-16T03:30:00.000Z',
    ...overrides,
  };
}

function project(id: string, name: string): NexdoProject {
  return { id, name, color: '#8875ff', createdAt: '', updatedAt: '2026-09-01T00:00:00.000Z', completedTaskCount: 0, totalTaskCount: 0 };
}

async function renderDetail(overrides: Partial<NexdoTask> = {}, scheme: "light" | "dark" = "light") {
  mockTasks.mockResolvedValue({ tasks: [task(overrides)], timeZone: ZONE });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false, gcTime: 0 } } });
  const view = await render(
    <QueryClientProvider client={queryClient}>
      <FixedScheme scheme={scheme}><TaskDetail /></FixedScheme>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(mockTasks).toHaveBeenCalled());
  await waitFor(() => expect(screen.getByTestId('detail-title')).toBeTruthy());
  return view;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
  resetRevisions();
  useFocus.getState().clear();
  mockParams.mockReturnValue({ id: 't1' });
  useSession.setState({ status: 'signedIn', profile: { id: 'u1', name: 'Sri Ram', email: 'a@b.com', timeZone: ZONE } });
  mockProjects.mockResolvedValue({ projects: [project('p1', 'Home move')], unassignedTaskCount: 0 });
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.useRealTimers();
  jest.mocked(randomUUID).mockImplementation(() => 'test-nonce');
});

/**
 * Every section of `TaskDetailsView`'s body (ios/App/TaskDetailsView.swift:28-90), top to bottom.
 * This test exists because the first port was built from `TaskDraft`'s field list instead of the view,
 * and shipped a screen that shared almost nothing with the iPhone.
 */
describe('Task detail sections, in Swift order', () => {
  it('opens compactly and retains unsaved notes across toggles', async () => {
    await renderDetail();
    const order = ['schedule', 'notes', 'settings', 'next', 'steps'];
    expect(screen.getAllByTestId(/^panel-/).map(panel => panel.props.testID)).toEqual(order.map(key => 'panel-' + key));
    for (const key of order) {
      expect(screen.getByTestId('panel-' + key).props.accessibilityState.expanded).toBe(false);
    }
    expect(screen.queryByTestId('detail-notes')).toBeNull();
    const toggle = () => fireEvent.press(screen.getByTestId('panel-notes'));
    await toggle();
    await fireEvent.changeText(screen.getByTestId('detail-notes'), 'Bring bags');
    await toggle();
    expect(screen.getByText('Bring bags')).toBeTruthy();
    await toggle();
    expect(screen.getByTestId('detail-notes').props.value).toBe('Bring bags');
  });

  it('renders the header, its eyebrow and the close button', async () => {
    await renderDetail();

    expect(screen.getByText('TASK DETAILS')).toBeTruthy();
    expect(screen.getByDisplayValue('Kitchen')).toBeTruthy();
    expect(screen.getByLabelText('Close task details')).toBeTruthy();
  });

  it('shows the smart-reminder label between the eyebrow and the title (TaskDetailsView.swift:98-102)', async () => {
    await renderDetail({ title: 'The laptop warranty', lifeReminderType: 'expiration', reminderAt: '2026-09-26T16:00:00Z' });

    const label = screen.getByTestId('detail-life-reminder');
    expect(label.props.accessibilityLabel).toBe('Smart reminder: Expires');
    expect(screen.getByText('Expires')).toBeTruthy();
  });

  it.each([
    ['renewal', 'Renewal'],
    ['returnItem', 'Return'],
    ['bill', 'Bill'],
  ])('labels lifeReminderType %s as %s', async (type, label) => {
    await renderDetail({ lifeReminderType: type });
    expect(screen.getByLabelText(`Smart reminder: ${label}`)).toBeTruthy();
  });

  it.each([[undefined], ['warranty']])('shows no reminder label for lifeReminderType %s', async (type) => {
    await renderDetail({ lifeReminderType: type });
    expect(screen.queryByTestId('detail-life-reminder')).toBeNull();
  });

  it('renders the clarify card for a vague title', async () => {
    await renderDetail();
    await fireEvent.press(await screen.findByTestId('panel-next'));

    expect(screen.getByText('What would you like to do about “Kitchen”?')).toBeTruthy();
    expect(screen.getByLabelText('Work on it')).toBeTruthy();
    expect(screen.getByLabelText('Contact someone')).toBeTruthy();
    expect(screen.getByLabelText('First step')).toBeTruthy();
    expect(screen.getByLabelText('Save next step')).toBeTruthy();
    expect(
      screen.getByText('Describe one small action. Save it, then use Start Focus Session below when you’re ready.'),
    ).toBeTruthy();
  });

  it('renders the two action buttons', async () => {
    await renderDetail();

    expect(screen.getByLabelText('Start a 30-minute focus session')).toBeTruthy();
    expect(screen.getByText('Start task')).toBeTruthy();
  });

  it('renders every field label in order', async () => {
    await renderDetail();
    await fireEvent.press(await screen.findByTestId('panel-schedule'));
    await fireEvent.press(await screen.findByTestId('panel-settings'));
    await fireEvent.press(await screen.findByTestId('panel-steps'));
    await fireEvent.press(await screen.findByTestId('panel-notes'));

    for (const label of ['PRIORITY', 'ESTIMATE', 'PROJECT', 'SCHEDULE', 'REPEAT', 'STEPS', 'NOTES']) {
      expect(screen.getByText(label)).toBeTruthy();
    }
  });

  it('shows priority and estimate with their Swift display values', async () => {
    await renderDetail();
    await fireEvent.press(await screen.findByTestId('panel-schedule'));

    // `.capitalized` on "NORMAL".
    expect(screen.getByTestId('detail-priority').props.accessibilityValue.text).toBe('Normal');
    expect(screen.getByTestId('detail-estimate').props.accessibilityValue.text).toBe('30 min');
  });

  it('shows the repeat menu reading "Does not repeat" when there is no rule', async () => {
    await renderDetail();
    await fireEvent.press(await screen.findByTestId('panel-settings'));
    expect(screen.getByTestId('detail-repeat').props.accessibilityValue.text).toBe('Does not repeat');
  });

  it('shows the schedule date and time chips for a scheduled task', async () => {
    await renderDetail();
    await fireEvent.press(await screen.findByTestId('panel-schedule'));

    expect(screen.getByTestId('detail-schedule-date').props.accessibilityValue.text).toBe('Sep 16, 2026');
    expect(screen.getByTestId('detail-schedule-time').props.accessibilityValue.text).toBe('9:00 AM');
  });

  it('offers "Set date and start time" for an unscheduled task', async () => {
    await renderDetail({ startAt: null, dueAt: null });
    await fireEvent.press(await screen.findByTestId('panel-schedule'));

    expect(screen.getByText('Set date and start time')).toBeTruthy();
    expect(screen.queryByTestId('detail-schedule-date')).toBeNull();
  });

  it('renders the important-reminders checkbox with both lines', async () => {
    await renderDetail();
    await fireEvent.press(await screen.findByTestId('panel-settings'));

    expect(screen.getByText('Important reminders')).toBeTruthy();
    expect(screen.getByText('Use escalation channels')).toBeTruthy();
    // `.accessibilityRepresentation { Toggle(...) }` — a switch, not a button.
    expect(screen.getByTestId('detail-critical').props.accessibilityState.checked).toBe(false);
  });

  it('renders the footer with Mark complete and no redundant save button', async () => {
    await renderDetail();

    expect(screen.getByLabelText('Mark task complete')).toBeTruthy();
    expect(screen.queryByLabelText('Save task changes')).toBeNull();
  });

  it('renders NO section the Swift view does not have', async () => {
    await renderDetail();

    // These were invented by the first port, from TaskDraft's model fields.
    expect(screen.queryByText('ENERGY')).toBeNull();
    expect(screen.queryByText('Critical')).toBeNull();
    expect(screen.queryByText('TIME ESTIMATE')).toBeNull();
    expect(screen.queryByText('REPEATS')).toBeNull();
  });

  it('lists existing steps', async () => {
    await renderDetail({ subtasks: [{ id: 's1', title: 'Clear the counters', sortOrder: 0 }] });
    await fireEvent.press(await screen.findByTestId('panel-steps'));

    expect(screen.getByText('Clear the counters')).toBeTruthy();
    expect(screen.getByLabelText('Remove step Clear the counters')).toBeTruthy();
    // With a step present, the clarify card no longer shows.
    expect(screen.queryByTestId('clarify-card')).toBeNull();
  });

  it('hides the clarify card for a title that is already actionable', async () => {
    await renderDetail({ title: 'Pay the rent' });
    expect(screen.queryByTestId('clarify-card')).toBeNull();
  });
});

/** `ClarifyTaskActionCard` → `model.saveClarifiedStep` (ios/App/NexdoApp.swift:507-517). */
describe('Save next step', () => {
  it('stays disabled until the step has at least two words', async () => {
    await renderDetail();
    await fireEvent.press(await screen.findByTestId('panel-next'));
    expect(screen.getByLabelText('Save next step').props.accessibilityState.disabled).toBe(true);

    await fireEvent.changeText(screen.getByLabelText('First step'), 'Draft');
    await waitFor(() => expect(screen.getByLabelText('Save next step').props.accessibilityState.disabled).toBe(true));

    await fireEvent.changeText(screen.getByLabelText('First step'), 'Draft three slides');
    await waitFor(() => expect(screen.getByLabelText('Save next step').props.accessibilityState.disabled).toBe(false));
  });

  it('posts the step as BOTH the title and the sole subtask', async () => {
    mockUpdateTask.mockResolvedValue({ task: task({ title: 'Draft three slides' }) });
    await renderDetail();
    await fireEvent.press(await screen.findByTestId('panel-next'));

    await fireEvent.changeText(screen.getByLabelText('First step'), '  Draft three slides  ');
    await fireEvent.press(screen.getByLabelText('Save next step'));

    await waitFor(() =>
      expect(mockUpdateTask).toHaveBeenCalledWith('t1', { title: 'Draft three slides', subtasks: ['Draft three slides'] }),
    );
  });

  it('surfaces a failure without closing the screen', async () => {
    mockUpdateTask.mockRejectedValue(new Error('offline'));
    await renderDetail();
    await fireEvent.press(await screen.findByTestId('panel-next'));

    await fireEvent.changeText(screen.getByLabelText('First step'), 'Draft three slides');
    await fireEvent.press(screen.getByLabelText('Save next step'));

    await waitFor(() => expect(screen.getByText('Couldn’t save your next step. Please try again.')).toBeTruthy());
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('switches to the contact branch and builds the "Call <name>" title', async () => {
    mockUpdateTask.mockResolvedValue({ task: task({ title: 'Call Damien' }) });
    await renderDetail();
    await fireEvent.press(await screen.findByTestId('panel-next'));

    await fireEvent.press(screen.getByTestId('clarify-mode-contact'));
    await fireEvent.changeText(screen.getByLabelText('Person or business to contact'), 'Damien');
    await fireEvent.press(screen.getByTestId('clarify-call'));

    await waitFor(() => expect(mockUpdateTask).toHaveBeenCalledWith('t1', { title: 'Call Damien' }));
  });

  /**
   * `synchronize` rebuilds the whole action set from the tasks it is given. The follow-through used
   * to pass `[saved]` alone, which dropped every OTHER task's action and cancelled its reminder until
   * the next full sync.
   */
  it('keeps every other task’s action and reminder after the "Contact someone" flow', async () => {
    const later = '2026-09-16T08:30:00.000Z';
    const vague = task({ startAt: later });
    const other = task({ id: 't2', title: 'Call Priya', startAt: '2026-09-16T10:30:00.000Z' });
    // The global mock answers every `randomUUID` with one nonce; two actions need two ids.
    let next = 0;
    jest.mocked(randomUUID).mockImplementation(() => `action-${(next += 1)}`);
    fileStore.clear();
    useCoordinator.getState().reset();
    await useCoordinator.getState().synchronize([vague, other], 'u1', ZONE);
    await scheduledWork();
    const kept = useCoordinator.getState().actionForTask('t2');
    expect(kept).toBeDefined();

    mockTasks.mockResolvedValue({ tasks: [vague, other], timeZone: ZONE });
    mockUpdateTask.mockResolvedValue({ task: task({ title: 'Call Damien', startAt: later }) });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false, gcTime: 0 } } });
    await render(
      <QueryClientProvider client={queryClient}>
        <TaskDetail />
      </QueryClientProvider>,
    );
    await fireEvent.press(await screen.findByTestId('panel-next'));
    await waitFor(() => expect(screen.getByTestId('clarify-mode-contact')).toBeTruthy());
    mockedNotifications.scheduleNotificationAsync.mockClear();

    await fireEvent.press(screen.getByTestId('clarify-mode-contact'));
    await fireEvent.changeText(screen.getByLabelText('Person or business to contact'), 'Damien');
    await fireEvent.press(screen.getByTestId('clarify-call'));

    // The follow-through opens the new action for t1 once it is reconciled.
    await waitFor(() => expect(useCoordinator.getState().route).not.toBeNull());
    await scheduledWork();

    const { actions, route } = useCoordinator.getState();
    const created = actions.find((action) => action.taskId === 't1');
    expect(created).toBeDefined();
    expect(route?.id).toBe(created?.id);
    // t2's action survives untouched, and its reminder is still in the scheduled set.
    expect(actions.find((action) => action.taskId === 't2')).toEqual(kept);
    const scheduled = mockedNotifications.scheduleNotificationAsync.mock.calls.map(
      ([request]) => (request as { identifier: string }).identifier,
    );
    expect(scheduled).toContain(`nexdo.action.${kept?.id}`);
  });
});

/** `footer` (TaskDetailsView.swift:203-227). */
describe('Footer actions', () => {
  it('Mark complete flips the status when nothing is dirty', async () => {
    mockUpdateTask.mockResolvedValue({ task: task({ status: 'COMPLETED' }) });
    await renderDetail();

    await fireEvent.press(screen.getByLabelText('Mark task complete'));

    await waitFor(() => expect(mockUpdateTask).toHaveBeenCalledWith('t1', { status: 'COMPLETED' }));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
  });

  it('reads "Mark incomplete" for a completed task and restores it', async () => {
    mockUpdateTask.mockResolvedValue({ task: task({ status: 'PLANNED' }) });
    await renderDetail({ status: 'COMPLETED' });

    expect(screen.getByLabelText('Mark task incomplete')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Mark task incomplete'));

    await waitFor(() => expect(mockUpdateTask).toHaveBeenCalledWith('t1', { status: 'PLANNED' }));
  });

  it('saves the edit buffer BEFORE flipping the status, as Swift does', async () => {
    mockUpdateTask.mockResolvedValue({ task: task() });
    await renderDetail();

    await fireEvent.changeText(screen.getByTestId('detail-title'), 'Kitchen deep clean');
    await fireEvent.press(screen.getByLabelText('Mark task complete'));

    await waitFor(() => expect(mockUpdateTask).toHaveBeenCalledTimes(2));
    // The details body first, the status flip second.
    expect(mockUpdateTask.mock.calls[0]).toEqual(['t1', { title: 'Kitchen deep clean' }]);
    expect(mockUpdateTask.mock.calls[1]).toEqual(['t1', { status: 'COMPLETED' }]);
  });

  it('hides Save changes until something is dirty', async () => {
    await renderDetail();
    expect(screen.queryByTestId('detail-save')).toBeNull();

    await fireEvent.changeText(screen.getByTestId('detail-title'), 'Kitchen deep clean');
    await waitFor(() => expect(screen.getByTestId('detail-save').props.accessibilityState.disabled).toBe(false));
  });

  it('Save changes sends only the changed fields', async () => {
    mockUpdateTask.mockResolvedValue({ task: task() });
    await renderDetail();
    await fireEvent.press(await screen.findByTestId('panel-schedule'));

    await fireEvent.press(screen.getByTestId('detail-priority'));
    await fireEvent.press(screen.getByTestId('detail-priority-HIGH'));
    await fireEvent.press(screen.getByTestId('detail-save'));

    await waitFor(() => expect(mockUpdateTask).toHaveBeenCalledWith('t1', { priority: 'HIGH' }));
  });

  it('flushes an unsent step into the save, as persist() does', async () => {
    mockUpdateTask.mockResolvedValue({ task: task() });
    await renderDetail();
    await fireEvent.press(await screen.findByTestId('panel-steps'));

    await fireEvent.changeText(screen.getByTestId('detail-new-step'), 'Clear the counters');
    await fireEvent.press(screen.getByTestId('detail-save'));

    await waitFor(() => expect(mockUpdateTask).toHaveBeenCalledWith('t1', { subtasks: ['Clear the counters'] }));
  });
});

/** docs/android-polish.md §2: fields, labels, buttons and the footer bar on Android. */
describe('Task detail on Android', () => {
  const light = palettes.light;
  const flat = (testID: string) => StyleSheet.flatten(screen.getByTestId(testID).props.style);

  afterEach(() => jest.restoreAllMocks());

  it.each(['light', 'dark'] as const)('uses the %s palette and account time zone', async (scheme) => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await renderDetail({}, scheme);
    expect(flat('detail-title').color).toBe(palettes[scheme].ink);
    expect(screen.getByText('Wednesday · 9:00 AM')).toBeTruthy();
    expect(screen.getByText('30 min · Normal priority')).toBeTruthy();
    expect(screen.queryByTestId('detail-schedule')).toBeNull();
  });

  it('requires a second confirmation before deleting the selected task', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await renderDetail();
    mockDelete.mockResolvedValue({});
    await fireEvent.press(screen.getByLabelText('More task actions'));
    const confirm = () => jest.mocked(Alert.alert).mock.calls.at(-1)?.[2]?.find(item => item.text === 'Delete task')?.onPress?.();
    confirm();
    expect(mockDelete).not.toHaveBeenCalled();
    expect(jest.mocked(Alert.alert).mock.calls.at(-1)?.[0]).toContain('cancel its reminders');
    confirm();
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('t1'));
  });

  it('gives every field the shared field look', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await renderDetail();
    await fireEvent.press(await screen.findByTestId('panel-schedule'));
    await fireEvent.press(await screen.findByTestId('panel-settings'));
    await fireEvent.press(await screen.findByTestId('panel-steps'));
    await fireEvent.press(await screen.findByTestId('panel-notes'));

    for (const id of ['detail-priority', 'detail-estimate', 'project-field', 'detail-schedule-date', 'detail-schedule-time', 'detail-repeat', 'detail-new-step', 'detail-notes']) {
      expect(flat(id)).toMatchObject({ backgroundColor: light.fieldSurface, borderWidth: 1, borderColor: light.fieldBorder, borderRadius: 12 });
    }
  });

  it('outlines the secondary buttons in the accent', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await renderDetail();
    await fireEvent.press(await screen.findByTestId('panel-steps'));

    for (const id of ['detail-start-focus', 'detail-add-step']) {
      expect(flat(`${id}-surface`)).toMatchObject({ backgroundColor: light.accentTint, borderColor: light.accentBorder, minHeight: 48 });
    }
  });

  it('lays SCHEDULE out as a field rather than a card, and raises the footer', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await renderDetail();
    await fireEvent.press(await screen.findByTestId('panel-schedule'));

    expect(flat('detail-schedule')).toEqual({ gap: 8 });
    expect(flat('detail-footer')).toMatchObject({ backgroundColor: light.barSurface, borderTopWidth: 1, borderTopColor: light.fieldBorder });
    // Text and behaviour are unchanged: both footer buttons are still there.
    expect(screen.getByLabelText('Mark task complete')).toBeTruthy();
    expect(screen.queryByLabelText('Save task changes')).toBeNull();
  });

  it('keeps the schedule card and the surface footer on iOS', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    await renderDetail();
    await fireEvent.press(await screen.findByTestId('panel-schedule'));

    expect(flat('detail-schedule')).toMatchObject({ padding: 12, borderRadius: 17 });
    expect(flat('detail-footer')).toMatchObject({ backgroundColor: light.surface });
  });
});

/** `TaskDetailsView(task:initialSection:)` (TaskDetailsView.swift:9, :81-85), from the Daily Brief. */
describe('Opening at a section', () => {
  it('focuses Notes for "Add Note" and nothing otherwise', async () => {
    await renderDetail();
    await fireEvent.press(await screen.findByTestId('panel-notes'));
    expect(screen.getByTestId('detail-notes').props.autoFocus).toBe(false);
    screen.unmount();

    mockParams.mockReturnValue({ id: 't1', section: 'notes' });
    await renderDetail();
    expect(screen.getByTestId('detail-notes').props.autoFocus).toBe(true);
  });
});
