import AsyncStorage from '@react-native-async-storage/async-storage';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useEffect, useState, useRef } from 'react';
import { ScrollView, View, TextInput, Pressable, AppState, Alert, Switch, ActivityIndicator } from 'react-native';
import { Text } from '../../components/Text';
import { useTheme } from '../../theme';
import { getApi } from '../../api';
import { useSession } from '../../store/session';
import type { GroceryList as List, GroceryItem as Item, TripInsights } from '../../api/shopping';
import { MomentSheet } from '../moments/components';
import { shoppingStore, useShopping } from './store';
import { CATEGORIES } from './model';
import { VoiceSheet } from './VoiceSheet';
import { useAccessibilityTextSize } from '../wellness/useAccessibilityTextSize';

export type Panel = 'Buy again' | 'Recipes' | 'Budget & cart' | 'Family' | 'In store';
const money = (v: number) => '$' + (v / 100).toFixed(2);
export function totals(list: List, estimates: Record<string, number>) {
  let cart = 0,
    left = 0,
    missing = 0,
    estimated = 0;
  for (const item of list.items) {
    const price = item.priceCents ?? estimates[item.id];
    if (price == null) {
      missing++;
      continue;
    }
    if (item.priceCents == null) estimated++;
    const [n, d = '1'] = item.quantity.split('/');
    const q = Number(n) / Number(d);
    const value = Math.round(price * (q > 0 && q <= 10000 ? q : 1));
    if (item.checked) cart += value;
    else left += value;
  }
  return { cart, left, total: cart + left, missing, estimated };
}
function Link({ label, action, disabled = false }: { label: string; action: () => void; disabled?: boolean }) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={action}
      style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 6, opacity: disabled ? 0.45 : 1 }}
    >
      <Text style={{ fontWeight: '600', fontSize: 16, color: colors.link }}>{label}</Text>
    </Pressable>
  );
}
async function family(id: string, input: object) {
  await getApi().post('/api/shopping', { operation: 'family', id, input });
  await shoppingStore.getState().refresh();
}
export function Invitations() {
  const invites = useShopping((s) => s.invites);
  const { colors } = useTheme();
  return (
    <>
      {invites?.map((i) => (
        <View key={i.id}>
          <Text style={{ color: colors.ink }}>
            {i.name} invited you to {i.title} · {i.role === 'edit' ? 'Can edit' : 'View only'}
          </Text>
          <View style={{ flexDirection: 'row' }}>
            {['Accept', 'Decline'].map((a) => (
              <Link
                key={a}
                label={a}
                action={() => void family(i.id, { action: a.toLowerCase() }).catch((e) => Alert.alert(e.message))}
              />
            ))}
          </View>
        </View>
      ))}
    </>
  );
}

type Patch = Pick<Item, 'id' | 'name' | 'size' | 'brand' | 'barcode' | 'checked'> & {
  original: string;
  checkChanged: boolean;
  newQuantity: string;
};
type Props = {
  list: List;
  panel: Panel | null;
  open: (p: Panel | null) => void;
  update: (l: List) => void;
  save: (l: List) => void;
  complete: () => void;
  removed: () => void;
  pendingChanged: (value: boolean) => void;
  blocked: boolean;
  share: () => void;
};
export function TripTools({ list, panel, open, update, save, complete, removed, blocked, share, pendingChanged }: Props) {
  const { colors: c } = useTheme();
  const uid = useSession((s) => s.profile?.id);
  const key = 'shopping.cart.' + uid + '.' + list.id;
  const orderKey = 'shopping.order.' + uid + '.' + (list.storePlaceId || list.storeName || list.id);
  const [history, setHistory] = useState<TripInsights>({ estimates: {}, suggestions: [], spending: 0 });
  const [error, fail] = useState('');
  const [notice, notify] = useState('');
  const [offline, setOffline] = useState(!!list.offline);
  const [pending, setPending] = useState<Patch[]>([]);
  useEffect(() => {
    pendingChanged(pending.length > 0);
  }, [pending, pendingChanged]);
  const [ready, setReady] = useState(false);
  const [sync, setSync] = useState(0);
  const [awake, setAwake] = useState(false);
  const [expanded, expand] = useState(false);
  const [order, setOrder] = useState<string[]>([...CATEGORIES]);
  const latest = useRef(list);
  latest.current = list;
  const owner = !list.role || list.role === 'owner';
  const canEdit = list.role !== 'view' && !list.completedAt;
  const shopping = panel === 'In store';
  const [text, setText] = useState('');
  const [voice, setVoice] = useState(false);
  const [servings, setServings] = useState(4);
  const [edit, setEdit] = useState(true);
  const [rows, setRows] = useState<Item[]>([]);
  const [selected, select] = useState<string[]>([]);
  const [budget, setBudget] = useState('');
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [dietary, setDietary] = useState('');
  const [cuisine, setCuisine] = useState('');
  const [listed, setListed] = useState<string[]>([]);
  const perServing = useRef(new Map<string, number>());
  const session = useRef(0);
  function clearRecipe() {
    setRows([]);
    select([]);
    setListed([]);
    fail('');
  }
  const [busy, setBusy] = useState(false);
  const [base, setBase] = useState(list.revision);
  const due = history.suggestions.filter((i) => i.due);
  const close = () => open(null);
  const row = { flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'space-between' as const, gap: 6 };
  const card = { padding: 14, backgroundColor: c.surface, borderRadius: 18, gap: 6 };
  const label = { color: c.ink, fontSize: 17, fontWeight: '600' as const };
  const input = {
    backgroundColor: c.backgroundElevated,
    borderRadius: 12,
    padding: 12,
    color: c.ink,
    fontSize: 16,
    minHeight: 46,
  };
  const hint = { color: c.secondary, fontSize: 14 };
  const productIds = list.items.map((i) => i.id + (i.chosenOffer?.id ?? '')).join(',');
  useEffect(() => {
    if (!uid) return;
    let active = true;
    void Promise.all([AsyncStorage.getItem(key), AsyncStorage.getItem(orderKey)])
      .then(([q, o]) => {
        if (!active) return;
        if (q) {
          setPending(JSON.parse(q));
          open('In store');
        }
        if (o) setOrder(JSON.parse(o));
        setReady(true);
      })
      .catch(() => fail('Could not load offline edits.'));
    return () => {
      active = false;
    };
  }, [key, orderKey]);
  useEffect(() => {
    if (!uid || list.completedAt) return;
    let active = true;
    void Promise.resolve()
      .then(() => getApi().post<TripInsights>('/api/shopping', { operation: 'insights', id: list.id }))
      .then((h) => {
        if (active) setHistory(h);
      })
      .catch(() => {
        if (active && panel === 'Buy again') fail('Reconnect to load purchases.');
      });
    return () => {
      active = false;
    };
  }, [uid, list.id, productIds, panel === 'Buy again']);
  useEffect(() => {
    if (!ready || !uid || blocked || list.completedAt) return;
    let active = true,
      timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (AppState.currentState === 'background') {
        timer = setTimeout(poll, 5000);
        return;
      }
      try {
        const result = pending.length
          ? await getApi().post<{ list: List }>('/api/shopping', { operation: 'cart', id: list.id, input: pending })
          : await getApi().get<{ list?: List; removed?: boolean }>(
              '/api/shopping?watch=' +
                encodeURIComponent(list.id) +
                '&revision=' +
                (list.members && !list.offline ? list.revision : -1),
            );
        if (!active || latest.current.revision !== list.revision || shoppingStore.getState().busy) return;
        if ('removed' in result && result.removed) {
          removed();
          return;
        }
        setOffline(false);
        if (result.list) {
          const next = result.list;
          if (next.alerts && next.changes?.[0]?.message.startsWith('added ') && next.changes[0].revision > list.revision)
            notify(next.changes[0].actor + ' ' + next.changes[0].message);
          if (pending.length) {
            await AsyncStorage.removeItem(key);
            if (!active) return;
            setPending([]);
            fail('');
          }
          update(next);
          shoppingStore.setState((s) => ({ lists: s.lists.map((l) => (l.id === next.id ? next : l)) }));
        }
      } catch (e) {
        if (!active) return;
        const err = e as { status?: number; message: string };
        setOffline(!err.status);
        if (err.status === 403) {
          await AsyncStorage.removeItem(key);
          removed();
          return;
        }
        if (err.status) fail(err.message);
      } finally {
        if (active) timer = setTimeout(poll, shopping ? 4000 : 12000);
      }
    };
    timer = setTimeout(poll, pending.length ? 350 : 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key, ready, blocked, list.revision, list.members != null, list.completedAt, pending, sync, shopping]);
  useEffect(() => {
    if (awake && shopping) {
      void activateKeepAwakeAsync('shopping').catch(() => setAwake(false));
      return () => {
        void deactivateKeepAwake('shopping');
      };
    }
  }, [awake, shopping]);
  useEffect(() => {
    setText('');
    fail('');
    session.current++;
    setDietary('');
    setCuisine('');
    setListed([]);
    setBase(list.revision);
    const items = panel === 'Buy again' ? history.suggestions : [];
    setRows(items);
    select(items.filter((i) => i.due).map((i) => i.id));
    setBudget(list.budgetCents ? String(list.budgetCents / 100) : '');
    setPrices(Object.fromEntries(list.items.map((i) => [i.id, i.priceCents == null ? '' : String(i.priceCents / 100)])));
  }, [panel, panel === 'Buy again' ? history : null]);
  function patch(i: Item, checked: boolean, newQuantity: string) {
    const { id, name, size, brand, barcode } = i;
    const next = [
      ...pending.filter((p) => p.id !== id),
      {
        id,
        name,
        size,
        brand,
        barcode,
        checked,
        checkChanged: checked !== i.checked || !!pending.find((p) => p.id === id)?.checkChanged,
        original: pending.find((p) => p.id === id)?.original ?? i.quantity,
        newQuantity,
      },
    ];
    setPending(next);
    void AsyncStorage.setItem(key, JSON.stringify(next)).catch(() =>
      fail('Could not save edits locally. Keep this screen open.'),
    );
  }
  const shown = {
    ...list,
    items: list.items.map((i) => {
      const p = pending.find((x) => x.id === i.id);
      return p ? { ...i, checked: p.checked, quantity: p.newQuantity } : i;
    }),
  };
  const estimates = { ...history.estimates, ...history.deals };
  const { cart, left, total, missing, estimated } = totals(shown, estimates);
  const limit = list.budgetCents;
  const checked = shown.items.filter((i) => i.checked);
  const largeText = useAccessibilityTextSize();
  const priceDetails = `${missing} unpriced excluded · ${estimated} estimated from history or offers`;
  const summary = (compact = false) => (
    <View style={[card, compact && { paddingVertical: 8, gap: 3 }]}>
      <View style={row}>
        <Text style={label}>Estimated total</Text>
        <Text style={{ ...label, color: limit && total > limit ? c.danger : c.link }}>
          {money(total)}
          {limit ? ' / ' + money(limit) : ' ›'}
        </Text>
      </View>
      {!!limit && (
        <>
          <View style={{ height: 6, backgroundColor: c.separator, borderRadius: 4 }}>
            <View
              style={{
                height: 6,
                borderRadius: 4,
                width: (Math.min(1, total / limit) * 100 + '%') as `${number}%`,
                backgroundColor: total > limit ? c.danger : c.link,
              }}
            />
          </View>
          <Text style={hint}>
            {money(Math.abs(limit - total))} {total > limit ? 'over' : 'under'} budget
          </Text>
        </>
      )}
      <Text style={hint}>
        In cart {money(cart)} · Left {money(left)}
      </Text>
      {!!(missing || estimated) && (
        <Text
          style={[hint, compact && { fontSize: 13, lineHeight: 17 }]}
          numberOfLines={compact && !largeText ? 1 : undefined}
          adjustsFontSizeToFit={compact && !largeText}
          minimumFontScale={0.85}
          accessibilityLabel={priceDetails}
        >
          {compact ? `${missing} unpriced · ${estimated} estimated` : priceDetails}
        </Text>
      )}
    </View>
  );
  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    fail('');
    try {
      await task();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const change = (input: object) =>
    void run(async () => {
      await family(list.id, input);
      setSync((s) => s + 1);
      setText('');
    });
  const review = () =>
    void run(async () => {
      const current = session.current;
      const result = await getApi().post<{ items: Item[]; alreadyListed?: string[] }>('/api/shopping/recommendations', {
        consent: true, dietary, cuisine,
        prompt: text,
        servings,
        listName: list.title,
        itemNames: list.items.map((i) => i.name),
      }, { timeoutMs: 40000 });
      if (current !== session.current) return;
      clearRecipe();
      setListed(result.alreadyListed ?? []);
      if (!result.items?.length) {
        if (!result.alreadyListed?.length) fail('No ingredients found. Try another dish or recipe.');
        return;
      }
      perServing.current = new Map(result.items.map(i => [i.id, Number(i.quantity) / servings]));
      setRows(result.items);
      select(result.items.map((i) => i.id));
    });
  function apply() {
    if (list.revision !== base) {
      fail('List changed. Reopen to review the latest items.');
      return;
    }
    if (panel === 'Budget & cart') {
      if ([budget, ...Object.values(prices)].some((s) => s && !/^\d{1,6}(\.\d{1,2})?$/.test(s)) || (budget && +budget === 0)) {
        fail('Enter valid dollar amounts, for example 3.50.');
        return;
      }
      save({
        ...list,
        budgetCents: budget ? Math.round(+budget * 100) : null,
        items: list.items.map((i) => ({ ...i, priceCents: prices[i.id] ? Math.round(+prices[i.id] * 100) : null })),
      });
    } else {
      const add = rows.filter((i) => selected.includes(i.id));
      if (add.some((i) => !i.quantity.trim()) || list.items.length + add.length > 300) {
        fail('Check quantities and the 300 item limit.');
        return;
      }
      save({ ...list, items: [...list.items, ...add] });
    }
    close();
  }
  function group(items: Item[]) {
    return items.map((i) => (
      <View key={i.id} style={row}>
        <Pressable
          disabled={!ready || !canEdit}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: i.checked }}
          onPress={() => patch(i, !i.checked, i.quantity)}
          style={{ flex: 1, minHeight: 60, justifyContent: 'center' }}
        >
          <Text style={{ ...label, fontSize: 20, color: i.checked ? c.secondary : c.ink }}>
            {i.checked ? '☑' : '◯'} {i.name}
          </Text>
          <Text style={hint}>
            {i.quantity} {i.size} {i.priceCents != null ? money(i.priceCents) + ' each' : ''}
          </Text>
        </Pressable>
        {canEdit && Number.isInteger(+i.quantity) && (
          <>
            <Link label="−" disabled={!ready || +i.quantity <= 1} action={() => patch(i, i.checked, String(+i.quantity - 1))} />
            <Link
              label="＋"
              disabled={!ready || +i.quantity >= 10000}
              action={() => patch(i, i.checked, String(+i.quantity + 1))}
            />
          </>
        )}
      </View>
    ));
  }
  return (
    <>
      <Pressable onPress={() => open('Budget & cart')} accessibilityRole="button">
        {summary(true)}
      </Pressable>
      {!!notice && <Link label={notice + '  ×'} action={() => notify('')} />}
      {offline && <Link label="Offline · Retry sync" action={() => setSync((v) => v + 1)} />}
      {!!pending.length && !shopping && (
        <Link label={pending.length + ' pending · Resume shopping'} action={() => open('In store')} />
      )}
      {canEdit && due.length > 0 && <Link label={due.length + ' staples due · Buy again'} action={() => open('Buy again')} />}
      {panel && (
        <MomentSheet visible title={panel} onRequestClose={close} left={{ title: 'Close', onPress: close }}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 80 }}>
            {!!error && <Text style={{ color: c.danger }}>{error}</Text>}
            {shopping && (
              <>
                <Text style={label}>
                  {checked.length} of {list.items.length} in cart
                </Text>
                {summary()}
                <View style={row}>
                  <Text style={hint}>Keep screen awake</Text>
                  <Switch value={awake} onValueChange={setAwake} />
                </View>
                {(offline || pending.length > 0) && (
                  <Link
                    label={(offline ? 'Offline · ' : '') + pending.length + ' pending · Retry'}
                    action={() => setSync((v) => v + 1)}
                  />
                )}
                {!!pending.length && !!error && (
                  <Link
                    label="Discard pending edits"
                    action={() =>
                      Alert.alert('Discard cart edits?', undefined, [
                        { text: 'Cancel' },
                        {
                          text: 'Discard',
                          onPress: () => {
                            void AsyncStorage.removeItem(key);
                            setPending([]);
                            fail('');
                          },
                        },
                      ])
                    }
                  />
                )}
                {order.map((cat, index) => {
                  const items = shown.items.filter((i) => !i.checked && i.category === cat);
                  return items.length ? (
                    <View key={cat} style={card}>
                      <View style={row}>
                        <Text style={label}>
                          {cat} · {items.length}
                        </Text>
                        {index > 0 && (
                          <Link
                            label="Move first"
                            action={() => {
                              const next = [cat, ...order.filter((o) => o !== cat)];
                              setOrder(next);
                              void AsyncStorage.setItem(orderKey, JSON.stringify(next));
                            }}
                          />
                        )}
                      </View>
                      {group(items)}
                    </View>
                  ) : null;
                })}
                <Link label={'In cart · ' + checked.length + (expanded ? ' ⌃' : ' ⌄')} action={() => expand(!expanded)} />
                {expanded && group(checked)}
                {owner && (
                  <Link
                    label="Complete Shopping"
                    disabled={offline || !!pending.length || blocked}
                    action={() => {
                      close();
                      complete();
                    }}
                  />
                )}
              </>
            )}
            {panel === 'Family' && (
              <>
                {owner && (
                  <View style={card}>
                    <Text style={label}>Invite a NexDo member</Text>
                    <Text style={hint}>
                      They’ll see an invitation in My Lists. Editors can change items included in scheduled emails.
                    </Text>
                    <TextInput
                      style={input}
                      value={text}
                      onChangeText={setText}
                      placeholder="Verified email"
                      placeholderTextColor={c.secondary}
                      keyboardType="email-address"
                      autoCapitalize="none"
                    />
                    <View style={row}>
                      <Text style={label}>{edit ? 'Can edit' : 'View only'}</Text>
                      <Switch value={edit} onValueChange={setEdit} />
                    </View>
                    <Link
                      label="Send invitation"
                      disabled={busy || !text.trim()}
                      action={() => change({ action: 'invite', email: text, role: edit ? 'edit' : 'view' })}
                    />
                    <Link
                      label="Share text or read-only link"
                      action={() => {
                        close();
                        share();
                      }}
                    />
                  </View>
                )}
                {list.members?.map((m) => (
                  <View key={m.id} style={card}>
                    <Text style={label}>
                      {m.name} · {m.role === 'owner' ? 'Owner' : m.role === 'edit' ? 'Can edit' : 'View only'}
                      {m.accepted ? '' : ' · Pending'}
                    </Text>
                    {owner && m.role !== 'owner' && (
                      <View style={row}>
                        <Link
                          label={m.role === 'edit' ? 'Make viewer' : 'Make editor'}
                          action={() => change({ action: 'role', target: m.id, role: m.role === 'edit' ? 'view' : 'edit' })}
                        />
                        <Link label="Remove" action={() => change({ action: 'remove', target: m.id })} />
                      </View>
                    )}
                  </View>
                ))}
                <View style={row}>
                  <Text style={hint}>Alerts while this list is open</Text>
                  <Switch value={list.alerts ?? true} onValueChange={(alerts) => change({ action: 'alerts', alerts })} />
                </View>
                <Text style={label}>Recent activity</Text>
                {list.changes?.map((x) => (
                  <Text key={x.revision} style={hint}>
                    {x.actor} {x.message}
                  </Text>
                ))}
              </>
            )}
            {panel === 'Budget & cart' && (
              <>
                {summary()}
                <Text style={hint}>Recorded this month · {money(history.spending)}</Text>
                {!!history.savings && (
                  <Text style={hint}>Potential savings · {money(history.savings)} (one per selected offer)</Text>
                )}
                <Text style={label}>Trip budget ($)</Text>
                <TextInput
                  style={input}
                  editable={owner}
                  placeholder="No limit"
                  placeholderTextColor={c.secondary}
                  keyboardType="decimal-pad"
                  value={budget}
                  onChangeText={setBudget}
                />
                <Text style={label}>Unit prices ($)</Text>
                {list.items.map((i) => (
                  <View key={i.id} style={row}>
                    <Text style={{ ...label, flex: 1 }}>
                      {i.name} × {i.quantity}
                    </Text>
                    <TextInput
                      accessibilityLabel={i.name + ' unit price'}
                      style={{ ...input, width: 116 }}
                      editable={canEdit}
                      keyboardType="decimal-pad"
                      placeholderTextColor={c.secondary}
                      placeholder={estimates[i.id] != null ? '~' + money(estimates[i.id]) : 'Add price'}
                      value={prices[i.id] ?? ''}
                      onChangeText={(v) => setPrices({ ...prices, [i.id]: v })}
                    />
                  </View>
                ))}
                {canEdit && <Link label="Save prices" disabled={offline || blocked} action={apply} />}
              </>
            )}
            {panel === 'Recipes' && (
              <View style={card}>
                <TextInput
                  multiline
                  editable={!busy}
                  maxLength={4000}
                  style={input}
                  placeholderTextColor={c.secondary}
                  placeholder="Dish name, recipe text or public URL"
                  value={text}
                  onChangeText={(v) => {
                    setText(v);
                    clearRecipe();
                  }}
                />
                <View style={row}>
                  <Link label="Dictate" disabled={busy} action={() => setVoice(true)} />
                  <Text style={label}>{servings} servings</Text>
                  {[-1, 1].map((d) => (
                    <Link
                      key={d}
                      label={d < 0 ? '−' : '＋'}
                      disabled={busy || servings + d < 1 || servings + d > 12}
                      action={() => {
                        const next = servings + d;
                        setServings(next);
                        setRows(rows.map(i => {
                          const amount = perServing.current.get(i.id);
                          return amount ? {...i, quantity: String(Math.max(0.0001, +(amount * next).toFixed(4)))} : i;
                        }));
                      }}
                    />
                  ))}
                </View>
                <TextInput editable={!busy} style={input} placeholderTextColor={c.secondary}
                  placeholder="Cuisine or region (optional)" value={cuisine} maxLength={100}
                  onChangeText={v => { setCuisine(v); clearRecipe(); }} />
                <TextInput editable={!busy} style={input} placeholderTextColor={c.secondary}
                  placeholder="Dietary preferences (optional)" value={dietary} maxLength={200}
                  onChangeText={v => { setDietary(v); clearRecipe(); }} />
                <Text style={hint}>Tap Generate ingredients to share this dish, recipe or link, servings and preferences with OpenAI for this request only. Review before adding.</Text>
                {busy ? <ActivityIndicator accessibilityLabel="Generating ingredients" /> :
                  <Link label="Generate ingredients" disabled={!text.trim()} action={review} />}
                {!!listed.length && <Text style={hint}>Already on your list: {listed.join(', ')}</Text>}
                {!!rows.length && <Text style={hint}>Review ingredients · Check labels for allergens. Numeric quantities scale with servings.</Text>}
                {voice && (
                  <VoiceSheet
                    visible
                    onClose={() => setVoice(false)}
                    onAdd={(items) => {
                      setText(items.map((i) => i.name).join(', '));
                      clearRecipe();
                    }}
                  />
                )}
              </View>
            )}
            {(panel === 'Buy again' || panel === 'Recipes') && (
              <>
                {panel === 'Buy again' && <Link label={'Due only · ' + due.length} action={() => select(due.map((i) => i.id))} />}
                {panel === 'Buy again' && !rows.length && <Text style={hint}>No new items from completed trips.</Text>}
                {!!rows.length && (
                  <>
                    <Link
                      label={selected.length === rows.length ? 'Clear all' : 'Select all'}
                      action={() => select(selected.length === rows.length ? [] : rows.map((i) => i.id))}
                    />
                    {rows.map((i) => (
                      <View key={i.id} style={{ ...card, ...row }}>
                        <Pressable
                          style={{ flex: 1 }}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: selected.includes(i.id) }}
                          onPress={() =>
                            select(selected.includes(i.id) ? selected.filter((id) => id !== i.id) : [...selected, i.id])
                          }
                        >
                          <Text style={label}>
                            {selected.includes(i.id) ? '☑' : '◯'} {i.brand} {i.name}
                          </Text>
                          <Text style={hint}>
                            {i.size}{' '}
                            {i.days != null
                              ? i.days + ' days ago' + (i.interval ? ' · every ' + i.interval + ' days' : '')
                              : selected.includes(i.id)
                                ? 'Tap if you have it'
                                : 'Have it'}
                          </Text>
                        </Pressable>
                        <TextInput
                          accessibilityLabel={i.name + ' quantity'}
                          value={i.quantity}
                          maxLength={40}
                          style={{ ...input, width: 72 }}
                          onChangeText={(quantity) => {
                            const n = Number(quantity);
                            if (Number.isFinite(n) && n > 0) perServing.current.set(i.id, n / servings);
                            else perServing.current.delete(i.id);
                            setRows(rows.map((r) => (r.id === i.id ? { ...r, quantity } : r)));
                          }}
                        />
                      </View>
                    ))}
                    <Link
                      label={'Add ' + selected.length + ' to list'}
                      disabled={!selected.length || blocked || offline}
                      action={apply}
                    />
                  </>
                )}
              </>
            )}
          </ScrollView>
        </MomentSheet>
      )}
    </>
  );
}
