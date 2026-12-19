CREATE TABLE "CalendarWriteLease" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "owner" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL
);
ALTER TABLE "CalendarEvent" ADD COLUMN "removedSyncKey" TEXT;
