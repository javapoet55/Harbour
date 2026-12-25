import { Stations } from './radio-actions';
import { StudioPanel, send } from './Studio';
import { runtime } from './radio-plan';
import { useState, type ComponentProps } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { pickSubject } from './pick-art';
import { Text, View, Pressable, StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Storage from '@react-native-async-storage/async-storage';
import type { DiscoveryData } from './listen-discovery';
import type { Reader } from './use-reader';
import { counts, formats, styles, hints, topicName } from './listen-radio';
import { useRadio } from './use-radio';

function Action({
  title,
  press,
  selected,
  disabled = false,
}: {
  title: string;
  press: () => void;
  selected?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={press}
      style={[css.button, selected && { backgroundColor: '#a5f8df' }, disabled && { opacity: 0.5 }]}
    >
      <Text style={[css.white, { fontWeight: '700' }, selected && { color: '#142e39' }]}>{title}</Text>
    </Pressable>
  );
}
export function RadioCard({ data, reader, tune, compact=false, seeLineup }: { data: DiscoveryData; reader: Reader; tune: () => void; compact?:boolean; seeLineup?:()=>void }) {
  const s = useRadio(data, reader, Storage, send),
    [open, setOpen] = useState(true),
    [settings, configure] = useState(false);
  const lang = s.studio.profile?.language ?? data.language;
  if (reader.station) return null;
  return (
    <LinearGradient
      colors={['#21134a', '#4e2ca6', '#221646']}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={css.panel}
    >
      <View style={css.row}>
        <Text style={css.brand}>MY AI RADIO</Text>
        <View
          accessibilityElementsHidden
          style={{ flexDirection: 'row', alignItems: 'center', height: 34, gap: 3 }}
        >
          {Array.from({ length: 17 }, (_, i) => (
            <View
              key={i}
              style={{
                backgroundColor: i % 2 ? '#a5f8df' : '#c5aeff',
                height: 6 + Math.sin((Math.PI * i) / 16) * (12 + 15 * Math.cos(i * 1.28) ** 2),
                width: 3,
                borderRadius: 3,
              }}
            />
          ))}
        </View>
      </View>
      <Text accessibilityRole="header" style={[css.white, { fontSize: 30, fontWeight: '800' }]}>
        {s.title}
      </Text>
      <Text style={css.light}>
        {s.items.length
          ? s.studio.daily
            ? 'Two AI hosts · Up to 10 min' + (s.mode === 'Everyday' ? '' : ' · '+s.mode)
            : s.items.length +
              (s.items.length === 1 ? ' story' : ' stories') +
              ' · ' +
              (s.studio.minutes && s.format === 'article' ? 'Excerpts' : styles[s.format]) +
              ' · ' +
              (lang === 'Any language' ? 'Original languages' : lang)
          : 'No matching articles yet. Try more topics or another language.'}
      </Text>
      <View style={css.row}>
        {!!s.items.length && (
          <Action selected disabled={!s.ready} title={'▶  ' + (s.offset ? s.label : 'Play All')} press={() => s.play()} />
        )}
        {compact && seeLineup ? <Action title="See lineup" press={seeLineup}/> : <Pressable accessibilityRole="button" accessibilityState={{expanded:settings}} style={css.button} onPress={()=>configure(!settings)}>
          <Text style={css.white}>{settings?'Done':'Customize'}</Text>
        </Pressable>}
        {!s.items.length && <Action title="Interests" press={tune} />}
      </View>
      {s.studio.daily && !!s.items.length && <Text style={[css.light,{fontSize:12,lineHeight:17}]}>New mixes use voice minutes and send story text and preferences to OpenAI. Replays use saved audio.</Text>}
      {settings && <View style={{gap:12}}>
      <View style={css.row}>
        <Action title="Interests" press={tune} />
        <Action title="Daily Mix" selected={s.studio.daily} press={() => s.studio.setDaily(true)} />
        <Action title="Custom playlist" selected={!s.studio.daily} press={() => s.studio.setDaily(false)} />
      </View>
      {s.studio.daily && (
        <Text style={css.light}>
          Coral and Ash host one daily briefing in American English.
            {s.locked && ' Today’s lineup is set. Changes apply tomorrow or in a custom playlist.'}
        </Text>
      )}
      <StudioPanel s={s.studio} summary={s.summary} matched={s.matched} />
      <Stations s={s} />
      {!s.studio.daily && (
        <>
          <View style={css.row}>
            {formats.map((f) => (
              <Action
                key={f}
                title={s.studio.minutes && f === 'article' ? 'Excerpts' : styles[f]}
                selected={f === s.format}
                press={() => s.tune(s.count, f)}
              />
            ))}
          </View>
          <Text style={css.light}>
            {s.studio.minutes && s.format === 'article' ? 'Your device reads timed excerpts.' : hints[s.format]}
          </Text>
          {!s.studio.minutes && !s.studio.profile?.limit && (
            <View style={css.row}>
              <Text style={css.white}>Stories per mix</Text>
              {counts.map((n) => (
                <Action key={n} title={String(n)} selected={s.count === n} press={() => s.tune(n, s.format)} />
              ))}
            </View>
          )}
        </>
      )}
      </View>}
      {!compact && !!s.items.length && (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            onPress={() => setOpen(!open)}
            style={{ paddingVertical: 12 }}
          >
            <Text style={css.brand}>
              {s.finished ? 'Edition complete' : s.offset ? 'Resume' : 'First up'} · {s.items.length} {s.items.length === 1 ? 'story' : 'stories'} {open ? '−' : '+'}
            </Text>
          </Pressable>
          {s.items.map((item, i) =>
            !open && i !== (s.finished ? 0 : s.offset) ? null : (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                disabled={!s.ready}
                onPress={() => s.play(i)}
                style={{ padding: 10, gap: 10, flexDirection:'row',alignItems:'center',borderRadius: 14, backgroundColor: '#ffffff14' }}
              >
                <StoryCover subject={pickSubject(item)}/>
                <View style={{flex:1,gap:4}}><Text style={css.light}>
                  {i + 1} · {topicName(item.category)} · {item.publisher} · {item.language}
                  {s.plan[i] ? ' · ~' + runtime(s.plan[i].seconds) : ''}
                </Text>
                <Text style={[css.white, { fontSize: 17, fontWeight: '700' }]}>{item.title}</Text></View>
                <Ionicons name="play-circle-outline" size={27} color="#a5f8df"/>
              </Pressable>
            ),
          )}
        </>
      )}
    </LinearGradient>
  );
}
const coverIcons: Record<string, ComponentProps<typeof Ionicons>['name']> = {
  basketball:'basketball-outline',soccer:'football-outline',tennis:'tennisball-outline',baseball:'baseball-outline',
  ai:'sparkles-outline',chip:'hardware-chip-outline',phone:'phone-portrait-outline',software:'code-slash-outline',
  markets:'trending-up-outline',bank:'cash-outline',company:'business-outline',world:'globe-outline',
  space:'planet-outline',research:'flask-outline',medicine:'medkit-outline',fitness:'fitness-outline',
  school:'school-outline',travel:'airplane-outline',energy:'flash-outline',startup:'rocket-outline',news:'newspaper-outline',
};
function StoryCover({subject}:{subject:string}){
  return <LinearGradient colors={['#8760d7','#342b68']} style={{width:58,height:58,borderRadius:12,alignItems:'center',justifyContent:'center'}} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    <Ionicons name={coverIcons[subject]??'headset-outline'} color="#e6dcff" size={32}/>
  </LinearGradient>;
}
export function RadioControls({ reader: r }: { reader: Reader }) {
  const s = r.station!,
    [open, setOpen] = useState(false);
  return (
    <>
      {s.budget && (
        <Text style={css.white}>
          {s.budget.minutes} min · Ends by {new Date(s.budget.end).toLocaleTimeString()}
        </Text>
      )}
      <View style={css.row}>
        <Action title="Previous" disabled={!s.index} press={() => r.jump(s.index - 1)} />
        <Action title={s.index === s.items.length - 1 ? 'Finish' : 'Next story'} selected press={r.next} />
        {s.mode !== 'Driving' && <Action title="Lineup" press={() => setOpen(!open)} />}
      </View>
      {open &&
        s.items.map((item, i) => (
          <Action
            key={item.id}
            title={i + 1 + '. ' + item.title}
            disabled={i === s.index}
            press={() => r.jump(i)}
          />
        ))}
    </>
  );
}
const css = StyleSheet.create({
  panel: { padding: 18, gap: 12, borderRadius: 24 },
  row: { flexDirection: 'row', gap: 7, alignItems: 'center', flexWrap: 'wrap' },
  white: { color: '#fff' },
  light: { color: '#e3ddff', lineHeight: 20 },
  brand: { color: '#a5f8df', letterSpacing: 1, fontWeight: '800', marginRight: 'auto' },
  button: {
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderRadius: 20,
    minHeight: 48,
    minWidth: 43,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#ffffff20',
    maxWidth: '100%',
  },
});
