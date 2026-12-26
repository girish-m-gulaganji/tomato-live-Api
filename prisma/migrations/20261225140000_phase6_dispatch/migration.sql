-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PUBLISHED', 'FAILED');

-- AlterTable
ALTER TABLE "dispatch_offers"
    ADD COLUMN "dispatchCycle" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN "respondedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "orders"
    ADD COLUMN "capacityReleasedAt" TIMESTAMP(3),
    ADD COLUMN "dispatchAttempts" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "dispatchCycle" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "eventType" TEXT NOT NULL,
    "aggregateId" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "dedupKey" TEXT NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_dedupKey_key" ON "outbox_events"("dedupKey");

-- CreateIndex
CREATE INDEX "outbox_events_status_createdAt_idx" ON "outbox_events"("status", "createdAt");

-- CreateIndex
CREATE INDEX "dispatch_offers_status_expiresAt_idx" ON "dispatch_offers"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "dispatch_offers_orderId_dispatchCycle_idx" ON "dispatch_offers"("orderId", "dispatchCycle");

-- Partial unique index: at most ONE active PENDING offer per order
CREATE UNIQUE INDEX "dispatch_offers_one_pending_per_order_idx"
    ON "dispatch_offers" ("orderId")
    WHERE "status" = 'PENDING';
