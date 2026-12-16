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

