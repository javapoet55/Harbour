import { router, Tabs } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import { BottomTabBar, type BottomTabBarProps } from 'expo-router/js-tabs';
import { useEffect, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { TabBarButton, TaskSymbol } from '../../src/components';
import { WellnessTabButton } from '../../src/components/WellnessTabButton';
import { usePomodoroNotificationRoute } from '../../src/features/pomodoro/usePomodoroNotificationRoute';
import { useReviewPrompt } from '../../src/features/review/useReviewPrompt';
import { useSession } from '../../src/store/session';
import { useTheme } from '../../src/theme';

export default function TabsLayout() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  // `.onAppear` / `.onChange(of: pomodoroRoute.owner)` → `openPomodoroNotification()` (RootView.swift:210-211).
  usePomodoroNotificationRoute(useSession((state) => state.profile?.id));
  // `.modifier(AppReviewPromptModifier(...))` on the signed-in tabs (RootView.swift:139-142, bfa5b73).
  useReviewPrompt();
  return (
    <Tabs
      tabBar={(props) => <AssistantDock {...props} />}
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.colors.link,
        tabBarInactiveTintColor: theme.colors.secondary,
        // The bar needs room for the capsule: with the default height the vertical inset below
        // clipped the label. 58dp of content plus whatever the gesture bar takes.
        tabBarStyle: {
          backgroundColor: theme.colors.tabBarBackground,
          borderTopColor: theme.colors.separator,
          borderRadius: 22,
          marginHorizontal: 12,
          height: 66 + insets.bottom,
          paddingBottom: insets.bottom,
        },
        tabBarLabelStyle: { fontSize: 11, fontWeight: '600' },
        // Swift draws a rounded capsule behind the selected tab. TabBarButton draws it inside the
        // button, because `tabBarActiveBackgroundColor` paints a view `tabBarItemStyle` cannot round.
        tabBarButton: (props) => <TabBarButton {...props} />,
      }}
    >
      {/* `NexdoTab.icon` (RootView.swift:81): sun.max, checkmark.circle, sparkles, calendar.
          `(today)` and `(tasks)` name a *stack*, not a screen: each tab owns a `NavigationStack` the
          way Swift does, so a pushed project or Today detail keeps the bar. See their `_layout`s. */}
      <Tabs.Screen
        name="(today)"
        options={{ title: 'Today', tabBarIcon: ({ color }) => <TaskSymbol name="sun.max" size={22} color={String(color)} /> }}
      />
      <Tabs.Screen
        name="(tasks)"
        options={{
          title: 'Tasks',
          tabBarIcon: ({ color }) => <TaskSymbol name="checkmark.circle" size={22} color={String(color)} />,
          // Android ahead of iOS (iOS ac9c619 keeps it under the keyboard on Tasks): the bar must not ride up above
          // the keyboard during a search. Edge to edge should already stop that, but whether the window resizes
          // varies by Android version and OEM, so the bar is hidden while the keyboard is up. Fixed from code, not
          // yet seen on device.
          tabBarHideOnKeyboard: true,
        }}
      />
      <Tabs.Screen
        name="wellness"
        options={{ title: 'Apps', tabBarButton: (props) => <WellnessTabButton {...props} /> }}
        listeners={{
          tabPress: (event) => {
            event.preventDefault();
            router.push('/wellness');
          },
        }}
      />
      <Tabs.Screen
        name="ask"
        options={{ href: null }}
        listeners={{
          tabPress: (event) => {
            event.preventDefault();
            router.push('/ask');
          },
        }}
      />
      <Tabs.Screen
        name="calendar"
        options={{
          title: 'Calendar',
          tabBarIcon: ({ color }) => <TaskSymbol name="calendar" size={22} color={String(color)} />,
        }}
      />
      <Tabs.Screen
        name="listen"
        options={{ title: 'Listen', tabBarIcon: ({ color }) => <Ionicons name="headset-outline" size={22} color={color} /> }}
        listeners={{ tabPress: (event) => { event.preventDefault(); router.push('/listen'); } }}
      />
    </Tabs>
  );
}

/** Reserve space for Ask AI so it cannot cover scrollable screen content. */
function AssistantDock(props: BottomTabBarProps) {
  const [keyboardVisible, setKeyboardVisible] = useState(Keyboard.isVisible());
  const theme = useTheme();
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setKeyboardVisible(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return <View style={{ backgroundColor: theme.colors.background }}>
    {!keyboardVisible && <View style={[styles.assistantRow, { backgroundColor: theme.colors.background }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Ask AI"
        accessibilityHint="Opens your AI assistant" testID="floating-ask-ai"
        onPress={() => router.push('/ask')}
        style={({ pressed }) => [styles.assistantButton, { opacity: pressed ? 0.8 : 1 }]}>
        <LinearGradient colors={['#C52CE5', '#6036F1', '#098BFA']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.assistantGradient}>
          <Ionicons name="sparkles" size={21} color="#FFFFFF" />
          <Text style={styles.assistantLabel}>Ask AI</Text>
        </LinearGradient>
      </Pressable>
    </View>}
    <BottomTabBar {...props} />
  </View>;
}
const styles = StyleSheet.create({
  assistantRow: { alignItems: 'flex-end', paddingHorizontal: 20, paddingTop: 10, paddingBottom: 12 },
  assistantButton: { borderRadius: 28, shadowColor: '#6036F1', shadowOpacity: 0.22, shadowRadius: 10, shadowOffset: { width: 0, height: 3 }, elevation: 3 },
  assistantGradient: { minHeight: 48, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', gap: 9, borderRadius: 28, borderWidth: 1, borderColor: '#FFFFFF45' },
  assistantLabel: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
});
