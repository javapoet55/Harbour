CREATE TABLE "FeatureEmail" (
 "id" TEXT NOT NULL,
 "userId" TEXT NOT NULL,
 "recipientHash" TEXT NOT NULL,
 "dueAt" DATETIME NOT NULL,
 "expiresAt" DATETIME NOT NULL,
 "nextAttemptAt" DATETIME NOT NULL,
 "status" TEXT NOT NULL DEFAULT 'PENDING',
 "attempts" INTEGER NOT NULL DEFAULT 0,
 "claimedAt" DATETIME,
 "acceptedAt" DATETIME,
 "providerMessageId" TEXT,
 "failureCode" TEXT,
 "unsubscribeTokenHash" TEXT,
 "unsubscribedAt" DATETIME,
 "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" DATETIME NOT NULL,
 CONSTRAINT "FeatureEmail_pkey" PRIMARY KEY ("id"),
 CONSTRAINT "FeatureEmail_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "FeatureEmail_userId_key" ON "FeatureEmail"("userId");
CREATE UNIQUE INDEX "FeatureEmail_unsubscribeTokenHash_key" ON "FeatureEmail"("unsubscribeTokenHash");
CREATE INDEX "FeatureEmail_status_nextAttemptAt_idx" ON "FeatureEmail"("status","nextAttemptAt");
CREATE INDEX "FeatureEmail_createdAt_idx" ON "FeatureEmail"("createdAt");
CREATE UNIQUE INDEX "FeatureEmail_recipientHash_key" ON "FeatureEmail"("recipientHash");
CREATE TABLE "FeatureLaunch" ("id" TEXT PRIMARY KEY NOT NULL, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP);
