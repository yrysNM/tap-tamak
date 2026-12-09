-- Customer payment receipt (Kaspi transfer screenshot or PDF) attached while the order awaits payment
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "paymentReceiptPath" TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "paymentReceiptUploadedAt" TIMESTAMP(3);
