import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { randomUUID } from 'expo-crypto';
import { AppState, Platform } from 'react-native';

import { AddTaskByVoiceView } from '../components/AddTaskByVoiceView';
import { useConsent } from '../store/consent';
import { useSession } from '../store/session';
import { calendarPlan } from './calendarPlan';

const mockListen = jest.fn();
const mockStop = jest.fn();
const mockUsage = jest.fn();
const mockPost = jest.fn();
const mockRequest = jest.fn();
const mockClose = jest.fn();
const mockPlay = jest.fn();
const mockStopAudio = jest.fn();
jest.mock('./speech', () => ({
  playSpeech: (chunks: string[], handlers: unknown) => {
    mockPlay(chunks, handlers);
    return { stop: mockStopAudio };
  },
}));
jest.mock('expo', () => ({
  ...jest.requireActual('expo'),
  requireOptionalNativeModule: (name: string) => name === 'NexdoVoice'
    ? { listen: () => mockListen(), stop: () => mockStop() } : null,
}));
jest.mock('expo-router', () => ({
  useFocusEffect: (focus: () => void) => require('react').useEffect(focus, [focus]),
  router: { back: jest.fn() },
}));
jest.mock('../query/useProfile', () => ({ synchronizeDeviceTimeZone: jest.fn(async () => {}) }));
jest.mock('./useVoiceSession', () => ({
  useVoiceSession: () => { throw Error('Android Calendar must not open a realtime session'); },
}));
jest.mock('../api', () => ({
  ...jest.requireActual('../api'),
  getApi: () => ({ post: mockPost, request: mockRequest }),
  endpoints: { voiceUsage: () => mockUsage(), recordVoiceUsage: jest.fn() },
}));

const event = {
  title: 'Dentist', location: 'Suite 4', notes: 'Bring card',
  startAt: '2099-01-12T10:00:00-08:00', endAt: '2099-01-12T10:30:00-08:00',
};
const review = { action: 'review', ...event, allowScheduleConflict: true, taskId: 'unsafe' };
function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={client}><AddTaskByVoiceView calendarOnly onClose={mockClose} /></QueryClientProvider>);
}
const originalState = AppState.currentState;
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(randomUUID).mockReturnValue('test-nonce');
  mockPlay.mockImplementation((_chunks, handlers) => handlers.onFinished());
  jest.replaceProperty(Platform, 'OS', 'android' as typeof Platform.OS);
  Object.assign(AppState, { currentState: 'active' });
  jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() });
  useSession.setState({ status: 'signedIn', profile: {
    id: 'u1', name: 'Test', email: 'test@example.test', timeZone: 'America/Los_Angeles',
  } });
  useConsent.setState({ ai: true, voice: true });
  mockUsage.mockResolvedValue({ remainingSeconds: 60 });
});
afterEach(() => { Object.assign(AppState, { currentState: originalState }); jest.restoreAllMocks(); });

it('requires consent, reviews before writing, and requires separate overlap approval with the same IDs', async () => {
  mockPlay.mockImplementationOnce(() => {}); // a tap can interrupt the prompt
  useConsent.setState({ voice: false });
  mockListen.mockResolvedValueOnce('Dentist tomorrow at ten AM for 30 minutes');
  mockPost.mockResolvedValueOnce(review);
  mockRequest.mockResolvedValueOnce({ success: false, requiresConfirmation: true, warnings: ['Busy'] })
    .mockResolvedValueOnce({ success: true, event: { ...event, id: 'event-1' } });
  await show();
  expect(mockListen).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Allow and start'));
  await screen.findByText('Create Event');
  expect(mockPost).toHaveBeenCalledWith('/api/voice/task-plan', {
    consent: true, scope: 'calendar', transcript: 'Dentist tomorrow at ten AM for 30 minutes',
  }, expect.anything());
  expect(screen.getByText('Suite 4')).toBeTruthy();
  expect(mockRequest).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Create Event'));
  await screen.findByText('Busy');
  await waitFor(() => expect(mockPlay).toHaveBeenCalledTimes(1));
  expect(mockRequest).toHaveBeenCalledTimes(1);
  const [path, request] = mockRequest.mock.calls[0];
  expect(path).toBe('/api/realtime/tool');
  expect(request.body).toMatchObject({ name: 'create_calendar_event', scope: 'calendar', consent: true });
  expect(request.body.arguments).toEqual(event);
  await fireEvent.press(screen.getByText('Save anyway'));
  await screen.findByText(/Event saved/);
  expect(mockStopAudio).toHaveBeenCalled();
  await act(async () => { mockPlay.mock.calls[0][1].onFinished(); });
  expect(mockListen).toHaveBeenCalledTimes(1);
  expect(mockRequest).toHaveBeenCalledTimes(2);
  expect(mockRequest.mock.calls[1][1].body).toEqual({
    ...request.body, arguments: { ...event, allowScheduleConflict: true },
  });
});

async function startConflict() {
  mockListen.mockResolvedValueOnce('Dentist tomorrow at ten AM for 30 minutes');
  mockPost.mockResolvedValueOnce(review);
  mockRequest.mockResolvedValueOnce({ success: false, requiresConfirmation: true, warnings: ['Busy'] });
  await show();
  await fireEvent.press(await screen.findByText('Create Event'));
  await screen.findByText('Busy');
  await waitFor(() => expect(mockPlay).toHaveBeenCalled());
}

it('waits for speech to finish and only overrides the same event on a local explicit reply', async () => {
  mockPlay.mockImplementationOnce(() => {});
  await startConflict();
  expect(mockPlay.mock.calls[0][0][0]).toMatch(/conflicts.*save anyway.*dictate again.*cancel/i);
  expect(mockListen).toHaveBeenCalledTimes(1);
  mockListen.mockResolvedValueOnce('Yes, save it anyway!');
  mockRequest.mockResolvedValueOnce({ success: true, event: { ...event, id: 'event-1' } });
  await act(async () => { mockPlay.mock.calls[0][1].onFinished(); });
  await screen.findByText(/Event saved/);
  expect(mockPost).toHaveBeenCalledTimes(1);
  expect(mockRequest).toHaveBeenCalledTimes(2);
  expect(mockRequest.mock.calls[1][1].body).toEqual({
    ...mockRequest.mock.calls[0][1].body, arguments: { ...event, allowScheduleConflict: true },
  });
});

it('rejects partial and negative phrases, then leaves the draft available for touch', async () => {
  mockPlay.mockImplementationOnce(() => {});
  await startConflict();
  mockListen.mockResolvedValueOnce('save').mockResolvedValueOnce('do not save anyway');
  await act(async () => { mockPlay.mock.calls[0][1].onFinished(); });
  await waitFor(() => expect(mockListen).toHaveBeenCalledTimes(3));
  expect(mockPlay).toHaveBeenCalledTimes(2);
  expect(mockRequest).toHaveBeenCalledTimes(1);
  expect(mockPost).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Save anyway')).toBeTruthy();
});

it('cancels by voice without sending another plan or write', async () => {
  mockPlay.mockImplementationOnce(() => {});
  await startConflict();
  mockListen.mockResolvedValueOnce('Cancel.');
  await act(async () => { mockPlay.mock.calls[0][1].onFinished(); });
  await waitFor(() => expect(mockClose).toHaveBeenCalledTimes(1));
  expect(mockPost).toHaveBeenCalledTimes(1);
  expect(mockRequest).toHaveBeenCalledTimes(1);
});

it('starts fresh dictation without carrying over the conflict override', async () => {
  mockPlay.mockImplementationOnce(() => {});
  await startConflict();
  mockListen.mockResolvedValueOnce('Dictate again').mockResolvedValueOnce('New event at noon tomorrow');
  mockPost.mockResolvedValueOnce({ ...review, title: 'New event' });
  await act(async () => { mockPlay.mock.calls[0][1].onFinished(); });
  await screen.findByText('New event');
  expect(screen.getByText('Create Event')).toBeTruthy();
  expect(mockRequest).toHaveBeenCalledTimes(1);
  expect(mockPost).toHaveBeenCalledTimes(2);
});

it('does not open the microphone after playback failure', async () => {
  mockPlay.mockImplementationOnce((_chunks, handlers) => handlers.onError('Unavailable'));
  await startConflict();
  expect(mockListen).toHaveBeenCalledTimes(1);
  expect(mockRequest).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Save anyway')).toBeTruthy();
});

it('keeps clarification text for keyboard fallback without starting another recording', async () => {
  mockListen.mockRejectedValueOnce(Error('Dictation unavailable'));
  mockPost.mockResolvedValueOnce({ action: 'clarify', question: 'How long?' }).mockResolvedValueOnce(review);
  await show();
  await screen.findByText('Dictation unavailable');
  for (const text of ['Dentist tomorrow at 10 AM', '30 minutes']) {
    await fireEvent.changeText(await screen.findByLabelText('Type event details'), text);
    await fireEvent.press(screen.getByText('Review event'));
  }
  await screen.findByText('Create Event');
  expect(mockPost.mock.calls[1][1]).toEqual({
    scope: 'calendar', consent: true, pending: 'Dentist tomorrow at 10 AM', transcript: '30 minutes',
  });
  expect(mockListen).toHaveBeenCalledTimes(1);
  expect(mockRequest).not.toHaveBeenCalled();
});

it('ignores recognition callbacks after close', async () => {
  let finish!: (words: string) => void;
  mockListen.mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
  await show();
  await waitFor(() => expect(mockListen).toHaveBeenCalledTimes(1));
  await fireEvent.press(screen.getByText('Close'));
  await act(async () => { finish('Dentist tomorrow'); });
  expect(mockStop).toHaveBeenCalled();
  expect(mockPost).not.toHaveBeenCalled();
  expect(mockClose).toHaveBeenCalledTimes(1);
});

it('honors exhausted voice minutes before starting capture', async () => {
  mockUsage.mockResolvedValueOnce({ remainingSeconds: 0 });
  await show();
  await screen.findByText(/monthly voice minutes/);
  expect(mockListen).not.toHaveBeenCalled();
  expect(mockPost).not.toHaveBeenCalled();
});

it('rejects task responses, missing dates, reversed ranges and past appointments', () => {
  expect(() => calendarPlan({ ...review, action: 'create' })).toThrow();
  expect(() => calendarPlan({ ...review, startAt: null })).toThrow();
  expect(() => calendarPlan({ ...review, startAt: event.endAt })).toThrow();
  expect(() => calendarPlan(review, Date.parse(event.startAt))).toThrow();
});

it.each(['5:30 PM', 'the first one'])('speaks a duplicate and reviews the revised time for %s', async answer => {
  let sequence = 0;
  jest.mocked(randomUUID).mockImplementation(() => `id-${++sequence}`);
  mockListen.mockResolvedValueOnce('Dentist at ten AM').mockResolvedValueOnce(answer);
  mockPost.mockResolvedValueOnce(review);
  const revised = { ...event, startAt: '2099-01-13T01:30:00.000Z', endAt: '2099-01-13T02:00:00.000Z' };
  mockRequest.mockResolvedValueOnce({ success: false, duplicate: true, alternatives: [revised.startAt] })
    .mockResolvedValueOnce({ success: true, event: { ...revised, id: 'new' } });
  await show();
  await fireEvent.press(await screen.findByText('Create Event'));
  await waitFor(() => expect(mockListen).toHaveBeenCalledTimes(2));
  expect(mockPlay.mock.calls[0][0][0]).toMatch(/already.*5:30.*other time/);
  expect(mockRequest).toHaveBeenCalledTimes(1);
  expect(mockPost).toHaveBeenCalledTimes(1);
  await fireEvent.press(await screen.findByText('Create Event'));
  await screen.findByText(/Event saved/);
  const [original, replacement] = mockRequest.mock.calls.map(call => call[1].body);
  expect(replacement.arguments).toEqual(revised);
  expect(replacement.callId).not.toBe(original.callId);
});

it('never overrides a duplicate even with no available suggestions', async () => {
  mockListen.mockResolvedValueOnce('Dentist at ten AM').mockResolvedValueOnce('Save anyway').mockResolvedValueOnce('10 AM');
  mockPost.mockResolvedValueOnce(review);
  mockRequest.mockResolvedValueOnce({ success: false, duplicate: true });
  await show();
  await fireEvent.press(await screen.findByText('Create Event'));
  await screen.findByText('Say another time');
  expect(mockPlay).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('Save anyway')).toBeNull();
  expect(mockRequest).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Suite 4')).toBeTruthy();
});
