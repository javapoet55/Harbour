import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { State } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';
import { StyleSheet } from 'react-native';

import type { NexdoTask, TasksResponse } from '../api/types';
import { momentsStore } from '../features/moments/store';
import { DEFAULT_TASK_QUERY } from '../lib/taskQuery';
import { queryKeys } from '../query/keys';
import { resetRevisions } from '../query/taskRevision';
import { replaceTask } from '../query/useTasks';
import { useSession } from '../store/session';
import { useTaskQuery } from '../store/taskQuery';

/** The Tasks list with many tasks: what is mounted, what is drawn again, and dragging among them. */

jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() } }));

const mockTasks = jest.fn();
const mockHistory = jest.fn();
jest.mock('../api', () => ({
  ...jest.requireActual('../api'),
  endpoints: {
    tasks: (...args: unknown[]) => mockTasks(...args),
    taskHistory: (...args: unknown[]) => mockHistory(...args),
    projects: jest.fn(async () => ({ projects: [], unassignedTaskCount: 0 })),
    updateTask: jest.fn(),
  },
}));

let mockDrawn: string[] = [];
jest.mock('../components/TaskCard', () => {
  const actual = jest.requireActual('../components/TaskCard') as typeof import('../components/TaskCard');
  return {
    ...actual,
    TaskCard: (props: Parameters<typeof actual.TaskCard>[0]) => {
      mockDrawn.push(props.task.id);
      return actual.TaskCard(props);
    },
  };
});

import Tasks from '../../app/(tabs)/(tasks)/tasks';

const ZONE = 'Asia/Kolkata';
const NOW = Date.parse('2026-09-16T03:30:00.000Z');
const MANY: NexdoTask[] = Array.from({ length: 300 }, (_, index) => ({
  id: `t${index}`,
  title: `Task ${index}`,
  status: 'PLANNED',
  priority: 'MEDIUM',
  durationMin: 30,
  startAt: new Date(NOW + index * 60_000).toISOString(),
}));

async function renderTasks() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await render(
    <QueryClientProvider client={queryClient}>
      <Tasks />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(mockTasks).toHaveBeenCalled());
  return queryClient;
}
const mounted = () => screen.getAllByTestId(/^task-open-/).map((node) => node.props.testID.replace('task-open-', '') as string);
const layout = (node: Parameters<typeof fireEvent>[0], y: number, height = 66) => fireEvent(node, 'layout', { nativeEvent: { layout: { x: 0, y, width: 320, height } } });

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
  resetRevisions();
  mockDrawn = [];
  useTaskQuery.setState({ query: DEFAULT_TASK_QUERY });
  useSession.setState({ status: 'signedIn', profile: { id: 'u1', name: 'Ada', email: 'a@b.com', timeZone: ZONE } });
  momentsStore.setState({ snapshot: null, route: null, routedPlanID: null });
  mockTasks.mockResolvedValue({ tasks: MANY, timeZone: ZONE });
});
afterEach(() => jest.useRealTimers());

it('mounts the first cards of a long list, not all of them, and still counts all of them', async () => {
  await renderTasks();
  await waitFor(() => expect(mounted().length).toBeGreaterThan(0));
  if (process.env.NEXDO_MEASURE) console.info(`mounted ${mounted().length} of ${MANY.length}; card renders to first list ${mockDrawn.length}`);
  expect(mounted().length).toBeLessThanOrEqual(20);
  expect(screen.getByText('300 items')).toBeTruthy();
});

it('draws only the changed card again, and none while a search field opens', async () => {
  const queryClient = await renderTasks();
  await waitFor(() => expect(mounted().length).toBeGreaterThan(0));

  mockDrawn = [];
  await act(async () => replaceTask(queryClient, { ...MANY[1], title: 'Renamed' }));
  await waitFor(() => expect(screen.getByText('Renamed')).toBeTruthy());
  const changed = mockDrawn;

  mockDrawn = [];
  await act(async () => useTaskQuery.setState({ query: { ...DEFAULT_TASK_QUERY, earliestFirst: DEFAULT_TASK_QUERY.earliestFirst } }));
  const unchanged = mockDrawn;
  if (process.env.NEXDO_MEASURE) console.info(`card renders: one task changed ${changed.length}; screen redrawn with nothing changed ${unchanged.length}`);
  expect([...new Set(changed)]).toEqual(['t1']);
  expect(unchanged).toEqual([]);
});

it('drops a card by where its cell is in the list, and holds the list still meanwhile', async () => {
  await renderTasks();
  await waitFor(() => expect(mounted().slice(0, 3)).toEqual(['t0', 't1', 't2']));
  const card = (id: string) => screen.getByTestId(`reorder-item-${id}`);
  // Each card sits 8 down its own cell; the cells are 74 apart.
  for (const [index, id] of ['t0', 't1', 't2'].entries()) {
    await layout(card(id).parent!, 400 + index * 74, 74);
    await layout(card(id), 8);
  }
  const drag = (events: { state: (typeof State)[keyof typeof State]; translationY: number }[]) => act(async () => fireGestureHandler(getByGestureTestId('reorder-t0'), events));

  await drag([
    { state: State.BEGAN, translationY: 0 },
    { state: State.ACTIVE, translationY: 148 },
    { state: State.END, translationY: 148 },
  ]);
  await waitFor(() => expect(mounted().slice(0, 3)).toEqual(['t1', 't2', 't0']));
  expect(screen.getByTestId('tasks-list').props.scrollEnabled).toBe(true);
  expect(StyleSheet.flatten(card('t0').props.style).opacity).toBeUndefined();
  expect(JSON.parse((await AsyncStorage.getItem('nexdo.taskDisplayOrders')) ?? '{}').u1.slice(0, 3)).toEqual(['t1', 't2', 't0']);
});

describe('while the history is loading', () => {
  const history = { total: 1, latest: '2026-09-15T00:00:00.000Z', labels: 'L' };
  const finished: NexdoTask = { ...MANY[0], id: 'done', title: 'Paid the rent', status: 'COMPLETED', updatedAt: history.latest };
  let answer: (value: unknown) => void;
  beforeEach(() => {
    mockTasks.mockResolvedValue({ tasks: MANY.slice(0, 2), timeZone: ZONE, history });
    mockHistory.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  });

  it('lists the open tasks, but says nothing of finished ones until they are here', async () => {
    const queryClient = await renderTasks();
    await waitFor(() => expect(screen.getByText('Task 0')).toBeTruthy());
    expect(screen.getByLabelText('Today, 2 items')).toBeTruthy();

    await act(async () => useTaskQuery.setState({ query: { ...DEFAULT_TASK_QUERY, status: 'Completed' } }));
    expect(screen.getByText('Loading tasks…')).toBeTruthy();
    expect(screen.getByLabelText('Today')).toBeTruthy();
    expect(screen.queryByLabelText(/^Today, \d/)).toBeNull();

    await act(async () => {
      jest.advanceTimersByTime(10);
      answer({ tasks: [finished], nextCursor: null, history });
    });
    await waitFor(() => expect(screen.getByText('Paid the rent')).toBeTruthy());
    expect(screen.getByLabelText('Today, 1 items')).toBeTruthy();
    expect(queryClient.getQueryData<TasksResponse>(queryKeys.tasks.all())?.historyPending).toBeUndefined();
  });

  it('offers Retry for the finished tasks when they cannot be read, and keeps the open ones', async () => {
    mockHistory.mockReset().mockRejectedValue(Object.assign(new Error('down')));
    await renderTasks();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10_000);
    });
    expect(screen.getByText('Task 0')).toBeTruthy();
    await act(async () => useTaskQuery.setState({ query: { ...DEFAULT_TASK_QUERY, status: 'Completed' } }));
    expect(screen.getByText('Couldn’t load your tasks.')).toBeTruthy();
    expect(screen.getByLabelText('Retry')).toBeTruthy();
  });
});
