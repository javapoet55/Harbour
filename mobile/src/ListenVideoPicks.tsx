import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Linking, Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { getApi } from './api';
import { topics } from './listen-discovery';
import { accountVideos, bookmarkRequest, videoCategories, videoRequest, videoStatus, videoUrl, type ListenVideo, type VideoBookmarks, type VideoResult } from './listen-video-picks';

const path = '/api/listen/discovery';
export function ListenVideoPicks({ owner, interests, savedOnly = false }: { owner: string; interests: string[]; savedOnly?: boolean }) {
  const dark = useColorScheme() === 'dark', color = dark ? '#f6f3ff' : '#251844';
  const categories = videoCategories(interests, topics);
  const [selection, select] = useState(''), [revision, refresh] = useState(0);
  const category = categories.find(t => t.id === selection)?.id ?? categories[0]?.id;
  const [feed, setFeed] = useState<{ category: string; result: VideoResult }>();
  const [loading, setLoading] = useState(false), [error, setError] = useState('');
  const [saved, setSaved] = useState<ListenVideo[]>([]), [savedError, setSavedError] = useState('');
  const [savedLoading, setSavedLoading] = useState(true), [mutating, setMutating] = useState(false);
  const alive = useRef(true), bookmarkVersion = useRef(0), locked = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; bookmarkVersion.current++; }; }, [owner]);
  const sync = useCallback(async () => {
    if (locked.current) return;
    const version = ++bookmarkVersion.current;
    setSavedLoading(true); setSavedError('');
    try {
      const result = await getApi().post<VideoBookmarks>(path, bookmarkRequest(owner, 'list'));
      if (alive.current && version === bookmarkVersion.current) setSaved(accountVideos(owner, result));
    } catch (e) {
      if (alive.current && version === bookmarkVersion.current) setSavedError(e instanceof Error ? e.message : 'Unable to sync saved videos.');
    } finally {
      if (alive.current && version === bookmarkVersion.current) setSavedLoading(false);
    }
  }, [owner]);
  useEffect(() => {
    void sync();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') void sync(); });
    return () => subscription.remove();
  }, [sync]);
  useEffect(() => {
    if (savedOnly || !category) return;
    let active = true;
    setLoading(true); setError(''); setFeed(undefined);
    getApi().post<VideoResult>(path, videoRequest(category), { timeoutMs: 125000 })
      .then(result => { if (active) setFeed({ category, result }); })
      .catch(e => { if (active) setError(e instanceof Error ? e.message : 'Unable to load video picks.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [category, revision, savedOnly]);
  async function toggle(video: ListenVideo) {
    if (locked.current || savedLoading || savedError) return;
    locked.current = true; const version = ++bookmarkVersion.current; setMutating(true);
    try {
      const operation = saved.some(row => row.id === video.id) ? 'remove' : 'save';
      const response = await getApi().post<VideoBookmarks>(path, bookmarkRequest(owner, operation, video));
      if (alive.current && version === bookmarkVersion.current) setSaved(accountVideos(owner, response));
    } catch (e) {
      if (alive.current) setSavedError(e instanceof Error ? e.message : 'Unable to update saved videos. Refresh to retry.');
    } finally { locked.current = false; if (alive.current) setMutating(false); }
  }
  function open(video: ListenVideo) {
    try { void Linking.openURL(videoUrl(video.id)).catch(() => Alert.alert('Unable to open YouTube')); }
    catch { Alert.alert('Unable to open YouTube'); }
  }
  const result = feed?.category === category ? feed.result : undefined;
  const rows = savedOnly ? saved : result?.videos ?? [];
  const chip = (label: string, onPress: () => void, selected = false, disabled = false, key = label) =>
    <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected, disabled }} disabled={disabled}
      onPress={onPress} style={[styles.chip, selected && styles.selected, disabled && { opacity: .55 }]}>
      <Text style={{ color: selected ? '#fff' : '#35235e', fontWeight: '600' }}>{label}</Text>
    </Pressable>;
  return <View style={[styles.panel, { backgroundColor: dark ? '#17142b' : '#fff' }]}>
    <Text accessibilityRole="header" style={[styles.title, { color }]}>{savedOnly ? 'Saved videos' : 'YouTube Videos'}</Text>
    {!savedOnly && <>
      <View style={styles.row}>{categories.map(t => chip(t.label, () => select(t.id), category === t.id, false, t.id))}</View>
      <Text style={{ color }}>English videos · latest eligible upload per creator · ranked by views. The search prioritizes the last 72 hours and expands to seven days when needed.</Text>
    </>}
    {chip('Refresh', () => { void sync(); refresh(n => n + 1); }, false, (loading && !savedOnly) || mutating)}
    {loading && !savedOnly && <Text accessibilityLiveRegion="polite" style={{ color }}>Loading videos…</Text>}
    {savedLoading && <Text accessibilityLiveRegion="polite" style={{ color }}>Syncing saved videos…</Text>}
    {!savedOnly && !!error && <Text accessibilityRole="alert" style={{ color }}>{error}</Text>}
    {!!savedError && <Text accessibilityRole="alert" style={{ color }}>{savedError} Refresh to retry.</Text>}
    {!savedOnly && !!result && !!videoStatus(result) && <Text style={{ color }}>{videoStatus(result)}</Text>}
    {savedOnly && !savedLoading && !savedError && !rows.length && <Text style={{ color }}>Save a video from Daily Picks to find it here.</Text>}
    {rows.map(video => {
      const bookmarked = saved.some(row => row.id === video.id);
      return <View key={video.id} style={[styles.panel, { backgroundColor: dark ? '#292342' : '#f3efff' }]}>
        <Text style={{ color, fontWeight: '700', fontSize: 18 }}>{video.title}</Text>
        <Text style={{ color }}>{video.channel} · {new Date(video.publishedAt).toLocaleDateString()} · {video.views.toLocaleString()} views</Text>
        <View style={styles.row}>
          {chip('Watch on YouTube ↗', () => open(video), true)}
          {chip(bookmarked ? 'Remove bookmark' : 'Bookmark', () => void toggle(video), bookmarked, mutating || savedLoading || !!savedError)}
        </View>
      </View>;
    })}
  </View>;
}
const styles = StyleSheet.create({
  panel: { padding: 16, gap: 12, borderRadius: 22 },
  title: { fontSize: 24, fontWeight: '800' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 46, paddingHorizontal: 13, borderRadius: 16, justifyContent: 'center', backgroundColor: '#e7e0ff' },
  selected: { backgroundColor: '#5431c5' },
});
