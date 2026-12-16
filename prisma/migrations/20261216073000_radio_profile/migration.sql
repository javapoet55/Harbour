ALTER TABLE "ListenDiscoveryPreference" ADD COLUMN "radioProfile" TEXT;
-- CreateTable
CREATE TABLE "RadioEntry" (
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RadioEntry_pkey" PRIMARY KEY ("userId","kind","key")
);

-- CreateTable
CREATE TABLE "DailyClip" (
    "userId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,
    "story" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "transcript" TEXT,
    "wav" BYTEA,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lease" TEXT,
    "until" TIMESTAMP(3),

    CONSTRAINT "DailyClip_pkey" PRIMARY KEY ("userId","day","slot")
);

-- CreateIndex
CREATE INDEX "DailyClip_day_idx" ON "DailyClip"("day");

-- CreateIndex
CREATE UNIQUE INDEX "DailyClip_userId_day_story_key" ON "DailyClip"("userId", "day", "story");

-- AddForeignKey
ALTER TABLE "RadioEntry" ADD CONSTRAINT "RadioEntry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyClip" ADD CONSTRAINT "DailyClip_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

