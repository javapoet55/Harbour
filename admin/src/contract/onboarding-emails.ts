import { z } from 'zod';
const date = z.string().nullable();
export const onboardingEmailReportSchema = z.object({
  campaign: z.boolean().optional(), enabled: z.boolean(), reason: z.string().nullable(), counts: z.record(z.string(), z.number()), unsubscribed: z.number(), total: z.number(), page: z.number(),
  rows: z.array(z.object({ id: z.string(), status: z.string(), attempts: z.number(), dueAt: z.string(), nextAttemptAt: z.string(), acceptedAt: date, createdAt: z.string(), failureCode: z.string().nullable(), unsubscribedAt: date, user: z.object({ name: z.string(), email: z.string() }) })),
});
