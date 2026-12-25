import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { getApi } from './api';
import { discoveryLanguages, topics, type DiscoveryData, type InterestSources } from './listen-discovery';
import { customLimit, isCustom, newCustomTopic, sourceList, suggestionRequest, topicLabel } from './listen-custom-topics';

type Draft = { websites: string; keywords: string };
const empty = { websites: '', keywords: '' };
type Field = keyof Draft;
export function ListenInterestEditor({ data, busy, color, apply }: {
  data: DiscoveryData; busy: boolean; color: string;
  apply: (interests: string[], language: string, sources: InterestSources[]) => void;
}) {
  const [interests, setInterests] = useState(data.interests.filter(id => id !== 'india'));
  const [language, setLanguage] = useState(data.language);
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => Object.fromEntries(
    (data.interestSources ?? []).map(r => [r.id, { websites: r.urls.join('\n'), keywords: r.keywords.join('\n') }])));
  const [name, setName] = useState(''), [error, setError] = useState('');
  const [pending, setPending] = useState(''), [choices, setChoices] = useState<Record<string, string[]>>({});
  const lock = useRef(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const custom = interests.filter(isCustom);
  function add() {
    try {
      setError('');
      const id = newCustomTopic(name, interests, topics);
      setInterests(prev => [...prev, id]); setName('');
      setDrafts(prev => ({ ...prev, [id]: empty }));
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not add interest.'); }
  }
  function edit(id: string, field: Field, value: string) {
    setDrafts(prev => ({ ...prev, [id]: { ...(prev[id] ?? empty), [field]: value } }));
  }
  function remove(id: string) {
    setInterests(prev => prev.filter(value => value !== id));
    setDrafts(prev => { const next = { ...prev }; delete next[id]; return next; });
    setChoices(prev => { const next = { ...prev }; delete next[id + ':websites']; delete next[id + ':keywords']; return next; });
  }
  async function suggest(id: string, field: Field) {
    if (lock.current || busy) return;
    lock.current = true; const key = id + ':' + field; setPending(key); setError('');
    try {
      const result = await getApi().post<{ suggestions: string[] }>('/api/listen/profile', suggestionRequest(id, field), { timeoutMs: 60000 });
      if (alive.current) setChoices(prev => ({ ...prev, [key]: result.suggestions }));
    } catch (e) { if (alive.current) setError(e instanceof Error ? e.message : 'Suggestions unavailable. Enter your own choices.'); }
    finally { lock.current = false; if (alive.current) setPending(''); }
  }
  function accept(id: string, field: Field, suggestion: string) {
    try {
      const rows = sourceList((drafts[id] ?? empty)[field] + '\n' + suggestion);
      edit(id, field, rows.join('\n')); setError('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Too many entries.'); }
  }
  function save() {
    try {
      setError('');
      const sources = custom.map(id => ({ id, urls: sourceList((drafts[id] ?? empty).websites), keywords: sourceList((drafts[id] ?? empty).keywords) }));
      apply(interests, language, sources);
    } catch (e) { setError(e instanceof Error ? e.message : 'Check your sources.'); }
  }
  const disabled = busy || !!pending;
  function chip(label: string, press: () => void, active = false, key = label, off = disabled) {
    return <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: active, disabled: off }}
      disabled={off} onPress={press} style={[styles.chip, active && styles.selected, off && { opacity: .6 }]}>
      <Text style={{ color: active ? 'white' : '#35235e', fontWeight: '600' }}>{label}</Text>
    </Pressable>;
  }
  return <View style={{ gap: 12 }}>
    <Text style={{ color, fontWeight: '700' }}>Built-in topics</Text>
    <View style={styles.row}>{topics.map(t => chip(t.label, () => setInterests(ids => ids.includes(t.id) ? ids.filter(id => id !== t.id) : [...ids, t.id]), interests.includes(t.id), t.id))}</View>
    <Text style={{ color, fontWeight: '700' }}>Custom interests ({custom.length}/{customLimit})</Text>
    <TextInput value={name} onChangeText={setName} editable={!disabled && custom.length < customLimit}
      maxLength={60} accessibilityLabel="Custom interest name" placeholder="e.g. Pro basketball" placeholderTextColor="#74668e" style={styles.input} />
    {chip('Add custom interest', add, true, 'add', disabled || custom.length >= customLimit || !name.trim())}
    {custom.map(id => <View key={id} style={styles.rule}>
      <Text style={{ color, fontWeight: '700', fontSize: 18 }}>{topicLabel(id)}</Text>
      {(['websites','keywords'] as const).map(field => {
        const key = id + ':' + field;
        return <View key={key} style={{ gap: 8 }}>
          <Text style={{ color }}>{field === 'websites' ? 'Websites' : 'Keywords'} (up to 10, one per line)</Text>
          <TextInput multiline autoCapitalize="none" autoCorrect={false} editable={!disabled}
            accessibilityLabel={topicLabel(id) + ' ' + field} value={(drafts[id] ?? empty)[field]} maxLength={field === 'websites' ? 2570 : 1010}
            placeholder={field === 'websites' ? 'espn.com/nba' : 'NBA, Lakers, Warriors'} placeholderTextColor="#74668e"
            style={[styles.input, { minHeight: 72, textAlignVertical: 'top' }]} onChangeText={value => edit(id, field, value)} />
          {chip(pending === key ? 'Finding suggestions…' : 'AI suggest ' + field, () => void suggest(id, field), false, key)}
          <View style={styles.row}>{(choices[key] ?? []).map(value => chip('+ ' + value, () => accept(id, field, value), false, value))}</View>
        </View>;
      })}
      {chip('Remove ' + topicLabel(id), () => remove(id))}
    </View>)}
    <Text style={{ color }}>Article language (YouTube picks are English only)</Text>
    <View style={styles.row}>{discoveryLanguages.map(l => chip(l, () => setLanguage(l), language === l))}</View>
    {!!error && <Text accessibilityRole="alert" style={{ color }}>{error}</Text>}
    {chip('Save interests', save, true, 'save', disabled || !interests.length)}
  </View>;
}
const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  rule: { padding: 12, gap: 10, borderWidth: 1, borderColor: '#a79ac8', borderRadius: 16 },
  chip: { minHeight: 46, paddingHorizontal: 13, justifyContent: 'center', borderRadius: 16, backgroundColor: '#e7e0ff' },
  selected: { backgroundColor: '#5431c5' },
  input: { padding: 12, minHeight: 48, borderRadius: 12, backgroundColor: '#f3eeff', color: '#35235e', borderWidth: 1, borderColor: '#b5a6dc' },
});
