import { Image, Pressable, StyleSheet, Text, type PressableProps } from 'react-native';

import { useTheme } from '../theme';
import { WELLNESS_NAVIGATION } from '../features/wellness/art';

export function WellnessTabButton({ onPress, onLongPress, testID }: PressableProps & { children?: React.ReactNode }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityLabel="Apps menu: Calorie Tracker, Pomodoro, Moments and Shopping"
      accessibilityRole="button"
      onLongPress={onLongPress}
      onPress={onPress}
      style={styles.button}
      testID={testID ?? 'tab-wellness'}
    >
      <Image accessible={false} resizeMode="contain" source={WELLNESS_NAVIGATION} style={styles.image} />
      <Text style={[styles.label, { color: theme.colors.secondary }]}>Apps</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2 },
  image: { width: 30, height: 30 },
  label: { fontSize: 11, fontWeight: '600' },
});
