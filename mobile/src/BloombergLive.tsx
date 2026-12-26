import Constants from 'expo-constants';
import { useEffect, useState } from 'react';
import { Alert, AppState, Linking, Pressable, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { getApiUrl } from './config';

const fallback = 'https://www.youtube.com/channel/UCIALMKvObZNtJ6AmdCLP7Lg/live';

function Broadcast() {
  const [html, setHtml] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => { setFailed(true); controller.abort(); }, 35000);
    async function load() {
      const url = new URL('/api/listen/bloomberg', getApiUrl()).href;
      const res = await fetch(url, { credentials: 'omit', signal: controller.signal });
      if (!res.ok || res.url !== url || !res.headers.get('content-type')?.startsWith('text/html')) throw Error();
      const text = await res.text();
      if (!controller.signal.aborted) setHtml(text);
    }
    void load().catch(() => { if (!controller.signal.aborted) setFailed(true); }).finally(() => clearTimeout(timeout));
    return () => { clearTimeout(timeout); controller.abort(); };
  }, []);
  const packageID = Constants.expoConfig?.android?.package ?? 'com.pinslots.nexdo';
  if (failed || !html) return <Text style={{ color: '#fff', backgroundColor: '#090912', padding: 16 }}>
    {failed ? 'Live playback unavailable. Try YouTube.' : 'Checking live coverage…'}
  </Text>;
  return <View style={{ width: '100%', aspectRatio: 16 / 9, minHeight: 210 }}>
    <WebView source={{ html, baseUrl: 'https://' + packageID.toLowerCase() + '/' }}
      allowsFullscreenVideo allowsInlineMediaPlayback mediaPlaybackRequiresUserAction
      allowFileAccess={false} mixedContentMode="never" scrollEnabled={false}
      onError={() => setFailed(true)} />
  </View>;
}

export function BloombergLive({ dark, onWatch }: { dark: boolean; onWatch?: () => void }) {
  const [open, setOpen] = useState(false);
  const accent = dark ? '#c2b6ff' : '#4526ab';
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => { if (state === 'background') setOpen(false); });
    return () => sub.remove();
  }, []);
  return <View style={{ padding: 12, gap: 10, backgroundColor: dark ? '#292342' : '#f3efff', borderRadius: 18 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Text accessibilityRole="header" style={{ flex: 1, fontSize: 18, fontWeight: '700', color: dark ? '#fff' : '#20143d' }}>Bloomberg Live</Text>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }}
        onPress={() => { if (!open) onWatch?.(); setOpen(!open); }}
        style={{ paddingHorizontal: 16, minHeight: 44, justifyContent: 'center', borderRadius: 14, backgroundColor: '#5431c5' }}>
        <Text style={{ color: '#fff', fontWeight: '700' }}>{open ? 'Close' : 'Watch'}</Text>
      </Pressable>
    </View>
    {open && <Broadcast />}
    <Text accessibilityRole="link" style={{ color: accent, paddingVertical: 6 }}
      onPress={() => void Linking.openURL(fallback).catch(() => Alert.alert('Unable to open YouTube'))}>
      Bloomberg Television on YouTube ↗
    </Text>
  </View>;
}
