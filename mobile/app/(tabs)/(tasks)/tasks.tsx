import { useAvatar } from '../../../src/query/useAvatar';
import { router } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, LayoutAnimation, Pressable, RefreshControl, ScrollView, StyleSheet, TextInput, View, type ListRenderItem } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { CreationCard, DatePill, HeaderButton, SectionHeader, TaskCard, TaskEmptyState, TaskSymbol, Text } from '../../../src/components';
import { ReorderableCell, ReorderableRow, ReorderProvider } from '../../../src/components/ReorderableList';
import { DEPART_MS, DEPART_REDUCED_MS, MomentTaskRow } from '../../../src/components/TaskCard';
import { ProjectsList } from '../../../src/components/ProjectsList';
import { sectionDateLabel, TaskTabs } from '../../../src/components/TaskListParts';
import { TasksTopBar, TodayBackdrop } from '../../../src/components/TodayShell';
import { momentIdFromEntry, momentTasks } from '../../../src/features/calendar/momentSchedule';
import { momentDate, momentDay } from '../../../src/features/moments/dates';
import type { ImportantMoment } from '../../../src/api/moments';
import { momentIcon, typeLabel } from '../../../src/features/moments/domain';
import { momentsStore, useMomentList } from '../../../src/features/moments/store';
import {
  loadTaskDisplayOrders,
  moveTask,
  orderedTasks,
  reorderTasks,
  saveTaskDisplayOrders,
  type TaskDisplayOrders,
} from '../../../src/features/tasks/displayOrder';
import {
  DATE_FILTER_EMPTY_TITLE,
  TASK_DATE_FILTERS,
  TASK_HISTORY_RANGES,
  selectDate,
  snapshot,
  type TaskDateFilter,
  type TaskHistoryRange,
} from '../../../src/lib/taskQuery';
import { sectionTitle } from '../../../src/lib/taskLabels';
import { useMinuteTick } from '../../../src/lib/useMinuteTick';
import { useProjects } from '../../../src/query/useProjects';
import type { NexdoProject, NexdoTask } from '../../../src/api/types';
import { withHistory } from '../../../src/query/taskHistory';
import { isDone } from '../../../src/lib/taskQuery';
import { useCompleteTask, useTasks, type ScheduleConflict } from '../../../src/query/useTasks';
import { useSession } from '../../../src/store/session';
import { useTaskQuery } from '../../../src/store/taskQuery';
import { androidChipScroll, isAndroid, useTheme } from '../../../src/theme';

/** The caption under the history-range picker (RootView.swift:1724). */
const HISTORY_RANGE_CAPTION: Record<TaskHistoryRange, string> = {
  'All time': 'All open and completed tasks, with open tasks first.',
  'This Month': 'Tasks scheduled within this calendar month.',
  'Last Month': 'Previous calendar month, plus upcoming open tasks.',
  'Last 2 weeks': 'History through today, plus upcoming open tasks.',
};

/**
 * `LinearGradient([Color(red: 0.973, green: 0.977, blue: 1), Color(red: 1, green: 0.914, blue: 0.969),
 * .white], topLeading → bottomTrailing)` (RootView.swift:1689-1690).
 */
const TASKS_BACKGROUND = ['#F8F9FF', '#FFE9F7', '#FFFFFF'] as const;

/** What a row can do. One object for the screen's life, so no row is drawn again for a new closure. */
type RowActions = {
  toggle: (task: NexdoTask) => void;
  move: (task: NexdoTask, offset: -1 | 1, group: string) => void;
  drop: (source: string, target: string, group: string) => void;
  drag: (dragging: boolean) => void;
};

type Row =
  | { kind: 'header'; key: string; title: string; date: string | null; count: number }
  | { kind: 'moment'; key: string; group: string; moment: ImportantMoment }
  | { kind: 'task'; key: string; group: string; task: NexdoTask; project: NexdoProject | undefined };

/** One card. Drawn again only when something it shows changes, not whenever the screen is. */
const TaskRow = memo(function TaskRow({
  task,
  group,
  project,
  timeZone,
  draggable,
  busy,
  completing,
  departing,
  locked,
  actions,
}: {
  task: NexdoTask;
  group: string;
  project: NexdoProject | undefined;
  timeZone: string;
  draggable: boolean;
  busy: boolean;
  completing: boolean;
  departing: boolean;
  locked: boolean;
  actions: RowActions;
}) {
  return (
    <ReorderableRow draggable={draggable} group={group} id={task.id} onDragChange={actions.drag} onDrop={actions.drop}>
      <TaskCard
        task={task}
        timeZone={timeZone}
        project={project}
        busy={busy}
        completing={completing}
        departing={departing}
        locked={locked}
        onToggle={() => actions.toggle(task)}
        onOpen={() => router.push(`/task/${task.id}`)}
        onMove={(offset) => actions.move(task, offset, group)}
      />
    </ReorderableRow>
  );
});

const MomentRow = memo(function MomentRow({ id, group, moment, actions }: { id: string; group: string; moment: ImportantMoment; actions: RowActions }) {
  return (
    <ReorderableRow draggable={false} group={group} id={id} onDragChange={actions.drag} onDrop={actions.drop}>
      <MomentTaskRow
        icon={momentIcon(moment.type) as never}
        // `moments.route = moment`: the same route a Moments notification opens.
        onOpen={() => momentsStore.setState({ route: moment, routedPlanID: null })}
        testID={`task-moment-${id}`}
        title={moment.title}
        type={typeLabel(moment.type)}
      />
    </ReorderableRow>
  );
});

/**
 * Port of `TasksView` (ios/App/RootView.swift:1663-1975).
 *
 * STRUCTURE NOTE, because it differs from the brief: Tasks and Projects are ONE screen in Swift, with
 * a Tasks / Projects pill pair switching between a task list and an inline `ProjectsView()`
 * (RootView.swift:1695-1704).
 * There is no separate Projects route, and no separate task-detail route either — tapping a task
 * opens `TaskEditor` as a SHEET (RootView.swift:1699), which for an existing task renders
 * `TaskDetailsView`. The routes here follow Swift.
 *
 * Also per Swift, and against the brief: there are no swipe actions and no long-press menu on a row.
 */
export default function Tasks() {
  const theme = useTheme();
  const profile = useSession((state) => state.profile);
  const avatar = useAvatar(profile);

  // `model.taskQuery` (NexdoApp.swift): shared with the filter sheet, which is its own route.
  const query = useTaskQuery((state) => state.query);
  const setQuery = useTaskQuery((state) => state.setQuery);
  const replaceQuery = useTaskQuery((state) => state.replace);
  const [showingProjects, setShowingProjects] = useState(false);
  const [searching, setSearching] = useState(false);
  const [conflict, setConflict] = useState<ScheduleConflict | null>(null);
  const [rangeOpen, setRangeOpen] = useState(false);
  const beginSearch = useTaskQuery((state) => state.beginSearch);
  const endSearch = useTaskQuery((state) => state.endSearch);
  // `@FocusState private var searchFocused` (RootView.swift:1672).
  const searchField = useRef<TextInput>(null);

  const android = isAndroid();
  const tasks = useTasks();
  const projects = useProjects();
  const complete = useCompleteTask({ onConflict: setConflict });

  // Hoisted out of the render branches: narrowing `tasks` by `isLoading` collapses `data` to `never`.
  // Completed and All, which a search uses too, list finished tasks: they wait for the history.
  const { data: loaded, isLoading, isError } = withHistory(tasks, query.status !== 'Open');
  const waitingForHistory = tasks.data !== undefined && loaded === undefined;
  const zone = profile?.timeZone ?? tasks.data?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const busy = complete.isPending;

  // `.task(id: momentsKey) { momentTasks = MomentSchedule.tasks(saved, timeZone:) }` (bb57e09,
  // RootView.swift:1787-1796): the Moments projected into the list, rebuilt when the moments, the zone
  // or the day change. Never saved, never sent.
  const moments = useMomentList();
  const today = momentDay(useMinuteTick(), zone);
  const momentEntries = useMemo(() => momentTasks(moments, zone, momentDate(today, zone)), [moments, zone, today]);

  // `@AppStorage("nexdo.taskDisplayOrders")` (d568989): the manual order, on this device, per account.
  // Display only — no date changes and nothing sent to the server.
  const [orders, setOrders] = useState<TaskDisplayOrders>({});
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    let live = true;
    void loadTaskDisplayOrders().then((saved) => {
      if (live) setOrders((current) => (Object.keys(current).length === 0 ? saved : current));
    });
    return () => {
      live = false;
    };
  }, []);
  /** `withAnimation(.easeInOut(duration: 0.2)) { displayOrders = encoded }`. */
  const applyOrders = (next: TaskDisplayOrders | null) => {
    if (!next) return;
    LayoutAnimation.configureNext(LayoutAnimation.create(200, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity));
    setOrders(next);
    void saveTaskDisplayOrders(next);
  };

  // `@State completingTask` / `departingTaskID` (bdb68ce): the row being completed keeps its original
  // place until the save succeeds and its exit has played.
  const reduceMotion = useReducedMotion();
  const [completing, setCompleting] = useState<NexdoTask | null>(null);
  const [departingId, setDepartingId] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );

  /** `completeWithAnimation(_:)` (RootView.swift:2060-2075). */
  const completeWithAnimation = (task: NexdoTask) => {
    if (completing !== null || busy) return;
    setCompleting(task);
    const finish = () => {
      if (!live.current) return;
      // `withAnimation { completingTask = nil; departingTaskID = nil }`: the list closes up over the row.
      LayoutAnimation.configureNext(LayoutAnimation.create(reduceMotion ? 150 : 250, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity));
      setCompleting(null);
      setDepartingId(null);
    };
    complete.mutate(task, {
      onSuccess: () => {
        // A restore has no exit; a completion leaves once the save is confirmed.
        if (isDone(task) || !live.current) return finish();
        setDepartingId(task.id);
        setTimeout(finish, reduceMotion ? DEPART_REDUCED_MS : DEPART_MS);
      },
      // A failed save leaves the row where it was.
      onError: finish,
    });
  };

  // `model.taskQuery.snapshot(displayedTasks + momentTasks, timeZone: zone)` (RootView.swift:1726), with
  // `displayedTasks` holding the completing row as it was.
  const view = useMemo(() => {
    const displayed = (loaded?.tasks ?? []).map((task) => (completing?.id === task.id ? completing : task));
    return snapshot(query, [...displayed, ...momentEntries], zone);
  }, [query, loaded, momentEntries, zone, completing]);

  // Every section flattened into the list's rows: its header, then its cards in the saved manual order
  // (`ForEach(orderedTasks(group.tasks))`).
  const projectList = projects.data?.projects;
  const loadingFirst = isLoading && (loaded?.tasks.length ?? 0) === 0;
  const rows = useMemo<Row[]>(() => {
    if (loadingFirst) return [];
    const projectsById = new Map(projectList?.map((project) => [project.id, project]));
    const now = momentDate(today, zone);
    return view.sections.flatMap((section): Row[] => {
      const title = sectionTitle(section.date, zone, now);
      const date = sectionDateLabel(section.date, zone);
      return [
        {
          kind: 'header',
          key: `section-${section.id}`,
          title: section.isDone && query.status === 'All' ? `Completed · ${title}` : title,
          // Android ahead of iOS: Swift repeats a plain day's title as its caption ("Friday, Sep 18"
          // twice); the caption is drawn only under Today, Yesterday and Tomorrow.
          date: date === title ? null : date,
          count: section.tasks.length,
        },
        ...orderedTasks(section.tasks, orders, profile?.id).map((task): Row => {
          const momentId = momentIdFromEntry(task.id);
          const moment = momentId === null ? undefined : moments.find((item) => item.id === momentId);
          if (moment) return { kind: 'moment', key: task.id, group: section.id, moment };
          return { kind: 'task', key: task.id, group: section.id, task, project: task.projectId ? projectsById.get(task.projectId) : undefined };
        }),
      ];
    });
  }, [loadingFirst, view.sections, zone, today, query.status, orders, profile?.id, moments, projectList]);

  const tasksIn = (group: string) => view.sections.find((section) => section.id === group)?.tasks ?? [];
  const current = useRef<Omit<RowActions, 'drag'> | null>(null);
  useEffect(() => {
    current.current = {
      toggle: completeWithAnimation,
      move: (task, offset, group) => applyOrders(moveTask(orders, profile?.id, task.id, offset, tasksIn(group))),
      drop: (source, target, group) => applyOrders(reorderTasks(orders, profile?.id, source, target, tasksIn(group))),
    };
  });
  const actions = useMemo<RowActions>(
    () => ({
      toggle: (task) => current.current?.toggle(task),
      move: (task, offset, group) => current.current?.move(task, offset, group),
      drop: (source, target, group) => current.current?.drop(source, target, group),
      drag: setDragging,
    }),
    [],
  );

  const draggable = profile?.id !== undefined;
  const completingId = completing && !isDone(completing) ? completing.id : null;
  const locked = completing !== null;
  const renderRow = useCallback<ListRenderItem<Row>>(
    ({ item }) => {
      if (item.kind === 'header') {
        return (
          <View style={styles.sectionHeader}>
            <SectionHeader title={item.title} date={item.date} count={item.count} />
          </View>
        );
      }
      if (item.kind === 'moment') return <MomentRow actions={actions} group={item.group} id={item.key} moment={item.moment} />;
      return (
        <TaskRow
          actions={actions}
          busy={busy}
          completing={completingId === item.task.id}
          departing={departingId === item.task.id}
          draggable={draggable}
          group={item.group}
          locked={locked}
          project={item.project}
          task={item.task}
          timeZone={zone}
        />
      );
    },
    [actions, busy, completingId, departingId, draggable, locked, zone],
  );

  // `.alert` from `confirmScheduleWarnings` (NexdoApp.swift:87-98).
  if (conflict) {
    const pending = conflict;
    setConflict(null);
    Alert.alert('Review this time', pending.warnings.join('\n\n'), [
      { text: 'Keep previous schedule', style: 'cancel', onPress: pending.cancel },
      { text: 'Save anyway', onPress: pending.confirm },
    ]);
  }

  // RootView.swift:1789 — switching to All resets the history range and the status filter, except during a search.
  const setDate = (date: TaskDateFilter) => replaceQuery(selectDate(query, date, searching || query.search.length > 0));

  // The magnifier (RootView.swift:1792-1797): opening a search resets the filters to every date,
  // status and priority (`beginSearch`); closing it clears the term and restores them (`endSearch`).
  const toggleSearch = () => {
    const next = !searching;
    setSearching(next);
    if (next) beginSearch();
    else endSearch();
    if (next) setTimeout(() => searchField.current?.focus(), 0);
    else searchField.current?.blur();
  };

  return (
    <View style={styles.fill}>
      {/* Swift's gradient has no dark variant; under it `nexdoInk` (white in dark) would sit on near
          white. Dark keeps the subtle backdrop the screen used before. */}
      {theme.scheme === 'dark' ? (
        <TodayBackdrop subtle />
      ) : (
        <LinearGradient
          colors={[...TASKS_BACKGROUND]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
          testID="tasks-background"
        />
      )}
      <View style={styles.content}>
        {/* `.sheet(isPresented: $account) { AccountView() }` (RootView.swift:1702). */}
        <TasksTopBar name={profile?.name ?? ''} photo={avatar} onAccount={() => router.push('/account')} />

        {/* `header` (RootView.swift:1729-1747) */}
        <View style={styles.header}>
          <View style={styles.headerText}>
            <Text accessibilityRole="header" style={[styles.title, { color: theme.colors.ink }]}>
              Tasks
            </Text>
            <Text style={[styles.subtitle, { color: theme.colors.secondary }]}>Turn intent into action.</Text>
          </View>
          {!showingProjects ? (
            <View style={styles.headerButtons}>
              <HeaderButton icon="slider.horizontal.3" label="Task filters" onPress={() => router.push('/task/filters')} />
              <HeaderButton icon="magnifyingglass" label="Search tasks" onPress={toggleSearch} />
            </View>
          ) : null}
        </View>

        {/* `HStack(spacing: 0) { taskTab("Tasks") taskTab("Projects") }` (RootView.swift:1695-1701), on
            both platforms: the pill pair replaced the segmented picker and Android's `SegmentRow`. */}
        <TaskTabs
          projects={showingProjects}
          onChange={(projects) => {
            // `.onChange(of: showingProjects) { searchFocused = false }`
            searchField.current?.blur();
            setShowingProjects(projects);
          }}
        />

        {showingProjects ? (
          <ProjectsList
            tasks={tasks.data?.tasks ?? []}
            historyPending={tasks.data?.historyPending}
            onOpenProject={(projectId) => router.push(`/project/${projectId}`)}
            onOpenUnassigned={() => router.push('/project/unassigned')}
            onNewProject={() => router.push('/project/new')}
            onRefresh={() => {
              void tasks.refetch();
              void projects.refetch();
            }}
            refreshing={tasks.isRefetching || projects.isRefetching}
          />
        ) : (
          <ReorderProvider>
            <FlatList
              data={rows}
              renderItem={renderRow}
              keyExtractor={rowKey}
              CellRendererComponent={ReorderableCell}
              // Enough for the first screen; the rest is drawn as it comes near.
              initialNumToRender={12}
              windowSize={7}
              // A held card is drawn outside its own cell.
              removeClippedSubviews={false}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="interactive"
              showsVerticalScrollIndicator={false}
              // A held card is being dragged, not the list.
              scrollEnabled={!dragging}
              contentContainerStyle={styles.list}
              testID="tasks-list"
              // `.refreshable { await model.refreshTasks(); await moments.refresh() }` (bb57e09).
              refreshControl={
                <RefreshControl
                  refreshing={tasks.isRefetching}
                  onRefresh={() => {
                    void tasks.refetch();
                    void momentsStore.getState().refresh();
                  }}
                />
              }
              // An element, not a component, so typing in the search field never remounts it.
              ListHeaderComponent={
                <View style={styles.listHeader}>
                  {searching || query.search.length > 0 ? (
                    <View style={[styles.searchField, { backgroundColor: theme.colors.surface }]}>
                      <TaskSymbol name="magnifyingglass" size={17} color={theme.colors.secondary} />
                      <TextInput
                        ref={searchField}
                        accessibilityLabel="Search tasks"
                        placeholder="Search your tasks"
                        placeholderTextColor={theme.colors.secondary}
                        value={query.search}
                        onChangeText={(search) => setQuery({ search })}
                        autoCorrect={false}
                        returnKeyType="search"
                        style={[theme.typography.body, styles.searchInput, { color: theme.colors.ink }]}
                      />
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Close search"
                        onPress={() => {
                          endSearch();
                          setSearching(false);
                          searchField.current?.blur();
                        }}
                        style={styles.searchClose}
                      >
                        <TaskSymbol name="xmark.circle.fill" size={20} color={theme.colors.secondary} />
                      </Pressable>
                    </View>
                  ) : null}

                  {/* `creationActions` (RootView.swift:1795-1801) */}
                  {/* Android stacks the two cards, one per row (docs/android-polish.md §2). */}
                  <View style={[styles.creationRow, android && styles.creationColumn]} testID="creation-row">
                    <CreationCard
                      title="Add by Voice"
                      subtitle="Tap and speak"
                      icon="mic.fill"
                      isVoice
                      onPress={() => router.push('/task/voice-capture')}
                      testID="add-by-voice"
                    />
                    <CreationCard
                      title="Add Manually"
                      subtitle="Type a task"
                      icon="plus"
                      isVoice={false}
                      onPress={() => router.push('/task/new')}
                      testID="add-manually"
                    />
                  </View>

                  {/* `datePills` (RootView.swift:1783-1806) */}
                  {/* Android: the row bleeds to the screen edges with 16 of content padding, so the last
                      chip scrolls fully into view instead of being cut at the content inset. */}
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={android ? PILL_SCROLL.style : undefined}
                    contentContainerStyle={[styles.pills, android && PILL_SCROLL.contentContainerStyle]}
                    testID="date-pills"
                  >
                    {TASK_DATE_FILTERS.map((filter) => (
                      <DatePill
                        key={filter}
                        filter={filter}
                        count={waitingForHistory ? null : view.counts[filter]}
                        selected={query.date === filter}
                        onPress={() => setDate(filter)}
                      />
                    ))}
                  </ScrollView>

                  {/* `if model.taskQuery.date == .all && search.trimmed.isEmpty { … }` (RootView.swift:1714-1726):
                      the history-range picker and its caption, on the All pill and only while no search term
                      is entered — a search already spans every date. */}
                  {query.date === 'All' && query.search.trim() === '' ? (
                    <View style={styles.historyRange}>
                      <View style={styles.historyRangeRow}>
                        <Text style={[styles.historyRangeTitle, { color: theme.colors.ink }]}>History range</Text>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`History range, ${query.historyRange}`}
                          accessibilityState={{ expanded: rangeOpen }}
                          onPress={() => setRangeOpen((open) => !open)}
                          hitSlop={8}
                          style={styles.historyRangeValue}
                          testID="history-range"
                        >
                          <Text style={[theme.typography.body, { color: theme.colors.link }]}>{query.historyRange}</Text>
                          <TaskSymbol name="chevron.up.chevron.down" size={13} color={theme.colors.link} />
                        </Pressable>
                      </View>
                      {rangeOpen ? (
                        <View style={[styles.rangeMenu, { backgroundColor: theme.colors.surface, borderColor: theme.colors.separator }]}>
                          {TASK_HISTORY_RANGES.map((range, index, all) => (
                            <Pressable
                              key={range}
                              accessibilityRole="button"
                              accessibilityLabel={range}
                              accessibilityState={{ selected: query.historyRange === range }}
                              onPress={() => {
                                setQuery({ historyRange: range });
                                setRangeOpen(false);
                              }}
                              style={[
                                styles.rangeOption,
                                index < all.length - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.separator },
                              ]}
                              testID={`history-range-${range}`}
                            >
                              <Text style={[theme.typography.body, styles.grow, { color: theme.colors.ink }]}>{range}</Text>
                              {query.historyRange === range ? <TaskSymbol name="checkmark" size={16} color={theme.colors.link} /> : null}
                            </Pressable>
                          ))}
                        </View>
                      ) : null}
                      <Text style={[styles.historyRangeCaption, { color: theme.colors.secondary }]}>{HISTORY_RANGE_CAPTION[query.historyRange]}</Text>
                    </View>
                  ) : null}

                  {/* `taskSections` (RootView.swift:1808-1842): what stands above, or in place of, the rows. */}
                  {loadingFirst ? (
                    <View style={styles.loading}>
                      <ActivityIndicator />
                      <Text style={[theme.typography.body, { color: theme.colors.secondary }]}>Loading tasks…</Text>
                    </View>
                  ) : null}
                  {isError ? (
                    <View style={styles.loadFailed}>
                      <Text style={[theme.typography.body, { color: theme.colors.ink }]}>Couldn’t load your tasks.</Text>
                      <Pressable accessibilityRole="button" accessibilityLabel="Retry" onPress={() => void tasks.refetch()} style={styles.retry}>
                        <Text style={[theme.typography.body, { color: theme.colors.link }]}>Retry</Text>
                      </Pressable>
                    </View>
                  ) : null}
                  {view.tasks.length === 0 && !isError && !isLoading ? (
                    <TaskEmptyState
                      title={query.search.length === 0 ? DATE_FILTER_EMPTY_TITLE[query.date] : 'No matching tasks'}
                      onAdd={() => router.push('/task/new')}
                    />
                  ) : null}
                </View>
              }
            />
          </ReorderProvider>
        )}
      </View>
    </View>
  );
}

const rowKey = (row: Row) => row.key;

/** Android: the shared chip row, cancelling `content`'s 20 so it scrolls to the screen edges. */
const PILL_SCROLL = androidChipScroll(20);

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // `.padding(.horizontal, 20)` with `VStack(spacing: 16)` (RootView.swift:1691, 1749).
  content: { flex: 1, paddingHorizontal: 20, gap: 16 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  headerText: { flex: 1, gap: 2 },
  // `.font(.system(.largeTitle, weight: .bold))`
  title: { fontSize: 34, lineHeight: 41, fontWeight: '700' },
  subtitle: { fontSize: 15, lineHeight: 20 },
  headerButtons: { flexDirection: 'row', gap: 10 },
  list: { paddingBottom: 24 },
  listHeader: { gap: 12 },
  searchField: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 14, borderRadius: 16 },
  searchInput: { flex: 1, paddingVertical: 0 },
  searchClose: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  creationRow: { flexDirection: 'row', gap: 12 },
  creationColumn: { flexDirection: 'column' },
  grow: { flex: 1 },
  pills: { gap: 7 },
  // `VStack(alignment: .leading, spacing: 6)` (RootView.swift:1670).
  historyRange: { gap: 6 },
  historyRangeRow: { flexDirection: 'row', alignItems: 'center' },
  historyRangeTitle: { flex: 1, fontSize: 15, lineHeight: 21, fontWeight: '700' },
  historyRangeValue: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44 },
  historyRangeCaption: { fontSize: 12, lineHeight: 16 },
  rangeMenu: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  rangeOption: { flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: 16 },
  loading: { alignItems: 'center', justifyContent: 'center', gap: 8, padding: 30 },
  loadFailed: { alignItems: 'center', gap: 8, padding: 16 },
  retry: { minHeight: 44, justifyContent: 'center' },
  // The list's spacing between sections; each card brings its own 8 (`ReorderableRow`).
  sectionHeader: { marginTop: 12 },
});
