-- Additive and nullable: existing orders keep NULL, older clients keep working.
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "deliveryLatitude" DOUBLE PRECISION;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "deliveryLongitude" DOUBLE PRECISION;
