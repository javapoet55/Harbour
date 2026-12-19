import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Platform, StyleSheet } from 'react-native';

import { ANDROID_DISABLED_GRADIENT_OPACITY } from '../components/GradientButton';
import { ApiError } from '../api/client';
import { palettes } from '../theme';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({ email: 'person@example.com' }),
}));

const mockRequest = jest.fn();
const mockConfirm = jest.fn();
jest.mock('../api', () => ({
  ...jest.requireActual('../api'),
  endpoints: {
    passwordResetRequest: (...args: unknown[]) => mockRequest(...args),
    passwordResetConfirm: (...args: unknown[]) => mockConfirm(...args),
  },
}));

import ResetPassword from '../../app/(auth)/reset-password';

/** docs/android-polish.md §12: Reset password on Android. Tests render in the light scheme. */
const light = palettes.light;
const flat = (testID: string) => StyleSheet.flatten(screen.getByTestId(testID, { includeHiddenElements: true }).props.style);

function wrap() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ResetPassword />
    </QueryClientProvider>,
  );
}

/** Request a code, so the Verification group and "Update Password" appear. */
async function sendCode() {
  await fireEvent.press(screen.getByTestId('reset-request'));
  await waitFor(() => expect(screen.getByTestId('reset-code')).toBeTruthy());
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRequest.mockResolvedValue({ message: 'Check your email.' });
  mockConfirm.mockResolvedValue({ ok: true });
});

afterEach(() => jest.restoreAllMocks());

describe('Reset password on Android', () => {
  beforeEach(() => jest.replaceProperty(Platform, 'OS', 'android'));

  it('draws the email as the auth field row, keeping its helper text', async () => {
    await wrap();
    expect(screen.getByTestId('field-icon-envelope', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByText('Enter your account’s email address. We’ll send a six-digit code that expires after 15 minutes.')).toBeTruthy();
    await fireEvent(screen.getByTestId('reset-email'), 'focus');
    expect(flat('field-icon-envelope')).toMatchObject({ borderColor: light.accent });
  });

  it('makes "Send Verification Code" the gradient button, full width, 24 under the group', async () => {
    await wrap();
    expect(flat('reset-request')).toMatchObject({ marginHorizontal: 16, marginTop: 24 });
    expect(flat('reset-request-gradient')).toMatchObject({ opacity: 1 });
  });

  it('makes "Update Password" the gradient button, faded until the code and password are valid', async () => {
    await wrap();
    await sendCode();

    expect(flat('reset-update')).toMatchObject({ marginHorizontal: 16, marginTop: 24 });
    expect(screen.getByTestId('reset-update').props.accessibilityState.disabled).toBe(true);
    expect(flat('reset-update-gradient')).toMatchObject({ opacity: ANDROID_DISABLED_GRADIENT_OPACITY });

    await fireEvent.changeText(screen.getByTestId('reset-code'), '123456');
    await fireEvent.changeText(screen.getByLabelText('New password'), ' abcde123! ');
    expect(screen.getByText(/Add 1 more letter\./)).toBeTruthy();
    expect(screen.getByTestId('reset-update').props.accessibilityState.disabled).toBe(true);
    await fireEvent.changeText(screen.getByLabelText('New password'), 'correct horse battery');
    expect(screen.getByTestId('reset-update').props.accessibilityState.disabled).toBe(false);
    expect(flat('reset-update-gradient')).toMatchObject({ opacity: 1 });
  });

  it('turns "Send a new code" into a centred link 16 under the button, and it still resends', async () => {
    await wrap();
    await sendCode();
    expect(flat('reset-resend')).toMatchObject({ alignSelf: 'center', marginTop: 16 });
    expect(StyleSheet.flatten(screen.getByText('Send a new code').props.style).color).toBe(light.link);

    await fireEvent.press(screen.getByTestId('reset-resend'));
    await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(2));
  });

  it('keeps the code numeric and at most six characters', async () => {
    await wrap();
    await sendCode();
    const code = screen.getByTestId('reset-code');
    expect(code.props.keyboardType).toBe('number-pad');
    expect(code.props.maxLength).toBe(6);
    await fireEvent.changeText(code, '12a34567');
    expect(screen.getByTestId('reset-code').props.value).toBe('123456');
  });

  it('still updates the password, checking the confirmation first', async () => {
    await wrap();
    await sendCode();
    await fireEvent.changeText(screen.getByTestId('reset-code'), '123456');
    await fireEvent.changeText(screen.getByLabelText('New password'), 'correct horse battery');
    await fireEvent.changeText(screen.getByLabelText('Confirm new password'), 'something else entirely');
    await fireEvent.press(screen.getByTestId('reset-update'));
    expect(screen.getByText('The passwords do not match.')).toBeTruthy();
    expect(mockConfirm).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByLabelText('Confirm new password'), 'correct horse battery');
    await fireEvent.press(screen.getByTestId('reset-update'));
    await waitFor(() => expect(mockConfirm).toHaveBeenCalledWith('person@example.com', '123456', 'correct horse battery'));
  });
});

describe('Reset password on iOS', () => {
  beforeEach(() => jest.replaceProperty(Platform, 'OS', 'ios'));

  it('keeps the Form rows: no gradient button, no field icon, no link', async () => {
    await wrap();
    expect(screen.queryByTestId('reset-request-gradient')).toBeNull();
    expect(screen.queryByTestId('field-icon-envelope', { includeHiddenElements: true })).toBeNull();
    await sendCode();
    expect(screen.queryByTestId('reset-update-gradient')).toBeNull();
    expect(screen.queryByTestId('reset-resend')).toBeNull();
    expect(screen.getByText('Send a new code')).toBeTruthy();
    expect(screen.getByTestId('reset-code').props.maxLength).toBeUndefined();
  });
});

/**
 * Run D item 6 (RootView.swift:767-781): a failure is shown inline, under the fields, with the request's
 * own message or Swift's fallback — and the sheet stays. Swift's global alert dismisses the sheet instead
 * (capture `password-reset-error-invalid-email`; §23 For the team), so this is where the message is seen.
 */
describe('Reset password failures', () => {
  it('shows the server’s message inline and keeps the screen', async () => {
    mockRequest.mockRejectedValue(new Error('Enter a valid email address.'));
    await wrap();
    await fireEvent.press(screen.getByTestId('reset-request'));
    await waitFor(() => expect(screen.getByTestId('reset-error')).toHaveTextContent('Enter a valid email address.'));
    expect(jest.requireMock('expo-router').router.back).not.toHaveBeenCalled();
    expect(screen.queryByTestId('reset-code')).toBeNull();
  });

  it('falls back to Swift’s messages when the failure says nothing', async () => {
    mockRequest.mockRejectedValueOnce(new Error(''));
    await wrap();
    await fireEvent.press(screen.getByTestId('reset-request'));
    await waitFor(() => expect(screen.getByTestId('reset-error')).toHaveTextContent('Could not send the reset code. Please try again.'));

    await sendCode();
    expect(screen.queryByTestId('reset-error')).toBeNull();
    mockConfirm.mockRejectedValue(new Error('  '));
    await fireEvent.changeText(screen.getByTestId('reset-code'), '123456');
    await fireEvent.changeText(screen.getByLabelText('New password'), 'correct horse battery');
    await fireEvent.changeText(screen.getByLabelText('Confirm new password'), 'correct horse battery');
    await fireEvent.press(screen.getByTestId('reset-update'));
    await waitFor(() => expect(screen.getByTestId('reset-error')).toHaveTextContent('Could not reset the password. Please try again.'));
  });
});

/**
 * Phase 14 (60212f3, a80c206; captures `password-reset-v4`, `password-reset-from-sign-up`): the new footer, the
 * 72-byte gate, and an unregistered address answered with a 404 in red.
 */
describe('Reset password, Phase 14', () => {
  it.each(['ios', 'android'] as const)('fills in the address it was opened with and says the new footer (%s)', async (os) => {
    jest.replaceProperty(Platform, 'OS', os);
    await wrap();
    expect(screen.getByTestId('reset-email').props.value).toBe('person@example.com');
    expect(screen.getByText('Enter your account’s email address. We’ll send a six-digit code that expires after 15 minutes.')).toBeTruthy();
    expect(screen.queryByText(/if an account exists/)).toBeNull();
  });

  it('says in red that there is no account for an unregistered address, and stays on the first step', async () => {
    const message = 'We don’t have an account with this email address. Check the address or create an account.';
    mockRequest.mockRejectedValue(new ApiError({ status: 404, message }));
    await wrap();
    await fireEvent.press(screen.getByTestId('reset-request'));

    await waitFor(() => expect(screen.getByTestId('reset-error')).toHaveTextContent(message));
    expect(StyleSheet.flatten(screen.getByTestId('reset-error').props.style).color).toBe(light.danger);
    expect(screen.queryByTestId('reset-code')).toBeNull();
    expect(screen.getAllByText(message)).toHaveLength(1);

    // A second try with a known address clears it and moves on.
    mockRequest.mockResolvedValue({ message: 'A six-digit verification code has been sent to your email.', delivered: true });
    await fireEvent.press(screen.getByTestId('reset-request'));
    await waitFor(() => expect(screen.getByTestId('reset-code')).toBeTruthy());
    expect(screen.queryByTestId('reset-error')).toBeNull();
  });

  it.each(['ios', 'android'] as const)('keeps Update Password off for a password over 72 bytes (%s)', async (os) => {
    jest.replaceProperty(Platform, 'OS', os);
    await wrap();
    await sendCode();
    await fireEvent.changeText(screen.getByTestId('reset-code'), '123456');
    await fireEvent.changeText(screen.getByLabelText('New password'), 'é'.repeat(37));
    expect(screen.getByTestId('reset-update').props.accessibilityState.disabled).toBe(true);
    await fireEvent.changeText(screen.getByLabelText('New password'), 'é'.repeat(36));
    expect(screen.getByTestId('reset-update').props.accessibilityState.disabled).toBe(false);
  });
});
