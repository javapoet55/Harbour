ALTER TABLE "ListenDiscoveryPreference" ADD COLUMN "radioProfile" TEXT;
-- CreateTable
CREATE TABLE "RadioEntry" (
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL,

    PRIMARY KEY ("userId", "kind", "key"),
    CONSTRAINT "RadioEntry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "DailyClip" (
    "userId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,
    "story" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "transcript" TEXT,
    "wav" BLOB,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lease" TEXT,
    "until" DATETIME,

    PRIMARY KEY ("userId", "day", "slot"),
    CONSTRAINT "DailyClip_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "DailyClip_day_idx" ON "DailyClip"("day");

-- CreateIndex
CREATE UNIQUE INDEX "DailyClip_userId_day_story_key" ON "DailyClip"("userId", "day", "story");

