import { deviceTimeZone } from '../src/lib/profileSettings';
import { useNativePush } from '../src/lib/nativePush';
import { focusManager, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useState } from 'react';
import { Alert, AppState, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useCoordinator } from '../src/actions/coordinator';
import { useActionNotifications } from '../src/actions/useActionNotifications';
import { onSignedOut } from '../src/api';
import { RootErrorBoundary } from '../src/components/RootErrorBoundary';
import { reapplyAfterSplash, StatusBarOwner } from '../src/components/StatusBarOwner';
import { useMomentsLifecycle } from '../src/features/moments/useMomentsLifecycle';
import { usePomodoroLifecycle } from '../src/features/pomodoro/usePomodoroNotificationRoute';
import { useShoppingLifecycle } from '../src/features/shopping/useShoppingLifecycle';
import { createQueryClient } from '../src/query/client';
import { queryKeys } from '../src/query/keys';
import { useMe } from '../src/query/useMe';
import { tasksQueryOptions } from '../src/query/useTasks';
import { synchronizeDeviceTimeZone, TIME_ZONE_SYNC_ERROR } from '../src/query/useProfile';
import { useAppearance } from '../src/store/appearance';
import { useLastSignedIn } from '../src/store/lastSignedIn';
import { recordFirstLaunch } from '../src/features/review/reviewPrompt';
import { useIntroduction } from '../src/store/introduction';
import { useSession } from '../src/store/session';
import { useTheme } from '../src/theme';
import { configureCrashReporting } from '../src/lib/crashReporting';
import { useBugReportHost } from '../src/features/bugReport/useBugReportHost';

/**
 * ONE launch splash, not two. Left to itself the native splash hides on the first React frame, and the
 * app then shows `SplashView` (app/index.tsx) while the launch `GET /api/me` decides — a second splash
 * with the logo at a different size. Holding the native splash until that decision is made (see
 * `RootNavigator`) makes the launch a single splash straight into Today or sign-in, as iOS's
 * `RootView` does. Called at module scope, as the docs require, so it runs before the first frame.
 */
void SplashScreen.preventAutoHideAsync();

/** `NexdoApp.init()` → `NexdoCrashReporting.configure()` (4185501): at launch, before the first screen. */
configureCrashReporting();

/**
 * The longest the native splash is held. A launch that is still retrying `/api/me` after this falls
 * back to `SplashView`, which looks the same, rather than leaving the app apparently frozen.
 */
const SPLASH_HOLD_LIMIT_MS = 8_000;

/**
 * `[.medium, .large]`, opening at `.medium`, with the drag indicator (iOS; Android draws its own).
 *
 * `.medium` on iOS 26 puts the sheet's top edge at 47.6% of the screen (`today-attention-sheet-half`).
 * Android's detent is a fraction of the height BELOW the status bar, so 0.54 lands the same edge.
 */
const SHEET_OPTIONS = {
  presentation: 'formSheet' as const,
  sheetAllowedDetents: [0.54, 1.0],
  sheetInitialDetentIndex: 0,
  sheetGrabberVisible: true,
};

/**
 * Needs attention since Phase 13: `[.fraction(0.65), .large]` with `.presentationCornerRadius(36)`
 * (RootView.swift:1301). On `today-attention-sheet-v3` the top edge sits at 39.8% of the screen; below
 * Android's status bar that is 0.63 of the height, as 0.54 matches `.medium` above.
 */
const ATTENTION_SHEET_OPTIONS = { ...SHEET_OPTIONS, sheetAllowedDetents: [0.63, 1.0], sheetCornerRadius: 36 };

export default function RootLayout() {
  const [queryClient] = useState(createQueryClient);

  // Reconcile against a fresh profile before foreground refetches.
  useEffect(() => {
    let generation = 0;
    const subscription = AppState.addEventListener('change', (state) => {
      const request = ++generation;
      if (state !== 'active' || useSession.getState().status !== 'signedIn') {
        focusManager.setFocused(state === 'active');
        return;
      }
      void synchronizeDeviceTimeZone(queryClient, true).catch(() => {
        if (generation === request) Alert.alert('Unable to complete request', TIME_ZONE_SYNC_ERROR);
      }).finally(() => { if (generation === request) focusManager.setFocused(true); });
    });
    return () => { generation++; subscription.remove(); };
  }, [queryClient]);

  // Device-backed state the first render needs: the sign-in greeting, and the Appearance and App
  // Voice choices, which are `@AppStorage` in Swift (ios/App/ProfileView.swift:127-128).
  useEffect(() => {
    void useSession.getState().restore();
    void useLastSignedIn.getState().hydrate();
    void useAppearance.getState().hydrate();
    // Whether the first-install introduction was seen (RootView.swift:16); app/index.tsx waits for it.
    void useIntroduction.getState().hydrate();
    // `AppReviewPromptStore.shared.recordFirstLaunch()` in `NexdoApp.init` (bfa5b73): once, ever.
    void recordFirstLaunch();
  }, []);

  return (
    <RootErrorBoundary>
      {/* Tasks' drag-to-reorder (d568989) runs on gesture-handler, which needs one root view. */}
      <GestureHandlerRootView style={styles.root}>
        <SafeAreaProvider>
          {/* Keyboard frames for src/components/keyboard.tsx. It detects the app's edge-to-edge
              window on its own, so it leaves the status and navigation bar insets alone. */}
          <KeyboardProvider>
            <QueryClientProvider client={queryClient}>
              <RootNavigator />
            </QueryClientProvider>
          </KeyboardProvider>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </RootErrorBoundary>
  );
}

/**
 * Session gate. The launch `GET /api/me` decides: a profile unlocks (tabs), no profile unlocks
 * (auth). While it is undecided neither group is available, so every route falls back to
 * app/index.tsx, which shows the splash rather than a flash of the sign-in screen.
 *
 * The guards read the session **store**, not the `me` query. Signing out calls
 * `queryClient.clear()`, which destroys that query, so the query's `data` goes to `undefined`
 * rather than `null` — and with `undefined` neither guard matched and the gate simply left the
 * signed-in screen on display. The store is the single source of truth here and `clear()` sets it
 * synchronously, so the switch to the auth group happens in the same tick.
 *
 * A returning person is let in at once from the remembered profile (`restore`) and `/api/me` checks the
 * session behind it: no session still ends in `clear()` and sign-in, as a 401 from any screen does.
 */
export function RootNavigator() {
  const theme = useTheme();
  const queryClient = useQueryClient();
  const { data: profile, isPending, isError: unconfirmed, refetch: confirm } = useMe();
  const status = useSession((state) => state.status);
  const launchUndecided = isPending && status === 'unknown';
  const setProfile = useSession((state) => state.setProfile);
  const clear = useSession((state) => state.clear);

  useEffect(() => {
    if (profile) setProfile(profile);
    else if (profile === null) clear();
  }, [profile, setProfile, clear]);

  // Let in from the remembered profile with no connection: keep asking until the server has confirmed it.
  const awaitingServer = unconfirmed && status === 'signedIn' && profile === undefined;
  useEffect(() => {
    if (!awaitingServer) return;
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void confirm();
    }, 15_000);
    return () => clearInterval(timer);
  }, [awaitingServer, confirm]);

  const accountZone = profile?.timeZone;
  const accountId = profile?.id;
  // Session restoration does not go through the interactive sign-in mutation.
  useEffect(() => {
    if (!accountId) return;
    let active = true;
    let syncing = false;
    const check = () => {
      if (syncing || AppState.currentState === 'background' || accountZone === deviceTimeZone()) return;
      syncing = true;
      void synchronizeDeviceTimeZone(queryClient).catch(() => {
        if (active) Alert.alert('Unable to complete request', TIME_ZONE_SYNC_ERROR);
      }).finally(() => { syncing = false; });
    };
    check();
    const timer = setInterval(check, 60_000);
    return () => { active = false; clearInterval(timer); };
  }, [accountId, accountZone, queryClient]);

  // Release the native splash once the launch is decided (signed in, signed out, or the error screen),
  // one frame late so the screen it reveals has already drawn. `hide()` is a no-op once hidden.
  // Hiding it also puts the status bar back as it was at launch, so the owner re-applies it (§68).
  useEffect(() => {
    let cancelReapply: (() => void) | undefined;
    const hide = () => {
      SplashScreen.hide();
      cancelReapply?.();
      cancelReapply = reapplyAfterSplash();
    };
    if (launchUndecided) {
      const limit = setTimeout(hide, SPLASH_HOLD_LIMIT_MS);
      return () => {
        clearTimeout(limit);
        cancelReapply?.();
      };
    }
    const frame = requestAnimationFrame(hide);
    return () => {
      cancelAnimationFrame(frame);
      cancelReapply?.();
    };
  }, [launchUndecided]);

  /**
   * Nothing is left presented over the sign-in screen, and NO navigation action is sent when the
   * session ends. Every signed-in group — the tabs and everything that opens over them (account, ask,
   * calendar, task, the sheets) — is declared inside the signed-in guard below, so the flip to
   * `signedOut` removes them all, presented modals included; Swift's `RootView` swaps its body the
   * same way.
   *
   * This used to call `router.dismissAll()` from the store's subscriber. Expo Router queues that and
   * dispatches it a render later — by which time the guard had removed the stack it was aimed at:
   * "The action 'POP_TO_TOP' was not handled by any navigator". Screens that end the session on
   * purpose (Sign out, Delete account) close themselves FIRST, while their stacks exist
   * (src/lib/sessionNavigation.ts); a 401 leaves it to the guards.
   */

  /**
   * A 401 from ANY request, on any screen, ends the session here. There is no navigation call: the
   * guards below flip to the auth group on their own, so this cannot start a redirect loop. It is also
   * idempotent — a burst of parallel 401s writes the same already-signed-out state.
   */
  useEffect(() => {
    onSignedOut(() => {
      if (useSession.getState().status === 'signedOut') return;
      useSession.getState().clear();
      queryClient.setQueryData(queryKeys.me(), null);
    });
  }, [queryClient]);

  /**
   * `taskActions.activate(userID:)` / `.synchronize(tasks:userID:)` (ios/App/RootView.swift:47-50).
   *
   * `RootView` drives the coordinator from two places: the signed-in profile id, and every change to
   * `model.tasks`. Both are reproduced here, so the action set and its notifications follow the task
   * list without any screen having to ask.
   *
   * This OBSERVES the cache and never fetches: `enabled: false` keeps the root layout from issuing a
   * request of its own, so the coordinator sees the list only once a screen has loaded it. The real
   * `queryFn` comes along anyway, because TanStack logs "No queryFn was passed as an option" for a
   * query created without one even when it is disabled.
   */
  const tasksForActions = useQuery({ ...tasksQueryOptions(queryClient), enabled: false }).data;
  useEffect(() => {
    void useCoordinator.getState().activate(profile?.id ?? null);
  }, [profile?.id]);

  useEffect(() => {
    const owner = profile?.id;
    const list = tasksForActions?.tasks;
    if (!owner || !list) return;
    const zone = profile.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    void useCoordinator.getState().synchronize(list, owner, zone);
  }, [profile?.id, profile?.timeZone, tasksForActions]);

  // The notification category, the foreground rule, and every tap or button response.
  useActionNotifications();
  useNativePush(status === 'signedIn' ? profile?.id : undefined, profile?.preference?.pushEnabled);

  // Important Moments: `moments.activate(id)`, the foreground refresh and the notification route
  // (ios/App/RootView.swift:57-72).
  useMomentsLifecycle(profile?.id);

  // Shopping Lists: the lists belong to the signed-in account, so a different account starts empty.
  useShoppingLifecycle(profile?.id);

  // Pomodoro: a different account (or none) resets the store and its pending alerts.
  usePomodoroLifecycle(profile?.id);

  // Bug reports (BugReportCoordinator.swift): the capture root, screen tags, the shake and its setting.
  const bugReportRoot = useBugReportHost(profile?.id);

  return (
    // The whole app, so a bug report's screenshot is what was on screen when it opened.
    <View collapsable={false} ref={bugReportRoot} style={[styles.root, { backgroundColor: theme.colors.groupedBackground }]}>
      {/* The only status-bar style setter (§68): the app's Appearance, never the phone's theme. */}
      <StatusBarOwner scheme={theme.scheme} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.colors.groupedBackground } }}>
        <Stack.Screen name="index" />
        <Stack.Protected guard={status === 'signedIn'}>
          <Stack.Screen name="(tabs)" />
          {/*
            Needs attention and Reschedule all: `.sheet`s with `.presentationDetents([.medium, .large])`
            (RootView.swift:1188-1191, TodayAttentionSheet.swift:98). Presented from HERE rather than
            the Today stack so they cover the tab bar, as a SwiftUI sheet does. A native form sheet is
            the detent API — Material `BottomSheetBehavior` on Android — and needs no new dependency.
            Both draw their own bar, since a form sheet has no navigator header on Android.
          */}
          <Stack.Screen name="execution-center" options={{ headerShown: true, title: 'AI Execution Center' }} />
          <Stack.Screen name="listen" options={{ headerShown: true, title: "NexDo Listen" }} />
          <Stack.Screen name="attention" options={ATTENTION_SHEET_OPTIONS} />
          <Stack.Screen name="reschedule-all" options={SHEET_OPTIONS} />
          {/*
            The signed-in groups that open over the tabs. Left undeclared, Expo Router registered them
            OUTSIDE every guard, so ending the session did not remove them: after Delete account the
            Account sheet stayed on screen, and Back or Sign out then hit "The action 'GO_BACK' was not
            handled by any navigator". Declared here, they go with the session like the tabs.
          */}
          <Stack.Screen name="account" />
          <Stack.Screen name="ask" />
          <Stack.Screen name="calendar" />
          <Stack.Screen name="task" />
          {/* The Wellness chooser, module guides, Pomodoro and the Calorie Tracker: full-screen covers. */}
          <Stack.Screen name="wellness" />
          {/* Report Bugs: `overFullScreen` over whatever is on screen (BugReportCoordinator.swift:66-70). */}
          <Stack.Screen name="bug-report" options={{ presentation: 'fullScreenModal', gestureEnabled: false }} />
        </Stack.Protected>
        <Stack.Protected guard={status === 'signedOut'}>
          <Stack.Screen name="(auth)" />
        </Stack.Protected>
        {/* Reminder screens sit OUTSIDE the tab group: a notification opens them over any tab. */}
        <Stack.Protected guard={profile != null}>
          <Stack.Screen name="action" />
        </Stack.Protected>
      </Stack>
    </View>
  );
}

const styles = StyleSheet.create({ root: { flex: 1 } });
