import { createHash } from 'node:crypto';
import { fromZonedTime } from 'date-fns-tz';
import { prisma } from '@/server/db';
import { log } from '@/lib/logger';
import { AI_FEATURE_LABELS, aiQuotaBody } from '@/lib/ai-quota-message';

/**
 * Daily quota for each signed-in AI feature: Ask NexDo allows 25 questions, and AI_DAILY_LIMIT (default 10) applies to each other
 * feature per day, counted in the account's own time zone and reset at its local midnight. Counts live in
 * the database, so every server instance shares them and a restart does not reset them.
 */
export const AI_FEATURES = {
  live_brief: 1, listen: 1, listen_brief: 1, listen_profile: 1, listen_insight: 1,
  assistant: 1, live_transcription: 1, dictation: 1, spoken_replies: 1,
  shopping_photo: 1, shopping_image: 1, shopping_suggestions: 1, shopping_alternatives: 1,
  greeting_wish: 1, greeting_art: 1, checkin_call: 1, support_ticket: 1, execute_email: 1,
} as const;
export type AiFeature = keyof typeof AI_FEATURES;

export function aiDailyLimit(feature?: AiFeature) {
  if (feature === 'listen') return 3;
  if (feature === 'assistant') return 25;
  if (feature === 'live_brief') {
    const live = Number(process.env.NUANCE_LIVE_DAILY_LIMIT);
    if (Number.isInteger(live) && live > 0 && live <= 1_000_000) return live;
  }
  const value = Number(process.env.AI_DAILY_LIMIT ?? '10');
  return Number.isInteger(value) && value > 0 ? value : 10;
}

/** The account's local calendar day, and the instant its next local midnight begins. */
export function quotaDay(timeZone: string, now = new Date()) {
  const zone = (() => { try { new Intl.DateTimeFormat('en-US', { timeZone }); return timeZone; } catch { return 'UTC'; } })();
  const parts = (at: Date) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(at).map((p) => [p.type, p.value]));
  const p = parts(now);
  const day = `${p.year}-${p.month}-${p.day}`;
  // Resolve tomorrow's local midnight with its own UTC offset, including DST transitions.
  const tomorrow = new Date(Date.parse(day + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10);
  const resetsAt = fromZonedTime(tomorrow + 'T00:00:00', zone);
  return { day, resetsAt };
}

// Only a server-side grant can set this per-account, per-day row. It is never a billable feature.
const bonusKey = 'live_brief_bonus';
function effectiveLimit(feature: AiFeature, bonus = 0) {
  return aiDailyLimit(feature) + (feature === 'live_brief' ? Math.max(0, bonus) : 0);
}

// Fast Preview uses the development service. The ID comes from requireUser,
// never request metadata. A missing or expired server grant fails closed.
function unlimitedPreviewQuestions(userId: string, feature: AiFeature, now: Date) {
  if (feature !== 'assistant' || !userId) return false;
  const account = process.env.NEXDO_PREVIEW_ASSISTANT_ACCOUNT_SHA256;
  const until = process.env.NEXDO_PREVIEW_ASSISTANT_UNTIL;
  return process.env.RAILWAY_ENVIRONMENT_ID === '87ef667d-83c1-4e44-b999-da36996d4cfd'
    && process.env.APP_URL?.replace(/\/$/, '') === 'https://app-dev.nexdoapp.com'
    && !!account && createHash('sha256').update(userId).digest('hex') === account
    && !!until && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(until)
    && Date.parse(until) > now.getTime();
}

export class AiQuotaError extends Error {
  constructor(readonly feature: AiFeature, readonly limit: number, readonly resetsAt: Date) { super('AI_DAILY_LIMIT_REACHED'); }
}

/**
 * Takes one use of a feature for today, atomically. Throws AiQuotaError once the day's uses are spent.
 * If the quota store cannot be reached the request is refused rather than allowed (fail closed).
 */
export async function takeAiQuota(user: { id: string; timeZone?: string | null }, feature: AiFeature, now = new Date()) {
  const unlimited = unlimitedPreviewQuestions(user.id, feature, now);
  let limit = aiDailyLimit(feature);
  const { day, resetsAt } = quotaDay(user.timeZone || 'UTC', now);
  const where = { userId_feature_day: { userId: user.id, feature, day } };
  let taken: number;
  try {
    taken = await prisma.$transaction(async (tx) => {
      if (feature === 'live_brief') {
        const bonus = await tx.aiDailyUsage.findUnique({
          where: { userId_feature_day: { userId: user.id, day, feature: bonusKey } },
          select: { count: true },
        });
        limit = effectiveLimit(feature, bonus?.count);
      }
      await tx.aiDailyUsage.upsert({ where, create: { userId: user.id, feature, day, count: 0 }, update: {} });
      return (await tx.aiDailyUsage.updateMany({ where: { userId: user.id, feature, day, ...(unlimited ? {} : { count: { lt: limit } }) }, data: { count: { increment: 1 } } })).count;
    });
  } catch (error) {
    log('warn', 'ai_quota.store_unavailable', { feature });
    throw new Error('AI_QUOTA_UNAVAILABLE', { cause: error });
  }
  if (!taken) {
    log('info', 'ai_quota.limit_reached', { feature });
    throw new AiQuotaError(feature, limit, resetsAt);
  }
  return unlimited ? { day, limit: null, unlimited: true } : { day, limit };
}

/** Gives a use back when the AI provider failed, so a person is not charged for an answer they never got. */
export async function refundAiQuota(user: { id: string; timeZone?: string | null }, feature: AiFeature, now = new Date()) {
  const { day } = quotaDay(user.timeZone || 'UTC', now);
  await prisma.aiDailyUsage.updateMany({ where: { userId: user.id, feature, day, count: { gt: 0 } }, data: { count: { decrement: 1 } } }).catch(() => undefined);
}

/** Today's remaining uses of every feature, for display. */
export async function aiQuotaStatus(user: { id: string; timeZone?: string | null }, now = new Date()) {
  const limit = aiDailyLimit();
  const { day, resetsAt } = quotaDay(user.timeZone || 'UTC', now);
  const rows = await prisma.aiDailyUsage.findMany({ where: { userId: user.id, day }, select: { feature: true, count: true } });
  const used = new Map(rows.map((r) => [r.feature, r.count]));
  return {
    day, limit, resetsAt: resetsAt.toISOString(),
    features: (Object.keys(AI_FEATURES) as AiFeature[]).map((feature) => {
      const featureLimit = effectiveLimit(feature, used.get(bonusKey));
      const count = used.get(feature) ?? 0;
      if (unlimitedPreviewQuestions(user.id, feature, now)) {
        return { feature, label: AI_FEATURE_LABELS[feature], unlimited: true, used: count, limit: null, remaining: null };
      }
      return { feature, label: AI_FEATURE_LABELS[feature], limit: featureLimit, used: count, remaining: Math.max(0, featureLimit - count) };
    }),
  };
}

/** The 429 every AI endpoint returns when a feature's daily uses are spent. */
export function aiQuotaResponse(error: AiQuotaError) {
  return Response.json(aiQuotaBody(error), {
    status: 429,
    headers: { 'Cache-Control': 'private, no-store', 'Retry-After': String(Math.max(1, Math.ceil((error.resetsAt.getTime() - Date.now()) / 1000))) },
  });
}
