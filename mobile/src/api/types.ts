// Wire types ported from ios/Sources/NexdoCore/Models.swift (preferences from ProfileSettings.swift),
// compared with src/lib/types.ts in the web app.
//
// Conventions:
// - A Swift `Optional` decodes both a missing key and `null`, so it becomes `field?: T | null`.
// - Keys use the JSON names on the wire. Where Swift renames a key with CodingKeys, the Swift name is noted.
// - Where the web type and the Swift type disagree, the Swift shape (what the iPhone app relies on) is used and
//   the web difference is noted in a DIVERGENCE comment. Web-only fields the server sends are added as optional.
// - Presentation helpers in Models.swift (ProfileName, ServerDate, weather symbols) are logic, not types,
//   and are ported in the phase that needs them.

// MARK: Account

export type ProfilePreferences = {
  /** d568989: weekday numbers, 0 = Sunday, comma-separated ("0,1,2,3,4,5,6" by default). Optional in Swift; never null on the wire. */
  workingDays?: string;
  workStart: string;
  workEnd: string;
  quietStart: string;
  quietEnd: string;
  confirmationLevel: string;
  voiceEnabled: boolean;
  personalizationEnabled: boolean;
  pushEnabled: boolean;
  emailEnabled: boolean;
  smsEnabled: boolean;
  morningSummary: boolean;
  eveningSummary: boolean;
  phoneNumber?: string | null;
  // DIVERGENCE: the web `PreferenceForm` also has `transcriptRetentionDays`; Swift does not decode it.
  // GET /api/me returns the whole preference row, so it is present on the wire.
  transcriptRetentionDays?: number;
};

export type NextActionPreference = {
  enabled: boolean;
  switchingThreshold: number;
};

/** GET /api/me → `user`. No web type exists; the shape comes from src/app/api/me/route.ts. */
export type Profile = {
  shoppingAgentEnabled?: boolean;
  id: string;
  name: string;
  email: string;
  timeZone: string;
  photo?: string | null;
  preference?: ProfilePreferences | null;
  nextAction?: NextActionPreference | null;
};

export type ProfileResponse = { user: Profile };

/**
 * `VoiceUsage` (ios/Sources/NexdoCore/Models.swift:23-30): the receipt both `GET` and `POST
 * /api/voice/usage` answer with (src/server/voice/usage.ts:12-15). `month` is `yyyy-MM` in the
 * account zone; `asOf` is an ISO 8601 instant.
 */
export type VoiceUsage = {
  month: string;
  usedSeconds: number;
  limitMinutes: number;
  remainingSeconds: number;
  asOf: string;
};

/**
 * The `POST /api/voice/usage` body (src/app/api/voice/usage/route.ts:8; Swift's `Input`,
 * ios/App/NexdoApp.swift:536). `durationSeconds` is the session's CUMULATIVE active time: the server
 * keeps the larger of it and what it already has for that `sessionId` (src/server/voice/usage.ts:28).
 */
export type VoiceUsageInput = { sessionId: string; durationSeconds: number };

/** `ProfileSettingsInput` (ios/Sources/NexdoCore/ProfileSettings.swift:22-27). PATCH /api/settings. */
export type ProfileSettingsInput = {
  name: string;
  timeZone: string;
  preference: ProfilePreferences;
  nextAction: NextActionPreference;
};

/**
 * PATCH /api/settings success body (src/app/api/settings/route.ts:78).
 *
 * `profile` is present ONLY when the request carried a `photo` key — the route returns the persisted
 * row "so clients do not depend on a second, potentially stale profile read". `ProfilePhotoReceipt`
 * (ios/App/NexdoApp.swift:273-276) decodes exactly that.
 */
export type SettingsResponse = { ok: boolean; profile?: { id: string; photo: string | null } | null };

/** POST /api/calendar/sync (src/app/api/calendar/sync/route.ts:24). Swift decodes only `error`. */
export type CalendarSyncResponse = { results: { error?: string | null }[] };

/**
 * One row of `GET /api/calendar/connections` (src/app/api/calendar/connections/route.ts:9-12), as
 * `CalendarConnection` decodes it (ios/Sources/NexdoCore/ProfileSettings.swift:28-35). The server also
 * sends `calendarId` and `visible`, which Swift ignores.
 */
export type CalendarConnection = {
  id: string;
  provider: string;
  accountEmail?: string | null;
  calendarName?: string | null;
  status: string;
  /** ISO 8601 with fractional seconds, or null before the first sync. */
  lastSyncedAt?: string | null;
  writeEnabled: boolean;
};

export type CalendarConnectionsResponse = { connections: CalendarConnection[]; defaultCalendarId?: string | null };

/** POST /api/auth/login success body (src/app/api/auth/login/route.ts). Swift discards it and reloads /api/me. */
export type LoginResponse = { id: string; name: string; email: string };

export type PasswordResetResponse = { message: string; delivered: boolean };

/**
 * POST /api/auth/register success body (src/app/api/auth/register/route.ts).
 * Port of `RegistrationResponse` (ios/Sources/NexdoCore/EmailVerification.swift:3–7), which decodes
 * only the three fields the verify screen needs. `developmentCode` is present only when the server
 * runs outside production with email delivery mocked.
 */
export type RegistrationResponse = {
  verificationProof?: string;
  id?: string;
  name?: string;
  email: string;
  emailVerificationRequired?: boolean;
  emailSent?: boolean;
  developmentCode?: string;
};

/**
 * POST /api/auth/verify-email/resend success body (src/app/api/auth/verify-email/resend/route.ts).
 * Port of `CodeDeliveryResponse` (ios/Sources/NexdoCore/EmailVerification.swift:9–12).
 */
export type CodeDeliveryResponse = { message: string; delivered: boolean };

/** POST /api/auth/apple success body (src/app/api/auth/apple/route.ts). */
export type AppleAuthResponse = { id: string; name: string; email: string };

// MARK: Tasks

export type TaskCategoryMetadata = { name: string };

export type TaskStep = {
  id: string;
  title: string;
  completedAt?: string | null;
  // DIVERGENCE: the web `AgendaTask.subtasks` items have no `sortOrder`; Swift requires it.
  sortOrder: number;
};

export type TaskRecurrence = {
  frequency: string;
  interval: number;
  // DIVERGENCE: the web `AgendaTask.recurrence` has only `frequency` and `interval`.
  byWeekday?: string | null;
  until?: string | null;
  count?: number | null;
};

export type NexdoTask = {
  id: string;
  title: string;
  status: string;
  priority: string;
  durationMin: number;
  notes?: string | null;
  startAt?: string | null;
  dueAt?: string | null;
  category?: TaskCategoryMetadata | null;
  completedAt?: string | null;
  projectId?: string | null;
  energyLevel?: string | null;
  splittable?: boolean | null;
  critical?: boolean | null;
  minFocusMin?: number | null;
  timeZone?: string | null;
  subtasks?: TaskStep[] | null;
  recurrence?: TaskRecurrence | null;
  /**
   * Smart life reminders (ios/Sources/NexdoCore/Models.swift:57-60; Prisma `Task` columns,
   * prisma/schema.prisma:184-187). Set by the server when `POST /api/tasks` recognises a life reminder
   * (src/app/api/tasks/route.ts:46-67); null or absent on every other task.
   *
   * `reminderAt` is an ISO 8601 instant. `lifeReminderType` is a `String?` in Swift, not an enum: the
   * server writes one of `LIFE_REMINDER_TYPES` (src/lib/life-reminders.ts:3), and an unknown value
   * simply has no label (`lifeReminderLabel`). `lifeReminderConfidence` is 0...1.
   */
  reminderAt?: string | null;
  lifeReminderType?: string | null;
  lifeReminderConfidence?: number | null;
  originalUserText?: string | null;
  // DIVERGENCE: the web `AgendaTask` requires `createdAt` and has `waitingOn`; Swift decodes neither.
  createdAt?: string;
  updatedAt?: string;
  waitingOn?: string | null;
};

export type TasksResponse = {
  tasks: NexdoTask[];
  // Swift keeps this optional (the required form is commented out in Models.swift); the server always sends it.
  timeZone?: string | null;
  /** What the server said of the finished tasks. Absent from a server that sends every task at once. */
  history?: TaskHistory;
  /** Set on the device, never by the server: `tasks` holds only the open ones so far. */
  historyPending?: true;
  /** With `historyPending`: the finished tasks could not be read. */
  historyFailed?: true;
};

/** The state of the finished tasks (`taskHistoryState`, src/server/task-list.ts). */
export type TaskHistory = {
  total: number;
  /** When the most recently changed one changed, ISO 8601. */
  latest: string | null;
  /** A digest of the folder, category and tag names shown with them. */
  labels: string;
};

/** GET /api/tasks?scope=history: most recently changed first. */
export type TaskHistoryPage = { tasks: NexdoTask[]; nextCursor: string | null; history: TaskHistory };

// MARK: Calendar and agenda

/** Matches the web `AgendaEvent`. */
/** `CalendarEvent` (ios/Sources/NexdoCore/Models.swift:91-103). Phase 12 adds the detail fields. */
export type CalendarEvent = {
  id: string;
  title: string;
  startAt: string;
  endAt: string;
  allDay?: boolean | null;
  notes?: string | null;
  location?: string | null;
  timeZone?: string | null;
  /** `"harbor"` for events made in Nexdo, else the provider (`"google"`, …). */
  source?: string | null;
  connectionId?: string | null;
  /** Set by Mark Complete (`PATCH /api/calendar/events/{id} { completed }`); never pushed to the provider. */
  completedAt?: string | null;
};

export type Agenda = {
  timeZone: string;
  // DIVERGENCE: the web `AgendaPayload.range` also has `from` and `to`.
  range: { days: string[]; from?: string; to?: string };
  tasks: NexdoTask[];
  events: CalendarEvent[];
  overdue: NexdoTask[];
  // DIVERGENCE: web-only lists on `AgendaPayload`; Swift does not decode them.
  waiting?: NexdoTask[];
  unscheduled?: NexdoTask[];
  important?: NexdoTask[];
};

// MARK: Schedule intelligence

export type ScheduleTimelineItem = {
  id: string;
  sourceId: string;
  kind: string;
  title: string;
  startAt: string;
  endAt?: string | null;
  allDay: boolean;
  deadlineOnly: boolean;
  past: boolean;
};

export type ScheduleAttentionItem = {
  id: string;
  label: string;
  title: string;
  explanation: string;
  recommendedAction: string;
  kind: string;
  taskId?: string | null;
  taskIds?: string[] | null;
  requiredMinutes?: number | null;
  deadlineAt?: string | null;
};

export type ScheduleRecommendation = {
  title: string;
  explanation: string;
  additionalAdvice?: string | null;
  kind: string;
  taskId?: string | null;
};

export type ScheduleIntelligenceResponse = {
  today: {
    day: string;
    timeZone: string;
    commitments: number;
    appointments: number;
    tasks: number;
    overdue: number;
    availableMinutes: number;
    timeline: ScheduleTimelineItem[];
    attention: ScheduleAttentionItem[];
    recommendation: ScheduleRecommendation;
  };
};

// MARK: Assistant

export type AssistantScheduleChange = {
  taskId: string;
  title: string;
  before?: string | null;
  after: string;
  durationMin: number;
  reason: string;
};

export type AssistantTurn = {
  voiceEnabled?: boolean;
  createdTaskId?: string | null;
  spoken: string;
  // DIVERGENCE: the web `PlanPayload.visual` requires appointments, tasks, overdue, next and rangeLabel;
  // the Swift assistant turn treats all but `summary` as optional and adds `sections`.
  visual: {
    summary: string;
    sections?: { title: string; items: string[] }[] | null;
    tasks?: string[] | null;
    appointments?: string[] | null;
    overdue?: string[] | null;
    next?: string | null;
  };
  contextActionId?: string | null;
  confirmation?: { actionId: string; prompt: string } | null;
  executive?: { proposedScheduleChanges: AssistantScheduleChange[] } | null;
};

export type AssistantRequest = {
  transcript: string;
  contextActionId?: string;
  confirmActionId?: string;
  rejectActionId?: string;
};

/** POST /api/tasks and PATCH /api/tasks/[id] success body (src/app/api/tasks/route.ts:71). */
export type TaskResponse = {
  task: NexdoTask;
  /** `task` is exactly what the list would show for it, so the list need not be read again. */
  full?: boolean;
  /** With `full`: the next occurrence, which completing a repeating task created. */
  next?: NexdoTask;
  /** Present only for a focus start (Phase 4); Swift decodes it as an optional receipt. */
  focus?: { minutes: number; workSessionId: string | null; focusToken: string } | null;
};

// MARK: Projects

/** Port of `NexdoProject` (ios/Sources/NexdoCore/Projects.swift:3-11). */
export type NexdoProject = {
  id: string;
  name: string;
  color: string;
  createdAt: string;
  updatedAt: string;
  completedTaskCount: number;
  totalTaskCount: number;
};

/** GET /api/projects success body (src/server/projects.ts `listProjects`). */
export type ProjectsResponse = {
  projects: NexdoProject[];
  unassignedTaskCount: number;
};

/** POST /api/projects and PATCH /api/projects/[id] success body. */
export type ProjectResponse = { project: NexdoProject };

/** The create/update body: `ProjectInput` (Projects.swift:17). */
export type ProjectInput = { name: string; color: string };

/**
 * The create body: `TaskSaveInput` (ios/Sources/NexdoCore/TaskSaveInput.swift:7-21).
 *
 * `startAt` is sent on create only — the server assigns both `startAt` and `dueAt` from it
 * (src/app/api/tasks/route.ts:44-56) — and omitted on edit, so an edit never silently reschedules.
 */
export type TaskCreateInput = {
  projectId?: string | null;
  title: string;
  notes: string;
  durationMin: number;
  startAt: string;
};

// MARK: Today

/** `DoNowRecommendation.Choice` (ios/Sources/NexdoCore/DoNowRecommendation.swift:7-15). */
export type DoNowChoice = {
  taskId: string;
  title: string;
  durationMin: number;
  focusMinutes: number;
  partial: boolean;
  dueAt?: string | null;
  reasons: string[];
};

/** `DoNowRecommendation.Next` (DoNowRecommendation.swift:16-23). */
export type DoNowNext = {
  bestAction?: DoNowChoice | null;
  alternatives: DoNowChoice[];
  /** d568989: today is not one of the saved working days (src/lib/executive-recommendations.ts:188). */
  outsideWorkingDay?: boolean | null;
  outsideWorkingHours?: boolean | null;
  remainingWorkingMinutesToday?: number | null;
  availableWindowMinutes: number;
  continuingFocus: boolean;
};

/** `DoNowRecommendation` (DoNowRecommendation.swift:6-31). */
export type DoNowRecommendation = {
  generatedAt: string;
  timeZone: string;
  summary: string;
  nextAction?: DoNowNext | null;
  recommendedActions: { type: string }[];
};

/** `ProactiveNextResponse` (DoNowRecommendation.swift:34-39). POST /api/schedule-intelligence. */
export type ProactiveNextResponse = {
  enabled: boolean;
  refreshAt?: string | null;
  recommendation?: DoNowRecommendation | null;
  contextActionId?: string | null;
};

/** `ProtectedTimeProposal` (DoNowRecommendation.swift:44-52). */
export type ProtectedTimeProposal = {
  taskId: string;
  title: string;
  startAt: string;
  endAt: string;
  durationMin: number;
  postponeCount: number;
  expectedUpdatedAt: string;
};

/** `ProtectedTimeResponse` (DoNowRecommendation.swift:41-43). GET /api/protected-time. */
export type ProtectedTimeResponse = { proposal?: ProtectedTimeProposal | null };

/** The POST /api/protected-time receipt (ios/App/NexdoApp.swift:50). */
export type ProtectedTimeReceipt = { warnings: string[] };

/** `DoNowResponse` (DoNowRecommendation.swift:3-5): the assistant turn, of which only `executive` matters. */
export type DoNowResponse = { executive?: DoNowRecommendation | null };

/** `WeeklySummary` (ios/Sources/NexdoCore/WeeklySummary.swift:3-40). */
export type WeeklySummary = {
  timeZone: string;
  start: string;
  end: string;
  generatedAt: string;
  headline: string;
  summary: string;
  metrics: {
    completed: number;
    planned: number;
    completionRate?: number | null;
    overdue?: number | null;
    focusMinutes?: number | null;
  };
  /** "Optional while the app and backend updates roll out independently." */
  taskGroups?: { planned: NexdoTask[]; completed: NexdoTask[]; overdue: NexdoTask[] } | null;
  days: { date: string; planned: number; completed: number }[];
  accomplishments: { id: string; title: string; priority: string }[];
  productivityInsight?: string | null;
  limitations: string[];
};

// MARK: Calendar

/**
 * The `POST /api/calendar/events` body (src/app/api/calendar/events/route.ts:9), as
 * `AppModel.createCalendarEvent` builds it (ios/App/NexdoApp.swift:456-468).
 *
 * The route's zod schema is `.strict()`, so an unexpected key is a 400. `repeat` is omitted entirely
 * when the frequency is "none".
 *
 * `requestId` names the series (b61801c): a retry with the same id skips the conflict check for the
 * occurrences it already saved and checks only the new ones, so a retry after a dropped response —
 * not just "Save anyway" — must resend the SAME id (pass it to `useCreateCalendarEvent`).
 */
export type CalendarEventInput = {
  requestId: string;
  title: string;
  notes: string;
  location: string;
  startAt: string;
  endAt: string;
  repeat?: { frequency: string; until: string; weekdays: number[] };
  allowScheduleConflict?: boolean;
};

/**
 * The outcome of writing Nexdo-created events to the connected calendar (`calendarPush` in the server's
 * `src/lib/calendar-push.ts`). A failed write never fails the save; it is reported here instead.
 */
export type CalendarPush = {
  status: 'pushed' | 'removed' | 'not_connected' | 'failed' | 'partial';
  total: number;
  succeeded: number;
  calendarName?: string;
};

/**
 * The success body: `VoiceToolResponse` in Swift. `calendarPush`, `message` and `warnings` are absent
 * from servers older than the event write-back, so all three are optional.
 */
export type CalendarEventResponse = {
  success: boolean;
  occurrenceCount?: number;
  calendarPush?: CalendarPush;
  message?: string;
  warnings?: string[];
};
