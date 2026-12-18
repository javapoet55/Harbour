ALTER TABLE "ListenDiscoveryRun" ADD COLUMN "windowHour" INTEGER NOT NULL DEFAULT 0;
-- Count legacy searches in the UTC window when they were actually requested.
UPDATE "ListenDiscoveryRun" SET "windowHour" = (COALESCE(CAST(strftime('%H', CASE WHEN typeof("createdAt")='integer' THEN datetime("createdAt"/1000,'unixepoch') ELSE "createdAt" END) AS INTEGER),0) / 6) * 6;
CREATE UNIQUE INDEX "ListenDiscoveryRun_day_category_windowHour_key" ON "ListenDiscoveryRun"("day","category","windowHour");
DROP INDEX "ListenDiscoveryRun_day_category_key";
