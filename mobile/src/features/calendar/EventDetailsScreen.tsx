import { useShoppingTripLink } from '../shopping/useShoppingTripLink';
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { CalendarEvent } from '../../api/types';
import { withAlpha } from '../../components/SignInBackdrop';
import { isDeviceCalendarEvent } from '../../lib/deviceCalendarEvent';
import { TaskSymbol, type TaskSymbolName } from '../../components/TaskSymbol';
import { Text } from '../../components/Text';
import { TodayBackdrop } from '../../components/TodayShell';
import { queryKeys } from '../../query/keys';
import { useAddEventTask, useCalendarEvent, useDeleteCalendarEvent, useSetEventCompletion } from '../../query/useCalendarEvent';
import { useSession } from '../../store/session';
import { useTheme } from '../../theme';
import { openDeviceEvent } from './deviceCalendars';
import { deviceEventNote, eventCalendarName, eventDayCard, eventEditable, eventHasServerRecord, eventStatus, openInCalendarURL, warningsMessage } from './eventDetails';

const brand = ['#7634DC', '#5036D8', '#2366E3'] as const;

export function EventDetailsScreen({ id, fallbackTimeZone }: { id: string; fallbackTimeZone: string }) {
  const theme = useTheme();
  const tripURL = useShoppingTripLink(id);
  const queryClient = useQueryClient();
  const owner = useSession((state) => state.profile?.id) ?? '';
  const cached = queryClient.getQueryData<{ event: CalendarEvent }>(queryKeys.calendar.event(owner, id))?.event;
  // `guard !event.isDeviceCalendarEvent else { return }` (:112): the phone's copy is the only copy.
  const device = cached !== undefined ? isDeviceCalendarEvent(cached) : !eventHasServerRecord({ source: id.startsWith('apple-device:') ? 'apple-device' : null });
  const query = useCalendarEvent(id, { enabled: !device });
  const completion = useSetEventCompletion();
  const addTask = useAddEventTask();
  const remove = useDeleteCalendarEvent();
  const [taskAdded, setTaskAdded] = useState(false);
  const large = useWindowDimensions().fontScale > 1.35;
  const event: CalendarEvent | undefined = query.data?.event;
  const busy = completion.isPending || addTask.isPending || remove.isPending;
  const dark = theme.scheme === 'dark';
  const card = theme.colors.surface;
  const blue = dark ? '#91BDFF' : '#256DE4';
  const red = dark ? '#FF898C' : '#C73240';
  const indigo = dark ? '#BCADFF' : '#5036D8';
  const loadError = query.error;
  useEffect(() => {
    if (loadError) show(loadError.message);
  }, [loadError]);

  if (!event) {
    return (
      <SafeAreaView edges={['top', 'left', 'right']} style={styles.fill} testID="event-details">
        <TodayBackdrop subtle />
        <ActivityIndicator style={styles.loading} />
      </SafeAreaView>
    );
  }

  const editable = !device && eventEditable(event);
  const calendarName = eventCalendarName(event);
  const completed = event.completedAt != null;
  const edit = () => router.push({ pathname: '/calendar/event/edit', params: { id: event.id } });

  /** `setCompletion(_:)` (:137-141). */
  const setCompletion = (value: boolean) =>
    completion.mutate(
      { id: event.id, completed: value },
      {
        onSuccess: (response) => {
          const warnings = warningsMessage(response.warnings);
          if (warnings) show(warnings);
        },
        onError: (error) => show(error.message),
      },
    );

  /** `addTask()` (:142-148). */
  const add = () =>
    addTask.mutate(event.id, {
      onSuccess: () => {
        setTaskAdded(true);
        show('Added to your tasks.');
      },
      onError: (error) => show(error.message),
    });

  /** `deleteEvent()` (:149-158): warnings are shown before closing; otherwise it just closes. */
  const deleteEvent = () =>
    remove.mutate(event.id, {
      onSuccess: (response) => {
        const warnings = warningsMessage(response.warnings);
        if (warnings) show(warnings, () => router.back());
        else router.back();
      },
      onError: (error) => show(error.message),
    });

  /** `.confirmationDialog("Delete this event?", titleVisibility: .visible)` (:94-96). */
  const confirmDelete = () =>
    Alert.alert('Delete this event?', undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete Event', style: 'destructive', onPress: deleteEvent },
    ]);

  const openCalendar = async () => {
    // A device event opens ITSELF in the phone's calendar (its intent / EventKit view); else the day.
    if (device && (await openDeviceEvent(event))) return;
    const url = openInCalendarURL(event.startAt, Platform.OS === 'ios' ? 'ios' : 'android');
    if (url) void Linking.openURL(url).catch(() => undefined);
  };

  const row = (title: string, icon: TaskSymbolName, color: string, testID: string,
    onPress?: () => void, value = '', accessory: TaskSymbolName = 'chevron.right', disabled = false) => {
    const body = (
      <>
        <View style={[styles.icon, { backgroundColor: withAlpha(color, 0.1) }]}>
          <TaskSymbol color={color} name={icon} size={20} />
        </View>
        <View style={styles.grow}>
          <Text style={[styles.label, { color: theme.colors.ink }]}>{title}</Text>
          {value ? <Text style={[styles.secondary, { color: theme.colors.secondary }]}>{value}</Text> : null}
        </View>
        {onPress ? <TaskSymbol color={theme.colors.secondary} name={accessory} size={17} /> : null}
      </>
    );
    if (!onPress) return <View style={styles.row} testID={testID}>{body}</View>;
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={value ? title + ': ' + value : title}
        accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} testID={testID}
        style={({ pressed }) => [styles.row, { opacity: pressed || disabled ? 0.6 : 1 }]}>
        {body}
      </Pressable>
    );
  };
  const day = eventDayCard(event, fallbackTimeZone);
  const status = eventStatus(event);
  const badge = status === 'Past' ? (dark ? '#C4C3D5' : '#585973') : (dark ? '#74E8AF' : '#066C45');
  const location = event.location?.trim();
  const notes = event.notes?.trim();
  const group = [styles.group, { backgroundColor: card, borderColor: theme.colors.fieldBorder }];
  const divider = <View style={[styles.divider, { backgroundColor: theme.colors.fieldBorder }]} />;
  const completeLabel = completed ? 'Mark Incomplete' : 'Mark Complete';

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={styles.fill} testID="event-details">
      <TodayBackdrop subtle />
      <View style={styles.bar}>
        <View style={styles.side}>
          <Pressable accessibilityLabel="Back" accessibilityRole="button" onPress={() => router.back()}
            style={[styles.back, { backgroundColor: card }]} testID="event-details-back">
            <TaskSymbol color={indigo} name="chevron.left" size={23} />
          </Pressable>
        </View>
        <Text accessibilityRole="header" style={[styles.barTitle, { color: theme.colors.ink }]}>Event Details</Text>
        <View style={styles.side}>
          {editable ? (
            <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy }} disabled={busy}
              style={[styles.edit, { backgroundColor: card }]} onPress={edit} testID="event-details-edit-bar">
              <Text style={[styles.label, { color: indigo, opacity: busy ? 0.55 : 1 }]}>Edit</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
      <ScrollView style={styles.fill} contentContainerStyle={styles.content} testID="event-details-scroll">
        <LinearGradient colors={dark ? ['#222436', '#30284E', '#263458'] : ['#FEFEFF', '#EFECFF', '#E4EAFF']}
          start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[styles.hero, { borderColor: theme.colors.fieldBorder }]}>
          <View pointerEvents="none" style={styles.wave} />
          <View pointerEvents="none" style={[styles.wave, styles.waveBlue]} />
          <View style={styles.sourceRow}>
            <TaskSymbol color={blue} name="circle.fill" size={9} />
            <Text style={[styles.source, { color: theme.colors.ink }]} testID="event-details-calendar">{calendarName}</Text>
            <View style={[styles.status, { backgroundColor: withAlpha(badge, 0.1) }]}>
              <Text style={[styles.badge, { color: badge }]} testID="event-details-status">{status}</Text>
            </View>
          </View>
          <Text style={[styles.title, { color: theme.colors.ink }, completed && styles.struck]} testID="event-details-title">
            {event.title}
          </Text>
          {day ? (
            <View style={[styles.when, large && styles.stacked]}>
              <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.tile, { backgroundColor: card }]}>
                <LinearGradient colors={brand} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }}>
                  <Text style={styles.month}>{day.month}</Text>
                </LinearGradient>
                <Text style={[styles.day, { color: theme.colors.ink }]}>{day.day}</Text>
              </View>
              <View style={!large && styles.grow}>
                <Text style={[styles.date, { color: theme.colors.ink }]} testID="event-details-date">{day.date}</Text>
                <Text style={[styles.time, { color: theme.colors.ink }]} testID="event-details-time">{day.range}</Text>
                <Text style={[styles.secondary, { color: theme.colors.secondary }]} testID="event-details-zone">{day.detail}</Text>
              </View>
            </View>
          ) : <Text>{event.startAt} – {event.endAt}</Text>}
          {tripURL ? <Text accessibilityRole="link" style={{ color: indigo }} onPress={() => void Linking.openURL(tripURL).catch(() => Alert.alert('Could not open shopping list'))}>Review shopping list</Text> : null}
        </LinearGradient>
        {device ? <Text style={[styles.secondary, { color: theme.colors.secondary }]} testID="event-details-device-note">{deviceEventNote()}</Text> : null}

        <View style={group}>
          {row(editable && !location ? 'Add location' : 'Location', 'location', indigo, 'event-details-location',
            editable ? edit : undefined, location || (editable ? '' : 'No location added'), location ? 'chevron.right' : 'plus', busy)}
          {divider}
          {row(editable && !notes ? 'Add notes' : 'Notes', 'doc.text', blue, 'event-details-notes',
            editable ? edit : undefined, notes || (editable ? '' : 'No notes added.'), notes ? 'chevron.right' : 'plus', busy)}
        </View>
        <View style={group}>
          {!device ? <>
            {row(taskAdded ? 'Added to Tasks' : 'Add to Tasks', 'checklist', indigo, 'event-details-add-task',
              add, '', taskAdded ? 'checkmark' : 'chevron.right', busy || taskAdded)}
            {divider}
          </> : null}
          {row('Open in Calendar', 'calendar', blue, 'event-details-open', openCalendar, '', 'arrow.up.right')}
        </View>
      </ScrollView>
      <SafeAreaView edges={['bottom']} style={{ backgroundColor: card }}>
        {!device ? (
          <View style={[styles.footer, { borderTopColor: theme.colors.fieldBorder }]} testID="event-details-footer">
            <Pressable accessibilityRole="button" accessibilityLabel={completeLabel} accessibilityState={{ disabled: busy }}
              disabled={busy} onPress={() => setCompletion(!completed)} testID={completed ? 'event-details-incomplete' : 'event-details-complete'}
              style={({ pressed }) => [styles.grow, { opacity: busy || pressed ? 0.65 : 1 }]}>
              <LinearGradient colors={brand} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.complete}>
                <TaskSymbol color="#FFFFFF" name={completed ? 'arrow.clockwise' : 'checkmark.circle'} size={23} />
                <Text style={styles.completeLabel}>{completeLabel}</Text>
              </LinearGradient>
            </Pressable>
            {editable ? (
              <Pressable accessibilityLabel="Delete Event" accessibilityRole="button" accessibilityState={{ disabled: busy }}
                disabled={busy} onPress={confirmDelete} testID="event-details-delete"
                style={({ pressed }) => [styles.delete, { backgroundColor: withAlpha(red, pressed ? 0.2 : 0.09) }]}>
                <TaskSymbol color={red} name="trash" size={22} />
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </SafeAreaView>
      {busy ? (
        <View pointerEvents="none" style={styles.overlay}>
          <View style={[styles.busy, { backgroundColor: dark ? 'rgba(44, 44, 46, 0.94)' : 'rgba(242, 242, 247, 0.94)' }]} testID="event-details-busy">
            <ActivityIndicator />
          </View>
        </View>
      ) : null}
    </SafeAreaView>
  );
}

/** `.alert("Event Details", …)` (:97); OK after a delete also closes (`if deleted { dismiss() }`). */
function show(message: string, then?: () => void) {
  Alert.alert('Event Details', message, [{ text: 'OK', onPress: then }], { cancelable: false });
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flex: 1 },
  loading: { marginTop: 40 },
  struck: { textDecorationLine: 'line-through' },
  bar: { flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingHorizontal: 16 },
  side: { width: 66 },
  back: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 24 },
  edit: { minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 24 },
  barTitle: { flex: 1, textAlign: 'center', fontSize: 17, fontWeight: '600' },
  content: { padding: 18, gap: 16 },
  hero: { padding: 19, gap: 16, borderRadius: 24, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth },
  wave: { position: 'absolute', width: 280, height: 140, right: -148, bottom: -35, borderRadius: 140,
    transform: [{ rotate: '-49deg' }], backgroundColor: 'rgba(170, 80, 255, 0.09)' },
  waveBlue: { right: -112, bottom: -77, transform: [{ rotate: '-30deg' }], backgroundColor: 'rgba(40, 110, 255, 0.08)' },
  sourceRow: { flexDirection: 'row', gap: 7, alignItems: 'center' },
  source: { flex: 1, fontSize: 14, fontWeight: '500' },
  status: { paddingVertical: 5, paddingHorizontal: 11, borderRadius: 22, maxWidth: '65%' },
  badge: { fontSize: 13, fontWeight: '600' },
  title: { fontSize: 29, fontWeight: '700', letterSpacing: -0.8 },
  when: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  stacked: { flexDirection: 'column', alignItems: 'flex-start' },
  tile: { borderRadius: 13, minWidth: 58, overflow: 'hidden' },
  month: { paddingVertical: 4, paddingHorizontal: 6, letterSpacing: 1, fontSize: 11, fontWeight: '700', color: '#FFFFFF', textAlign: 'center' },
  day: { fontSize: 24, fontWeight: '700', paddingVertical: 4, textAlign: 'center' },
  date: { fontSize: 15, fontWeight: '500' },
  time: { fontSize: 18, fontWeight: '600', marginTop: 3 },
  secondary: { fontSize: 14, marginTop: 3 },
  group: { paddingHorizontal: 16, borderRadius: 20, borderWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: 'row', gap: 12, alignItems: 'center', minHeight: 60, paddingVertical: 12 },
  label: { fontSize: 16, fontWeight: '500' },
  icon: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 11 },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 46 },
  footer: { flexDirection: 'row', gap: 12, alignItems: 'center', paddingHorizontal: 18, paddingVertical: 14, borderTopWidth: StyleSheet.hairlineWidth },
  complete: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, borderRadius: 17, minHeight: 54, padding: 10 },
  completeLabel: { flexShrink: 1, fontSize: 17, fontWeight: '600', textAlign: 'center', color: '#FFFFFF' },
  delete: { width: 54, height: 54, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  overlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  busy: { padding: 22, borderRadius: 18 },
});
