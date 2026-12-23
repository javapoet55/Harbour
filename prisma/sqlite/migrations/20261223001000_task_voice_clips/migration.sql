CREATE TABLE "TaskVoiceClip" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "userId" TEXT REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "version" TEXT NOT NULL,
  "audio" BLOB NOT NULL,
  "expiresAt" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "TaskVoiceClip_userId_key" ON "TaskVoiceClip"("userId");
CREATE INDEX "TaskVoiceClip_expiresAt_idx" ON "TaskVoiceClip"("expiresAt");
