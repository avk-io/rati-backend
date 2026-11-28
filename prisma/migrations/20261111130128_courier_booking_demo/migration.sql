-- AlterTable
ALTER TABLE "Shipment" ADD COLUMN     "cancelReason" TEXT,
ADD COLUMN     "cancelledAt" TIMESTAMP(3),
ADD COLUMN     "chargeableWeightGrams" INTEGER,
ADD COLUMN     "isDemo" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "quotedAmountPaise" INTEGER,
ADD COLUMN     "rtoAmountPaise" INTEGER,
ADD COLUMN     "serviceCode" TEXT;

-- CreateTable
CREATE TABLE "BookingAttempt" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderRef" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "serviceCode" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "awb" TEXT,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BookingAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BookingAttempt_idempotencyKey_key" ON "BookingAttempt"("idempotencyKey");

-- CreateIndex
CREATE INDEX "BookingAttempt_brandId_createdAt_idx" ON "BookingAttempt"("brandId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BookingAttempt_orderId_idempotencyKey_key" ON "BookingAttempt"("orderId", "idempotencyKey");
