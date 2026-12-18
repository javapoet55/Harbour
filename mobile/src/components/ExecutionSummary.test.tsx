import { fireEvent, render, screen } from '@testing-library/react-native';
import { ExecutionSummary } from './ExecutionSummary';
import ExecutionCenter from '../../app/execution-center';
import { Linking } from 'react-native';

const mockPush = jest.fn();
const mockQuery = jest.fn();
let mockFocused = true;
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockPush(...args) },
  useIsFocused: () => mockFocused,
}));
jest.mock('@tanstack/react-query', () => ({
  useQuery: (options: unknown) => mockQuery(options),
}));
jest.mock('../store/session', () => ({
  useSession: (selector: (s: unknown) => unknown) =>
    selector({ profile: { id: 'owner' } }),
}));
jest.mock('../api', () => ({ getApi: jest.fn() }));
jest.mock('../config', () => ({ getApiUrl: () => 'https://server.example' }));
const counts = {
  approval: 0,
  waiting: 1,
  completed: 0,
  attention: 1,
  cancelled: 0,
};
const item = {
  id: 'email:abc',
  taskId: 'task1',
  taskAvailable: true,
  agent: 'email',
  title: 'My task',
  detail: 'Submission outcome unknown',
  category: 'attention',
  createdAt: '2026-12-14T12:00:00Z',
  reviewUrl: null,
};
beforeEach(() => {
  jest.clearAllMocks();
  mockFocused = true;
  mockQuery.mockReturnValue({
    data: { counts, items: [item], nextCursor: 'next' },
  });
});
it('opens the center from the owner summary', async () => {
  await render(<ExecutionSummary />);
  await fireEvent.press(screen.getByRole('button'));
  expect(mockPush).toHaveBeenCalledWith('/execution-center');
  expect(mockQuery.mock.calls[0][0]).toMatchObject({refetchInterval:15000, refetchIntervalInBackground:false,retry:1});
  expect(mockQuery.mock.calls[0][0].queryKey).toEqual([
    'executions',
    'owner',
    '',
    '',
    1,
  ]);
});
it('stops polling when the screen is not focused', async () => {
  mockFocused = false;
  await render(<ExecutionSummary />);
  expect(mockQuery.mock.calls[0][0]).toMatchObject({enabled:false,refetchInterval:false});
});
it('routes to the task, filters, and pages without offering review for an ambiguous send', async () => {
  await render(<ExecutionCenter />);
  expect(screen.queryByText('Review email')).toBeNull();
  await fireEvent.press(screen.getByText('Open task'));
  expect(mockPush).toHaveBeenCalledWith({
    pathname: '/task/[id]',
    params: { id: 'task1' },
  });
  await fireEvent.press(screen.getByText('Older executions'));
  expect(mockQuery.mock.lastCall[0].queryKey).toEqual([
    'executions',
    'owner',
    '',
    'next',
    25,
    30,
  ]);
  await fireEvent.press(screen.getByText('Needs attention (1)'));
  expect(mockQuery.mock.lastCall[0].queryKey).toEqual([
    'executions',
    'owner',
    'attention',
    '',
    25,
    30,
  ]);
});
it('changes analytics period and keys the request separately from the history filter', async () => {
  await render(<ExecutionCenter />);
  await fireEvent.press(screen.getByText('7 days'));
  expect(mockQuery.mock.lastCall[0].queryKey).toEqual(['executions','owner','','',25,7]);
});
it('opens the occurrence-specific shopping review on the configured server', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  try {
    mockQuery.mockReturnValue({
      data: {
        counts,
        items: [
          { ...item, agent: 'shopping', reviewUrl: '/shopping/agent?list=abc' },
        ],
        nextCursor: null,
      },
    });
    await render(<ExecutionCenter />);
    await fireEvent.press(screen.getByText('Open trip review'));
    expect(open).toHaveBeenCalledWith(
      'https://server.example/shopping/agent?list=abc',
    );
  } finally {
    open.mockRestore();
  }
});
