import { router, Stack } from 'expo-router';
import { Pressable } from 'react-native';

import { TaskSymbol } from '../../src/components';
import { stackHeaderOptions, useTheme} from '../../src/theme';

export default function CalendarLayout() {
  const theme = useTheme();

  const closeButton = () => {
    function CloseButton() {
      return (
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => router.back()} style={{ minWidth: 44, minHeight: 44, justifyContent: 'center' }}>
          <TaskSymbol name="xmark" size={22} color={theme.colors.ink} />
        </Pressable>
      );
    }
    return CloseButton;
  };

  return (
    <Stack
      screenOptions={{
        headerShown: true,
        ...stackHeaderOptions(theme, theme.colors.groupedBackground),
      }}
    >
      <Stack.Screen
        name="event/new"
        options={{ presentation: 'modal', title: 'Create New Event', headerTitleAlign: 'center', headerLeft: closeButton() }}
      />
      <Stack.Screen name="event/[id]" options={{ presentation: 'modal', headerShown: false }} />
      <Stack.Screen name="event/edit" options={{ presentation: 'modal', headerShown: false }} />
      {/* `.fullScreenCover` (CalendarView.swift:161). */}
      <Stack.Screen name="voice" options={{ presentation: 'fullScreenModal', headerShown: false }} />
      {/* `.sheet(isPresented: $conflicts)` (CalendarView.swift:163); it draws its own header. */}
      <Stack.Screen name="conflicts" options={{ presentation: 'modal', headerShown: false }} />
    </Stack>
  );
}
