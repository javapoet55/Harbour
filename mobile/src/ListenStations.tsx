import { useEffect, type ComponentProps } from 'react';
import {
  Alert,
  AppState,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
  useColorScheme,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { getApi } from './api';
import { stations, duration, type Channel, type StationId } from './listen-stations';
import { useListenStations } from './use-listen-stations';
import type { Reader } from './use-reader';

const icons: Record<StationId, ComponentProps<typeof Ionicons>['name']> = {
  morning: 'sunny-outline',
  breaking: 'flash-outline',
  agents: 'hardware-chip-outline',
  developer: 'code-slash-outline',
  enterprise: 'business-outline',
  startup: 'rocket-outline',
  research: 'bulb-outline',
  podcasts: 'headset-outline',
  evening: 'moon-outline',
  weekly: 'calendar-outline',
};
function request(path: string, write = false) {
  return write ? getApi().post(path, {}) : getApi().get(path);
}
export function ListenStations({
  reader,
  library = false,
  owner,
}: {
  reader: Reader;
  library?: boolean;
  owner: string;
}) {
  const { data, busy, error, featured, bookmark, play, expanded, refresh } = useListenStations(
    reader,
    request,
  );
  const dark = useColorScheme() === 'dark';
  const ink = dark ? '#faf8ff' : '#201d42',
    muted = dark ? '#c7bfdf' : '#615a7b';
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => listener.remove();
  }, [refresh]);
  const list = stations.filter((s) => (library ? data?.saved.includes(s.id) : s !== featured));
  function entry(channel: Channel, hero = false) {
    const { id, colors, title, description } = channel;
    const saved = data?.saved.includes(id),
      items = data?.groups[id] ?? [];
    const playing = reader.station?.channelId === id && reader.transport?.playing;
    const action = playing ? 'Pause' : id === 'podcasts' ? 'Episodes' : items.length ? 'Play' : 'View';
    const save = (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={(saved ? 'Remove ' : 'Save ') + title}
        accessibilityState={{ selected: saved, disabled: busy }}
        disabled={busy}
        style={[styles.icon, hero && styles.heroSave]}
        onPress={() => bookmark(id)}
      >
        <Ionicons
          name={saved ? 'bookmark' : 'bookmark-outline'}
          size={20}
          color={hero ? 'white' : saved ? '#8960f5' : muted}
        />
      </Pressable>
    );
    return (
      <View key={id}>
        {hero ? (
          <LinearGradient
            colors={colors}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 0.65 }}
            style={styles.hero}
          >
            <View style={styles.sun} />
            <View style={styles.hill} />
            <View style={styles.ridge} />
            <LinearGradient
              style={StyleSheet.absoluteFill}
              colors={['#1e144dcc', '#21134e00']}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 0 }}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={action + ' ' + title + ' · ' + duration(channel)}
              style={styles.featureAction}
              onPress={() => play(channel)}
            >
              <View style={styles.label}>
                <Ionicons name={icons[id]} size={18} color="white" />
                <Text style={styles.eyebrow}>FEATURED STATION</Text>
              </View>
              <View style={{ width: '76%', gap: 4 }}>
                <Text style={styles.title}>{title}</Text>
                <Text style={styles.subtitle}>{description}</Text>
              </View>
              <View style={styles.play}>
                <Ionicons
                  name={playing ? 'pause' : items.length ? 'play' : 'chevron-down'}
                  size={15}
                  color="#352568"
                />
                <Text style={styles.playText}>
                  {action} · {duration(channel)}
                </Text>
              </View>
            </Pressable>
            {save}
          </LinearGradient>
        ) : (
          <View style={[styles.row, { borderColor: dark ? '#3d3755' : '#e6e1f3' }]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={action + ' ' + title + ' · ' + duration(channel) + '. ' + description}
              style={styles.open}
              onPress={() => play(channel)}
            >
              <LinearGradient
                colors={colors}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.cover}
              >
                <Ionicons name={icons[id]} size={25} color="white" />
              </LinearGradient>
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={[styles.name, { color: ink }]}>{title}</Text>
                <Text style={{ fontSize: 13, color: muted }}>{description}</Text>
              </View>
              <Text style={{ fontSize: 12, color: muted }}>{duration(channel)}</Text>
            </Pressable>
            {save}
          </View>
        )}
        {expanded === id && (
          <View style={{ gap: 10, paddingVertical: 10 }}>
            {items.length ? (
              items.map((item) => (
                <Pressable
                  key={item.id}
                  accessibilityRole="link"
                  onPress={() =>
                    void Linking.openURL(item.url).catch(() => Alert.alert('Unable to open podcast'))
                  }
                >
                  <Text style={{ color: ink, textDecorationLine: 'underline', paddingVertical: 10 }}>
                    {item.title} · {item.publisher} · {item.durationMinutes} min ↗
                  </Text>
                </Pressable>
              ))
            ) : (
              <Text accessibilityLiveRegion="polite" style={{ color: muted }}>
                No matching stories yet. Check back after the next edition.
              </Text>
            )}
          </View>
        )}
      </View>
    );
  }
  if (data && data.owner !== owner)
    return <Text style={{ color: ink }}>Account changed. Reopen Listen.</Text>;
  return (
    <View style={[styles.panel, { backgroundColor: dark ? '#201c32' : 'white' }]}>
      {!!error && (
        <Text accessibilityRole="alert" style={{ color: ink }}>
          {error}
        </Text>
      )}
      {!data && !error && <Text style={{ color: ink }}>Loading stations…</Text>}
      {data && !library && entry(featured, true)}
      <View style={styles.heading}>
        <Text accessibilityRole="header" style={{ fontSize: 20, fontWeight: '700', color: ink }}>
          {library ? 'Saved stations' : 'More stations'}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Refresh stations"
          style={styles.icon}
          disabled={busy}
          onPress={() => refresh()}
        >
          <Ionicons name="refresh" size={21} color={muted} />
        </Pressable>
      </View>
      {library && data && !list.length && (
        <Text style={{ color: muted }}>Bookmark a station to find it here.</Text>
      )}
      {data && list.map((channel) => entry(channel))}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { padding: 12, borderRadius: 23 },
  hero: { borderRadius: 21, overflow: 'hidden' },
  sun: {
    position: 'absolute',
    right: '10%',
    top: '22%',
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#fff1bc',
    shadowColor: '#ffcf94',
    shadowOpacity: 0.8,
    shadowRadius: 18,
  },
  hill: {
    position: 'absolute',
    width: '130%',
    height: '100%',
    top: '58%',
    left: '8%',
    backgroundColor: '#38276594',
    transform: [{ rotate: '-12deg' }],
    borderRadius: 65,
  },
  ridge: {
    position: 'absolute',
    width: '140%',
    height: '100%',
    top: '71%',
    right: '-10%',
    backgroundColor: '#231650c9',
    transform: [{ rotate: '12deg' }],
    borderRadius: 65,
  },
  featureAction: { padding: 18, gap: 20, alignItems: 'flex-start' },
  label: { flexDirection: 'row', alignItems: 'center', gap: 6, marginRight: 32 },
  eyebrow: { color: 'white', fontWeight: '700', fontSize: 11, letterSpacing: 1 },
  title: { color: 'white', fontWeight: '800', fontSize: 23, letterSpacing: -0.7 },
  subtitle: { color: 'white', fontSize: 14 },
  play: {
    backgroundColor: 'white',
    borderRadius: 24,
    paddingHorizontal: 16,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  playText: { color: '#352568', fontWeight: '700' },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  heroSave: { position: 'absolute', top: 5, right: 5, borderRadius: 22, backgroundColor: '#24134855' },
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 12,
  },
  row: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  open: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingVertical: 12, gap: 10 },
  cover: { width: 46, height: 48, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  name: { fontSize: 15, fontWeight: '700', letterSpacing: -0.3 },
});
