import { useProjects } from '../../src/query/useProjects';
import { isClarificationCandidate } from '../../src/lib/taskClarification';
import { detectTaskAction } from '../../src/lib/taskActionDetector';
import { useShoppingTripLink } from '../../src/features/shopping/useShoppingTripLink';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useQueryClient } from '@tanstack/react-query';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useRef, useState, type ComponentProps } from 'react';
import { ActivityIndicator, Alert, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text as NativeText, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { KeyboardAvoidingView, KeyboardAwareScrollView, NexdoLogoMark, TaskSymbol, Text } from '../../src/components';
import type { ScrollTarget } from '../../src/components/keyboard';
import { useCoordinator } from '../../src/actions/coordinator';
import { telUrl } from '../../src/actions/composers';
import type { TasksResponse } from '../../src/api/types';
import { ClarifyTaskActionCard } from '../../src/components/ClarifyTaskActionCard';
import { TaskActionCard } from '../../src/components/TaskActionCard';
import { MonthCalendar } from '../../src/components/MonthCalendar';
import { ProjectAssignmentField } from '../../src/components/ProjectAssignmentField';
import { TaskAgentCard } from '../../src/components/TaskAgentCard';
import {
  DetailCheckbox,
  DetailField,
  DetailMenu,
  DetailOutlineButton,
  DetailTextInput,
  detailInputStyle,
  SectionLabel,
  withAlpha,
} from '../../src/components/TaskDetailParts';
import { detailsBody, draftFrom, draftsEqual, isDraftValid, scheduleBody, type TaskDraft } from '../../src/lib/taskDraft';
import { lifeReminderLabel } from '../../src/lib/taskLabels';
import { dayKey, isDone, startOfDay } from '../../src/lib/taskQuery';
import { queryKeys } from '../../src/query/keys';
import {
  useCompleteTask, useDeleteTask,
  useSaveClarifiedStep,
  useStartTask,
  useTask,
  useTaskHistoryLoading,
  useUpdateTask,
  type ScheduleConflict,
} from '../../src/query/useTasks';
import { canStartFocusSession, canStartTask, useFocus } from '../../src/store/focus';
import { FocusSessionStrip } from '../../src/components/FocusSessionStrip';
import { useSession } from '../../src/store/session';
import { androidBar, brand, isAndroid, useTheme, type Theme } from '../../src/theme';

/**
 * Port of `TaskDetailsView` (ios/App/TaskDetailsView.swift), rebuilt element by element from the view
 * body at `:28-90`.
 *
 * In Swift this is not a route: `TaskEditor(task:)` renders it when the task is non-nil
 * (RootView.swift:1929) and `TasksView` presents that as a sheet. Expo Router needs a path, so it is
 * `/task/[id]` as a modal.
 *
 * Order, matching `body` exactly: header, `TaskAgentCard`, `TaskActionCard`, `actions`, TASK,
 * `metadata` (PRIORITY + ESTIMATE side by side), PROJECT, `schedule`, REPEAT, the "Important
 * reminders" checkbox, STEPS, NOTES, then the `footer` bar.
 *
 * Business mode (TaskDetailsView.swift:39-56, :117-131, :174-233, :317-346): once `TaskAgentCard`
 * reports research for the task, the action card and the focus/start buttons go, TASK/metadata/PROJECT
 * become the "TASK INFORMATION" card, schedule…notes wait behind "Show additional details", the
 * header becomes Back | Task Details | Close and the footer is an outlined Save then Mark complete.
 */
/** `NexdoTheme.saveGradient`: blue → indigo → magenta (RootView.swift:2119). */
const SAVE_GRADIENT = [brand.nexdoBlue, brand.nexdoIndigo, brand.nexdoMagenta] as const;

type TaskTitlePart = { text: string; href?: string };

// Keep link destinations independent of the two-line visual title clamp.
function taskTitleWebParts(title: string): TaskTitlePart[] {
  const parts: TaskTitlePart[] = [];
  let cursor = 0;
  for (const match of title.matchAll(/\b(?:https?:\/\/|www\.)[^\s<>"']+/gi)) {
    const start = match.index!;
    if (start > 0 && title[start - 1] === '@') continue;
    let text = match[0];
    // Strip sentence punctuation and unmatched closing delimiters, not balanced URL parentheses.
    while (text) {
      const last = text[text.length - 1];
      const opening = ({ ')': '(', ']': '[', '}': '{' } as Record<string, string>)[last];
      if (/[.,!?;:’”]/.test(last) || (opening && text.split(last).length > text.split(opening).length)) {
        text = text.slice(0, -1);
      } else break;
    }
    try {
      const candidate = /^www\./i.test(text) ? 'https://' + text : text;
      // Validate the authority without relying on optional native URL credential getters.
      const authority = /^https?:\/\/([^/?#\\]+)/i.exec(candidate)?.[1];
      if (!authority || authority.includes('@') || candidate.includes('\\')) continue;
      const url = new URL(candidate);
      if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) continue;
      if (start > cursor) parts.push({ text: title.slice(cursor, start) });
      parts.push({ text, href: url.href });
      cursor = start + text.length;
    } catch { /* Invalid URLs remain plain title text. */ }
  }
  if (cursor < title.length) parts.push({ text: title.slice(cursor) });
  return parts;
}

function taskTitlePhoneParts(text: string): TaskTitlePart[] {
  const parts: TaskTitlePart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(/(?:\+?[0-9]|\([0-9]{2,4}\))[0-9 ().\u00a0-]*[0-9]/g)) {
    const start = match.index!;
    const raw = match[0];
    const end = start + raw.length;
    // Avoid numbers embedded in IDs, paths, dates, and extensions/pause sequences.
    if ((start > 0 && /[\w/@.#+\\]/.test(text[start - 1])) ||
        /^[\w/@\\]|^\.[a-z]|^(?:\s*(?:ext(?:ension)?\.?|x|#)\s*[:.=]?\s*\d|[,;]\d)/i.test(text.slice(end))) continue;
    const normalized = raw.replace(/\u00a0/g, ' ');
    if (/^(?:\d{4}[-.]\d{1,2}[-.]\d{1,2}|\d{1,2}[-.]\d{1,2}[-.]\d{4}|\d{1,3}(?:\.\d{1,3}){3})$/.test(normalized)) continue;
    const digits = normalized.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15 || /^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/.test(digits)) continue;
    const href = telUrl(normalized);
    if (!href) continue;
    if (start > cursor) parts.push({ text: text.slice(cursor, start) });
    parts.push({ text: raw, href });
    cursor = end;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor) });
  return parts;
}

function taskTitleParts(title: string): TaskTitlePart[] {
  // Detect web URLs first so phone-like strings inside URL paths/query strings never become calls.
  return taskTitleWebParts(title).flatMap((part) => part.href ? [part] : taskTitlePhoneParts(part.text));
}

const isTitlePhone = (href: string) => href.startsWith('tel:');
const titleDestination = (href: string) => isTitlePhone(href) ? href.slice(4) : href;

// Maintain the branded light-mode color while making title actions readable at night.
const taskDetailHeaderAccent = (theme: Theme) => theme.scheme === 'dark' ? '#B8ADFF' : theme.colors.link;

export default function TaskDetail() {
  const theme = useTheme();
  const headerAccent = taskDetailHeaderAccent(theme);
  const insets = useSafeAreaInsets();
  const android = isAndroid();
  // `section`: `TaskDetailsView(task:initialSection:)` (TaskDetailsView.swift:9, :81-85), from the Daily
  // Brief's "Add Note" (focus Notes) and "Schedule" / "Reschedule" (scroll to SCHEDULE).
  const { id, section } = useLocalSearchParams<{ id: string; section?: string }>();
  const scroll = useRef<ScrollTarget | null>(null);
  const scrolledToSection = useRef(false);
  const profile = useSession((state) => state.profile);
  const queryClient = useQueryClient();
  const task = useTask(id);
  const historyLoading = useTaskHistoryLoading();
  const tripURL = useShoppingTripLink(id);
  const contactAction = useCoordinator((state) => state.actions.find((item) => item.taskId === id));

  const original = useMemo(() => (task ? draftFrom(task) : null), [task]);
  const [draft, setDraft] = useState<TaskDraft | null>(null);
  const [newStep, setNewStep] = useState('');
  const [conflict, setConflict] = useState<ScheduleConflict | null>(null);
  const [picking, setPicking] = useState<'date' | 'time' | null>(null);
  const [clarifyFailure, setClarifyFailure] = useState<string | null>(null);
  // `hasBusinessResearch` (TaskDetailsView.swift:14), from `TaskAgentCard`'s callback (`:39`).
  const [hasBusinessResearch, setHasBusinessResearch] = useState(false);
  // `showMoreDetails` (`:15`); an `initialSection` turns it on (`:81-82`).
  const [showMoreDetails, setShowMoreDetails] = useState(section === 'notes' || section === 'schedule');
  const [openedAt] = useState(() => Date.now());
  const [editingLink, setEditingLink] = useState(false);
  const projects = useProjects();
  const remove = useDeleteTask();
  const [detailsMenuOpen, setDetailsMenuOpen] = useState(false);
  const [titleLinksOpen, setTitleLinksOpen] = useState(false);
  // `@FocusState focus` (`:18`): the footer hides while any of these fields has focus (`:95-97`).
  const [focusedField, setFocusedField] = useState<string | null>(null);
  const focusOn = useCallback((field: string) => setFocusedField(field), []);
  const blurFrom = useCallback((field: string) => setFocusedField((current) => (current === field ? null : current)), []);

  const focusSession = useFocus((state) => state.session);
  const startFocus = useFocus((state) => state.startFocus);
  const focusBusy = useFocus((state) => state.busy);
  const startTask = useStartTask({ onConflict: setConflict });
  const update = useUpdateTask({ onConflict: setConflict });
  const complete = useCompleteTask({ onConflict: setConflict });
  const clarify = useSaveClarifiedStep({ onConflict: setConflict });

  // `confirmScheduleWarnings` (NexdoApp.swift:87-98).
  if (conflict) {
    const pending = conflict;
    setConflict(null);
    Alert.alert('Review this time', pending.warnings.join('\n\n'), [
      { text: 'Keep previous schedule', style: 'cancel', onPress: pending.cancel },
      { text: 'Save anyway', onPress: pending.confirm },
    ]);
  }

  if (!task || !original) {
    return (
      <View style={[styles.fill, styles.centre, { backgroundColor: theme.colors.background }]}>
        {/* A finished task may still be on its way. */}
        <Text style={[theme.typography.body, { color: theme.colors.secondary }]}>{historyLoading ? 'Loading tasks…' : 'This task is no longer in your list.'}</Text>
      </View>
    );
  }

  const current = draft ?? original;
  const set = (next: Partial<TaskDraft>) => setDraft({ ...current, ...next });

  const zone = profile?.timeZone ?? task.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  // `if let action = coordinator.action(for: task.id) … else if … ClarifyTaskActionCard`
  // (TaskActionView.swift:10, `:36`): the two branches are mutually exclusive.
  const hasContactAction = contactAction !== undefined;
  // `blocked` (TaskDetailsView.swift:25)
  const blocked = remove.isPending || update.isPending || complete.isPending || clarify.isPending || startTask.isPending || focusBusy;
  // `dirty` (TaskDetailsView.swift:26)
  const dirty = !draftsEqual(current, original) || newStep.trim().length > 0;
  const valid = isDraftValid(current);
  const headerTitle = current.title.trim().length === 0 ? task.title : current.title;
  const titleParts = taskTitleParts(headerTitle);
  const titleLinks = [...new Set(titleParts.flatMap((part) => part.href ? [part.href] : []))];
  const allPhones = titleLinks.every(isTitlePhone);
  const allWeb = titleLinks.every((href) => !isTitlePhone(href));
  const titleActionLabel = titleLinks.length === 1
    ? (allPhones ? 'Call number' : 'Open link')
    : allPhones ? 'Call numbers' : allWeb ? 'Open links' : 'Call or open link';
  const openTitleLink = (href: string) => {
    if (blocked) return;
    setTitleLinksOpen(false);
    void Linking.openURL(href).catch(() => Alert.alert(
      isTitlePhone(href) ? 'Unable to open phone dialer' : 'Unable to open link',
      'Please check the destination or try again.',
    ));
  };
  const titleLinkButton = titleLinks.length > 0 ? (
    <Pressable
      accessibilityRole={titleLinks.length === 1 ? 'link' : 'button'}
      accessibilityLabel={titleActionLabel}
      accessibilityHint={titleLinks.length === 1 ? titleDestination(titleLinks[0]) : 'Choose a destination'}
      accessibilityState={{ disabled: blocked }}
      disabled={blocked}
      onPress={() => titleLinks.length === 1 ? openTitleLink(titleLinks[0]) : setTitleLinksOpen(true)}
      testID="detail-open-title-link"
      style={[styles.titleLinkButton, blocked && styles.dimmed]}
    >
      <Ionicons name={allPhones ? 'call-outline' : 'open-outline'} size={17} color={headerAccent} />
      <Text style={[styles.titleLinkLabel, { color: headerAccent }]}>{titleActionLabel}</Text>
    </Pressable>
  ) : null;

  /** `addStep` (TaskDetailsView.swift:236-241). */
  const addStep = (from: TaskDraft = current): TaskDraft => {
    const value = newStep.trim();
    if (value.length === 0 || from.steps.length >= 50) return from;
    return {
      ...from,
      steps: [...from.steps, { id: `new-${from.steps.length}-${value}`, title: value, completedAt: null, sortOrder: from.steps.length }],
    };
  };

  /** `persist()` (TaskDetailsView.swift:243-248): flush the pending step, then send both bodies. */
  const persist = (after?: () => void) => {
    const pending = addStep();
    update.mutate(
      { id: task.id, details: detailsBody(pending, original), schedule: scheduleBody(pending, original) },
      {
        onSuccess: () => {
          setNewStep('');
          setDraft(null);
          if (after) after();
          else router.back();
        },
        onError: (error) => {
          if (error.name === 'ScheduleConflictCancelled' || error.name === 'StaleWriteDiscarded') return;
          // `run(_:)`'s catch (TaskDetailsView.swift:256).
          Alert.alert('Task details', 'Couldn’t update your task. Your edits are still here. Please try again.');
        },
      },
    );
  };

  /** `footer`'s Mark complete (TaskDetailsView.swift:205-214): save the buffer first, then flip. */
  const markComplete = () => {
    const flip = () => complete.mutate(task, { onSuccess: () => router.back() });
    if (dirty) persist(flip);
    else flip();
  };

  const startDisabled = blocked || !canStartTask(task.status, isDone(task));
  const scheduleAt = current.schedule;
  const reminderLabel = lifeReminderLabel(task);


  const folder = projects.data?.projects.find(item => item.id === current.projectId)?.name
    ?? (current.projectId ? 'Assigned folder' : 'No folder');
  const history = isDone(task) && !!detectTaskAction(task.title, openedAt, zone);
  const showAction = history || (!isDone(task) && task.status !== 'CANCELLED' &&
    (hasContactAction || (!task.subtasks?.length && isClarificationCandidate(task.title))));
  const datePart = (options: Intl.DateTimeFormatOptions) => scheduleAt === null ? '' :
    new Intl.DateTimeFormat('en-US', { ...options, timeZone: zone }).format(scheduleAt);
  const more = (
    <Pressable accessibilityRole="button" accessibilityLabel="More task actions" disabled={blocked}
      style={styles.close} onPress={() => Alert.alert('Task actions', undefined, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete task', style: 'destructive', onPress: () =>
          Alert.alert('Delete this task and cancel its reminders?', undefined, [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Delete task', style: 'destructive', onPress: () => remove.mutate(task.id, {
              onSuccess: () => router.back(),
              onError: () => Alert.alert('Couldn’t delete task', 'Please try again.'),
            }) },
          ]) },
      ])}>
      <Ionicons name="ellipsis-horizontal" color={headerAccent} size={22} />
    </Pressable>
  );
  return (
    // The keyboard OVERLAYS the window on Android (edge to edge) rather than resizing it, so the
    // shared `KeyboardAvoidingView` lifts the pinned footer there with keyboard-controller; iOS keeps
    // React Native's `padding`. See src/components/keyboard.tsx.
    // No stack bar (the layout hides it, as Swift does): Android's modal is full screen, so the header starts below
    // the status bar; iOS's page sheet starts below it already.
    <KeyboardAvoidingView
      behavior="padding"
      style={[styles.fill, { backgroundColor: theme.colors.background, paddingTop: Platform.OS === 'android' ? insets.top : 0 }]}
    >
      {/* `header` (TaskDetailsView.swift:117-155) */}
      {hasBusinessResearch ? (
        <BusinessHeader more={more} theme={theme} blocked={blocked} onClose={() => router.back()} />
      ) : (
      <View style={[styles.header, { borderBottomColor: withAlpha(brand.nexdoIndigo, 0.1) }]}>
        <View style={styles.headerText}>
          <Text style={[styles.eyebrow, { color: headerAccent }]}>TASK DETAILS</Text>
        </View>
        {more}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close task details"
          accessibilityState={{ disabled: blocked }}
          disabled={blocked}
          onPress={() => router.back()}
          testID="detail-close"
          style={[styles.close, { backgroundColor: withAlpha(headerAccent, theme.scheme === 'dark' ? 0.12 : 0.09) }]}
        >
          <TaskSymbol name="xmark" size={17} color={headerAccent} />
        </Pressable>
      </View>
      )}

      <KeyboardAwareScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={styles.scroll}
        scrollRef={scroll}
      >
        {!hasBusinessResearch && <>
          {titleLinks.length > 0 && !editingLink && focusedField !== 'title' ? (
            <View style={styles.actionRow}>
              <Text accessibilityRole="header" numberOfLines={2} style={[styles.headerTitle, styles.grow, { color: theme.colors.ink }]}>
                {titleParts.map((part, index) => {
                  const href = part.href;
                  return href ? (
                    <NativeText
                      key={index}
                      accessibilityRole="link"
                      accessibilityState={{ disabled: blocked }}
                      onPress={blocked ? undefined : () => openTitleLink(href)}
                      style={[styles.inlineLink, { color: headerAccent }]}
                    >{part.text}</NativeText>
                  ) : part.text;
                })}
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Edit task title" style={styles.close} onPress={() => setEditingLink(true)}>
                <Ionicons name="pencil" size={20} color={headerAccent} />
              </Pressable>
            </View>
          ) : (
            <TextInput multiline autoFocus={editingLink} placeholder="Task title" placeholderTextColor={theme.colors.secondary}
              style={{ color: theme.colors.ink, fontSize: 28, fontWeight: '700', padding: 0, minHeight: 44 }}
              value={current.title}
              onChangeText={(title) => set({ title })}
              accessibilityLabel="Task title"
              onFocus={() => focusOn('title')}
              onBlur={() => { setEditingLink(false); blurFrom('title'); }}
              testID="detail-title"
            />
          )}
          {reminderLabel ? (
            <View accessible accessibilityLabel={`Smart reminder: ${reminderLabel}`} style={styles.reminderLabel} testID="detail-life-reminder">
              <TaskSymbol name="sparkles" size={12} color={brand.nexdoMagenta} />
              <Text style={[styles.reminderText, { color: brand.nexdoMagenta }]}>{reminderLabel}</Text>
            </View>
          ) : null}
          {tripURL ? <Text accessibilityRole="link" style={{color:theme.colors.link}} onPress={()=>void Linking.openURL(tripURL).catch(()=>Alert.alert("Could not open shopping list"))}>Review shopping list</Text> : null}
          {titleLinkButton}
        </>}
        <TaskAgentCard
          taskId={task.id}
          onResearchAvailable={setHasBusinessResearch}
          onFieldFocus={focusOn}
          onFieldBlur={blurFrom}
        />
        {hasBusinessResearch ? (
          // `agentTaskInformation` (TaskDetailsView.swift:174-233).
          <View style={styles.information} testID="detail-task-information">
            <View style={styles.informationHeader}>
              <Text accessibilityRole="header" style={[styles.informationTitle, { color: theme.colors.secondary }]}>
                TASK INFORMATION
              </Text>
              <View style={styles.grow} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Additional task details"
                accessibilityValue={{ text: showMoreDetails ? 'Shown' : 'Hidden' }}
                accessibilityState={{ expanded: detailsMenuOpen }}
                onPress={() => setDetailsMenuOpen((open) => !open)}
                style={[styles.sliders, { backgroundColor: withAlpha(brand.nexdoIndigo, 0.06) }]}
                testID="detail-more-menu"
              >
                <TaskSymbol name="slider.horizontal.3" size={20} color={theme.colors.link} />
              </Pressable>
            </View>
            {detailsMenuOpen ? (
              // SwiftUI's `Menu` with its one item, as an inline popover.
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={showMoreDetails ? 'Hide additional details' : 'Show additional details'}
                onPress={() => {
                  setFocusedField(null);
                  setShowMoreDetails((shown) => !shown);
                  setDetailsMenuOpen(false);
                }}
                style={[styles.menuItem, { backgroundColor: theme.colors.surface, borderColor: android ? theme.colors.fieldBorder : withAlpha(brand.nexdoIndigo, 0.16) }]}
                testID="detail-more-toggle"
              >
                <Text style={[theme.typography.body, styles.grow, { color: theme.colors.ink }]}>
                  {showMoreDetails ? 'Hide additional details' : 'Show additional details'}
                </Text>
                <TaskSymbol name="slider.horizontal.3" size={17} color={theme.colors.link} />
              </Pressable>
            ) : null}
            <View
              style={[
                styles.informationCard,
                { backgroundColor: theme.scheme === 'dark' ? theme.colors.surface : '#FFFFFF', borderColor: withAlpha(brand.nexdoIndigo, 0.05) },
                android && { borderColor: theme.colors.fieldBorder },
              ]}
            >
              <View style={styles.informationRow}>
                <InfoIcon name="document-text-outline" color={brand.nexdoBlue} />
                <View style={[styles.grow, styles.informationField]}>
                  <Text style={[styles.caption, { color: theme.colors.secondary }]}>Task</Text>
                  <DetailTextInput
                    value={current.title}
                    onChangeText={(title) => set({ title })}
                    placeholder="Task"
                    accessibilityLabel="Task title"
                    onFocus={() => focusOn('title')}
                    onBlur={() => blurFrom('title')}
                    testID="detail-title"
                  />
                  {titleLinkButton}
                </View>
              </View>
              <View style={styles.informationPair}>
                <View style={[styles.grow, styles.informationRowTight]}>
                  <InfoIcon name="flag-outline" color={SYSTEM_PURPLE} />
                  <View style={[styles.grow, styles.informationField]}>
                    <Text style={[styles.caption, { color: theme.colors.secondary }]}>Priority</Text>
                    <DetailMenu
                      label="Priority"
                      accessibilityLabel="Priority"
                      value={current.priority}
                      options={['LOW', 'NORMAL', 'HIGH', 'CRITICAL']}
                      display={capitalised}
                      onSelect={(priority) => set({ priority })}
                      testID="detail-priority"
                    />
                  </View>
                </View>
                <View style={[styles.grow, styles.informationRowTight]}>
                  <InfoIcon name="time-outline" color={SYSTEM_GREEN} />
                  <View style={[styles.grow, styles.informationField]}>
                    <Text style={[styles.caption, { color: theme.colors.secondary }]}>Estimate</Text>
                    {/* No Less/More group here: Swift's business estimate menu has none (`:214-218`). */}
                    <DetailMenu
                      label="Estimate"
                      accessibilityLabel="Estimate"
                      value={String(current.duration)}
                      options={['15', '30', '45', '60', '90', '120'].sort(byNumber)}
                      display={(minutes) => `${minutes} min`}
                      onSelect={(minutes) => set({ duration: Number(minutes) })}
                      testID="detail-estimate"
                    />
                  </View>
                </View>
              </View>
              <View style={styles.informationRow}>
                <InfoIcon name="folder-outline" color={SYSTEM_ORANGE} />
                <View style={[styles.grow, styles.informationField]}>
                  <Text style={[styles.caption, { color: theme.colors.secondary }]}>Folder</Text>
                  <ProjectAssignmentField projectID={current.projectId} onChange={(projectId) => set({ projectId })} />
                </View>
              </View>
            </View>
          </View>
        ) : null}
        {(!hasBusinessResearch || showMoreDetails) && <>
          <TaskPanel id="schedule" icon="calendar-outline" initial={section === 'schedule'} plain={hasBusinessResearch}
            title={scheduleAt === null ? 'Unscheduled' : datePart({ weekday: 'long' }) + ' · ' + timeLabel(scheduleAt, zone)}
            summary={current.duration + ' min · ' + capitalised(current.priority) + ' priority'}
            month={datePart({ month: 'short' })} day={datePart({ day: 'numeric' })}
            onLayout={(event) => {
              // `proxy.scrollTo("schedule", anchor: .center)`, once.
              if (section !== 'schedule' || scrolledToSection.current) return;
              scrolledToSection.current = true;
              scroll.current?.scrollTo({ y: Math.max(0, event.nativeEvent.layout.y - 160), animated: true });
            }}
          >
            <View
              style={
                android
                  ? styles.androidSchedule
                  : [styles.scheduleCard, { backgroundColor: theme.colors.background, borderColor: withAlpha(brand.nexdoIndigo, 0.16) }]
              }
              testID="detail-schedule"
            >
              <SectionLabel title="SCHEDULE" />
              {scheduleAt !== null ? (
                <View style={styles.scheduleRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Schedule date"
                    accessibilityValue={{ text: dateLabel(scheduleAt, zone) }}
                    onPress={() => setPicking('date')}
                    testID="detail-schedule-date"
                    style={[detailInputStyle(theme), styles.chip]}
                  >
                    <Text style={[theme.typography.body, { color: theme.colors.ink }]}>{dateLabel(scheduleAt, zone)}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Start time"
                    accessibilityValue={{ text: timeLabel(scheduleAt, zone) }}
                    onPress={() => setPicking('time')}
                    testID="detail-schedule-time"
                    style={[detailInputStyle(theme), styles.chip]}
                  >
                    <Text style={[theme.typography.body, { color: theme.colors.ink }]}>{timeLabel(scheduleAt, zone)}</Text>
                  </Pressable>
                </View>
              ) : (
                <DetailOutlineButton
                  title="Set date and start time"
                  onPress={() => set({ schedule: Date.now() })}
                  testID="detail-set-schedule"
                />
              )}
            </View>
            {!hasBusinessResearch &&
            <View style={styles.metadata}>
              <DetailField title="PRIORITY">
                <DetailMenu
                  label="Priority"
                  accessibilityLabel="Priority"
                  value={current.priority}
                  options={['LOW', 'NORMAL', 'HIGH', 'CRITICAL']}
                  display={capitalised}
                  onSelect={(priority) => set({ priority })}
                  testID="detail-priority"
                />
              </DetailField>
              <DetailField title="ESTIMATE">
                <DetailMenu
                  label="Estimate"
                  accessibilityLabel="Estimate"
                  value={String(current.duration)}
                  options={['15', '30', '45', '60', '90', '120'].sort(byNumber)}
                  display={(minutes) => `${minutes} min`}
                  onSelect={(minutes) => set({ duration: Number(minutes) })}
                  testID="detail-estimate"
                >
                  {/* `ControlGroup { Less / More }` (TaskDetailsView.swift:139-142) */}
                  <View style={[styles.controlGroup, { borderTopColor: theme.colors.separator }]}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Less"
                      onPress={() => set({ duration: Math.max(1, current.duration - 5) })}
                      testID="detail-estimate-less"
                      style={styles.controlButton}
                    >
                      <Text style={[theme.typography.body, { color: theme.colors.link }]}>− Less</Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="More"
                      onPress={() => set({ duration: Math.min(1440, current.duration + 5) })}
                      testID="detail-estimate-more"
                      style={styles.controlButton}
                    >
                      <Text style={[theme.typography.body, { color: theme.colors.link }]}>+ More</Text>
                    </Pressable>
                  </View>
                </DetailMenu>
              </DetailField>
            </View>
            }
          </TaskPanel>
          <TaskPanel id="notes" icon="document-text-outline" title="Notes" summary={current.notes.trim() || 'Add'}
            initial={section === 'notes'} plain={hasBusinessResearch}>
            <DetailField title="NOTES">
              <DetailTextInput
                value={current.notes}
                onChangeText={(notes) => set({ notes })}
                placeholder="Context, links, or anything you need to remember..."
                accessibilityLabel="Task notes"
                autoFocus={section === 'notes'}
                multiline
                onFocus={() => focusOn('notes')}
                onBlur={() => blurFrom('notes')}
                testID="detail-notes"
              />
            </DetailField>
          </TaskPanel>
          <TaskPanel id="settings" icon="options-outline" title="Settings" plain={hasBusinessResearch}
            summary={[folder, current.recurrence === 'NONE' ? 'No repeat' : capitalised(current.recurrence),
              current.critical ? 'Important reminders on' : 'Important reminders off'].join(' · ')}>
            {!hasBusinessResearch &&
            <DetailField title="PROJECT">
              <ProjectAssignmentField projectID={current.projectId} onChange={(projectId) => set({ projectId })} />
            </DetailField>
            }
            <DetailField title="REPEAT">
              <DetailMenu
                label="Repeat"
                accessibilityLabel="Repeat"
                value={current.recurrence}
                options={['NONE', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']}
                display={(option) => (option === 'NONE' ? 'Does not repeat' : capitalised(option))}
                onSelect={(recurrence) => set({ recurrence })}
                testID="detail-repeat"
              />
            </DetailField>

            {/* The critical toggle (TaskDetailsView.swift:48-54) */}
            <DetailCheckbox
              title="Important reminders"
              subtitle="Use escalation channels"
              value={current.critical}
              onChange={(critical) => set({ critical })}
              testID="detail-critical"
            />
          </TaskPanel>
          {!hasBusinessResearch && showAction &&
          <TaskPanel id="next" icon="arrow-forward-circle-outline" title="Next step"
            summary={history ? 'History' : contactAction ? 'Contact ' + contactAction.contactName : 'Add'}>
            <TaskActionCard task={task} onOpen={(id) => useCoordinator.getState().open(id)} />
            {hasContactAction ? null : (
            <ClarifyTaskActionCard
              task={task}
              saving={clarify.isPending}
              failure={clarifyFailure}
              onSaveNextStep={(title) => {
                setClarifyFailure(null);
                clarify.mutate(
                  { id: task.id, title },
                  { onError: () => setClarifyFailure('Couldn’t save your next step. Please try again.') },
                );
              }}
              onSaveContactAction={(title) => {
                setClarifyFailure(null);
                // Swift calls `model.saveTask(id:title:notes:duration:)`; the same PATCH, title only.
                update.mutate(
                  { id: task.id, details: { title }, schedule: null },
                  {
                    onError: () => setClarifyFailure('Couldn’t update this task. Please try again.'),
                    /**
                     * The "Contact someone" follow-through (TaskActionView.swift:90-93): once the title
                     * is saved, the coordinator reconciles it into an action and OPENS that action.
                     * This closed the Phase 3 follow-through marker.
                     *
                     * `synchronize` rebuilds the WHOLE action set from the tasks it is given, so it gets
                     * the full cached list (`useUpdateTask` has already merged `saved` into it), never
                     * `[saved]` alone, which would drop every other task's action and reminder. Swift
                     * passes the full `model.tasks` too (TaskActionView.swift:92).
                     */
                    onSuccess: (saved) => {
                      const owner = profile?.id;
                      if (!owner || !saved) return;
                      const cached = queryClient.getQueryData<TasksResponse>(queryKeys.tasks.all())?.tasks ?? [];
                      const tasks = [...cached.filter((item) => item.id !== saved.id), saved];
                      void useCoordinator
                        .getState()
                        .synchronize(tasks, owner, zone)
                        .then(() => {
                          const created = useCoordinator.getState().actionForTask(saved.id);
                          if (created) useCoordinator.getState().open(created.id);
                        });
                    },
                  },
                );
              }}
            />
            )}
          </TaskPanel>}
          <TaskPanel id="steps" icon="list-outline" title="Steps" plain={hasBusinessResearch}
            summary={current.steps.length ? current.steps.filter(s => s.completedAt != null).length + '/' + current.steps.length : '0'}>
            <DetailField title="STEPS">
              <View style={styles.steps}>
                {current.steps.map((step) => (
                  <View key={step.id} style={[detailInputStyle(theme), styles.stepRow]}>
                    <TaskSymbol
                      name={step.completedAt === null || step.completedAt === undefined ? 'circle' : 'checkmark.circle.fill'}
                      size={20}
                      color={theme.colors.secondary}
                    />
                    <Text style={[theme.typography.body, styles.grow, { color: theme.colors.ink }]}>{step.title}</Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Remove step ${step.title}`}
                      onPress={() => set({ steps: current.steps.filter((item) => item.id !== step.id) })}
                      testID={`detail-step-remove-${step.id}`}
                      style={styles.stepRemove}
                    >
                      <TaskSymbol name="xmark" size={15} color={theme.colors.secondary} />
                    </Pressable>
                  </View>
                ))}
                <View style={styles.addStepRow}>
                  <View style={styles.grow}>
                    <DetailTextInput
                      value={newStep}
                      onChangeText={setNewStep}
                      placeholder="Add a step"
                      accessibilityLabel="Add task step"
                      onFocus={() => focusOn('step')}
                      onBlur={() => blurFrom('step')}
                      testID="detail-new-step"
                    />
                  </View>
                  <DetailOutlineButton
                    title="Add"
                    disabled={newStep.trim().length === 0 || current.steps.length >= 50}
                    onPress={() => {
                      setDraft(addStep());
                      setNewStep('');
                    }}
                    testID="detail-add-step"
                  />
                </View>
                {current.steps.length >= 50 ? (
                  <Text style={[styles.caption, { color: theme.colors.secondary }]}>Up to 50 steps per task.</Text>
                ) : null}
              </View>
            </DetailField>
          </TaskPanel>
        </>}
      </KeyboardAwareScrollView>
      {focusedField === null ? (
      <View
        style={[
          styles.footer,
          { backgroundColor: theme.colors.surface, borderTopColor: withAlpha(brand.nexdoIndigo, 0.1) },
          androidBar(theme),
          { paddingBottom: 12 + insets.bottom },
        ]}
        testID="detail-footer"
      >
        {!hasBusinessResearch && <>
          {focusSession?.taskId === task.id && <FocusSessionStrip />}
          <View style={styles.actionRow}>
            <Pressable accessibilityRole="button" accessibilityState={{ disabled: startDisabled }} disabled={startDisabled}
              onPress={() => startTask.mutate(task)} testID="detail-start-task"
              style={[styles.start, startDisabled && styles.dimmed]}>
              <Ionicons name="play" size={16} color="#FFFFFF" />
              <Text style={{ color: '#FFFFFF', fontWeight: '700' }}>{task.status === 'IN_PROGRESS' ? 'Task in progress' : 'Start task'}</Text>
            </Pressable>
            {focusSession?.taskId !== task.id && <View style={styles.footerButton}>
              <DetailOutlineButton
                title={'Focus ' + current.duration + 'm'}
                accessibilityLabel={`Start a ${current.duration}-minute focus session`}
                disabled={blocked || !canStartFocusSession(task.status, isDone(task))}
                onPress={() => {
                  void startFocus(task, current.duration).catch((cause: unknown) => {
                    Alert.alert('Focus session', cause instanceof Error ? cause.message : 'Please try again.');
                  });
                }}
                testID="detail-start-focus"
              />
            </View>}
          </View>
        </>}
        <View style={styles.actionRow}>
          {hasBusinessResearch ? (
            <View style={styles.footerButton}>
              <DetailOutlineButton
                title="Save changes"
                accessibilityLabel="Save task changes"
                icon="doc.text"
                tinted
                disabled={blocked || !valid || !dirty}
                onPress={() => persist()}
                testID="detail-save"
              />
            </View>
          ) : null}
          <View style={styles.footerButton}>
            <DetailOutlineButton
              title={isDone(task) ? 'Mark incomplete' : 'Mark complete'}
              accessibilityLabel={isDone(task) ? 'Mark task incomplete' : 'Mark task complete'}
              icon="checkmark"
              greenBackground
              disabled={blocked || !valid}
              onPress={markComplete}
              testID="detail-complete"
            />
          </View>
          {hasBusinessResearch || !dirty ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Save task changes"
            accessibilityState={{ disabled: blocked || !valid || !dirty }}
            disabled={blocked || !valid || !dirty}
            onPress={() => persist()}
            testID="detail-save"
            style={[styles.footerButton, !(valid && dirty) && styles.dimmed]}
          >
            {/* `.background(NexdoTheme.saveGradient, in: Capsule())` (TaskDetailsView.swift:225) —
                blue → indigo → magenta, not a flat tint. */}
            <LinearGradient colors={SAVE_GRADIENT} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={styles.saveCapsule}>
              {update.isPending ? <ActivityIndicator color="#FFFFFF" /> : null}
              <Text style={[styles.saveLabel, { color: '#FFFFFF' }]}>{update.isPending ? 'Saving…' : 'Save changes'}</Text>
            </LinearGradient>
          </Pressable>
          )}
        </View>
      </View>
      ) : null}

      {/* A scrollable picker keeps every phone number and URL reachable. */}
      {titleLinks.length > 1 ? (
        <Modal visible={titleLinksOpen} animationType="slide" transparent onRequestClose={() => setTitleLinksOpen(false)}>
          <View style={styles.sheetBackdrop}>
            <View style={[styles.sheet, { backgroundColor: theme.colors.surface, paddingBottom: 20 + insets.bottom }]}>
              <View style={styles.sheetBar}>
                <Text accessibilityRole="header" style={[styles.sheetTitle, { color: theme.colors.ink }]}>{titleActionLabel}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Cancel" onPress={() => setTitleLinksOpen(false)} style={styles.sheetDone}>
                  <Text style={[theme.typography.body, { color: theme.colors.link }]}>Cancel</Text>
                </Pressable>
              </View>
              <ScrollView style={styles.timeGrid} keyboardShouldPersistTaps="handled">
                {titleLinks.map((href, index) => (
                  <Pressable
                    key={href}
                    accessibilityRole="link"
                    accessibilityLabel={isTitlePhone(href) ? `Call ${titleDestination(href)}` : href}
                    accessibilityState={{ disabled: blocked }}
                    disabled={blocked}
                    onPress={() => openTitleLink(href)}
                    testID={`detail-title-link-${index}`}
                    style={[styles.titleLinkRow, { borderBottomColor: theme.colors.separator }]}
                  >
                    <Text style={[styles.inlineLink, styles.grow, { color: headerAccent }]}>{isTitlePhone(href) ? `Call ${titleDestination(href)}` : href}</Text>
                    <Ionicons name={isTitlePhone(href) ? 'call-outline' : 'open-outline'} size={17} color={headerAccent} />
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          </View>
        </Modal>
      ) : null}

      {/* The two `.datePickerStyle(.compact)` pickers (TaskDetailsView.swift:156-163). */}
      <Modal visible={picking !== null} animationType="slide" transparent onRequestClose={() => setPicking(null)}>
        <View style={styles.sheetBackdrop}>
          <View style={[styles.sheet, { backgroundColor: theme.colors.surface }]}>
            <View style={styles.sheetBar}>
              <Text accessibilityRole="header" style={[styles.sheetTitle, { color: theme.colors.ink }]}>
                {picking === 'time' ? 'Start time' : 'Schedule date'}
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Done" onPress={() => setPicking(null)} style={styles.sheetDone} testID="detail-schedule-done">
                <Text style={[theme.typography.body, { color: theme.colors.link }]}>Done</Text>
              </Pressable>
            </View>
            {/* Both chips only exist once `schedule` is set, so there is never a null to fall back from. */}
            {picking === 'date' && scheduleAt !== null ? (
              <MonthCalendar selected={scheduleAt} onSelect={(next) => set({ schedule: next })} timeZone={zone} />
            ) : null}
            {picking === 'time' && scheduleAt !== null ? (
              <TimeGrid selected={scheduleAt} onSelect={(next) => set({ schedule: next })} timeZone={zone} />
            ) : null}
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

/** `Color.purple`, `Color.green`, `Color.orange`: the iOS system colours on the information icons. */
const SYSTEM_PURPLE = '#AF52DE';
const SYSTEM_GREEN = '#34C759';
const SYSTEM_ORANGE = '#FF9500';

/**
 * The business-mode header (TaskDetailsView.swift:118-131): Close in a 42pt circle of indigo at 4% with a 12%
 * ring, beside a centred "Task Details". Android ahead of iOS, as iOS now does: Swift also drew a Back that did the
 * same as Close; it is gone, and the system Back still closes the page.
 */

function TaskPanel({ id, title, icon, summary, month, day, children, initial, plain, onLayout }: {
  id: string; title: string; icon: ComponentProps<typeof Ionicons>['name']; summary: string;
  month?: string; day?: string; children: React.ReactNode; initial?: boolean; plain?: boolean;
  onLayout?: ComponentProps<typeof View>['onLayout'];
}) {
  const theme = useTheme();
  const accent = taskDetailHeaderAccent(theme);
  const [open, setOpen] = useState(!!initial);
  const stacked = id === 'settings' || id === 'schedule';
  if (plain) return <View onLayout={onLayout} style={{ gap: 14 }}>{children}</View>;
  return (
    <View onLayout={onLayout} style={{ borderRadius: 18, borderWidth: 1, borderColor: withAlpha(accent, 0.18),
      backgroundColor: id === 'schedule' ? withAlpha(accent, 0.1) : theme.colors.surface }}>
      <Pressable testID={'panel-' + id} accessibilityRole="button" accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)} style={styles.panelHeader}>
        <View style={{ alignItems: 'center', justifyContent: 'center', minWidth: 40, minHeight: 40,
          backgroundColor: day ? theme.colors.surface : withAlpha(accent, 0.1), borderRadius: 12 }}>
          {day ? <>
            <Text style={{ color: accent, fontSize: 11, fontWeight: '700' }}>{month?.toUpperCase()}</Text>
            <Text style={{ color: theme.colors.ink, fontSize: 19, fontWeight: '700' }}>{day}</Text>
          </> : <Ionicons name={icon} size={22} color={accent} />}
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={{ color: theme.colors.ink, fontSize: 17, fontWeight: '600' }}>{title}</Text>
          {stacked && <Text style={{ color: theme.colors.secondary }}>{summary}</Text>}
        </View>
        {!stacked && <Text numberOfLines={1} style={{ color: theme.colors.secondary, maxWidth: '38%',
          paddingHorizontal: 6, borderRadius: 8, backgroundColor: withAlpha(accent, id === 'steps' ? 0.12 : 0) }}>{summary}</Text>}
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={17} color={accent} />
      </Pressable>
      {(open || id === 'next') && <View style={{ display: open ? 'flex' : 'none', gap: 14, padding: 12 }}>
        {children}
      </View>}
    </View>
  );
}

function BusinessHeader({ theme, blocked, onClose, more }: { more: React.ReactNode; theme: Theme; blocked: boolean; onClose: () => void }) {
  const accent = taskDetailHeaderAccent(theme);
  const circle = [styles.headerCircle, { backgroundColor: withAlpha(accent, theme.scheme === 'dark' ? 0.12 : 0.04), borderColor: withAlpha(accent, theme.scheme === 'dark' ? 0.25 : 0.12) }];
  return (
    <View style={styles.businessHeader} testID="detail-business-header">
      {more}
      <Text accessibilityRole="header" style={[styles.businessTitle, { color: theme.colors.ink }]}>
        Task Details
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close task details"
        accessibilityState={{ disabled: blocked }}
        disabled={blocked}
        onPress={onClose}
        style={circle}
        testID="detail-close"
      >
        <TaskSymbol name="xmark" size={20} color={accent} />
      </Pressable>
    </View>
  );
}

/** `taskIcon(_:color:)` (TaskDetailsView.swift:234-237): a 36×42 tile at 9% of the icon's colour. */
function InfoIcon({ name, color }: { name: ComponentProps<typeof Ionicons>['name']; color: string }) {
  return (
    <View style={[styles.infoIcon, { backgroundColor: withAlpha(color, 0.09) }]} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <Ionicons name={name} size={22} color={color} />
    </View>
  );
}

/**
 * The hour-and-minute half of the schedule. SwiftUI's compact `DatePicker` opens a wheel; this is a
 * list of half-hour slots, for the same reason `MonthCalendar` is hand-built — see its note.
 */
function TimeGrid({ selected, onSelect, timeZone }: { selected: number; onSelect: (next: number) => void; timeZone: string }) {
  const theme = useTheme();
  const midnight = startOfDay(selected, timeZone);
  const currentSlot = Math.floor((selected - midnight) / 1_800_000);

  return (
    <ScrollView style={styles.timeGrid}>
      {Array.from({ length: 48 }, (_, slot) => {
        const at = midnight + slot * 1_800_000;
        const label = timeLabel(at, timeZone);
        const isSelected = slot === currentSlot;
        return (
          <Pressable
            key={slot}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected: isSelected }}
            onPress={() => onSelect(at)}
            testID={`time-slot-${slot}`}
            style={styles.timeRow}
          >
            <Text style={[theme.typography.body, { color: isSelected ? theme.colors.link : theme.colors.ink }]}>{label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** `.capitalized` on an all-caps enum value: "NORMAL" reads as "Normal". */
function capitalised(value: string): string {
  return value.charAt(0) + value.slice(1).toLowerCase();
}

function byNumber(left: string, right: string): number {
  return Number(left) - Number(right);
}

function dateLabel(at: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(at));
  } catch {
    return dayKey(at, timeZone);
  }
}

function timeLabel(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(at));
}

export { NexdoLogoMark };

const styles = StyleSheet.create({
  fill: { flex: 1 },
  centre: { alignItems: 'center', justifyContent: 'center', padding: 24 },
  // `.padding(.horizontal, 20).padding(.vertical, 18)` with a bottom divider.
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 18, borderBottomWidth: StyleSheet.hairlineWidth },
  headerText: { flex: 1, gap: 5 },
  // `.font(.caption.weight(.bold)).tracking(1.7)`
  eyebrow: { fontSize: 12, lineHeight: 16, fontWeight: '700', letterSpacing: 1.7 },
  // `Label` spacing with `.caption.weight(.semibold)`.
  reminderLabel: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  reminderText: { fontSize: 12, lineHeight: 16, fontWeight: '600' },
  // `.font(.title3.weight(.semibold))`
  headerTitle: { fontSize: 20, lineHeight: 25, fontWeight: '600' },
  inlineLink: { textDecorationLine: 'underline' },
  titleLinkButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6 },
  titleLinkLabel: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  titleLinkRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  close: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  // `.padding(20)` with `VStack(spacing: 24)`.
  scroll: { padding: 16, gap: 12 },
  panelHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14 },
  actionRow: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  start: { flex: 1, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', minHeight: 48, backgroundColor: brand.nexdoIndigo, borderRadius: 14 },
  actions: { gap: 8 },
  metadata: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  controlGroup: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth },
  controlButton: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  // `.padding(12)`, corner radius 17.
  scheduleCard: { gap: 8, padding: 12, borderRadius: 17, borderWidth: StyleSheet.hairlineWidth },
  androidSchedule: { gap: 8 },
  scheduleRow: { flexDirection: 'row', gap: 12 },
  chip: { flex: 1, justifyContent: 'center' },
  steps: { gap: 8 },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stepRemove: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  addStepRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  grow: { flex: 1 },
  caption: { fontSize: 12, lineHeight: 16 },
  // `.padding(.horizontal, 16).padding(.vertical, 12)` over `.regularMaterial`, divider on top.
  // paddingBottom is added at render from the safe-area inset: on gesture-nav Android this bar
  // otherwise sits under the navigation controls. See StickyFooter for the shared version.
  footer: { gap: 10, paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth },
  footerButton: { flex: 1 },
  dimmed: { opacity: 0.55 },
  saveCapsule: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 46, paddingHorizontal: 12, borderRadius: 999 },
  saveLabel: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  sheetBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0, 0, 0, 0.35)' },
  sheet: { padding: 20, gap: 14, borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '80%' },
  sheetBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sheetTitle: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  sheetDone: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
  timeGrid: { maxHeight: 320 },
  timeRow: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  // Business header: `.padding(.horizontal, 20).padding(.vertical, 14)`, 42pt circles, `.headline`.
  businessHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 14 },
  headerCircle: { width: 42, height: 42, borderRadius: 21, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  headerCircleSlot: { width: 42, height: 42 },
  businessTitle: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  // `agentTaskInformation`: `VStack(spacing: 12)`, the eyebrow `.caption.weight(.bold).tracking(1.8)`.
  information: { gap: 12 },
  informationHeader: { flexDirection: 'row', alignItems: 'center' },
  informationTitle: { fontSize: 12, lineHeight: 16, fontWeight: '700', letterSpacing: 1.8 },
  sliders: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 14, borderRadius: 13, borderWidth: 1 },
  // `VStack(spacing: 18)…padding(14)` in an 18pt card with an indigo 5% stroke and shadow.
  informationCard: {
    gap: 18,
    padding: 14,
    borderRadius: 18,
    borderWidth: 1,
    shadowColor: '#3D29F0',
    shadowOpacity: 0.04,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
  },
  informationRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  informationRowTight: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  informationPair: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  informationField: { gap: 5 },
  // Level with the field under its 16pt caption and 5pt gap.
  infoIcon: { width: 36, height: 42, marginTop: 22, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
});
