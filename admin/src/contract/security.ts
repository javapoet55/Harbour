import { z } from 'zod';

// Responses of the backend's /api/admin/security/* endpoints (src/server/security/admin.ts and blocks.ts).
// The backend's contract test parses its real responses with these schemas.

const user = z.object({ id: z.string(), name: z.string(), email: z.string() });
const detailValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const securityOutcomes = ['success', 'failure', 'blocked', 'info'] as const;
export const securityEventSchema = z.object({
  id: z.string(), at: z.string(), firstAt: z.string(), type: z.string(), label: z.string(),
  outcome: z.enum(securityOutcomes), severity: z.enum(['info', 'warn', 'high']), count: z.number(),
  user: user.nullable(), accountRef: z.string().nullable(), ipRef: z.string().nullable(), address: z.string().nullable(),
  device: z.string().nullable(), route: z.string().nullable(), detail: z.record(z.string(), detailValue),
});
export type SecurityEvent = z.infer<typeof securityEventSchema>;

export const securityAlertSchema = z.object({
  id: z.string(), createdAt: z.string(), rule: z.string(), ruleLabel: z.string(), severity: z.string(), summary: z.string(),
  status: z.enum(['OPEN', 'ACKNOWLEDGED', 'RESOLVED']), user: user.nullable(), ipRef: z.string().nullable(), address: z.string().nullable(),
  accountRef: z.string().nullable(), handledBy: z.string().nullable(), handledAt: z.string().nullable(), emailed: z.boolean(),
});
export type SecurityAlert = z.infer<typeof securityAlertSchema>;

// GET /api/admin/security/overview
export const securityOverviewSchema = z.object({
  generatedAt: z.string(),
  tiles: z.array(z.object({ key: z.string(), label: z.string(), last24h: z.number(), dailyAverage7d: z.number() })),
  alerts: z.array(securityAlertSchema),
  watch: z.object({
    addressesByFailedSignIns: z.array(z.object({ ipRef: z.string(), address: z.string(), failures: z.number(), accounts: z.number() })),
    accountsByFailedSignIns: z.array(z.object({ accountRef: z.string(), failures: z.number(), addresses: z.number(), user: user.nullable() })),
    addressesWithManyAccounts: z.array(z.object({ ipRef: z.string(), address: z.string(), accounts: z.number() })),
  }),
});
export type SecurityOverview = z.infer<typeof securityOverviewSchema>;

// GET /api/admin/security/events
export const securityEventsSchema = z.object({
  events: z.array(securityEventSchema), nextCursor: z.string().nullable(),
  types: z.array(z.object({ type: z.string(), label: z.string() })),
});

// GET /api/admin/security/users/:userId
export const userSecuritySchema = z.object({
  user: user.extend({
    createdAt: z.string(), verified: z.boolean(), admin: z.boolean(), suspendedAt: z.string().nullable(), suspendedReason: z.string().nullable(),
    passwordResetRequiredAt: z.string().nullable(), signedOutEverywhereAt: z.string().nullable(),
  }),
  sessions: z.array(z.object({ key: z.string(), startedAt: z.string(), lastSeenAt: z.string(), expiresAt: z.string(), address: z.string().nullable(), device: z.string().nullable() })),
  last30Days: z.object({ signIns: z.number(), failedSignIns: z.number(), refused: z.number(), addresses: z.number() }),
  events: z.array(securityEventSchema),
});
export type UserSecurity = z.infer<typeof userSecuritySchema>;

export const userSecurityActions = ['revoke_sessions', 'suspend', 'unsuspend', 'require_password_reset', 'clear_password_reset'] as const;
export type UserSecurityAction = (typeof userSecurityActions)[number];

// GET /api/admin/security/blocks
export const securityBlocksSchema = z.object({ blocks: z.array(z.object({
  id: z.string(), kind: z.enum(['ip', 'email_domain']), label: z.string(), reason: z.string(), createdAt: z.string(), createdBy: z.string(),
  expiresAt: z.string().nullable(), revokedAt: z.string().nullable(), revokedBy: z.string().nullable(), active: z.boolean(),
})) });
export type SecurityBlock = z.infer<typeof securityBlocksSchema>['blocks'][number];

// GET /api/admin/security/alerts
export const securityAlertsSchema = z.object({
  alerts: z.array(securityAlertSchema),
  rules: z.array(z.object({ rule: z.string(), label: z.string(), severity: z.string(), threshold: z.number() })),
});

// GET /api/admin/security/audit
export const securityAuditSchema = z.object({
  entries: z.array(z.object({ id: z.string(), at: z.string(), action: z.string(), actor: z.string(), target: z.string(), targetUserId: z.string().nullable(), detail: z.string() })),
  nextCursor: z.string().nullable(),
});

// GET /api/admin/security/usage
const usageRow = z.object({ user, value: z.number(), flagged: z.boolean() });
export const securityUsageSchema = z.object({
  generatedAt: z.string(), aiDailyLimit: z.number(), aiCostAlertUsd: z.number(),
  aiSpendToday: z.array(usageRow.extend({ calls: z.number() })),
  aiSpend7Days: z.array(usageRow.extend({ calls: z.number() })),
  aiUsesLastDay: z.array(usageRow.extend({ featuresAtLimit: z.number() })),
  phoneCalls7Days: z.array(usageRow),
  emailCodesLastDay: z.array(usageRow),
});
export type SecurityUsage = z.infer<typeof securityUsageSchema>;

export const isIpRef = (value: string | undefined): value is string => Boolean(value && /^ip_[a-f0-9]{32}$/.test(value));
export const isAccountRef = (value: string | undefined): value is string => Boolean(value && /^acct_[a-f0-9]{32}$/.test(value));
export const isRecordId = (value: string | undefined): value is string => Boolean(value && /^[a-z0-9]{10,40}$/.test(value));
