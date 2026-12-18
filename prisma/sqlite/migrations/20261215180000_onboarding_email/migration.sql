CREATE TABLE "OnboardingEmail" (
 "id" TEXT NOT NULL,
 "userId" TEXT NOT NULL,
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
 CONSTRAINT "OnboardingEmail_pkey" PRIMARY KEY ("id"),
 CONSTRAINT "OnboardingEmail_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "OnboardingEmail_userId_key" ON "OnboardingEmail"("userId");
CREATE UNIQUE INDEX "OnboardingEmail_unsubscribeTokenHash_key" ON "OnboardingEmail"("unsubscribeTokenHash");
CREATE INDEX "OnboardingEmail_status_nextAttemptAt_idx" ON "OnboardingEmail"("status","nextAttemptAt");
CREATE INDEX "OnboardingEmail_createdAt_idx" ON "OnboardingEmail"("createdAt");
