-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "idempotencyRequestHash" TEXT;

-- AlterTable
ALTER TABLE "restaurants" ADD COLUMN     "isActive" BOOLEAN NOT NULL DEFAULT true;
