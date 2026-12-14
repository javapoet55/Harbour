-- Security monitoring: an append-only event log, an admin blocklist, alerts, account suspension and
-- forced password reset, and where each session was started.
ALTER TABLE "User" ADD COLUMN "suspendedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "suspendedReason" TEXT;
ALTER TABLE "User" ADD COLUMN "passwordResetRequiredAt" TIMESTAMP(3);

ALTER TABLE "UserSession" ADD COLUMN "ipRef" TEXT;
ALTER TABLE "UserSession" ADD COLUMN "ipHint" TEXT;
ALTER TABLE "UserSession" ADD COLUMN "device" TEXT;

CREATE TABLE "SecurityEvent" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "type" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'info',
    "userId" TEXT,
    "accountRef" TEXT,
    "ipRef" TEXT,
    "ipHint" TEXT,
    "device" TEXT,
    "route" TEXT,
    "detail" TEXT,
    "count" INTEGER NOT NULL DEFAULT 1,
    "bucketKey" TEXT,
    CONSTRAINT "SecurityEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SecurityEvent_bucketKey_key" ON "SecurityEvent"("bucketKey");
CREATE INDEX "SecurityEvent_createdAt_idx" ON "SecurityEvent"("createdAt");
CREATE INDEX "SecurityEvent_type_createdAt_idx" ON "SecurityEvent"("type", "createdAt");
CREATE INDEX "SecurityEvent_userId_createdAt_idx" ON "SecurityEvent"("userId", "createdAt");
CREATE INDEX "SecurityEvent_ipRef_createdAt_idx" ON "SecurityEvent"("ipRef", "createdAt");
CREATE INDEX "SecurityEvent_accountRef_createdAt_idx" ON "SecurityEvent"("accountRef", "createdAt");
ALTER TABLE "SecurityEvent" ADD CONSTRAINT "SecurityEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "SecurityBlock" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revokedById" TEXT,
    CONSTRAINT "SecurityBlock_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SecurityBlock_kind_value_key" ON "SecurityBlock"("kind", "value");
CREATE INDEX "SecurityBlock_expiresAt_idx" ON "SecurityBlock"("expiresAt");

CREATE TABLE "SecurityAlert" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rule" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'warn',
    "summary" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "handledById" TEXT,
    "handledAt" TIMESTAMP(3),
    "emailedAt" TIMESTAMP(3),
    "dedupeKey" TEXT NOT NULL,
    CONSTRAINT "SecurityAlert_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SecurityAlert_dedupeKey_key" ON "SecurityAlert"("dedupeKey");
CREATE INDEX "SecurityAlert_status_createdAt_idx" ON "SecurityAlert"("status", "createdAt");
