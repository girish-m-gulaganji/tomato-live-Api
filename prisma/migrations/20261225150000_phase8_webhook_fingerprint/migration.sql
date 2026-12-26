-- AlterTable
ALTER TABLE "webhook_events"
    ADD COLUMN "eventType" TEXT,
    ADD COLUMN "payloadHash" TEXT;

-- CreateIndex
CREATE INDEX "webhook_events_eventType_processedAt_idx" ON "webhook_events"("eventType", "processedAt");
