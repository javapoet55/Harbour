import { Alert, View, Text, TextInput, Pressable, StyleSheet } from 'react-native';
import { topics, discoveryLanguages } from './listen-discovery';
import { lengths, examples, fields, fieldKeys, routines, profilePath, schedule, type Profile } from './radio-plan';
import type { Studio } from './use-studio';
import { getApi } from './api';
export const send = (body: object) => getApi().post<{ profile: Profile | null }>(profilePath, body);
export function Chip({
  title,
  press,
  active,
  disabled,
}: {
  title: string;
  press: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled, selected: active }}
      onPress={press}
      style={[ui.chip, active && { backgroundColor: '#a5f8df' }, disabled && { opacity: 0.5 }]}
    >
      <Text style={{ fontWeight: '700', color: active ? '#183346' : 'white' }}>{title}</Text>
    </Pressable>
  );
}
export function StudioPanel({ s, summary, matched }: { s: Studio; summary: string; matched?: number }) {
  const p = s.draft,
    custom = Number(s.custom);
  return (
    <View style={ui.group}>
      <Chip
        active
        title={s.profile ? 'Edit listening profile' : 'Tell NexDo what you want to hear'}
        press={s.edit}
      />
      {s.profile && (
        <Text style={ui.text}>
          {s.once ? 'Just this time' : 'My profile'} · {s.profile.focus || s.profile.topics.join(', ')}{' '}
          {s.once ? '' : schedule(s.profile, new Date())}
        </Text>
      )}
      {!!s.profile?.focus && matched === 0 && (
        <Text style={ui.text}>No direct keyword matches. Showing related topics.</Text>
      )}
      {s.once && <Chip title="End one-time mix" press={() => s.apply()} />}
      {s.opened && (
        <>
          <Text style={ui.text}>
            Type or use keyboard dictation. Preview shares this request and draft with OpenAI.
          </Text>
          <View style={ui.row}>
            {examples.map((v, i) => (
              <Chip
                key={v}
                title={['Voice AI', 'Medical research', '18-minute catch-up'][i]}
                press={() => s.write(v)}
              />
            ))}
          </View>
          <TextInput
            accessibilityLabel="Listening instructions"
            multiline
            placeholder="What do you want to hear?"
            placeholderTextColor="#625379"
            style={ui.input}
            value={s.prompt}
            maxLength={1200}
            onChangeText={s.write}
          />
          <View style={ui.row}>
            <Chip
              active
              title={s.busy ? 'Working…' : 'Preview with AI'}
              disabled={!s.valid || !s.prompt.trim() || s.busy}
              press={() => s.submit('preview')}
            />
            {!s.review && <Chip title="Edit manually" press={() => s.show(true)} />}
            <Chip title="Cancel" disabled={s.busy} press={() => s.open(false)} />
          </View>
          {s.review && (
            <>
              <Text style={ui.text}>Review your mix · Separate keywords with commas</Text>
              <View style={ui.row}>
                {topics.map((t) => (
                  <Chip
                    key={t.id}
                    title={t.label}
                    active={p.topics.includes(t.id)}
                    press={() =>
                      s.update({
                        topics: p.topics.includes(t.id)
                          ? p.topics.filter((id) => id !== t.id)
                          : [...p.topics, t.id],
                      })
                    }
                  />
                ))}
              </View>
              {fieldKeys.map((k) => (
                <View key={k}>
                  <Text style={ui.text}>{fields[k]}</Text>
                  <TextInput
                    accessibilityLabel={fields[k]}
                    maxLength={240}
                    value={p[k]}
                    style={ui.input}
                    onChangeText={(v) => s.update({ [k]: v })}
                  />
                </View>
              ))}
              <Text style={ui.text}>Original language</Text>
              <View style={ui.row}>
                {discoveryLanguages.map((v) => (
                  <Chip title={v} key={v} active={v === p.language} press={() => s.update({ language: v })} />
                ))}
              </View>
              {(['minutes', 'limit'] as const).map((k) => (
                <View key={k}>
                  <Text style={ui.text}>
                    {k === 'minutes' ? 'Minutes (1–60)' : 'Story limit (1–30)'} · Optional
                  </Text>
                  <TextInput
                    accessibilityLabel={k}
                    style={ui.input}
                    keyboardType="number-pad"
                    value={String(p[k] || '')}
                    onChangeText={(v) => s.update({ [k]: Number(v.replace(/\D/g, '')) })}
                  />
                </View>
              ))}
              <View style={ui.row}>
                {routines.map((v) => (
                  <Chip key={v} title={v} active={v === p.routine} press={() => s.update({ routine: v })} />
                ))}
              </View>
              {p.routine !== 'On demand' && (
                <>
                  <Text style={ui.text}>Local time (HH:mm)</Text>
                  <TextInput
                    style={ui.input}
                    accessibilityLabel="Local time"
                    value={p.time}
                    onChangeText={(time) => s.update({ time })}
                  />
                </>
              )}
              <Text style={ui.text}>AI briefs use your role, level, focus and style.</Text>
              {!s.valid && <Text style={ui.text}>Check topics, minutes, story limit and time.</Text>}
              <View style={ui.row}>
                <Chip disabled={!s.valid || s.busy} active title="Use once" press={() => s.apply(p)} />
                <Chip disabled={!s.valid || s.busy} title="Save daily profile" press={() => s.submit('save')} />
                {s.saved && (
                  <Chip
                    disabled={s.busy}
                    title="Clear profile"
                    press={() =>
                      Alert.alert('Clear saved listening profile?', undefined, [
                        { text: 'Cancel' },
                        { text: 'Clear', onPress: () => s.submit('clear') },
                      ])
                    }
                  />
                )}
              </View>
            </>
          )}
          {!!s.error && <Text style={ui.text}>{s.error}</Text>}
        </>
      )}
      <Text style={ui.text}>
        {s.daily ? 'Custom playlists use device voice. Choose a length to switch.' : 'How much time do you have?'}
      </Text>
      <View style={ui.row}>
        {lengths.map((n) => (
          <Chip
            title={n + ' min'}
            key={n}
            active={s.minutes === n}
            press={() => {
              s.change(n);
              s.input('');
            }}
          />
        ))}
        <TextInput
          accessibilityLabel="Custom minutes"
          keyboardType="number-pad"
          maxLength={2}
          style={[ui.input, { minWidth: 73 }]}
          placeholder="1–60"
          placeholderTextColor="#52457d"
          value={s.custom}
          onChangeText={s.input}
        />
        <Chip
          disabled={!Number.isInteger(custom) || custom < 1 || custom > 60}
          title="Set time"
          press={() => s.change(custom)}
        />
        {!!s.minutes && (
          <Chip
            title="Untimed"
            press={() => {
              s.change(0);
              s.input('');
            }}
          />
        )}
      </View>
      {!!summary && <Text style={ui.text}>{summary}. Timer includes pauses. Short mixes can end early.</Text>}
    </View>
  );
}
export const ui = StyleSheet.create({
  group: { gap: 10 },
  text: { color: 'white', fontWeight: '600', lineHeight: 21 },
  input: { color: '#211942', backgroundColor: '#fff', padding: 12, fontSize: 16, borderRadius: 13, minHeight: 46 },
  row: { flexDirection: 'row', gap: 7, flexWrap: 'wrap', alignItems: 'center' },
  chip: {
    padding: 12,
    minHeight: 46,
    justifyContent: 'center',
    borderRadius: 15,
    backgroundColor: '#ffffff24',
    maxWidth: '100%',
  },
});
