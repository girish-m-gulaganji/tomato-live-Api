-- AlterTable
ALTER TABLE "orders"
    ADD COLUMN "deliveryLatitude" DECIMAL(9,6),
    ADD COLUMN "deliveryLongitude" DECIMAL(9,6);

-- Coordinate bounds (when delivery coordinates are supplied)
ALTER TABLE "orders"
    ADD CONSTRAINT "orders_delivery_latitude_range_check"
        CHECK ("deliveryLatitude" IS NULL OR ("deliveryLatitude" >= -90 AND "deliveryLatitude" <= 90)),
    ADD CONSTRAINT "orders_delivery_longitude_range_check"
        CHECK ("deliveryLongitude" IS NULL OR ("deliveryLongitude" >= -180 AND "deliveryLongitude" <= 180));
