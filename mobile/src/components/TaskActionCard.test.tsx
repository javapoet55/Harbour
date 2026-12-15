import { fireEvent, render, screen } from '@testing-library/react-native';

import type { NexdoTask } from '../api/types';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ router: { push: (...args: unknown[]) => mockPush(...args) } }));

import { TaskActionCard } from './TaskActionCard';
import { useCoordinator } from '../actions/coordinator';

/** `TaskActionCard`'s completed branch (ios/App/TaskActionView.swift:37-41, 6f079c0). Capture: `task-details-followup-history-button`. */

function task(overrides: Partial<NexdoTask>): NexdoTask {
  return { id: 't1', title: 'Follow up with Acme Insurance', status: 'COMPLETED', priority: 'NORMAL', durationMin: 15, timeZone: 'America/Los_Angeles', ...overrides } as NexdoTask;
}

beforeEach(() => mockPush.mockClear());

it('offers the follow-up history on a completed task that is still a detected action', async () => {
  await render(<TaskActionCard onOpen={jest.fn()} task={task({})} />);
  expect(screen.getByTestId('task-follow-up-history')).toHaveTextContent('Follow-up preparation and outcome history');
  await fireEvent.press(screen.getByTestId('task-follow-up-history'));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/action/preparation', params: { taskId: 't1' } });
});

it('shows nothing for a completed task that is not an action, or an open one without an action', async () => {
  await render(<TaskActionCard onOpen={jest.fn()} task={task({ title: 'Read a book' })} />);
  expect(screen.queryByTestId('task-follow-up-history')).toBeNull();
  await render(<TaskActionCard onOpen={jest.fn()} task={task({ status: 'PLANNED' })} />);
  expect(screen.queryByTestId('task-follow-up-history')).toBeNull();
  expect(screen.queryByTestId('task-action-card')).toBeNull();
});

it('opens the approval flow for an actionable call rather than calling immediately', async () => {
  const previous = useCoordinator.getState().actions;
  useCoordinator.setState({ actions: [{
    id: 'a1', taskId: 't1', sourceTitle: 'Call hospital 9255550100', type: 'call',
    contactName: 'hospital', preferredAction: 'call', scheduledAt: null,
    snoozedUntil: null, status: 'pending',
  }] });
  try {
    await render(<TaskActionCard onOpen={jest.fn()} task={task({ title: 'Call hospital 9255550100', status: 'PLANNED' })} />);
    expect(screen.getByText('Do it for me')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('task-action-card'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/action/[id]', params: { id: 'a1', preferred: 'call', start: '1' } });
    expect(useCoordinator.getState().actions[0]?.status).toBe('pending');
  } finally {
    useCoordinator.setState({ actions: previous });
  }
});
