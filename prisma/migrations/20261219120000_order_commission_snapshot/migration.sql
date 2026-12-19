-- Store the platform commission on each order, so changing the rate for new orders
-- never rewrites the commission or the cook payout of orders already placed.
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "commissionPercent" INTEGER;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "commissionAmount" INTEGER;

-- Every order so far was priced at 12% of the food subtotal (total minus delivery), floored.
-- Integer division on non-negative values is the same floor the API used.
UPDATE "Order"
SET "commissionPercent" = 12,
    "commissionAmount" = (GREATEST(0, "totalAmount" - GREATEST(0, "deliveryFee")) * 12) / 100
WHERE "commissionPercent" IS NULL;
