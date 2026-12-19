import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Alert, Linking } from 'react-native';

import type { DoNowRecommendation, NexdoTask, ProtectedTimeProposal } from '../api';
import { queryKeys } from '../query/keys';
import { useAppearance } from '../store/appearance';
import { useConsent } from '../store/consent';
import { useCalendarNotice } from '../store/calendarNotice';
import { useSession } from '../store/session';

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockParams = jest.fn(() => ({}) as Record<string, string>);
jest.mock('expo-router', () => ({
  useIsFocused: () => true,
  router: { push: (...args: unknown[]) => mockPush(...args), replace: jest.fn(), back: (...args: unknown[]) => mockBack(...args) },
  useLocalSearchParams: () => mockParams(),
  Stack: { Screen: () => null },
}));

const mockTasks = jest.fn();
const mockAgenda = jest.fn();
const mockIntelligence = jest.fn();
const mockNextAction = jest.fn();
const mockProtectedTime = jest.fn();
const mockRespond = jest.fn();
const mockDismissNext = jest.fn();
jest.mock('../api/shopping', () => ({ ...jest.requireActual('../api/shopping'), shoppingApi: { lists: async () => ({ lists: [] }) } }));
jest.mock('../api', () => ({
  ...jest.requireActual('../api'),
  endpoints: {
    tasks: (...args: unknown[]) => mockTasks(...args),
    agenda: (...args: unknown[]) => mockAgenda(...args),
    scheduleIntelligence: (...args: unknown[]) => mockIntelligence(...args),
    nextAction: (...args: unknown[]) => mockNextAction(...args),
    protectedTime: (...args: unknown[]) => mockProtectedTime(...args),
    respondToProtectedTime: (...args: unknown[]) => mockRespond(...args),
    dismissNextAction: (...args: unknown[]) => mockDismissNext(...args),
  },
}));

// The session itself is covered by `src/voice/conversation.test.ts`; the screen only needs a shape.
const mockUseVoiceSession = jest.fn();
jest.mock('../voice/useVoiceSession', () => ({
  useVoiceSession: (...args: unknown[]) => mockUseVoiceSession(...args),
  START_FAILED: 'Couldn’t start voice. Close this screen and try again.',
}));

import Today from '../../app/(tabs)/(today)/today/index';
import VoiceCapture from '../../app/task/voice-capture';
import { AddTaskByVoiceView } from '../components/AddTaskByVoiceView';

const ZONE = 'America/Los_Angeles';
const PROFILE = { id: 'u1', name: 'Ada Lovelace', email: 'a@b.c', timeZone: ZONE };

function voiceSession(overrides: Record<string, unknown> = {}) {
  return {
    state: { phase: 'listening', muted: false, transcript: '', reply: '', error: null, sessionCreatedTasks: [] },
    starting: false,
    startupError: null,
    microphoneDenied: false,
    start: jest.fn(),
    toggleMute: jest.fn(),
    finish: jest.fn(),
    close: jest.fn(),
    ...overrides,
  };
}

function show(node: React.ReactElement, tasks: NexdoTask[] = []) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false, gcTime: 0 } },
  });
  queryClient.setQueryData(queryKeys.tasks.all(), { tasks, timeZone: ZONE });
  queryClient.setQueryData(queryKeys.me(), PROFILE);
  return render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockTasks.mockResolvedValue({ tasks: [], timeZone: ZONE });
  mockAgenda.mockResolvedValue({ timeZone: ZONE, range: { days: [] }, tasks: [], events: [], overdue: [] });
  mockIntelligence.mockRejectedValue(new Error('not in this test'));
  mockNextAction.mockResolvedValue({ enabled: false, recommendation: null, contextActionId: null });
  mockProtectedTime.mockResolvedValue({ proposal: null });
  mockUseVoiceSession.mockReturnValue(voiceSession());
  useSession.setState({ status: 'signedIn', profile: PROFILE });
  useCalendarNotice.setState({ notice: null });
  useConsent.setState({ ai: true, voice: true });
  useAppearance.setState({ appearance: 'system', voiceVolume: 1 });
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined).mockClear();
});

/** `AddTaskByVoiceView` body (ios/App/AddTaskByVoiceView.swift:27-124). */
describe('the voice screen', () => {
  it('renders the task-mode copy, the orb, the status and the two controls', async () => {
    await show(<AddTaskByVoiceView />);

    expect(screen.getByText('Add by Voice')).toBeTruthy();
    expect(screen.getByText('Speak your task')).toBeTruthy();
    expect(screen.getByText('Tell me what you want to do. Keep talking to add more or make changes.')).toBeTruthy();
    // The orb is `accessibilityHidden` in Swift (AddTaskByVoiceView.swift:159), so it is excluded
    // from the accessibility tree here too.
    expect(screen.getByTestId('voice-orb', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByTestId('voice-status')).toHaveTextContent('Listening…');
    expect(screen.getByTestId('voice-mute')).toBeTruthy();
    expect(screen.getByTestId('voice-done')).toBeTruthy();
    expect(screen.getByText('“Call Damien tomorrow at 11 AM”')).toBeTruthy();
  });

  it('shows where a voice-created event went', async () => {
    useCalendarNotice.getState().show(
      { message: 'Saved in Nexdo and added it to your connected calendar. No invitations were sent.', calendarName: 'a@b.c', warnings: [], tone: 'info' },
      PROFILE.id,
    );
    await show(<AddTaskByVoiceView calendarOnly />);

    expect(screen.getByTestId('calendar-push-message')).toHaveTextContent('Saved in Nexdo and added it to your connected calendar. No invitations were sent.');
    expect(screen.getByTestId('calendar-push-calendar')).toHaveTextContent('a@b.c');
  });

  it('renders the ask-mode copy', async () => {
    await show(<AddTaskByVoiceView askMode />);

    expect(screen.getByText('Ask by Voice')).toBeTruthy();
    expect(screen.getByText('Ask Nexdo anything')).toBeTruthy();
    // 8c5f969: the prompt and the first two examples name moments and shopping lists.
    expect(screen.getByText('Ask about tasks, calendar, important moments, or shopping lists. Keep talking to plan or make changes.')).toBeTruthy();
    expect(screen.getByText('“What birthdays are coming up?”')).toBeTruthy();
    expect(screen.getByText('“Add two gallons of milk to my shopping list”')).toBeTruthy();
    expect(screen.getByText('“Remind me to call Damien at 11 AM”')).toBeTruthy();
    expect(screen.queryByText('“What should I focus on today?”')).toBeNull();
    expect(screen.queryByText('“Find time for a walk tomorrow”')).toBeNull();
  });

  it('renders the calendar-mode copy and asks for the calendar scope', async () => {
    await show(<AddTaskByVoiceView calendarOnly />);

    expect(screen.getByText('Speak your appointment')).toBeTruthy();
    expect(screen.getByText('Tell me the event, date, and time. I’ll add it to your calendar.')).toBeTruthy();
    expect(screen.getByText('“Dentist appointment tomorrow at 11 AM for 30 minutes”')).toBeTruthy();
    expect(mockUseVoiceSession).toHaveBeenCalledWith(expect.objectContaining({ scope: 'calendar' }));
  });

  /** `AddTaskByVoiceView(askMode: true, foodContext:)` (AddTaskByVoiceView.swift:64-68), from Item Alternatives. */
  it('renders the food-mode copy, asks for the food scope with the two products, and closes through its caller', async () => {
    const onClose = jest.fn();
    const food = { original: { name: '2% milk' }, alternative: { name: 'Lactose-free milk', brand: 'Stater Bros' } };
    mockUseVoiceSession.mockReturnValue(voiceSession({ state: { phase: 'toolExecution', muted: false, transcript: '', reply: '', error: null, sessionCreatedTasks: [] } }));
    await show(<AddTaskByVoiceView askMode foodContext={food} onClose={onClose} />);

    expect(screen.getByText('Ask AI about this item')).toBeTruthy();
    expect(screen.getByText('Ask about your food')).toBeTruthy();
    expect(screen.getByText('Compare 2% milk and Lactose-free milk. Ask about nutrition, ingredients, or allergies.')).toBeTruthy();
    expect(screen.getByText('“Which item has more protein?”')).toBeTruthy();
    expect(screen.getByTestId('voice-status')).toHaveTextContent('Looking up food information…');
    expect(mockUseVoiceSession).toHaveBeenCalledWith(expect.objectContaining({ scope: 'food', foodContext: food }));
    await fireEvent.press(screen.getByTestId('voice-close'));
    expect(onClose).toHaveBeenCalled();
  });

  it('asks for food consent with Swift’s copy', async () => {
    useConsent.setState({ ai: false, voice: false });
    await show(<AddTaskByVoiceView askMode foodContext={{ original: { name: 'A' }, alternative: { name: 'B' } }} onClose={jest.fn()} />);
    expect(await screen.findByText('Ask about food by voice?')).toBeTruthy();
    expect(
      screen.getByText('Your voice and these two product names are shared with OpenAI. Food lookups use USDA and Open Food Facts. This conversation does not change your shopping list.'),
    ).toBeTruthy();
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  /**
   * A guard against the Phase 3 stub's invented flow: Swift has no transcript review and no
   * "Add this task" confirmation — the model saves through tool calls.
   */
  it('has no review-and-confirm step', async () => {
    await show(<AddTaskByVoiceView />);

    expect(screen.queryByText('Add this task')).toBeNull();
    expect(screen.queryByText('Ready to add')).toBeNull();
    expect(screen.queryByText('Tap to start')).toBeNull();
    expect(screen.queryByText('Start speaking')).toBeNull();
  });

  it('shows the transcript, the reply and what the session created', async () => {
    mockUseVoiceSession.mockReturnValue(
      voiceSession({
        state: {
          phase: 'assistantSpeaking',
          muted: false,
          transcript: 'Call Damien tomorrow',
          reply: 'Added it for 11 AM.',
          error: null,
          sessionCreatedTasks: [{ id: 't1', title: 'Call Damien', status: 'PLANNED', priority: 'NORMAL', durationMin: 30 }],
        },
      }),
    );

    await show(<AddTaskByVoiceView />);

    expect(screen.getByTestId('voice-transcript')).toHaveTextContent('Call Damien tomorrow');
    expect(screen.getByTestId('voice-reply')).toHaveTextContent('Added it for 11 AM.');
    expect(screen.getByText('Added this session')).toBeTruthy();
    expect(screen.getByText('Call Damien')).toBeTruthy();
    // The examples give way to the list.
    expect(screen.queryByText('Try saying something like:')).toBeNull();
  });

  it('reports Connecting… while starting, and a startup failure', async () => {
    mockUseVoiceSession.mockReturnValue(voiceSession({ starting: true, startupError: 'Couldn’t start voice. Close this screen and try again.' }));

    await show(<AddTaskByVoiceView />);

    expect(screen.getByTestId('voice-status')).toHaveTextContent('Connecting…');
    expect(screen.getByTestId('voice-error')).toHaveTextContent(/Couldn’t start voice/);
  });

  /** b61801c (AddTaskByVoiceView.swift:97-104): a refused microphone offers Settings. */
  it('offers Open Settings when the microphone was refused, and only then', async () => {
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    mockUseVoiceSession.mockReturnValue(
      voiceSession({ microphoneDenied: true, startupError: 'Microphone access is off. Enable it in Settings to use voice, or close this screen to type.' }),
    );
    await show(<AddTaskByVoiceView />);
    expect(screen.getByTestId('voice-error')).toHaveTextContent('Microphone access is off. Enable it in Settings to use voice, or close this screen to type.');
    await fireEvent.press(screen.getByTestId('voice-open-settings'));
    expect(openSettings).toHaveBeenCalled();
    openSettings.mockRestore();

    mockUseVoiceSession.mockReturnValue(voiceSession({ startupError: 'Couldn’t start voice. Close this screen and try again.' }));
    await show(<AddTaskByVoiceView />);
    expect(screen.queryByTestId('voice-open-settings')).toBeNull();
  });

  it('shows Unmute and disables the control outside a live phase', async () => {
    mockUseVoiceSession.mockReturnValue(
      voiceSession({ state: { phase: 'connecting', muted: true, transcript: '', reply: '', error: null, sessionCreatedTasks: [] } }),
    );

    await show(<AddTaskByVoiceView />);

    expect(screen.getByText('Unmute')).toBeTruthy();
    expect(screen.getByTestId('voice-mute').props.accessibilityState).toMatchObject({ disabled: true });
    // `status` puts Muted ahead of every phase but the three closed ones (VoiceConversationSession.swift:131).
    expect(screen.getByTestId('voice-status')).toHaveTextContent('Muted');
  });

  it('Done finishes the session rather than closing it', async () => {
    const session = voiceSession();
    mockUseVoiceSession.mockReturnValue(session);
    await show(<AddTaskByVoiceView />);

    fireEvent.press(screen.getByTestId('voice-done'));

    expect(session.finish).toHaveBeenCalled();
    expect(session.close).not.toHaveBeenCalled();
  });

  it('Close ends the session and dismisses', async () => {
    const session = voiceSession();
    mockUseVoiceSession.mockReturnValue(session);
    await show(<AddTaskByVoiceView />);

    fireEvent.press(screen.getByTestId('voice-close'));

    expect(session.close).toHaveBeenCalled();
    expect(mockBack).toHaveBeenCalled();
  });

  /**
   * 4fa8e21 `voice.onClose = nil` (AddTaskByVoiceView.swift:263-271): the session reports its close a tick after
   * Close or Done already dismissed. SwiftUI's `dismiss()` is idempotent; `router.back()` is not, so the second
   * call would pop the screen underneath (Create New Task, Today).
   */
  it('dismisses once when the session reports its close after Close', async () => {
    await show(<AddTaskByVoiceView />);
    const { onClose } = mockUseVoiceSession.mock.lastCall?.[0] as { onClose: () => void };

    fireEvent.press(screen.getByTestId('voice-close'));
    onClose();

    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('dismisses once when Done on an idle screen also closes the session', async () => {
    const session = voiceSession({ state: { phase: 'idle', muted: false, transcript: '', reply: '', error: null, sessionCreatedTasks: [] } });
    mockUseVoiceSession.mockReturnValue(session);
    await show(<AddTaskByVoiceView />);
    const { onClose } = mockUseVoiceSession.mock.lastCall?.[0] as { onClose: () => void };
    session.finish.mockImplementation(() => onClose());

    fireEvent.press(screen.getByTestId('voice-done'));

    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  /** 4fa8e21: the consent alert became an inline card (AddTaskByVoiceView.swift:143-149, :304-324). */
  it('asks for consent on the screen, with Swift’s copy, and does not start until it is given', async () => {
    useConsent.setState({ ai: false, voice: false });
    mockUseVoiceSession.mockReturnValue(voiceSession({ state: { phase: 'idle', muted: false, transcript: '', reply: '', error: null, sessionCreatedTasks: [] } }));

    await show(<AddTaskByVoiceView />);

    expect(screen.getByTestId('voice-consent')).toBeTruthy();
    expect(screen.getByText('Use voice to manage tasks?')).toBeTruthy();
    expect(screen.getByText(/Your voice and relevant task, calendar, and recommendation details are shared with OpenAI/)).toBeTruthy();
    expect(screen.getByTestId('voice-consent-allow')).toHaveTextContent('Allow and start');
    expect(screen.getByTestId('voice-consent-not-now')).toHaveTextContent('Not now');
    // The card replaces Start listening (`if needsConsent && isVisible { consentCard } else if …`).
    expect(screen.queryByTestId('voice-start-listening')).toBeNull();
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(mockUseVoiceSession).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));

    await fireEvent.press(screen.getByTestId('voice-consent-allow'));
    expect(useConsent.getState()).toMatchObject({ ai: true, voice: true });
    expect(mockUseVoiceSession).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true }));
    expect(screen.queryByTestId('voice-consent')).toBeNull();
  });

  it('uses the calendar title for the consent card in calendar mode', async () => {
    useConsent.setState({ ai: false, voice: false });

    await show(<AddTaskByVoiceView calendarOnly />);

    expect(screen.getByText('Use voice to add calendar events?')).toBeTruthy();
  });

  it('"Not now" dismisses without starting', async () => {
    useConsent.setState({ ai: false, voice: false });
    await show(<AddTaskByVoiceView />);

    await fireEvent.press(screen.getByTestId('voice-consent-not-now'));

    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(useConsent.getState().ai).toBe(false);
    expect(mockUseVoiceSession).not.toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));
  });

  it('shows the card again if consent is withdrawn while the screen is open', async () => {
    await show(<AddTaskByVoiceView />);
    expect(screen.queryByTestId('voice-consent')).toBeNull();

    await act(async () => useConsent.setState({ ai: false }));

    expect(screen.getByTestId('voice-consent')).toBeTruthy();
    expect(mockUseVoiceSession).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
  });

  it('does not ask again when consent is already held', async () => {
    await show(<AddTaskByVoiceView />);
    await waitFor(() => expect(mockUseVoiceSession).toHaveBeenCalledWith(expect.objectContaining({ enabled: true })));
    expect(screen.queryByTestId('voice-consent')).toBeNull();
    expect(Alert.alert).not.toHaveBeenCalled();
  });
});

/** Sections 7 and 8 of `TodayView.body` (ios/App/RootView.swift:1095-1126). */
/** 08a64da: Create New Task's microphone opens voice in the folder chosen in the form (RootView.swift:2333). */
describe('voice in a folder (Phase 15)', () => {
  beforeEach(() => {
    mockUseVoiceSession.mockReturnValue(voiceSession());
    useConsent.getState().setConsent({ ai: true, voice: true });
    useSession.setState({ status: 'signedIn', profile: PROFILE });
  });

  it('hands the folder from the route to the session', async () => {
    mockParams.mockReturnValue({ projectId: 'folder-1' });
    await show(<VoiceCapture />);
    expect(mockUseVoiceSession).toHaveBeenLastCalledWith(expect.objectContaining({ scope: 'general', projectId: 'folder-1' }));
  });

  it('opens without a folder from everywhere else', async () => {
    mockParams.mockReturnValue({});
    await show(<VoiceCapture />);
    expect(mockUseVoiceSession.mock.lastCall?.[0].projectId).toBeUndefined();

    await show(<AddTaskByVoiceView askMode />);
    expect(mockUseVoiceSession.mock.lastCall?.[0].projectId).toBeUndefined();
  });
});

describe('the last two Today sections', () => {
  const PROPOSAL: ProtectedTimeProposal = {
    taskId: 't1',
    title: 'Write the report',
    startAt: '2026-09-17T18:00:00.000Z',
    endAt: '2026-09-17T18:45:00.000Z',
    durationMin: 45,
    postponeCount: 3,
    expectedUpdatedAt: '2026-09-16T10:00:00.000Z',
  };

  const RECOMMENDATION: DoNowRecommendation = {
    generatedAt: '2026-09-17T17:00:00.000Z',
    timeZone: ZONE,
    summary: 'Start the report.',
    nextAction: {
      bestAction: { taskId: 't1', title: 'Write the report', focusMinutes: 45, durationMin: 45, partial: false, reasons: ['Due soon'] },
      alternatives: [],
      continuingFocus: false,
      availableWindowMinutes: 90,
    },
    recommendedActions: [{ type: 'START_FOCUS' }],
  };

  it('shows no proposal, and Focus next in its empty state, when the server offers nothing', async () => {
    await show(<Today />);

    await waitFor(() => expect(mockNextAction).toHaveBeenCalled());
    expect(screen.queryByTestId('today-protected-time')).toBeNull();
    // Since 63d9542 the card stays, offering "Find my next task" (RootView.swift:1127-1130).
    expect(screen.getByTestId('today-focus-next')).toBeTruthy();
    expect(screen.getByText('Find a task for the time you have.')).toBeTruthy();
    expect(screen.queryByTestId('today-focus-start')).toBeNull();
  });

  it('renders the protected-time proposal with Swift’s copy', async () => {
    mockProtectedTime.mockResolvedValue({ proposal: PROPOSAL });

    await show(<Today />);

    await waitFor(() => expect(screen.getByTestId('today-protected-time')).toBeTruthy());
    expect(screen.getByText('Make room for important work')).toBeTruthy();
    expect(screen.getByText('You’ve postponed Write the report 3 times.')).toBeTruthy();
    expect(screen.getByText(/^Reserve 45 minutes at .+\?$/)).toBeTruthy();
    expect(screen.getByText('Nexdo will keep this block in place during replanning. You can still move it yourself.')).toBeTruthy();
  });

  it('Reserve time accepts, with the proposal’s own identifiers', async () => {
    mockProtectedTime.mockResolvedValue({ proposal: PROPOSAL });
    mockRespond.mockResolvedValue({ warnings: [] });
    await show(<Today />);
    await waitFor(() => expect(screen.getByTestId('today-protected-accept')).toBeTruthy());

    fireEvent.press(screen.getByTestId('today-protected-accept'));

    await waitFor(() => expect(mockRespond).toHaveBeenCalled());
    expect(mockRespond).toHaveBeenCalledWith({
      accept: true,
      taskId: 't1',
      startAt: PROPOSAL.startAt,
      expectedUpdatedAt: PROPOSAL.expectedUpdatedAt,
    });
  });

  it('Not now declines', async () => {
    mockProtectedTime.mockResolvedValue({ proposal: PROPOSAL });
    mockRespond.mockResolvedValue({ warnings: [] });
    await show(<Today />);
    await waitFor(() => expect(screen.getByTestId('today-protected-decline')).toBeTruthy());

    fireEvent.press(screen.getByTestId('today-protected-decline'));

    await waitFor(() => expect(mockRespond).toHaveBeenCalledWith(expect.objectContaining({ accept: false })));
  });

  it('surfaces the receipt’s warnings', async () => {
    mockProtectedTime.mockResolvedValue({ proposal: PROPOSAL });
    mockRespond.mockResolvedValue({ warnings: ['That block overlaps a meeting.'] });
    await show(<Today />);
    await waitFor(() => expect(screen.getByTestId('today-protected-accept')).toBeTruthy());

    fireEvent.press(screen.getByTestId('today-protected-accept'));

    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Unable to complete request', 'That block overlaps a meeting.'));
  });

  it('renders Focus next with the title and "N min · Fits your free time"', async () => {
    mockNextAction.mockResolvedValue({ enabled: true, recommendation: RECOMMENDATION, contextActionId: 'ctx-1' });

    await show(<Today />);

    await waitFor(() => expect(screen.getByTestId('today-focus-title').props.children).toBe('Write the report'));
    expect(screen.getByText('Focus next')).toBeTruthy();
    expect(screen.getByTestId('today-focus-detail').props.children).toBe('45 min · Fits your free time');
    expect(screen.getByText('Start focus')).toBeTruthy();
    expect(screen.getByTestId('today-focus-other')).toBeTruthy();
    // The old card's copy is gone.
    expect(screen.queryByText('What should I do now?')).toBeNull();
    expect(screen.queryByText('Start Focus Session')).toBeNull();
    expect(screen.queryByText(/available$/)).toBeNull();
  });

  it('falls back to the empty state when the recommendation has no best action', async () => {
    mockNextAction.mockResolvedValue({
      enabled: true,
      recommendation: { ...RECOMMENDATION, nextAction: { bestAction: null, availableWindowMinutes: 0 } },
      contextActionId: 'ctx-1',
    });

    await show(<Today />);

    await waitFor(() => expect(mockNextAction).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('today-focus-find')).toBeTruthy());
    expect(screen.queryByTestId('today-focus-title')).toBeNull();
  });

  it('drops "Fits your free time" and disables Start focus when the recommendation cannot start', async () => {
    mockNextAction.mockResolvedValue({
      enabled: true,
      recommendation: { ...RECOMMENDATION, recommendedActions: [{ type: 'REVIEW' }] },
      contextActionId: 'ctx-1',
    });

    await show(<Today />);

    await waitFor(() => expect(screen.getByTestId('today-focus-start')).toBeTruthy());
    expect(screen.getByTestId('today-focus-detail').props.children).toBe('45 min');
    expect(screen.getByTestId('today-focus-start').props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('Other options, beside Start focus and in the "…" menu, opens Do Now', async () => {
    mockNextAction.mockResolvedValue({ enabled: true, recommendation: RECOMMENDATION, contextActionId: 'ctx-1' });
    await show(<Today />);
    await waitFor(() => expect(screen.getByTestId('today-focus-other')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('today-focus-other'));
    expect(mockPush).toHaveBeenCalledWith('/today/do-now');

    mockPush.mockClear();
    await fireEvent.press(screen.getByLabelText('Focus options'));
    await fireEvent.press(screen.getByTestId('today-focus-menu-other'));
    expect(mockPush).toHaveBeenCalledWith('/today/do-now');
    // Choosing closes the menu.
    expect(screen.queryByTestId('today-focus-menu-other')).toBeNull();
  });

  it('Dismiss suggestion in the "…" menu tells the server which suggestion was dismissed', async () => {
    mockNextAction.mockResolvedValue({ enabled: true, recommendation: RECOMMENDATION, contextActionId: 'ctx-1' });
    mockDismissNext.mockResolvedValue({ ok: true });
    await show(<Today />);
    await waitFor(() => expect(screen.getByTestId('today-focus-title')).toBeTruthy());

    await fireEvent.press(screen.getByLabelText('Focus options'));
    await fireEvent.press(screen.getByTestId('today-focus-menu-dismiss'));

    await waitFor(() => expect(mockDismissNext).toHaveBeenCalledWith('ctx-1'));
  });

  it('Dismiss suggestion does nothing without a suggestion id, as Swift guards', async () => {
    await show(<Today />);
    await waitFor(() => expect(mockNextAction).toHaveBeenCalled());

    await fireEvent.press(screen.getByLabelText('Focus options'));
    await fireEvent.press(screen.getByTestId('today-focus-menu-dismiss'));

    expect(mockDismissNext).not.toHaveBeenCalled();
  });

  it('warns rather than starting focus on a task that is no longer in the list', async () => {
    mockNextAction.mockResolvedValue({ enabled: true, recommendation: RECOMMENDATION, contextActionId: 'ctx-1' });
    await show(<Today />);
    await waitFor(() => expect(screen.getByTestId('today-focus-start')).toBeTruthy());

    fireEvent.press(screen.getByTestId('today-focus-start'));

    await waitFor(() =>
      expect(Alert.alert).toHaveBeenCalledWith('Unable to complete request', 'Your tasks changed. Refresh Tasks and try again.'),
    );
  });
});

/**
 * dc6445c (AddTaskByVoiceView.swift:105-112): **Start listening** on an idle screen with nothing wrong — not while
 * starting, not after an error, not with the microphone refused, and never over a live session.
 */
describe('Start listening', () => {
  const idle = (overrides: Record<string, unknown> = {}) =>
    voiceSession({ state: { phase: 'idle', muted: false, transcript: '', reply: '', error: null, sessionCreatedTasks: [] }, ...overrides });

  it('starts the session again', async () => {
    const session = idle();
    mockUseVoiceSession.mockReturnValue(session);
    await show(<AddTaskByVoiceView />);
    await fireEvent.press(screen.getByTestId('voice-start-listening'));
    expect(session.start).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Start listening')).toBeTruthy();
  });

  it.each([
    ['while listening', voiceSession()],
    ['while starting', idle({ starting: true })],
    ['after a startup error', idle({ startupError: 'Voice setup was interrupted. Try again to start listening.' })],
    ['with the microphone refused', idle({ microphoneDenied: true, startupError: 'Microphone access is off.' })],
  ])('is not offered %s', async (_, session) => {
    mockUseVoiceSession.mockReturnValue(session);
    await show(<AddTaskByVoiceView />);
    expect(screen.queryByTestId('voice-start-listening')).toBeNull();
  });

  it('shows the interrupted setup in red', async () => {
    mockUseVoiceSession.mockReturnValue(idle({ startupError: 'Voice setup was interrupted. Try again to start listening.' }));
    await show(<AddTaskByVoiceView />);
    expect(screen.getByTestId('voice-error')).toHaveTextContent('Voice setup was interrupted. Try again to start listening.');
  });

  // 4fa8e21: without consent the card takes Start listening’s place, so there is nothing to start (`:143-149`).
  it('offers the consent card, not Start listening, when consent was never given', async () => {
    useConsent.setState({ ai: false, voice: false });
    const session = idle();
    mockUseVoiceSession.mockReturnValue(session);
    await show(<AddTaskByVoiceView />);
    expect(screen.getByTestId('voice-consent')).toBeTruthy();
    expect(screen.queryByTestId('voice-start-listening')).toBeNull();
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(session.start).not.toHaveBeenCalled();
  });
});
