ALTER TABLE "AiApiReceipt" ADD COLUMN "listenRequestId" TEXT;
CREATE INDEX "AiApiReceipt_feature_createdAt_listenRequestId_idx" ON "AiApiReceipt"("feature", "createdAt", "listenRequestId");
