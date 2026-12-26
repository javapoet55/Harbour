import { LinearGradient } from 'expo-linear-gradient';
import { randomUUID } from 'expo-crypto';
import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Alert, Modal, Pressable, ScrollView, StyleSheet, TextInput, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { KeyboardAvoidingView, KeyboardAwareScrollView, NexdoTaskBackdrop, StickyFooter, TaskSymbol, Text } from '../../../src/components';
import { MonthCalendar } from '../../../src/components/MonthCalendar';
import { calendarKey } from '../../../src/lib/calendarDates';
import { serverTime } from '../../../src/lib/taskLabels';
import { startOfDay } from '../../../src/lib/taskQuery';
import { useCreateCalendarEvent } from '../../../src/query/useCalendar';
import { type ScheduleConflict } from '../../../src/query/useTasks';
import { useSession } from '../../../src/store/session';
import {
  androidChip,
  androidChipScroll,
  androidField,
  inputText,
  isAndroid,
  textStyles,
  useTheme,
} from '../../../src/theme';

export default function NewCalendarEvent() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  // `TaskCreationStyle` (RootView.swift:2190-2204). Its accent and input fill are NOT the app tint
  // and the grouped background: the accent is its own pair of literals, and the input fill is
  // `.tertiarySystemGroupedBackground`, which is #2C2C2E in dark mode where `groupedBackground` is
  // black. Both were visibly wrong here, the accent most of all at night.
  const accent = theme.scheme === 'dark' ? EDITOR_ACCENT_DARK : EDITOR_ACCENT_LIGHT;
  const inputFill = theme.scheme === 'dark' ? EDITOR_INPUT_DARK : EDITOR_INPUT_LIGHT;
  const profile = useSession((state) => state.profile);
  const zone = profile?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  // `start = now + 3600`, `end = now + 5400` (CalendarView.swift:509-510).
  const [mountedAt] = useState(() => Date.now());
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [location, setLocation] = useState('');
  const [start, setStart] = useState(() => mountedAt + 3_600_000);
  const [end, setEnd] = useState(() => mountedAt + 5_400_000);
  const [repeatFrequency, setRepeatFrequency] = useState('none');
  const [repeatUntil, setRepeatUntil] = useState(() => mountedAt + 90 * 86_400_000);
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ScheduleConflict | null>(null);
  const [picking, setPicking] = useState<'date' | 'start' | 'end' | 'until' | null>(null);
  const [repeatOpen, setRepeatOpen] = useState(false);
  // Which input has focus, for the Android field's accent border (docs/android-polish.md §3).
  const [focused, setFocused] = useState<'location' | 'notes' | null>(null);
  /** Android: every field here sits on the card, so it takes the raised field surface. */
  const field = (name: typeof focused) => androidField(theme, name !== null && focused === name, { raised: true });
  const capsule = androidField(theme, false, { raised: true, padded: false });
  // One id per submission, reused across a schedule-warning retry so a repeat series is not doubled.
  const [requestId] = useState(() => randomUUID());

  const create = useCreateCalendarEvent({ onConflict: setConflict });
  const saving = create.isPending;

  if (conflict) {
    const pending = conflict;
    setConflict(null);
    Alert.alert('Review this time', pending.warnings.join('\n\n'), [
      { text: 'Keep previous schedule', style: 'cancel', onPress: pending.cancel },
      { text: 'Save anyway', onPress: pending.confirm },
    ]);
  }

  /** `canSave` (CalendarView.swift:517). */
  const canSave =
    title.trim().length > 0 &&
    title.length <= 200 &&
    notes.length <= 4000 &&
    location.length <= 200 &&
    end > start &&
    end - start <= 7 * 86_400_000 &&
    (repeatFrequency !== 'weekdays' || weekdays.length > 0) &&
    !saving;

  /**
   * `.onChange(of: start)` (CalendarView.swift:587): moving the start drags the end with it, keeping
   * the selected duration, and clamps `repeatUntil` into the allowed year.
   */
  const moveStart = (next: number) => {
    setEnd((currentEnd) => next + (currentEnd > start ? currentEnd - start : 1_800_000));
    setRepeatUntil((current) => Math.max(next, Math.min(current, next + 365 * 86_400_000)));
    setFailure(null);
    setStart(next);
  };

  /** `saveEvent()` (CalendarView.swift:591-608). */
  const save = () => {
    if (!canSave) return;
    // `guard start > Date()` — checked before the request, with its own message.
    if (start <= Date.now()) {
      setFailure('Choose a future start time.');
      return;
    }
    setFailure(null);
    create.mutate(
      {
        requestId,
        title: title.trim(),
        notes,
        location,
        startAt: new Date(start).toISOString(),
        endAt: new Date(end).toISOString(),
        ...(repeatFrequency !== 'none'
          ? { repeat: { frequency: repeatFrequency, until: calendarKey(repeatUntil, zone), weekdays: [...weekdays].sort((a, b) => a - b) } }
          : {}),
      },
      {
        onSuccess: () => router.back(),
        onError: (error) => {
          if (error.name === 'ScheduleConflictCancelled') return;
          setFailure(error.message);
        },
      },
    );
  };

  const dark = theme.scheme === 'dark';
  const surface = { backgroundColor: theme.colors.surface, borderColor: theme.colors.separator };
  const compact = width < 370 || fontScale > 1.1;
  const day = (at: number, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-US', { timeZone: zone, ...options }).format(at);
  const dateLabel = (at: number) => day(at, { month: 'short', day: 'numeric', year: 'numeric' });
  const clock = (at: number) => serverTime(new Date(at).toISOString(), zone);
  const length = Math.round((end - start) / 60000);
  const overnight = calendarKey(start, zone) !== calendarKey(end, zone);

  const timeButton = (key: 'start' | 'end', at: number) => (
    <Pressable accessibilityRole="button" accessibilityLabel={key === 'start' ? 'Starts' : 'Ends'}
      accessibilityValue={{ text: dateLabel(at) + ' ' + clock(at) }}
      onPress={() => setPicking(key)} style={styles.clock} testID={'event-' + key}>
      <Text style={[styles.subheadline, { color: theme.colors.secondary }]}>{key === 'start' ? 'Starts' : 'Ends'}</Text>
      <Text style={[styles.time, { color: theme.colors.ink }]} testID={'event-' + key + '-value'}>{clock(at)}</Text>
      {key === 'end' && overnight ? <Text style={[styles.caption, { color: accent }]}>{dateLabel(end)}</Text> : null}
    </Pressable>
  );

  return (
    <KeyboardAvoidingView behavior="padding" style={styles.fill}>
      <NexdoTaskBackdrop />
      <KeyboardAwareScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" contentContainerStyle={styles.scroll}>
        <LinearGradient colors={dark ? ['#232439', '#312952', '#253558'] : ['#F0F1FF', '#E6E2FF', '#DCE6FF']}
          start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.hero}>
          <View pointerEvents="none" style={styles.wave} />
          <View pointerEvents="none" style={[styles.wave, styles.violet]} />
          <TextInput accessibilityLabel="Event title" placeholder="Type Event Title here" placeholderTextColor={theme.colors.secondary}
            value={title} onChangeText={setTitle} multiline maxLength={200}
            style={[styles.titleInput, { color: theme.colors.ink }]} testID="event-title" />
          <Pressable accessibilityRole="button" accessibilityLabel="Event date" accessibilityValue={{ text: dateLabel(start) }}
            onPress={() => setPicking('date')} style={styles.dayRow} testID="event-date">
            <View style={[styles.tile, { backgroundColor: theme.colors.surface }]} importantForAccessibility="no-hide-descendants">
              <LinearGradient colors={SELECTED_GRADIENT}>
                <Text style={styles.month}>{day(start, { month: 'short' }).toUpperCase()}</Text>
              </LinearGradient>
              <Text style={[styles.day, { color: theme.colors.ink }]}>{day(start, { day: 'numeric' })}</Text>
            </View>
            <View style={styles.grow}>
              <Text style={[styles.heading, { color: theme.colors.ink }]}>
                {day(start, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' })}
              </Text>
              <Text style={[styles.subheadline, { color: theme.colors.secondary }]}>{zoneName(start, zone)}</Text>
            </View>
            <TaskSymbol name="chevron.right" color={accent} size={17} />
          </Pressable>
        </LinearGradient>

        <View style={[styles.card, surface, styles.schedule]}>
          <View style={[styles.clockRow, fontScale > 1.3 && styles.stacked]}>
            {timeButton('start', start)}
            {fontScale <= 1.3 ? <TaskSymbol name="arrow.right" size={22} color={accent} /> : null}
            {timeButton('end', end)}
          </View>
          <Divider />
          <View style={styles.presets}>
            {[15, 30, 60, 0].map((minutes) => {
              const selected = minutes ? length === minutes : ![15, 30, 60].includes(length);
              const label = minutes === 0 ? 'Custom' : minutes === 60 ? '1 hr' : minutes + ' min';
              return (
                <Pressable key={minutes} testID={'event-duration-' + minutes} accessibilityRole="button"
                  accessibilityState={{ selected }} accessibilityLabel={label}
                  onPress={() => {
                    if (!minutes) setPicking('end');
                    else { setEnd(start + minutes * 60000); setFailure(null); }
                  }}
                  style={[styles.preset, compact && styles.widePreset, { backgroundColor: selected ? '#5036D8' : dark ? '#393451' : '#EFECFF' }]}>
                  <Text style={[styles.presetText, { color: selected ? '#FFFFFF' : theme.colors.ink }]}>{label}</Text>
                </Pressable>
              );
            })}
          </View>
          {end <= start || end - start > 7 * 86_400_000 ? (
            <Text accessibilityLiveRegion="polite" style={[styles.caption, { color: theme.colors.danger }]} testID="event-end-error">
              {end <= start ? 'The end time must be after the start time.' : 'Events can last up to 7 days.'}
            </Text>
          ) : null}
        </View>

        <View style={[styles.card, surface]}>
          <Pressable accessibilityRole="button" accessibilityLabel="Repeat" accessibilityState={{ expanded: repeatOpen }}
            accessibilityValue={{ text: REPEAT_LABELS[repeatFrequency] }} onPress={() => setRepeatOpen(!repeatOpen)}
            style={styles.option} testID="event-repeat">
            <TaskSymbol name="repeat" color={accent} size={22} />
            <Text style={[styles.optionLabel, { color: theme.colors.ink }]}>Repeat</Text>
            <Text style={[styles.subheadline, { flexShrink: 1, color: theme.colors.secondary }]}>{REPEAT_LABELS[repeatFrequency]}</Text>
            <TaskSymbol name="chevron.right" color={accent} size={15} />
          </Pressable>
          {repeatOpen ? (
            <View style={[styles.menu, { backgroundColor: inputFill }, capsule]} testID="event-repeat-menu">
              {Object.entries(REPEAT_LABELS).map(([value, name]) => (
                <Pressable
                  key={value}
                  accessibilityRole="button"
                  accessibilityLabel={name}
                  accessibilityState={{ selected: repeatFrequency === value }}
                  onPress={() => {
                    setRepeatFrequency(value);
                    setRepeatOpen(false);
                  }}
                  style={styles.menuRow}
                  testID={`event-repeat-${value}`}
                >
                  <Text style={[theme.typography.body, styles.grow, { color: theme.colors.ink }]}>{name}</Text>
                  {repeatFrequency === value ? <Text style={[theme.typography.body, { color: accent }]}>✓</Text> : null}
                </Pressable>
              ))}
            </View>
          ) : null}

          {/* The weekday grid, ordered Mon…Sat, Sun (CalendarView.swift:543). */}
          {repeatFrequency === 'weekdays' ? (
            <WeekdayRow>
              {[1, 2, 3, 4, 5, 6, 0].map((day) => {
                const on = weekdays.includes(day);
                return (
                  <Pressable
                    key={day}
                    accessibilityRole="button"
                    accessibilityLabel={WEEKDAY_NAMES[day]}
                    accessibilityState={{ selected: on }}
                    onPress={() => setWeekdays((current) => (on ? current.filter((each) => each !== day) : [...current, day]))}
                    testID={`event-weekday-${day}`}
                    style={[
                      styles.weekday,
                      // Android: a content-width chip in the row's horizontal scroll.
                      isAndroid() && styles.androidWeekday,
                      { backgroundColor: on ? accent : inputFill },
                      on ? null : capsule,
                    ]}
                  >
                    <Text numberOfLines={isAndroid() ? 1 : undefined} style={[styles.weekdayLabel, { color: on ? '#FFFFFF' : accent }]}>
                      {WEEKDAY_NAMES[day]}
                    </Text>
                  </Pressable>
                );
              })}
            </WeekdayRow>
          ) : null}

          {repeatFrequency !== 'none' ? (
            <>
              <FieldRow
                label="Repeat until"
                value={new Intl.DateTimeFormat('en-US', { timeZone: zone, month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(repeatUntil))}
                fill={inputFill}
                capsule={capsule}
                onPress={() => setPicking('until')}
                testID="event-repeat-until"
              />
              <Text style={[styles.caption, { color: theme.colors.secondary }]}>
                {repeatFrequency === 'monthly'
                  ? 'Repeats on the same date each month. Months without that date are skipped.'
                  : 'Repeats at the same local time through this date.'}
              </Text>
            </>
          ) : null}

          <Divider />
          <ExtraField name="location" value={location} onChange={setLocation} accent={accent}
            fill={inputFill} onFocus={setFocused} fieldStyle={field('location')} />
          <Divider />
          <ExtraField name="notes" value={notes} onChange={setNotes} accent={accent}
            fill={inputFill} onFocus={setFocused} fieldStyle={field('notes')} />
        </View>
      </KeyboardAwareScrollView>
      <StickyFooter background={theme.colors.surface}>
        {failure !== null ? (
          <Text accessibilityLiveRegion="polite" style={[styles.subheadline, { color: theme.colors.danger }]} testID="event-failure">
            {failure}
          </Text>
        ) : null}
        <Pressable accessibilityRole="button" accessibilityLabel={saving ? 'Creating…' : 'Create Event'}
          accessibilityState={{ disabled: !canSave }} disabled={!canSave} onPress={save} testID="event-create">
          <LinearGradient colors={canSave || saving ? SELECTED_GRADIENT : [inputFill, inputFill]}
            start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={styles.saveButton}>
            {saving ? <ActivityIndicator color="#FFFFFF" /> : <TaskSymbol name="plus" size={21} color={canSave ? '#FFFFFF' : theme.colors.secondaryLabel} />}
            <Text style={[styles.saveLabel, { color: canSave || saving ? '#FFFFFF' : theme.colors.secondaryLabel }]}>
              {saving ? 'Creating…' : 'Create Event'}
            </Text>
          </LinearGradient>
        </Pressable>
      </StickyFooter>

      <Modal visible={picking !== null} animationType="slide" transparent onRequestClose={() => setPicking(null)}>
        <View style={styles.sheetBackdrop}>
          <View style={[styles.sheet, { backgroundColor: theme.colors.surface, paddingBottom: 32 + insets.bottom }]}>
            <View style={styles.sheetBar}>
              <Text accessibilityRole="header" style={[styles.heading, { color: theme.colors.ink }]}>
                {picking === 'date' ? 'Event date' : picking === 'start' ? 'Starts' : picking === 'end' ? 'Ends' : 'Repeat until'}
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Done" onPress={() => setPicking(null)} style={styles.sheetDone} testID="event-picker-done">
                <Text style={[theme.typography.body, { color: theme.colors.link }]}>Done</Text>
              </Pressable>
            </View>
            {picking !== null ? (
              <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.pickerContent}>
                {picking === 'start' || picking === 'end' ? (
                  <TimeRow
                    selected={picking === 'start' ? start : end}
                    timeZone={zone}
                    onSelect={(next) => (picking === 'start' ? moveStart(next) : setEnd(next))}
                  />
                ) : null}
                <MonthCalendar
                  selected={picking === 'date' || picking === 'start' ? start : picking === 'end' ? end : repeatUntil}
                  onSelect={(next) => {
                    if (picking === 'date' || picking === 'start') moveStart(next);
                    else if (picking === 'end') setEnd(next);
                    else setRepeatUntil(next);
                  }}
                  timeZone={zone}
                />
              </ScrollView>
            ) : null}
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

/** Half-hour slots, as on the task detail's schedule picker. */
function TimeRow({ selected, timeZone, onSelect }: { selected: number; timeZone: string; onSelect: (next: number) => void }) {
  const theme = useTheme();
  const midnight = startOfDay(selected, timeZone);
  const currentSlot = (Math.floor(selected / 60000) * 60000 - midnight) / 1_800_000;
  const dayKey = calendarKey(selected, timeZone);
  const slots = Array.from({ length: 50 }, (_, index) => midnight + index * 1_800_000);
  while (slots.length && calendarKey(slots[slots.length - 1]!, timeZone) !== dayKey) slots.pop();
  return (
    <View>
      <View style={styles.adjustment}>
        <Pressable style={styles.step} accessibilityRole="button" accessibilityLabel="One minute earlier" testID="event-minute-minus"
          onPress={() => onSelect(selected - 60000)}>
          <Text style={[styles.heading, { color: theme.colors.link }]}>−1 min</Text>
        </Pressable>
        <Text style={[styles.heading, { color: theme.colors.ink }]}>{serverTime(new Date(selected).toISOString(), timeZone)}</Text>
        <Pressable style={styles.step} accessibilityRole="button" accessibilityLabel="One minute later" testID="event-minute-plus"
          onPress={() => onSelect(selected + 60000)}>
          <Text style={[styles.heading, { color: theme.colors.link }]}>+1 min</Text>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.timeRow}>
      {slots.map((at, slot) => {
        const isSelected = slot === currentSlot;
        return (
          <Pressable
            key={slot}
            accessibilityRole="button"
            accessibilityLabel={serverTime(new Date(at).toISOString(), timeZone)}
            accessibilityState={{ selected: isSelected }}
            onPress={() => onSelect(at)}
            testID={`event-time-${slot}`}
            style={[styles.timeSlot, isSelected && { backgroundColor: theme.colors.tint }]}
          >
            <Text style={[styles.caption, { color: isSelected ? '#FFFFFF' : theme.colors.ink }]}>
              {serverTime(new Date(at).toISOString(), timeZone)}
            </Text>
          </Pressable>
        );
      })}
      </ScrollView>
    </View>
  );
}

function zoneName(at: number, timeZone: string) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longGeneric' })
      .formatToParts(at).find((part) => part.type === 'timeZoneName')?.value ?? timeZone;
  } catch {
    return timeZone.replace(/_/g, ' ');
  }
}

function ExtraField({ name, value, onChange, accent, fill, fieldStyle, onFocus }: {
  name: 'location' | 'notes'; value: string; onChange: (value: string) => void;
  accent: string; fill: string; fieldStyle: StyleProp<ViewStyle>; onFocus: (name: 'location' | 'notes' | null) => void;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const notes = name === 'notes';
  const label = notes ? 'Notes' : 'Location';
  return (
    <View>
      <Pressable style={styles.option} accessibilityRole="button" accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)} testID={'event-toggle-' + name}>
        <TaskSymbol name={notes ? 'text.alignleft' : 'mappin.and.ellipse'} size={22} color={accent} />
        <Text style={[styles.optionLabel, { color: theme.colors.ink }]}>{value || open ? label : 'Add ' + name}</Text>
        <TaskSymbol name={open ? 'chevron.up' : value ? 'chevron.down' : 'plus'} size={19} color={accent} />
      </Pressable>
      {open ? (
        <TextInput autoFocus accessibilityLabel={label} placeholder={'Add ' + name} placeholderTextColor={theme.colors.placeholder}
          value={value} onChangeText={onChange} multiline maxLength={notes ? 4000 : 200}
          onFocus={() => onFocus(name)} onBlur={() => onFocus(null)}
          style={[styles.input, styles.bodyInput, notes && styles.notesInput, { color: theme.colors.ink, backgroundColor: fill }, fieldStyle]}
          testID={'event-' + name} />
      ) : value ? <Text numberOfLines={1} style={[styles.preview, { color: theme.colors.secondary }]}>{value}</Text> : null}
    </View>
  );
}

/** Android: the card's 16 is cancelled so the chips scroll to its edges. */
const CHIP_SCROLL = androidChipScroll(16);

/** The weekday grid (CalendarView.swift:543): a wrapping grid on iOS, a horizontal chip row on Android. */
function WeekdayRow({ children }: { children: React.ReactNode }) {
  if (!isAndroid()) return <View style={styles.weekdays}>{children}</View>;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      style={CHIP_SCROLL.style}
      contentContainerStyle={CHIP_SCROLL.contentContainerStyle}
      testID="event-weekdays"
    >
      {children}
    </ScrollView>
  );
}

function Divider() {
  const theme = useTheme();
  return <View style={[styles.divider, { backgroundColor: theme.colors.separator }]} />;
}

/**
 * A `DatePicker("Starts", selection:)` row (CalendarView.swift:530-531): the label sits on the card
 * itself and only the value gets the tinted capsule. Filling the whole row, as this did, drew a grey
 * band across the card that Swift does not have.
 */
function FieldRow({
  label,
  value,
  fill,
  capsule,
  onPress,
  testID,
}: {
  label: string;
  value: string;
  fill: string;
  /** Android: the field surface and hairline on the value capsule (`androidField`, unpadded). */
  capsule?: StyleProp<ViewStyle>;
  onPress: () => void;
  testID: string;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityValue={{ text: value }}
      onPress={onPress}
      style={styles.field}
      testID={testID}
    >
      <Text style={[theme.typography.body, styles.grow, { color: theme.colors.ink }]}>{label}</Text>
      <View style={[styles.fieldValue, { backgroundColor: fill }, capsule]} testID={`${testID}-value`}>
        <Text style={[theme.typography.body, { color: theme.colors.ink }]}>{value}</Text>
      </View>
    </Pressable>
  );
}

/** The `Picker` options (CalendarView.swift:535-541). */
const REPEAT_LABELS: Record<string, string> = {
  none: 'Never',
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
  weekdays: 'Selected days',
};

/** Indexed by the Swift weekday number, 0 = Sunday (CalendarView.swift:546). */
const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** `TaskCreationStyle.selectedGradient` (RootView.swift:2199-2203). */
const SELECTED_GRADIENT = ['#7C38DF', '#5036D8', '#2464DF'] as const;

/** `TaskCreationStyle.accent` (RootView.swift:2194-2198), rounded from its sRGB components. */
const EDITOR_ACCENT_LIGHT = '#3D29C7'; // UIColor(red: 0.24, green: 0.16, blue: 0.78)
const EDITOR_ACCENT_DARK = '#B8ADFF'; // UIColor(red: 0.72, green: 0.68, blue: 1)

/** `TaskCreationStyle.input` (RootView.swift:2192): `.tertiarySystemGroupedBackground`. */
const EDITOR_INPUT_LIGHT = '#F2F2F7';
const EDITOR_INPUT_DARK = '#2C2C2E';

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { padding: 16, gap: 15 },
  card: { paddingHorizontal: 16, borderRadius: 24, borderWidth: StyleSheet.hairlineWidth },
  hero: { paddingHorizontal: 20, paddingTop: 19, paddingBottom: 26, borderRadius: 24, overflow: 'hidden', gap: 16 },
  wave: { position: 'absolute', width: 340, height: 84, right: -48, bottom: -43, borderRadius: 170, backgroundColor: 'rgba(65,117,255,0.14)', transform: [{ rotate: '-14deg' }] },
  violet: { width: 250, height: 95, right: -90, bottom: -45, backgroundColor: 'rgba(144,62,230,0.16)', transform: [{ rotate: '-36deg' }] },
  titleInput: { fontSize: 28, fontWeight: '700', letterSpacing: -0.7, minHeight: 44, padding: 0 },
  dayRow: { flexDirection: 'row', alignItems: 'center', gap: 13 },
  tile: { minWidth: 58, borderRadius: 13, overflow: 'hidden' },
  month: { color: '#FFFFFF', fontWeight: '700', fontSize: 13, letterSpacing: 1, textAlign: 'center', padding: 4 },
  day: { fontWeight: '700', fontSize: 22, textAlign: 'center', paddingVertical: 4 },
  schedule: { paddingVertical: 16, gap: 14 },
  clockRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  stacked: { flexDirection: 'column', alignItems: 'stretch' },
  clock: { flexGrow: 1, flexShrink: 1, minHeight: 50, gap: 4 },
  time: { fontSize: 22, fontWeight: '700' },
  presets: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  preset: { flexGrow: 1, flexBasis: '20%', minHeight: 44, justifyContent: 'center', borderRadius: 12 },
  widePreset: { flexBasis: '45%' },
  presetText: { fontSize: 14, fontWeight: '600', textAlign: 'center', paddingVertical: 6 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 58 },
  optionLabel: { flex: 1, fontWeight: '500', fontSize: 17 },
  preview: { marginLeft: 34, marginBottom: 12 },
  input: { padding: 15, marginBottom: 14, borderRadius: 15 },
  adjustment: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-evenly', gap: 6 },
  step: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' },
  bodyInput: inputText(textStyles.body),
  // `.lineLimit(3...6)` on a `.body` field: three 25pt lines plus the 15pt padding either side.
  notesInput: { minHeight: 105, maxHeight: 180, textAlignVertical: 'top' },
  caption: { fontSize: 12, lineHeight: 16 },
  subheadline: { fontSize: 15, lineHeight: 21 },
  heading: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  divider: { height: StyleSheet.hairlineWidth },
  field: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  fieldValue: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 9 },
  grow: { flex: 1 },
  menu: { borderRadius: 15, overflow: 'hidden' },
  menuRow: { flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: 15 },
  weekdays: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  weekday: { flexGrow: 1, flexBasis: 64, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
  androidWeekday: { ...androidChip, flexGrow: 0, flexBasis: 'auto' },
  weekdayLabel: { fontSize: 15, lineHeight: 21, fontWeight: '600' },
  // A bare `HStack` spaces by 8 (CalendarView.swift:579).
  saveButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 52, borderRadius: 17 },
  saveLabel: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  sheetBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0, 0, 0, 0.35)' },
  sheet: { padding: 20, gap: 14, borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '85%' },
  pickerContent: { gap: 12 },
  sheetBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sheetDone: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
  timeRow: { gap: 8, paddingVertical: 4 },
  timeSlot: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 10 },
});
