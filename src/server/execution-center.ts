import { Prisma } from '@/generated/prisma';
import { prisma } from '@/server/db';
import {
  categories, agents, type Agent, type ResearchAction, type ActivityUsage,
  type Category,
  type Execution,
  type ExecutionPage,
} from '@/lib/execution-center';
import { ownerAiUsage } from '@/server/ai-api-costs';
import { analyticsStart, executionAnalytics, type AnalyticsGroup } from '@/lib/execution-analytics';
import { z } from 'zod';

const cursorShape = z.tuple([z.iso.datetime(), z.string().min(1).max(200)]);
export const pageQuery = z.object({
  view: z.enum(['activity', 'executions']).optional(),
  agent: z.enum(Object.keys(agents) as [Agent, ...Agent[]]).optional(),
  q: z.string().trim().max(100).optional(),
  category: z
    .enum(Object.keys(categories) as [Category, ...Category[]])
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  /** Only the totals per category; `items` comes back empty. */
  countsOnly: z.literal('1').optional(),
  analyticsDays: z.coerce.number().pipe(z.union([z.literal(7), z.literal(30), z.literal(90)])).optional(),
  cursor: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,512}$/)
    .transform((token, ctx) => {
      try {
        return cursorShape.parse(
          JSON.parse(Buffer.from(token, 'base64url').toString()),
        );
      } catch {
        ctx.addIssue({ code: 'custom', message: 'Invalid cursor' });
        return z.NEVER;
      }
    })
    .optional(),
});

const states = {
  input: ['attention', 'Open the task to provide missing details'],
  researching: ['waiting', 'Finding and comparing providers'],
  paused: ['attention', 'Research paused'],
  researchFailed: ['attention', 'Research stopped before results were ready'],
  review: ['approval', 'Review the shortlist and drafts. No messages sent.'],
  noResults: ['attention', 'No matches found. Review your search criteria.'],
  stopped: ['cancelled', 'Research cancelled'],
  proposed: ['approval', 'Proposed changes have not been applied'],
  dismissed: ['cancelled', 'Proposal declined or replaced'],
  answered: ['completed', 'Assistant response recorded'],
  confirmedAction: ['completed', 'Action confirmed in NexDo'],
  audio: ['completed', 'Podcast ready in your library'],
  preparing: ['waiting', 'Audio is still being prepared'],
  interrupted: ['attention', 'Audio incomplete. Open Listen to check progress.'],
  draft: ['approval', 'Review the draft before submitting'],
  sending: ['waiting', 'Submission in progress'],
  accepted: ['waiting', 'Provider accepted · delivery unconfirmed'],
  confirmed: ['waiting', 'Store confirmed pickup time · waiting for ready'],
  ready: ['completed', 'Store verified ready for pickup'],
  failed: ['attention', 'Submission rejected · correct the problem and review a new approval before retrying'],
  uncertain: ['attention', 'Submission outcome unknown · check Sent mail or contact the store directly; automatic retry is blocked'],
  overdue: ['attention', 'Provider accepted · store response overdue'],
  closed: ['attention', 'Task or list closed before submission'],
  cancelled: ['cancelled', 'Task cancelled without a successful submission'],
  unknown: ['attention', 'Unrecognized execution state'],
} as const;
type State = keyof typeof states;
type Row = Pick<Execution, 'id' | 'agent' | 'taskId' | 'title'> & {
  submission: string;
  response: string | null;
  archived: number | bigint;
  state: State;
  revision: number | bigint | null;
  attempts: number | bigint | null;
  category: Category;
  sourceId: string;
  createdAt: Date | number;
  submittedAt: Date | number | null;
};
export async function executionPage(
  owner: string,
  query: z.output<typeof pageQuery>,
  now = new Date(),
): Promise<ExecutionPage> {
  // Existing native clients expect only email and shopping in the default feed.
  // Project status metadata only. Never expose prompts, drafts, destinations or provider receipts.
  const extra = query.view !== 'activity' ? Prisma.empty : Prisma.sql`
    UNION ALL
    SELECT 'research:' || r.id, 'research', r.id, t.id, t.title, 0,
      r."createdAt", NULL, r.status, NULL, r."updatedAt", t.status, 0, r.version, r.attempts
    FROM "TaskAgentRun" r JOIN "Task" t ON t.id = r."taskId"
    WHERE t."userId" = ${owner} AND t."deletedAt" IS NULL
    UNION ALL
    SELECT 'assistant:' || a.id, 'assistant', a.id, '',
      CASE a.intent
        WHEN 'EXECUTIVE_REPLAN' THEN 'Schedule adjustments'
        WHEN 'CONTINUOUS_REPLAN' THEN 'Schedule proposal'
        WHEN 'EXECUTIVE_READ' THEN 'Daily priorities'
        WHEN 'AGENT_PLAN' THEN 'Task and calendar plan'
        WHEN 'AGENT_CLARIFICATION' THEN 'Clarification requested'
        WHEN 'MODULE_CONVERSATION' THEN 'Shopping or moment request'
        WHEN 'CREATE_TASK' THEN 'Create a task'
        WHEN 'UPDATE_TASK' THEN 'Update a task'
        WHEN 'DELETE_TASK' THEN 'Delete a task'
        ELSE 'Assistant request' END, 1,
      a."createdAt", NULL, a.confirmation, NULL, NULL,
      CASE WHEN a.executed THEN 'DONE' ELSE 'PENDING' END, 0, NULL, NULL
    FROM "AssistantAction" a WHERE a."userId" = ${owner}
    UNION ALL
    SELECT 'listen:' || l.id, 'listen', l.id, '', l.title, 1, l."createdAt", NULL,
      CASE WHEN EXISTS (SELECT 1 FROM "ListenPart" p WHERE p."episodeId" = l.id)
        AND NOT EXISTS (SELECT 1 FROM "ListenPart" p WHERE p."episodeId" = l.id AND NOT p.ready)
        THEN 'READY' WHEN l."createdAt" < ${new Date(+now - 3600000)} THEN 'INCOMPLETE' ELSE 'PREPARING' END,
      NULL, NULL, '', 0, NULL, NULL
    FROM "ListenEpisode" l WHERE l."userId" = ${owner}`;
  // Keep creation order stable when providers respond between page requests.
  const history = Prisma.sql`WITH sources AS (
    SELECT 'email:' || d.id AS id, 'email' AS agent, d.id AS "sourceId", d."taskId", CASE WHEN t."deletedAt" IS NULL THEN t.title ELSE 'Removed task' END AS title,
      CASE WHEN t."deletedAt" IS NULL THEN 0 ELSE 1 END AS archived,
      d."createdAt", d."sentAt" AS "submittedAt", d.status AS submission, NULL AS response,
      d."updatedAt" AS claim, t.status AS "taskStatus", 0 AS "closedList", CAST(NULL AS INTEGER) AS revision, CAST(NULL AS INTEGER) AS attempts
    FROM "ExecuteEmailDraft" d JOIN "Task" t ON t.id = d."taskId"
    WHERE t."userId" = ${owner} AND t.id NOT LIKE 'shopping-task-%'
    UNION ALL
    SELECT 'shopping:' || s."listId", 'shopping', s."listId", t.id, CASE WHEN t."deletedAt" IS NULL AND e."deletedAt" IS NULL THEN t.title ELSE 'Removed task' END,
      CASE WHEN t."deletedAt" IS NULL AND e."deletedAt" IS NULL THEN 0 ELSE 1 END,
      t."createdAt", s."submittedAt", s.submission, s.response, s."submittedAt", t.status,
      CASE WHEN l."completedAt" IS NULL THEN 0 ELSE 1 END, NULL, NULL
    FROM "ShoppingTrip" s JOIN "Task" t ON t.id = s."taskId"
    JOIN "ShoppingList" l ON l.id = s."listId" JOIN "CalendarEvent" e ON e.id = s."eventId"
    WHERE t."userId" = ${owner} AND l."userId" = ${owner} AND e."userId" = ${owner}

    ${extra}
  ), mapped AS (SELECT sources.*, CASE
    WHEN agent = 'research' THEN CASE
      WHEN "taskStatus" IN ('COMPLETED','CANCELLED') OR submission = 'CANCELLED' THEN 'stopped'
      WHEN submission = 'NEEDS_INPUT' THEN 'input'
      WHEN submission IN ('QUEUED','RUNNING') THEN 'researching'
      WHEN submission = 'PAUSED' THEN 'paused'
      WHEN submission IN ('FAILED','BLOCKED') THEN 'researchFailed'
      WHEN submission = 'READY_FOR_REVIEW' THEN 'review'
      WHEN submission = 'NO_RESULTS' THEN 'noResults' ELSE 'unknown' END
    WHEN agent = 'assistant' THEN CASE
      WHEN submission IN ('REJECTED','DISMISSED','SUPERSEDED') THEN 'dismissed'
      WHEN submission = 'REQUIRED' AND "taskStatus" = 'PENDING' THEN 'proposed'
      WHEN submission = 'CONFIRMED' AND "taskStatus" = 'DONE' THEN 'confirmedAction'
      WHEN submission = 'NONE' AND "taskStatus" = 'DONE' THEN 'answered' ELSE 'unknown' END
    WHEN agent = 'listen' THEN CASE submission WHEN 'READY' THEN 'audio'
      WHEN 'INCOMPLETE' THEN 'interrupted' ELSE 'preparing' END
    WHEN response = 'READY' THEN 'ready'
    WHEN response = 'CONFIRMED' THEN 'confirmed'
    WHEN agent = 'shopping' AND response <> 'WAITING' THEN 'unknown'
    WHEN submission = 'UNCERTAIN' THEN 'uncertain'
    WHEN submission = 'SENDING' AND (claim IS NULL OR claim < ${new Date(+now - 600000)}) THEN 'uncertain'
    WHEN submission = 'SENDING' THEN 'sending'
    WHEN submission = 'ACCEPTED' AND response = 'WAITING' AND claim <= ${new Date(+now - 86400000)} THEN 'overdue'
    WHEN submission = 'ACCEPTED' THEN 'accepted'
    WHEN submission IN ('FAILED','READY','DRAFT') AND (archived = 1 OR "taskStatus" = 'CANCELLED') THEN 'cancelled'
    WHEN submission IN ('FAILED','READY','DRAFT') AND ("taskStatus" = 'COMPLETED' OR "closedList" = 1) THEN 'closed'
    WHEN submission = 'FAILED' THEN 'failed'
    WHEN (agent = 'email' AND submission = 'READY') OR (agent = 'shopping' AND submission = 'DRAFT') THEN 'draft'
    ELSE 'unknown' END AS state FROM sources),
  categorized AS (SELECT mapped.*, CASE state
    ${Prisma.join(
      Object.entries(states).map(
        ([state, [category]]) => Prisma.sql`WHEN ${state} THEN ${category}`,
      ),
      ' ',
    )}
    END AS category FROM mapped),
  history AS (SELECT * FROM categorized
    WHERE 1=1
      ${query.agent ? Prisma.sql`AND agent = ${query.agent}` : Prisma.empty}
      ${query.q ? Prisma.sql`AND LOWER(title) LIKE LOWER(${'%' + query.q.replace(/[!%_]/g, '!$&') + '%'}) ESCAPE '!'` : Prisma.empty})`;
  const [stamp, id] = query.cursor ?? [];
  const conditions = [
    ...(query.category ? [Prisma.sql`category = ${query.category}`] : []),
    ...(stamp
      ? [
          Prisma.sql`("createdAt" < ${new Date(stamp)} OR ("createdAt" = ${new Date(stamp)} AND id < ${id}))`,
        ]
      : []),
  ];
  const {totals, rows, analyticsRows} = await prisma.$transaction(
    async (tx) => {
      const totals = await tx.$queryRaw<
        { category: Category; n: bigint }[]
      >`${history} SELECT category, COUNT(*) AS n FROM history GROUP BY category`;
      const rows = query.countsOnly ? [] : await tx.$queryRaw<Row[]>`${history} SELECT * FROM history
      ${conditions.length ? Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}` : Prisma.empty}
      ORDER BY "createdAt" DESC, id DESC LIMIT ${query.limit + 1}`;
      const analyticsRows = query.analyticsDays ? await tx.$queryRaw<AnalyticsGroup[]>`${history}
        SELECT agent, category, state, submission, response, COUNT(*) AS n FROM categorized
        WHERE agent IN ('email','shopping') AND "createdAt"  >= ${analyticsStart(now, query.analyticsDays)} AND "createdAt" <= ${now}
        GROUP BY agent, category, state, submission, response` : [];
      return { totals, rows, analyticsRows };
    },
    { isolationLevel: 'Serializable' },
  );
  const counts = {
    approval: 0,
    waiting: 0,
    completed: 0,
    attention: 0,
    cancelled: 0,
  };
  for (const { category, n } of totals) counts[category] = Number(n);
  const items = rows.slice(0, query.limit).map((row) => {
    const shopping = row.agent === 'shopping';
    const enabled = shopping
      ? process.env.NEXDO_SHOPPING_AGENT_ENABLED
      : process.env.NEXDO_EXECUTE_EMAIL_ENABLED;
    const taskAvailable = Number(row.archived) === 0;
    const research = row.agent === 'research';
    const actions: ResearchAction[] = [];
    if (research && process.env.NEXDO_AGENT_ENABLED === 'true') {
      if (row.state === 'researching') actions.push('pause');
      if (Number(row.attempts) < 3) {
        if (row.state === 'paused') actions.push('resume');
        if (row.state === 'researchFailed') actions.push('retry');
      }
      if (['researching','paused','researchFailed','input'].includes(row.state)) actions.push('cancel');
    }
    const reviewUrl =
      row.agent === 'listen' ? '/listen?tab=library' :
      row.agent === 'assistant' ? '/voice' :
      research ? '/tasks?task=' + encodeURIComponent(row.taskId) :
      !taskAvailable || enabled !== 'true'
        ? null
        : shopping
          ? '/shopping/agent?list=' + encodeURIComponent(row.sourceId)
          : ['draft', 'failed'].includes(row.state)
            ? '/execution-center/email?task=' + encodeURIComponent(row.taskId)
            : null;
    return {
      id: row.id,
      ...(actions.length ? { control: { version: Number(row.revision), actions } } : {}),
      agent: row.agent,
      taskId: row.taskId,
      title: row.title,
      category: row.category,
      taskAvailable,
      submission: row.state === 'uncertain' ? 'UNCERTAIN' : row.submission,
      response: row.response,
      detail: states[row.state][1],
      createdAt: new Date(row.createdAt).toISOString(),
      submittedAt:
        row.submittedAt == null
          ? null
          : new Date(row.submittedAt).toISOString(),
      reviewUrl,
    };
  });
  const last = items.at(-1);
  const nextCursor =
    rows.length > query.limit && last
      ? Buffer.from(JSON.stringify([last.createdAt, last.id])).toString(
          'base64url',
        )
      : null;
  // Usage telemetry is optional: its failure must not block pending approvals.
  const aiUsage = query.analyticsDays ? await ownerAiUsage(owner, analyticsStart(now, query.analyticsDays), now).catch(() => null) : undefined;
  return { counts, items, nextCursor, ...(query.analyticsDays ? {analytics: executionAnalytics(analyticsRows, query.analyticsDays, now), aiUsage} : {}) };
}

// Rolling window of account-attributed receipts. Null prices are not zero-cost calls.
export async function activityUsage(userId: string, now = new Date()): Promise<ActivityUsage> {
  const since = new Date(+now - 7 * 86400000);
  const result = await prisma.aiApiReceipt.aggregate({
    where: { userId, createdAt: { gte: since, lte: now } },
    _count: { _all: true, costUsd: true },
    _sum: { inputTokens: true, outputTokens: true, costUsd: true },
  });
  return { since: since.toISOString(), requests: result._count._all, priced: result._count.costUsd,
    estimatedUsd: result._sum.costUsd, tokens: (result._sum.inputTokens ?? 0) + (result._sum.outputTokens ?? 0) };
}
