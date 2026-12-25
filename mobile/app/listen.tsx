import { ListenWaveform } from '../src/ListenWaveform';
import { ReaderPanel, loadReading } from '../src/ReaderPanel';
import { useReader } from '../src/use-reader';
import { ListenStations } from '../src/ListenStations';
import { Discovery } from '../src/Discovery';
import { listenTabs } from '../src/android-listen-tabs';
import { useEffect, useRef, useState } from 'react';
import { Alert, useColorScheme, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAudioPlayer, useAudioPlayerStatus, setAudioModeAsync } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import { randomUUID } from 'expo-crypto';
import Storage from '@react-native-async-storage/async-storage';
import { getApi } from '../src/api';
import { useMe } from '../src/query/useMe';

type Episode = {
  id: string;
  title: string;
  sourceUrl?: string | null;
  language: string;
  format: string;
  position: number;
  parts: { ready: boolean }[];
};
const path = '/api/listen';
const podcastLimit = 20;
const audio = (owner: string, id: string) =>
  new File(Paths.document, 'listen-' + encodeURIComponent(owner) + '-' + encodeURIComponent(id) + '.mp3');
const time = (s: number) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
function cacheRows(key: string, rows: Episode[]) {
  return Storage.setItem(
    key,
    JSON.stringify(
      rows.map(({ id, title, sourceUrl, language, format, position, parts }) => ({
        id,
        title,
        sourceUrl,
        language,
        format,
        position,
        parts: parts.map((p) => ({ ready: p.ready })),
      })),
    ),
  );
}
function Choice({ items, value, set }: { items: string[]; value: string; set: (s: string) => void }) {
  return (
    <View style={styles.row}>
      {items.map((label) => (
        <Pressable
          key={label}
          accessibilityRole="button"
          accessibilityState={{ selected: label === value }}
          onPress={() => set(label)}
          style={[styles.choice, label === value && styles.button]}
        >
          <Text style={label === value ? styles.white : styles.ink}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}
function Player({
  episode,
  owner,
  update,
  close,
}: {
  episode: Episode;
  owner: string;
  update: (position: number) => void;
  close: () => void;
}) {
  const player = useAudioPlayer(audio(owner, episode.id).uri);
  const status = useAudioPlayerStatus(player);
  const start = useRef(false),
    last = useRef(episode.position);
  const [rate, setRate] = useState('1×');
  const posKey = 'listen-position:' + owner + ':' + episode.id;
  useEffect(() => {
    if (status.isLoaded && !start.current) {
      start.current = true;
      void Storage.getItem(posKey)
        .then((v) => {
          const at = Number(v ?? episode.position);
          if (at > 0 && at < player.duration) return player.seekTo(at);
        })
        .catch(() => {});
    }
  }, [player, status.isLoaded, posKey, episode.position]);
  useEffect(() => {
    if (!status.isLoaded || !start.current) return;
    if (status.didJustFinish && last.current === 0) return;
    const position = status.didJustFinish ? 0 : status.currentTime;
    if (!status.didJustFinish && (!position || Math.abs(last.current - position) < (status.playing ? 10 : 1)))
      return;
    last.current = position;
    update(position);
    void Storage.setItem(posKey, String(position)).catch(() => {});
    void getApi()
      .post(path, { action: 'progress', id: episode.id, position })
      .then(async () => {
        if ((await Storage.getItem(posKey)) === String(position)) await Storage.removeItem(posKey);
      })
      .catch(() => {});
  }, [status.currentTime, status.didJustFinish, status.isLoaded, status.playing, posKey, episode.id, update]);
  useEffect(
    () => () => {
      void setAudioModeAsync({ shouldPlayInBackground: false }).catch(() => {});
    },
    [],
  );
  async function toggle() {
    try {
      if (player.playing) {
        player.pause();
        return;
      }
      await setAudioModeAsync({
        playsInSilentMode: true,
        shouldPlayInBackground: true,
        interruptionMode: 'doNotMix',
      });
      try {
        player.setActiveForLockScreen(
          true,
          { title: episode.title, artist: 'NexDo Listen' },
          { showSeekForward: true, showSeekBackward: true },
        );
      } catch {
        /* Some devices lack media controls. */
      }
      if (player.currentTime >= player.duration) await player.seekTo(0);
      player.play();
    } catch {
      Alert.alert('Playback unavailable', 'Try opening the episode again.');
    }
  }
  return (
    <View style={[styles.card, { backgroundColor: '#191333', alignItems: 'center' }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close podcast player" onPress={() => {player.pause(); close();}} style={{alignSelf:'flex-end',padding:10}}><Ionicons name="close" size={24} color="white"/></Pressable>
      <Text style={styles.white}>NOW LISTENING · {episode.language}</Text>
      <Text style={[styles.title, { color: 'white', textAlign: 'center' }]}>{episode.title}</Text>
      <ListenWaveform playing={status.playing}/>
      <Text style={styles.white}>
        {time(status.currentTime)} / {time(status.duration)}
      </Text>
      <View style={styles.row}>
        <Pressable
          style={[styles.choice, { backgroundColor: '#30254b' }]}
          onPress={() => player.seekTo(Math.max(0, player.currentTime - 15))}
        >
          <Text style={styles.white}>−15s</Text>
        </Pressable>
        <Pressable style={styles.button} disabled={!status.isLoaded} onPress={toggle}>
          <Text style={styles.white}>{status.playing ? 'Pause' : 'Play'}</Text>
        </Pressable>
        <Pressable
          style={[styles.choice, { backgroundColor: '#30254b' }]}
          onPress={() => player.seekTo(Math.min(player.duration, player.currentTime + 30))}
        >
          <Text style={styles.white}>+30s</Text>
        </Pressable>
      </View>
      <Choice
        value={rate}
        items={['1×', '1.25×', '1.5×', '2×']}
        set={(v) => {
          player.setPlaybackRate(parseFloat(v));
          setRate(v);
        }}
      />
      <Text style={styles.white}>AI voices · Use hands-free controls while driving.</Text>
    </View>
  );
}
export default function Listen() {
  const me = useMe();
  return me.data ? <Library key={me.data.id} owner={me.data.id} /> : <Text>Loading your account…</Text>;
}
function Library({ owner }: { owner: string }) {
  const dark=useColorScheme()==='dark';
  const reader=useReader(loadReading);
  useEffect(()=>{if(reader.active)view.current?.scrollTo({y:0,animated:true});},[reader.active]);
  const [items, setItems] = useState<Episode[]>([]),
    [current, setCurrent] = useState<Episode>(),
    [busy, setBusy] = useState(''),
    [deleting, setDeleting] = useState(''),
    [pdf, setPdf] = useState<File>(),
    [articleUrl, setArticleUrl] = useState(''),
    [language, setLanguage] = useState('English'),
    [format, setFormat] = useState('Two-host podcast'),
    [minutes, setMinutes] = useState('5'),
    [focus, setFocus] = useState(''),
    [depth, setDepth] = useState('Balanced');
  const [tab,setTab]=useState('Discover');
  const [librarySection,setLibrarySection]=useState('Podcasts');
  const key = 'listen-library:' + owner;
  const view = useRef<ScrollView>(null),
    alive = useRef(true);
  const request = useRef('');
  const deletingRef = useRef(false);
  function show(err: unknown) {
    Alert.alert('NexDo Listen', err instanceof Error ? err.message : 'Please try again.');
  }
  useEffect(() => {
    alive.current = true;
    getApi()
      .get<Episode[]>(path)
      .then((rows) => {
        if (!alive.current) return;
        setItems(rows);
        return cacheRows(key, rows);
      })
      .catch(async () => {
        const saved = await Storage.getItem(key);
        if (alive.current && saved) setItems(JSON.parse(saved));
      })
      .catch(show);
    return () => {
      alive.current = false;
    };
  }, [key]);
  async function choose() {
    if (busy || deletingRef.current || items.length >= podcastLimit) return;
    try {
      const picked = await File.pickFileAsync({ mimeTypes: ['application/pdf'] });
      if (picked.canceled) return;
      if (!picked.result.size || picked.result.size > 4194304) throw Error('Choose a PDF up to 4 MB.');
      request.current = randomUUID();
      setPdf(picked.result);
      setArticleUrl('');
    } catch (err) {
      show(err);
    }
  }
  async function run(episode?: Episode) {
    if (busy || deletingRef.current || (!episode && items.length >= podcastLimit)) return;
    try {
      setBusy(episode ? 'Preparing podcast…' : pdf ? 'Reading your PDF…' : 'Reading your article…');
      let e = episode;
      if (!e && (pdf || articleUrl.trim())) {
        const data = new FormData();
        if (pdf) data.append('pdf', { uri: pdf.uri, name: 'source.pdf', type: 'application/pdf' } as unknown as Blob);
        else {
          const input = articleUrl.trim();
          if (!/^https?:\/\/[^\s]+$/i.test(input)) throw Error('Enter a public webpage URL beginning with https://.');
          data.append('url', input);
        }
        for (const [k, v] of Object.entries({
          requestId: request.current,
          language,
          format,
          minutes,
          focus,
          depth,
        }))
          data.append(k, v);
        if(!alive.current)return;
        e = await getApi().post<Episode>(path, data, { timeoutMs: 125000 });
        setPdf(undefined);
        setArticleUrl('');
      }
      while (e && alive.current) {
        const item = e;
        setItems((prev) => [item, ...prev.filter((p) => p.id !== item.id)]);
        if (item.parts.every((p) => p.ready)) {
          setBusy('Saving for offline playback…');
          const file = audio(owner, item.id);
          if (!file.exists) {
            const bytes = await getApi().requestBytes(path + '?audio=' + encodeURIComponent(item.id));
            if (!bytes || !bytes.mime.startsWith('audio/')) throw Error('Unable to download audio.');
            file.write(bytes.base64, { encoding: 'base64' });
          }
          await cacheRows(key, [item, ...items.filter((p) => p.id !== item.id)]);
          reader.close();
          setCurrent(item);
          view.current?.scrollTo({ y: 0 });
          break;
        }
        setBusy(
          'Recording section ' + (item.parts.filter((p) => p.ready).length + 1) + ' of ' + item.parts.length,
        );
        e = await getApi().post<Episode>(path, { id: item.id, action: 'next' }, { timeoutMs: 70000 });
      }
    } catch (err) {
      show(err);
    } finally {
      setBusy('');
    }
  }
  function confirmDelete(e: Episode) {
    if (busy || deletingRef.current) return;
    Alert.alert('Delete podcast?', 'Permanently delete “' + e.title + '”, its transcript and audio from NexDo? This cannot be undone.', [
      {text:'Cancel',style:'cancel'},
      {text:'Delete',style:'destructive',onPress:()=>void remove(e)},
    ]);
  }
  async function remove(e: Episode) {
    if (busy || deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(e.id);
    try {
      await getApi().post(path,{action:'delete',id:e.id});
      setCurrent(current=>current?.id===e.id?undefined:current);
      const remaining=items.filter(item=>item.id!==e.id);
      setItems(remaining);
      try {
        // Update the account's offline library and delete the local MP3 as well.
        const results = await Promise.allSettled([
          cacheRows(key,remaining),
          Storage.removeItem('listen-position:'+owner+':'+e.id),
          Promise.resolve().then(()=>{ const file=audio(owner,e.id); if(file.exists) file.delete(); }),
        ]);
        if (results.some(result=>result.status==='rejected')) throw new Error('Offline cleanup incomplete');
      } catch {
        Alert.alert('Podcast deleted','The server copy was deleted, but this device could not clear all offline data.');
      }
    } catch (err) {
      show(err);
    } finally {
      deletingRef.current=false;
      setDeleting('');
    }
  }
  async function forget(e: Episode) {
    try {
      const file = audio(owner, e.id);
      if (current?.id === e.id) setCurrent(undefined);
      if (file.exists) file.delete();
      await Storage.removeItem('listen-position:' + owner + ':' + e.id);
      setItems([...items]);
    } catch (err) {
      show(err);
    }
  }
  const {station,transport}=reader;
  return (
    <View style={{flex:1}}>
    <ScrollView
      ref={view}
      style={{ backgroundColor: dark && tab==='Stations' ? '#151325' : '#f6f5ff' }}
      contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 80 }}
    >
      {current && !reader.active && (
        <Player
          key={current.id}
          episode={current}
          owner={owner}
          close={()=>setCurrent(undefined)}
          update={(position) =>
            setItems((rows) => rows.map((r) => (r.id === current.id ? { ...r, position } : r)))
          }
        />
      )}
      <View style={{flexDirection:'row',flexWrap:'wrap',padding:4,borderRadius:17,backgroundColor:'#eeeafa'}}>
        {listenTabs.map(label=><Pressable key={label} accessibilityRole="tab" accessibilityState={{selected:tab===label}} onPress={()=>setTab(label)}
          style={{flexGrow:1,minWidth:76,minHeight:46,alignItems:'center',justifyContent:'center',borderRadius:14,backgroundColor:tab===label?'#5634ce':'transparent'}}>
          <Text style={{textAlign:'center',fontSize:13,fontWeight:'600',color:tab===label?'white':'#382a68'}}>{label==='Discover'?'Daily Picks':label}</Text>
        </Pressable>)}
      </View>
      <ReaderPanel reader={reader}/>
      {tab==='My Library' && <Choice items={['Podcasts','Saved stories','Saved stations','Saved videos']} value={librarySection} set={setLibrarySection}/>}
      {(tab==='Stations'||(tab==='My Library'&&librarySection==='Saved stations'))&&<ListenStations reader={reader} library={tab==='My Library'} owner={owner}/>}
      {tab==='My AI Radio' && <Discovery radioOnly reader={reader} owner={owner}/>}
      {tab==='Discover' && <Discovery reader={reader} owner={owner} seeLineup={()=>setTab('My AI Radio')}/>} 
      {tab==='Create' && <View style={[styles.card, { backgroundColor: '#ebe5ff' }]}>
        <Text style={styles.ink}>AI AUDIO STUDIO</Text>
        <Text style={styles.title}>Don’t just read it.{'\n'}Listen to it.</Text>
        <Pressable disabled={!!busy || !!deleting || items.length >= podcastLimit} onPress={choose} style={styles.button}>
          <Text style={styles.white}>{pdf?.name ?? 'Choose PDF · up to 4 MB'}</Text>
        </Pressable>
        <Text style={styles.ink}>Add a webpage or article</Text>
        <TextInput accessibilityLabel="Webpage URL" placeholder="https://example.com/article" placeholderTextColor="#675985" style={[styles.choice, styles.ink]} value={articleUrl} autoCapitalize="none" autoCorrect={false} keyboardType="url" maxLength={2048} editable={!busy && !deleting && items.length < podcastLimit} onChangeText={value => {setArticleUrl(value);setPdf(undefined);request.current=randomUUID();}} />
        {!!(pdf || articleUrl.trim()) && (
          <>
            <Choice items={['English', 'Spanish', 'Tamil', 'Hindi']} value={language} set={setLanguage} />
            <Choice
              items={['Two-host podcast', 'Executive briefing', 'Deep dive', 'Single narrator']}
              value={format}
              set={setFormat}
            />
            <Text style={styles.ink}>Target minutes</Text>
            <Choice items={['2', '5', '10']} value={minutes} set={setMinutes} />
            <Text style={styles.ink}>Level of detail</Text>
            <Choice items={['Simple', 'Balanced', 'Expert']} value={depth} set={setDepth} />
            <TextInput
              placeholder="Optional focus"
              placeholderTextColor="#675985"
              style={[styles.choice, styles.ink]}
              maxLength={300}
              value={focus}
              onChangeText={setFocus}
            />
            <Text style={styles.ink}>
              {pdf ? 'NexDo extracts and screens PDF text on its server before sending permitted text to OpenAI. The raw PDF is not sent to OpenAI.' : 'NexDo retrieves the public webpage and sends extracted text to OpenAI. The source URL is saved with the episode.'} NexDo stores the script and audio. Uses voice minutes. Up to 3 episodes daily.
            </Text>
            <Pressable disabled={!!busy || !!deleting || items.length >= podcastLimit} style={styles.button} onPress={() => run()}>
              <Text style={styles.white}>Generate podcast</Text>
            </Pressable>
          </>
        )}
      </View>}
      {!!busy && (
        <Text accessibilityLiveRegion="polite" style={styles.ink}>
          {busy}
        </Text>
      )}
      {((tab==='My Library'&&librarySection==='Podcasts')||tab==='Create') && <>
      <View style={styles.libraryHeader}><Text style={styles.title}>Podcast library</Text><Text style={styles.ink}>{items.length} / {podcastLimit}</Text></View>
      {items.length >= podcastLimit && <Text style={styles.ink}>Library full. Delete a podcast before creating another.</Text>}
      {items.map((e) => (
        <View style={styles.card} key={e.id}>
          <View style={styles.libraryHeader}>
            <Text style={[styles.ink,{flex:1}]}>{e.title}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={'Delete '+e.title} accessibilityHint="Permanently deletes the podcast" disabled={!!busy || !!deleting} onPress={()=>confirmDelete(e)} style={styles.deleteButton}>
              <Ionicons name="trash-outline" size={23} color="#b4233b"/>
            </Pressable>
          </View>
          <Text style={styles.ink}>
            {e.language} · {e.format}
          </Text>
          {e.sourceUrl && /^https?:\/\//i.test(e.sourceUrl) && <Pressable accessibilityRole="link" onPress={() => {void Linking.openURL(e.sourceUrl!).catch(show);}}><Text style={styles.ink}>Open original article</Text></Pressable>}
          <Pressable disabled={!!busy || !!deleting} onPress={() => run(e)} style={styles.button}>
            <Text style={styles.white}>
              {audio(owner, e.id).exists
                ? 'Open offline player'
                : e.parts.every((p) => p.ready)
                  ? 'Download & listen'
                  : 'Resume generation'}
            </Text>
          </Pressable>
          {audio(owner, e.id).exists && (
            <Pressable disabled={!!busy || !!deleting} onPress={() => forget(e)}>
              <Text style={styles.ink}>Remove offline copy</Text>
            </Pressable>
          )}
        </View>
      ))}
      </>}
      {tab==='My Library' && (librarySection==='Saved stories'||librarySection==='Saved videos') && <Discovery key={librarySection} library libraryVideos={librarySection==='Saved videos'} reader={reader} owner={owner}/>}
    </ScrollView>
    {station?.channelId&&transport&&<View style={{backgroundColor:'#30225c',padding:14,paddingBottom:24,flexDirection:'row',alignItems:'center'}}>
      <Pressable accessibilityRole="button" onPress={()=>view.current?.scrollTo({y:0,animated:true})} style={{flex:1,minHeight:44}}>
        <Text style={{fontWeight:'700',color:'white'}}>{station.mode}</Text>
        <Text style={{color:'#e0d5ff'}}>Story {station.index+1} of {station.items.length}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={transport.playing?'Pause station':'Resume station'} style={{padding:11}} onPress={transport.toggle}>
        <Ionicons name={transport.playing?'pause':'play'} color="white" size={24}/>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={station.index+1===station.items.length?'Finish station':'Next story'} style={{padding:11}} onPress={reader.next}>
        <Ionicons name="play-skip-forward" color="white" size={24}/>
      </Pressable>
    </View>}
    </View>
  );
}
const styles = StyleSheet.create({
  libraryHeader:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:10},
  deleteButton:{width:44,height:44,alignItems:'center',justifyContent:'center',backgroundColor:'#fff1f2',borderRadius:12},
  card: { padding: 20, borderRadius: 24, gap: 15, backgroundColor: 'white' },
  title: { fontWeight: '800', fontSize: 25, color: '#251844' },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  choice: {
    padding: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#c2b4fa',
    backgroundColor: '#f3eeff',
    justifyContent: 'center',
    minHeight: 46,
  },
  button: {
    backgroundColor: '#6035e8',
    padding: 16,
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 24,
  },
  white: { color: 'white', fontWeight: '600' },
  ink: { color: '#36245b', fontWeight: '600' },
});
