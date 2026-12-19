CREATE TABLE "NativePushDevice" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "sessionId" TEXT NOT NULL REFERENCES "UserSession"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "tokenHash" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "platform" TEXT NOT NULL
);
CREATE UNIQUE INDEX "NativePushDevice_sessionId_key" ON "NativePushDevice"("sessionId");
CREATE UNIQUE INDEX "NativePushDevice_tokenHash_key" ON "NativePushDevice"("tokenHash");
CREATE TABLE "NativePushReceipt" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "deviceId" TEXT NOT NULL REFERENCES "NativePushDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "checkAt" TIMESTAMP(3) NOT NULL,
  "outcome" TEXT
);
CREATE INDEX "NativePushReceipt_outcome_checkAt_idx" ON "NativePushReceipt"("outcome","checkAt");
