-- DropIndex
DROP INDEX "Customer_phone_key";

-- AlterTable
ALTER TABLE "Brand" ADD COLUMN     "apiKeyHash" TEXT,
ADD COLUMN     "apiKeyPrefix" TEXT,
ADD COLUMN     "codFee" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "returnUrl" TEXT,
ADD COLUMN     "webhookSecret" TEXT,
ADD COLUMN     "webhookUrl" TEXT;

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "brandId" TEXT;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "brandId" TEXT,
ADD COLUMN     "sessionId" TEXT;

-- AlterTable
-- OTP codes are short-lived credentials; clear any in-flight rows before
-- replacing the plaintext column with a hash column (NOT NULL, no default).
DELETE FROM "OtpVerification";

ALTER TABLE "OtpVerification" DROP COLUMN "otp",
ADD COLUMN     "brandId" TEXT,
ADD COLUMN     "consumedAt" TIMESTAMP(3),
ADD COLUMN     "ip" TEXT,
ADD COLUMN     "otpHash" TEXT NOT NULL,
ADD COLUMN     "sessionId" TEXT;

-- AlterTable
ALTER TABLE "Shipment" ADD COLUMN     "provider" TEXT NOT NULL DEFAULT 'manual',
ALTER COLUMN "awb" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Wallet" ADD COLUMN     "brandId" TEXT;

-- AlterTable
ALTER TABLE "WalletLedger" ADD COLUMN     "brandId" TEXT;

-- CreateTable
CREATE TABLE "CheckoutSession" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "subtotal" DOUBLE PRECISION NOT NULL,
    "codFee" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "totalAmount" DOUBLE PRECISION NOT NULL,
    "weight" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "status" TEXT NOT NULL DEFAULT 'active',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CheckoutSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CheckoutSession_brandId_createdAt_idx" ON "CheckoutSession"("brandId", "createdAt");

-- CreateIndex
CREATE INDEX "CheckoutSession_expiresAt_idx" ON "CheckoutSession"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Brand_apiKeyHash_key" ON "Brand"("apiKeyHash");

-- CreateIndex
CREATE INDEX "Customer_brandId_createdAt_idx" ON "Customer"("brandId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_brandId_phone_key" ON "Customer"("brandId", "phone");

-- CreateIndex
CREATE UNIQUE INDEX "Order_sessionId_key" ON "Order"("sessionId");

-- CreateIndex
CREATE INDEX "Order_brandId_createdAt_idx" ON "Order"("brandId", "createdAt");

-- CreateIndex
CREATE INDEX "Order_status_idx" ON "Order"("status");

-- CreateIndex
CREATE INDEX "Order_awb_idx" ON "Order"("awb");

-- CreateIndex
CREATE INDEX "OtpVerification_phone_createdAt_idx" ON "OtpVerification"("phone", "createdAt");

-- CreateIndex
CREATE INDEX "OtpVerification_sessionId_phone_idx" ON "OtpVerification"("sessionId", "phone");

-- CreateIndex
CREATE INDEX "OtpVerification_expiresAt_idx" ON "OtpVerification"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Wallet_brandId_key" ON "Wallet"("brandId");

-- CreateIndex
CREATE INDEX "WalletLedger_brandId_createdAt_idx" ON "WalletLedger"("brandId", "createdAt");

-- CreateIndex
CREATE INDEX "WebhookDelivery_tenantId_createdAt_idx" ON "WebhookDelivery"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "WebhookDelivery_eventType_createdAt_idx" ON "WebhookDelivery"("eventType", "createdAt");

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "CheckoutSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Wallet" ADD CONSTRAINT "Wallet_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CheckoutSession" ADD CONSTRAINT "CheckoutSession_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

