import Ionicons from '@expo/vector-icons/Ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import { Image, Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Text } from '../../components/Text';
import { useTheme } from '../../theme';
import { MomentConfetti } from '../moments/components';

export type ShoppingCompletionSummary = {
  listName: string;
  purchased: number;
  total: number;
  remaining: number;
  /** The server answered `complete` with a list that is still open: next week's. */
  nextListReady: boolean;
};

export function completionSummary(finished: { title: string; items: { checked: boolean }[] }, next: { completedAt?: string | null }): ShoppingCompletionSummary {
  const remaining = finished.items.filter((item) => !item.checked).length;
  return {
    listName: finished.title,
    purchased: finished.items.length - remaining,
    total: finished.items.length,
    remaining,
    nextListReady: next.completedAt == null,
  };
}

function reminder(remaining: number) {
  if (remaining === 0) return 'Everything on your list is taken care of.';
  if (remaining === 1) return 'Your 1 remaining item is ready for next time.';
  return `Your ${remaining} remaining items are ready for next time.`;
}

function Metric({ value, label, icon, color, testID }: { value: number; label: string; icon: 'checkmark-circle' | 'basket' | 'bookmark'; color: string; testID: string }) {
  const { fontScale } = useWindowDimensions();
  return (
    <View accessible accessibilityLabel={`${value} ${label}`} style={fontScale > 1.4 ? styles.metric : [styles.metric, styles.column]} testID={testID}>
      <Ionicons name={icon} size={30} color={color} />
      <Text style={styles.metricValue}>{String(value)}</Text>
      <Text tone="secondary" style={styles.caption}>{label}</Text>
    </View>
  );
}

export function ShoppingCompletionView({ summary, onDone, onUseAgain }: { summary: ShoppingCompletionSummary | null; onDone: () => void; onUseAgain: () => void }) {
  const { colors, scheme } = useTheme();
  const { width, height, fontScale } = useWindowDimensions();
  const dark = scheme === 'dark';
  const canvas = dark ? '#0D1A12' : '#FFFCF6';
  const forest = dark ? '#93EBC0' : '#033B0D';
  const compact = height < 760;
  const stacked = fontScale > 1.4;
  const heroHeight = Math.min(Math.min(width, 560) * 0.86, Math.max(150, height * (compact ? 0.35 : 0.41)));
  const divider = <View style={[stacked ? styles.horizontal : styles.vertical, { backgroundColor: colors.separator }]} />;

  return (
    <Modal animationType="slide" presentationStyle="fullScreen" visible={summary !== null} onRequestClose={onDone}>
      {summary ? (
        <SafeAreaView edges={['left', 'right', 'bottom']} style={[styles.fill, { backgroundColor: canvas }]}>
          <ScrollView testID="shopping-completion" contentInsetAdjustmentBehavior="never" contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <View style={{ height: heroHeight }}>
              <Image
                accessible={false}
                source={require('../../../assets/grocery/shopping-completion-tree.jpg')}
                style={[StyleSheet.absoluteFill, { width: '100%', height: '100%', opacity: dark ? 0.6 : 1 }]}
              />
              <LinearGradient colors={['transparent', canvas]} style={styles.fade} />
            </View>

            <View accessible accessibilityLabel={`Shopping complete, ${summary.listName}`} style={styles.listRow}>
              <Ionicons name="checkmark-circle" size={32} color={dark ? '#54D985' : '#129836'} />
              <Text style={[styles.listName, { color: forest }]} testID="completion-list-name">{summary.listName}</Text>
            </View>
            <Text accessibilityRole="header" style={[styles.title, { color: forest, marginVertical: compact ? 12 : 18, fontSize: Math.min(36, width * 0.085) }]}>
              ONE LIST. No Paper.
            </Text>

            <View style={[styles.metrics, stacked && styles.stacked, { backgroundColor: colors.surface }]} testID="completion-metrics">
              <Metric value={summary.purchased} label="Purchased" icon="checkmark-circle" color="#149D38" testID="metric-purchased" />
              {divider}
              <Metric value={summary.total} label="Total items" icon="basket" color="#0694F5" testID="metric-total" />
              {divider}
              <Metric value={summary.remaining} label="Saved" icon="bookmark" color={dark ? '#AA91FF' : '#7035EC'} testID="metric-saved" />
            </View>
            <Text tone="secondary" style={[styles.message, { marginTop: compact ? 12 : 20 }]}>{reminder(summary.remaining)}</Text>

            <View style={[styles.buttons, { paddingTop: compact ? 18 : 30 }]}>
              <Pressable accessibilityRole="button" onPress={onDone} style={[styles.button, styles.primary]} testID="shopping-completion-done">
                <Text style={[styles.headline, { color: '#FFFFFF' }]}>Done</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={onUseAgain}
                style={[styles.button, { backgroundColor: colors.surface, borderColor: colors.separator, borderWidth: 1 }]}
                testID="shopping-completion-use-again"
              >
                <Ionicons name="refresh" size={21} color={forest} style={styles.mirrored} />
                <Text style={[styles.headline, { color: forest }]}>{summary.nextListReady ? 'View Next Shopping List' : 'Use This List Again'}</Text>
              </Pressable>
            </View>
          </ScrollView>
          <MomentConfetti width={width} height={height} />
        </SafeAreaView>
      ) : null}
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { flexGrow: 1, width: '100%', maxWidth: 560, alignSelf: 'center' },
  fade: { position: 'absolute', bottom: 0, width: '100%', height: '17%' },
  listRow: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 9, paddingHorizontal: 18, marginTop: 6 },
  listName: { flexShrink: 1, fontSize: 22, lineHeight: 28, fontWeight: '700', textAlign: 'center' },
  title: { lineHeight: 43, fontWeight: '800', textAlign: 'center', paddingHorizontal: 12, letterSpacing: -0.8 },
  metrics: {
    flexDirection: 'row', paddingVertical: 16, marginHorizontal: 16, borderRadius: 22,
    shadowColor: '#000', shadowOpacity: 0.09, shadowRadius: 12, shadowOffset: { width: 0, height: 5 }, elevation: 3,
  },
  stacked: { flexDirection: 'column', gap: 12 },
  column: { flex: 1 },
  metric: { alignItems: 'center', gap: 4 },
  metricValue: { fontSize: 28, lineHeight: 34, fontWeight: '700' },
  caption: { fontSize: 15, lineHeight: 20, fontWeight: '500', textAlign: 'center' },
  vertical: { width: 1, marginVertical: 6 },
  horizontal: { height: 1, marginHorizontal: 16 },
  message: { fontSize: 20, lineHeight: 26, fontWeight: '500', textAlign: 'center', paddingHorizontal: 38 },
  buttons: { marginTop: 'auto', gap: 12, paddingHorizontal: 16, paddingBottom: 18 },
  button: { flexDirection: 'row', gap: 8, minHeight: 54, padding: 10, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  primary: { backgroundColor: '#005712' },
  headline: { fontSize: 20, lineHeight: 25, fontWeight: '700', textAlign: 'center', flexShrink: 1 },
  mirrored: { transform: [{ scaleX: -1 }] },
});
