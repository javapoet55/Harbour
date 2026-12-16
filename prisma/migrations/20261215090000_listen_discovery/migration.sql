CREATE TABLE "ListenDiscoveryRun" (
 "id" TEXT NOT NULL PRIMARY KEY, "day" TEXT NOT NULL, "category" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'RUNNING',
 "items" TEXT NOT NULL DEFAULT '[]', "itemCount" INTEGER NOT NULL DEFAULT 0, "searchCalls" INTEGER, "inputTokens" INTEGER, "outputTokens" INTEGER,
 "tokenCostUsd" DOUBLE PRECISION, "searchCostUsd" DOUBLE PRECISION, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "completedAt" TIMESTAMP(3)
);
CREATE UNIQUE INDEX "ListenDiscoveryRun_day_category_key" ON "ListenDiscoveryRun"("day","category");
CREATE INDEX "ListenDiscoveryRun_category_day_idx" ON "ListenDiscoveryRun"("category","day");
CREATE INDEX "ListenDiscoveryRun_createdAt_idx" ON "ListenDiscoveryRun"("createdAt");
CREATE TABLE "ListenDiscoveryPreference" ("userId" TEXT NOT NULL PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE, "interests" TEXT NOT NULL, "language" TEXT NOT NULL);
CREATE TABLE "ListenDiscoverySaved" ("userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE, "itemId" TEXT NOT NULL, "item" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY ("userId","itemId"));
CREATE TABLE "ListenDiscoveryLaunch" ("userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE, "itemId" TEXT NOT NULL, "day" TEXT NOT NULL, "category" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY ("userId","itemId","day"));
CREATE INDEX "ListenDiscoveryLaunch_createdAt_idx" ON "ListenDiscoveryLaunch"("createdAt");
