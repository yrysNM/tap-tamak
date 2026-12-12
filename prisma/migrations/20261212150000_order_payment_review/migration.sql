-- Additive and nullable: existing orders keep NULL, older clients keep working.
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "payAmount" INTEGER;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "receiptHash" TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "receiptNumber" TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "receiptCheck" JSONB;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "receiptReviewRemindedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "Order_receiptHash_idx" ON "Order"("receiptHash");
CREATE INDEX IF NOT EXISTS "Order_receiptNumber_idx" ON "Order"("receiptNumber");
