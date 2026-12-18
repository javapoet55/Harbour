CREATE TABLE "FeatureEmail" (
 "id" TEXT NOT NULL,
 "userId" TEXT NOT NULL,
 "recipientHash" TEXT NOT NULL,
 "dueAt" TIMESTAMP(3) NOT NULL,
 "expiresAt" TIMESTAMP(3) NOT NULL,
 "nextAttemptAt" TIMESTAMP(3) NOT NULL,
 "status" TEXT NOT NULL DEFAULT 'PENDING',
 "attempts" INTEGER NOT NULL DEFAULT 0,
 "claimedAt" TIMESTAMP(3),
 "acceptedAt" TIMESTAMP(3),
 "providerMessageId" TEXT,
 "failureCode" TEXT,
 "unsubscribeTokenHash" TEXT,
 "unsubscribedAt" TIMESTAMP(3),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "FeatureEmail_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "FeatureEmail_userId_key" ON "FeatureEmail"("userId");
CREATE UNIQUE INDEX "FeatureEmail_unsubscribeTokenHash_key" ON "FeatureEmail"("unsubscribeTokenHash");
CREATE INDEX "FeatureEmail_status_nextAttemptAt_idx" ON "FeatureEmail"("status","nextAttemptAt");
CREATE INDEX "FeatureEmail_createdAt_idx" ON "FeatureEmail"("createdAt");
ALTER TABLE "FeatureEmail" ADD CONSTRAINT "FeatureEmail_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE UNIQUE INDEX "FeatureEmail_recipientHash_key" ON "FeatureEmail"("recipientHash");
CREATE TABLE "FeatureLaunch" ("id" TEXT PRIMARY KEY NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
