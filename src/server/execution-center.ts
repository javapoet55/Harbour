import { Prisma } from '@/generated/prisma';
import { prisma } from '@/server/db';
import {
  categories,
  type Category,
  type Execution,
  type ExecutionPage,
} from '@/lib/execution-center';
import { z } from 'zod';
import { ownerAiUsage } from '@/server/ai-api-costs';
import { analyticsStart, executionAnalytics, type AnalyticsGroup } from '@/lib/execution-analytics';

const cursorShape = z.tuple([z.iso.datetime(), z.string().min(1).max(200)]);
export const pageQuery = z.object({
  category: z
    .enum(Object.keys(categories) as [Category, ...Category[]])
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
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
  // Keep creation order stable when providers respond between page requests.
  const history = Prisma.sql`WITH sources AS (
    SELECT 'email:' || d.id AS id, 'email' AS agent, d.id AS "sourceId", d."taskId", CASE WHEN t."deletedAt" IS NULL THEN t.title ELSE 'Removed task' END AS title,
      CASE WHEN t."deletedAt" IS NULL THEN 0 ELSE 1 END AS archived,
      d."createdAt", d."sentAt" AS "submittedAt", d.status AS submission, NULL AS response,
      d."updatedAt" AS claim, t.status AS "taskStatus", 0 AS "closedList"
    FROM "ExecuteEmailDraft" d JOIN "Task" t ON t.id = d."taskId"
    WHERE t."userId" = ${owner} AND (t."deletedAt" IS NULL OR t.status = 'CANCELLED') AND t.id NOT LIKE 'shopping-task-%'
    UNION ALL
    SELECT 'shopping:' || s."listId", 'shopping', s."listId", t.id, CASE WHEN t."deletedAt" IS NULL THEN t.title ELSE 'Removed task' END,
      CASE WHEN t."deletedAt" IS NULL THEN 0 ELSE 1 END,
      t."createdAt", s."submittedAt", s.submission, s.response, s."submittedAt", t.status,
      CASE WHEN l."completedAt" IS NULL THEN 0 ELSE 1 END
    FROM "ShoppingTrip" s JOIN "Task" t ON t.id = s."taskId"
    JOIN "ShoppingList" l ON l.id = s."listId" JOIN "CalendarEvent" e ON e.id = s."eventId"
    WHERE t."userId" = ${owner} AND l."userId" = ${owner} AND e."userId" = ${owner}
      AND e."deletedAt" IS NULL AND (t."deletedAt" IS NULL OR t.status = 'CANCELLED')
  ), mapped AS (SELECT sources.*, CASE
    WHEN response = 'READY' THEN 'ready'
    WHEN response = 'CONFIRMED' THEN 'confirmed'
    WHEN agent = 'shopping' AND response <> 'WAITING' THEN 'unknown'
    WHEN submission = 'UNCERTAIN' THEN 'uncertain'
    WHEN submission = 'SENDING' AND (claim IS NULL OR claim < ${new Date(+now - 600000)}) THEN 'uncertain'
    WHEN submission = 'SENDING' THEN 'sending'
    WHEN submission = 'ACCEPTED' AND response = 'WAITING' AND claim <= ${new Date(+now - 86400000)} THEN 'overdue'
    WHEN submission = 'ACCEPTED' THEN 'accepted'
    WHEN submission IN ('FAILED','READY','DRAFT') AND "taskStatus" = 'CANCELLED' THEN 'cancelled'
    WHEN submission IN ('FAILED','READY','DRAFT') AND ("taskStatus" = 'COMPLETED' OR "closedList" = 1) THEN 'closed'
    WHEN submission = 'FAILED' THEN 'failed'
    WHEN (agent = 'email' AND submission = 'READY') OR (agent = 'shopping' AND submission = 'DRAFT') THEN 'draft'
    ELSE 'unknown' END AS state FROM sources),
  history AS (SELECT mapped.*, CASE state
    ${Prisma.join(
      Object.entries(states).map(
        ([state, [category]]) => Prisma.sql`WHEN ${state} THEN ${category}`,
      ),
      ' ',
    )}
    END AS category FROM mapped)`;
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
      const rows = await tx.$queryRaw<Row[]>`${history} SELECT * FROM history
      ${conditions.length ? Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}` : Prisma.empty}
      ORDER BY "createdAt" DESC, id DESC LIMIT ${query.limit + 1}`;
      const analyticsRows = query.analyticsDays ? await tx.$queryRaw<AnalyticsGroup[]>`${history}
        SELECT agent, category, state, submission, response, COUNT(*) AS n FROM history
        WHERE "createdAt" >= ${analyticsStart(now, query.analyticsDays)} AND "createdAt" <= ${now}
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
    const reviewUrl =
      !taskAvailable || enabled !== 'true'
        ? null
        : shopping
          ? '/shopping/agent?list=' + encodeURIComponent(row.sourceId)
          : ['draft', 'failed'].includes(row.state)
            ? '/execution-center/email?task=' + encodeURIComponent(row.taskId)
            : null;
    return {
      id: row.id,
      agent: row.agent,
      taskId: row.taskId,
      title: row.title,
      category: row.category,
      taskAvailable,
      submission: row.submission,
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
