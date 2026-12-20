import { fireEvent, render } from '@testing-library/react-native';
import type { ReactNode } from 'react';

/** The tab shell's options (`app/(tabs)/_layout.tsx`), read from the screens it declares. */

const mockScreens: Record<string, Record<string, unknown>> = {};
jest.mock('expo-router', () => {
  function Screen({ name, options }: { name: string; options?: Record<string, unknown> }) {
    mockScreens[name] = options ?? {};
    return null;
  }
  function Tabs({ children, tabBar }: { children: ReactNode; tabBar?: (props: unknown) => ReactNode }) {
    return <>{children}{tabBar?.({})}</>;
  }
  Tabs.Screen = Screen;
  return { Tabs, router: { push: jest.fn() } };
});
jest.mock('expo-router/js-tabs', () => ({ BottomTabBar: () => null }));
jest.mock('../features/review/useReviewPrompt', () => ({ useReviewPrompt: jest.fn() }));
jest.mock('../features/pomodoro/usePomodoroNotificationRoute', () => ({ usePomodoroNotificationRoute: jest.fn() }));

import TabsLayout from '../../app/(tabs)/_layout';

it('keeps the tab bar from riding above the keyboard on Tasks (Android ahead of iOS)', async () => {
  await render(<TabsLayout />);
  expect(mockScreens['(tasks)']).toMatchObject({ title: 'Tasks', tabBarHideOnKeyboard: true });
  // Only Tasks, as iOS ac9c619: the other tabs are unchanged.
  expect(mockScreens['(today)']?.tabBarHideOnKeyboard).toBeUndefined();
});

it('moves Ask AI above a five-item dock and opens the existing assistant route', async () => {
  const { router } = require('expo-router');
  const screen = await render(<TabsLayout />);
  expect(mockScreens.ask).toMatchObject({ href: null });
  expect(mockScreens.wellness).toMatchObject({ title: 'Apps' });
  expect(mockScreens.listen).toMatchObject({ title: 'Listen' });
  expect(Object.entries(mockScreens).filter(([, options]) => options.href !== null)).toHaveLength(5);
  await fireEvent.press(screen.getByTestId('floating-ask-ai'));
  expect(router.push).toHaveBeenCalledWith('/ask');
});
