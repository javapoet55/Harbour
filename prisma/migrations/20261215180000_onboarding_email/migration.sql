CREATE TABLE "OnboardingEmail" (
 "id" TEXT NOT NULL,
 "userId" TEXT NOT NULL,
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
 CONSTRAINT "OnboardingEmail_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OnboardingEmail_userId_key" ON "OnboardingEmail"("userId");
CREATE UNIQUE INDEX "OnboardingEmail_unsubscribeTokenHash_key" ON "OnboardingEmail"("unsubscribeTokenHash");
CREATE INDEX "OnboardingEmail_status_nextAttemptAt_idx" ON "OnboardingEmail"("status","nextAttemptAt");
CREATE INDEX "OnboardingEmail_createdAt_idx" ON "OnboardingEmail"("createdAt");
ALTER TABLE "OnboardingEmail" ADD CONSTRAINT "OnboardingEmail_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
