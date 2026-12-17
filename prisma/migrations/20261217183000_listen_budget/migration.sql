ALTER TABLE "DailyClip" ADD COLUMN "sharedKey" TEXT;
CREATE UNIQUE INDEX "DailyClip_sharedKey_key" ON "DailyClip"("sharedKey");
ALTER TABLE "ListenDiscoveryRun" ADD COLUMN "claimedBy" TEXT;
CREATE TABLE "ListenBudget" ("period" TEXT PRIMARY KEY NOT NULL, "micros" BIGINT NOT NULL DEFAULT 0);
CREATE TABLE "ListenSpend" (
  "id" TEXT PRIMARY KEY NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "feature" TEXT NOT NULL, "category" TEXT NOT NULL, "micros" BIGINT NOT NULL, "state" TEXT NOT NULL
);
CREATE INDEX "ListenSpend_createdAt_idx" ON "ListenSpend"("createdAt");
CREATE TABLE "ListenPlay" (
  "day" TEXT NOT NULL, "userId" TEXT NOT NULL, PRIMARY KEY ("day","userId"),
  CONSTRAINT "ListenPlay_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
