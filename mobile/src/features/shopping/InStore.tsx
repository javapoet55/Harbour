import Ionicons from '@expo/vector-icons/Ionicons';
import { requireOptionalNativeModule } from 'expo';
import { requestRecordingPermissionsAsync } from 'expo-audio';
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useRef, useState, type ReactNode, type ComponentProps } from 'react';
import { type DimensionValue, AppState, Image, Keyboard, Modal, Pressable, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { GroceryItem as Item, GroceryList } from '../../api/shopping';
import { Text } from '../../components/Text';
import { useTheme } from '../../theme';
import { GROCERY_ASSETS } from './components';
import { useTranscriptionConsent } from './device';
import { amountLabel, groceryAsset } from './model';

const emerald = '#007448';
const icons: Record<string, ComponentProps<typeof Ionicons>['name']> = {
  Produce: 'leaf-outline', 'Dairy & Eggs': 'water-outline',
  Bakery: 'cafe-outline', Frozen: 'snow-outline', Drinks: 'wine-outline', Household: 'home-outline',
};
type Recognizer = { listen(): Promise<string>; stop(): Promise<void> };

function useListSearch() {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState('');
  const session = useRef(0);
  const active = useRef<Recognizer | null>(null);
  function stop() {
    session.current++;
    void active.current?.stop().catch(() => {});
    active.current = null;
    setListening(false);
    setError('');
  }
  useEffect(() => {
    const observer = AppState.addEventListener('change', state => { if (state === 'background') stop(); });
    return () => { observer.remove(); stop(); };
  }, []);
  async function toggle(receive: (text: string) => void) {
    if (listening) return stop();
    Keyboard.dismiss();
    setError('');
    const id = ++session.current;
    setListening(true);
    try {
      await useTranscriptionConsent.getState().hydrate();
      if (id !== session.current) return;
      if (!useTranscriptionConsent.getState().enabled) {
        setError('Enable shopping transcription in Settings or type your search.');
        return;
      }
      const mic = requireOptionalNativeModule<Recognizer>('NexdoVoice');
      if (!mic) throw new Error();
      const permission = await requestRecordingPermissionsAsync();
      if (id !== session.current) return;
      if (!permission.granted) {
        setError('Allow microphone access or type your search.');
        return;
      }
      active.current = mic;
      const text = (await mic.listen()).trim().replace(/[.?!]+$/, '');
      if (!text) throw new Error();
      if (id === session.current) receive(text);
    } catch {
      if (id === session.current) setError('Could not hear a search. Try again or type your search.');
    } finally {
      if (id === session.current) {
        active.current = null;
        setListening(false);
      }
    }
  }
  return { listening, error, stop, toggle };
}

function Photo({ item }: { item: Item }) {
  const [failed, setFailed] = useState<string | null>();
  const asset = groceryAsset(item.name);
  const local = /chicken thigh/i.test(item.name) ? require('../../../assets/grocery/instore-chicken.png')
    : /garlic/i.test(item.name) ? require('../../../assets/grocery/instore-garlic.png')
    : asset ? GROCERY_ASSETS[asset] : null;
  const source = item.imageData && failed !== item.imageData ? { uri: 'data:image/jpeg;base64,' + item.imageData } : local;
  return source ? (
    <Image source={source} resizeMethod="resize" resizeMode="contain" accessible={false} onError={() => setFailed(item.imageData)}
      style={{ width: /^\d+$/.test(item.quantity) ? 70 : 90, maxWidth: '40%', height: 72, borderRadius: 10 }} />
  ) : (
    <View testID={'placeholder-' + item.id} style={[styles.tile, { width: '19%', height: 58 }]}>
      <Ionicons name="basket-outline" size={30} color={emerald} />
    </View>
  );
}

type Props = {
  list: GroceryList; order: string[]; canEdit: boolean; canFinish: boolean;
  awake: boolean; setAwake: (value: boolean) => void;
  subtotal: string; summary: ReactNode; children: ReactNode;
  close: () => void; finish?: () => void; moveFirst: (category: string) => void;
  patch: (item: Item, checked: boolean, quantity: string) => void;
};

function matching(items: Item[], query: string) {
  const fold = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const terms = fold(query).trim().split(/\s+/);
  return items.filter(item => {
    const text = fold([item.name, item.category, item.brand, item.barcode].join(' '));
    return terms.every(term => text.includes(term));
  });
}

export function InStore({ list, order, awake, setAwake, close, finish, canEdit, canFinish, moveFirst, subtotal, summary, patch, children }: Props) {
  const { scheme, colors } = useTheme();
  const dark = scheme === 'dark';
  const green = dark ? '#8AEAC0' : emerald;
  const surface = dark ? '#18251F' : '#FFFFFF';
  const base = dark ? '#0C1511' : '#EDF1F5';
  const [query, setQuery] = useState('');
  const [cart, setCart] = useState(false);
  const [menu, setMenu] = useState<'more' | 'details' | null>(null);
  const [typing, setTyping] = useState(false);
  const voice = useListSearch();
  const scroll = useRef<ScrollView>(null);
  function search(text: string) {
    setQuery(text);
    const results = matching(list.items, text);
    if (!text) setCart(false);
    else if (results.length && !results.some(i => i.checked === cart)) setCart(results[0].checked);
    scroll.current?.scrollTo({ y: 0, animated: false });
  }
  function show(panel: 'more' | 'details') {
    Keyboard.dismiss();
    voice.stop();
    setMenu(panel);
  }
  const count = list.items.filter(i => i.checked).length;
  const progress = Math.round(count * 100 / Math.max(list.items.length, 1)) + '%';
  const results = matching(list.items, query);
  const checked = results.filter(i => i.checked).length;
  const visible = results.filter(i => i.checked === cart);
  const categories = [...new Set([...order, ...visible.map(i => i.category)])].filter(cat => visible.some(i => i.category === cat));
  const title = { color: colors.ink, fontSize: 17, fontWeight: '700' as const };
  const pill = [styles.pill, { backgroundColor: surface + 'BB' }];

  function itemRow(item: Item) {
    const n = Number(item.quantity);
    return (
      <View key={item.id} style={[styles.row, { minHeight: 86, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.separator }]}>
        <Pressable style={[styles.row, { flex: 1, minHeight: 76 }]} disabled={!canEdit}
          accessibilityRole="checkbox" accessibilityLabel={item.name + ' ' + amountLabel(item)}
          accessibilityState={{ checked: item.checked, disabled: !canEdit }}
          onPress={() => patch(item, !item.checked, item.quantity)}>
          <Photo item={item} />
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={title}>{item.name}</Text>
            <Text style={{ color: colors.secondary, fontSize: 16 }}>{amountLabel(item)}</Text>
          </View>
        </Pressable>
        {canEdit && Number.isInteger(n) && n >= 1 && n <= 10000 && (
          <View style={[styles.row, { backgroundColor: colors.separator, borderRadius: 20, height: 32, gap: 0 }]}>
            <View style={{position:'absolute', left:44, width:StyleSheet.hairlineWidth, height:20, backgroundColor:colors.secondary}}/>
            {[-1, 1].map(delta => (
              <Pressable key={delta} accessibilityRole="button" disabled={n + delta < 1 || n + delta > 10000}
                accessibilityLabel={(delta < 0 ? 'Decrease ' : 'Increase ') + item.name} style={styles.icon}
                onPress={() => patch(item, item.checked, String(n + delta))}>
                <Ionicons name={delta < 0 ? 'remove' : 'add'} color={colors.ink} size={20} />
              </Pressable>
            ))}
          </View>
        )}
        <Pressable accessible={false} disabled={!canEdit} style={styles.icon} onPress={() => patch(item, !item.checked, item.quantity)}>
          <Ionicons name={item.checked ? 'checkbox' : 'square-outline'} size={34} color={green} />
        </Pressable>
      </View>
    );
  }

  return (
    <Modal visible onRequestClose={() => menu ? setMenu(null) : close()} animationType="slide">
      <LinearGradient colors={[dark ? '#114833' : '#C7F9E6', base, base]} locations={[0, 0.34, 1]} style={{flex: 1}}>
        <SafeAreaView style={{ flex: 1 }} edges={['left', 'right', 'top']}>
          <View style={[styles.row, {justifyContent: 'space-between', paddingHorizontal: 19, paddingVertical: 6}]}>
            <Pressable accessibilityRole="button" onPress={close} style={pill}><Text style={[title, {color: green}]}>Close</Text></Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="More options" onPress={() => show('more')} style={pill}>
              <Ionicons name="ellipsis-horizontal" size={23} color={green}/>
            </Pressable>
          </View>
          <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" stickyHeaderIndices={[1]} contentContainerStyle={{paddingHorizontal: 12, paddingBottom: 12}}>
            <View style={[styles.row, {alignItems:'flex-end', paddingHorizontal: 8, minHeight: typing ? 0 : 155, display: typing ? 'none' : 'flex'}]}>
              <View style={{flex: 1, gap: 9}}>
                <Text style={[title, {fontSize: 43, letterSpacing: -1.5}]} adjustsFontSizeToFit numberOfLines={1}>In store</Text>
                <Text style={[title,{fontSize: 20}]} adjustsFontSizeToFit numberOfLines={1}>{count} of {list.items.length} in cart</Text>
                <View style={styles.row}>
                  <View style={{flex: 1, height: 9, backgroundColor: green + '38', borderRadius: 5}}>
                    <View style={{width: progress as DimensionValue, height: 9, backgroundColor: emerald, borderRadius: 5}} />
                  </View>
                  <Text style={{color: green, fontWeight: '600'}}>{progress}</Text>
                </View>
                <Pressable accessibilityRole="button" hitSlop={6} onPress={() => show('details')} style={[styles.row, {gap: 1}]}>
                  <Text numberOfLines={1} adjustsFontSizeToFit style={{color: green, fontWeight:'500', fontSize: 13, flexShrink: 1}}>{subtotal}</Text>
                  <Ionicons name="chevron-forward" size={13} color={green}/>
                </Pressable>
              </View>
              <Image source={require('../../../assets/grocery/instore-bag.png')} resizeMode="contain" accessible={false} style={{width:'39%', aspectRatio:1}}/>
            </View>
            <View style={{gap: 17, paddingVertical: 14, paddingHorizontal: 4, backgroundColor:base}}>
              <View style={[styles.row, {backgroundColor:surface, borderRadius: 28, paddingLeft: 16, paddingRight: 4}]}>
                <Ionicons name="search-outline" size={23} color={colors.secondary}/>
                <TextInput style={{flex: 1, minHeight: 46, color: colors.ink, fontSize: 18}} value={query} placeholder="Search your list"
                  returnKeyType="search" placeholderTextColor={colors.secondary} autoCorrect={false} onFocus={() => setTyping(true)}
                  onBlur={() => setTyping(false)} onChangeText={text => { voice.stop(); search(text); }}/>
                {!!query && <Pressable accessibilityRole="button" accessibilityLabel="Clear search" hitSlop={8} onPress={() => {voice.stop(); search('');}}>
                  <Ionicons name="close-circle" size={19} color={colors.secondary}/>
                </Pressable>}
                <Pressable style={styles.icon} accessibilityRole="button" accessibilityLabel={voice.listening ? 'Stop listening' : 'Search by voice'}
                  onPress={() => void voice.toggle(search)}>
                  <Ionicons name={voice.listening ? 'stop-circle' : 'mic-outline'} size={24} color={voice.listening ? green : colors.secondary}/>
                </Pressable>
              </View>
              {!!voice.error && <Text style={{color: colors.secondary}}>{voice.error}</Text>}
              <View style={[styles.row, {borderWidth: 2, borderColor:surface, borderRadius: 25, padding: 3}]}>
                {['To get (' + (results.length - checked) + ')', 'In cart (' + checked + ')'].map((label, index) => {
                  const selected = cart === !!index;
                  return <Pressable key={index} accessibilityRole="tab" accessibilityState={{selected}}
                    onPress={() => { Keyboard.dismiss(); setCart(!!index); scroll.current?.scrollTo({y: 0}); }}
                    style={[styles.pill,{flex:1, backgroundColor: selected ? emerald : 'transparent'}]}>
                    <Text style={[title,{color:selected ? '#fff' : colors.ink, fontWeight:'600'}]}>{label}</Text>
                  </Pressable>;
                })}
              </View>
            </View>
            {children}
            {!visible.length && <Text style={{textAlign:'center',color:colors.secondary}}>{query ? 'No matching items' : cart ? 'Your cart is empty' : 'All items in cart'}</Text>}
            {categories.map(cat => (
              <View key={cat} style={{backgroundColor:surface, borderRadius: 20, paddingHorizontal: 13, marginBottom: 12}}>
                <View style={[styles.row,{minHeight:57}]}>
                  <View style={styles.tile}>
                    {cat === 'Meat & Seafood' || cat === 'Other' ? (
                      <Image accessible={false} tintColor={green} style={{width: 27, height: 27}}
                        source={cat === 'Other' ? require('../../../assets/grocery/instore-bulb.png') : require('../../../assets/grocery/instore-meat.png')}/>
                    ) : <Ionicons name={icons[cat] ?? 'basket-outline'} color={green} size={24}/>}
                  </View>
                  <Text style={[title, {flex:1}]}>{cat}</Text>
                  <Pressable accessibilityRole="button" accessibilityLabel={'Move ' + cat + ' first'} style={[styles.row,{minHeight:44}]} onPress={() => moveFirst(cat)}>
                    <Ionicons name="arrow-up" size={18} color={green}/><Text style={{color:green, fontWeight:'500'}}>Move first</Text>
                  </Pressable>
                </View>
                {visible.filter(i => i.category === cat).map(itemRow)}
              </View>
            ))}
          </ScrollView>
          {finish && !typing && <SafeAreaView edges={['bottom']} style={{backgroundColor:surface}}>
            <Pressable accessibilityRole="button" disabled={!canFinish} onPress={finish} style={[styles.row, styles.finish, {opacity:canFinish ? 1 : 0.6}]}>
              <Ionicons name="cart-outline" size={25} color="#fff"/><Text style={[title,{fontSize:20,color:'#fff'}]}>Complete shopping</Text>
            </Pressable>
          </SafeAreaView>}
          {menu && <View style={StyleSheet.absoluteFill}>
            <Pressable style={StyleSheet.absoluteFill} accessibilityLabel="Dismiss options" onPress={() => setMenu(null)}/>
            <SafeAreaView pointerEvents="box-none">
              <View style={{backgroundColor:surface, margin:16, padding:16, borderRadius:18, elevation:10, gap:12}}>
                {menu === 'more' ? <>
                  <View style={styles.row}>
                    <Text style={{flex:1}}>Keep screen awake</Text>
                    <Switch accessibilityLabel="Keep screen awake" value={awake} onValueChange={setAwake}/>
                  </View>
                  <Pressable accessibilityRole="button" onPress={() => show('details')}><Text style={{color:green}}>Price details</Text></Pressable>
                </> : summary}
                <Pressable accessibilityRole="button" onPress={() => setMenu(null)}><Text style={{color:green}}>Done</Text></Pressable>
              </View>
            </SafeAreaView>
          </View>}
        </SafeAreaView>
      </LinearGradient>
    </Modal>
  );
}

const styles = StyleSheet.create({
  row: {flexDirection:'row',alignItems:'center', gap:7},
  pill: {minHeight:39, borderRadius:24, alignItems:'center',justifyContent:'center',paddingHorizontal:15},
  icon: {width:44,height:44,alignItems:'center',justifyContent:'center'},
  tile: {width:42,height:40,borderRadius:14,backgroundColor:'#26B76219',alignItems:'center',justifyContent:'center'},
  finish: {minHeight:52, backgroundColor:emerald, borderRadius:20, justifyContent:'center',marginHorizontal:14, marginVertical:8},
});
