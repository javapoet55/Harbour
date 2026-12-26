CREATE TABLE "TaskFollowUp" (
  "key" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "runAfter" TIMESTAMP(3) NOT NULL,
  "leaseUntil" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TaskFollowUp_pkey" PRIMARY KEY ("key"),
  CONSTRAINT "TaskFollowUp_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "TaskFollowUp_userId_idx" ON "TaskFollowUp"("userId");
CREATE INDEX "TaskFollowUp_runAfter_idx" ON "TaskFollowUp"("runAfter");
ALTER TABLE "CalendarConnection" ADD COLUMN "syncAttemptedAt" TIMESTAMP(3);
CREATE INDEX "CalendarConnection_syncAttemptedAt_idx" ON "CalendarConnection"("syncAttemptedAt");
