CREATE TABLE "ExecuteEmailAccount" (
 "id" TEXT NOT NULL PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "provider" TEXT NOT NULL, "email" TEXT NOT NULL, "refreshToken" TEXT NOT NULL, "connectionKey" TEXT NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "ExecuteEmailAccount_userId_provider_key" ON "ExecuteEmailAccount"("userId","provider");
CREATE TABLE "ExecuteEmailOAuth" (
 "id" TEXT NOT NULL PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "provider" TEXT NOT NULL, "verifier" TEXT NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL, "state" TEXT NOT NULL DEFAULT 'PENDING'
);
CREATE INDEX "ExecuteEmailOAuth_userId_expiresAt_idx" ON "ExecuteEmailOAuth"("userId","expiresAt");
CREATE TABLE "ExecuteEmailDraft" (
 "id" TEXT NOT NULL PRIMARY KEY, "taskId" TEXT NOT NULL REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "taskVersion" TEXT NOT NULL, "recipient" TEXT NOT NULL, "recipientName" TEXT NOT NULL, "subject" TEXT NOT NULL, "body" TEXT NOT NULL,
 "status" TEXT NOT NULL DEFAULT 'READY', "provider" TEXT, "sender" TEXT, "connectionKey" TEXT, "providerReceipt" TEXT,
 "sentAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "ExecuteEmailDraft_taskId_key" ON "ExecuteEmailDraft"("taskId");
