-- ---------------------------------------------------------------------------
-- Wallet holds, Razorpay direct top-ups, and DTDC partner pool ledger
-- ---------------------------------------------------------------------------

-- Shipment wholesale cost tracking alongside brand quoted amount
ALTER TABLE "Shipment" ADD COLUMN "wholesaleCostPaise" INTEGER;

-- Wallet holds (reserved funds during external courier booking calls)
ALTER TABLE "Wallet" ADD COLUMN "heldPaise" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Wallet" ADD CONSTRAINT "Wallet_heldPaise_non_negative" CHECK ("heldPaise" >= 0);

CREATE TABLE "WalletHold" (
    "id" TEXT NOT NULL,
    "walletId" TEXT NOT NULL,
    "bookingAttemptId" TEXT NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WalletHold_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WalletHold_bookingAttemptId_key" ON "WalletHold"("bookingAttemptId");
CREATE INDEX "WalletHold_walletId_status_idx" ON "WalletHold"("walletId", "status");
CREATE INDEX "WalletHold_status_expiresAt_idx" ON "WalletHold"("status", "expiresAt");

ALTER TABLE "WalletHold" ADD CONSTRAINT "WalletHold_walletId_fkey"
    FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WalletHold" ADD CONSTRAINT "WalletHold_bookingAttemptId_fkey"
    FOREIGN KEY ("bookingAttemptId") REFERENCES "BookingAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "WalletHold" ADD CONSTRAINT "WalletHold_amountPaise_positive"
    CHECK ("amountPaise" > 0);
ALTER TABLE "WalletHold" ADD CONSTRAINT "WalletHold_status_valid"
    CHECK ("status" IN ('active', 'captured', 'released'));

-- Razorpay top-up orders
CREATE TABLE "WalletTopup" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "walletId" TEXT NOT NULL,
    "requestedAmountPaise" INTEGER NOT NULL,
    "gatewayFeePaise" INTEGER NOT NULL DEFAULT 0,
    "payableAmountPaise" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "razorpayOrderId" TEXT,
    "razorpayPaymentId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'created',
    "idempotencyKey" TEXT NOT NULL,
    "failureCode" TEXT,
    "failureReason" TEXT,
    "capturedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WalletTopup_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WalletTopup_razorpayOrderId_key" ON "WalletTopup"("razorpayOrderId");
CREATE UNIQUE INDEX "WalletTopup_razorpayPaymentId_key" ON "WalletTopup"("razorpayPaymentId");
CREATE UNIQUE INDEX "WalletTopup_brandId_idempotencyKey_key" ON "WalletTopup"("brandId", "idempotencyKey");
CREATE INDEX "WalletTopup_brandId_createdAt_idx" ON "WalletTopup"("brandId", "createdAt");
CREATE INDEX "WalletTopup_status_createdAt_idx" ON "WalletTopup"("status", "createdAt");

ALTER TABLE "WalletTopup" ADD CONSTRAINT "WalletTopup_brandId_fkey"
    FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WalletTopup" ADD CONSTRAINT "WalletTopup_walletId_fkey"
    FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "WalletTopup" ADD CONSTRAINT "WalletTopup_amounts_positive"
    CHECK ("requestedAmountPaise" > 0 AND "gatewayFeePaise" >= 0 AND "payableAmountPaise" >= "requestedAmountPaise");
ALTER TABLE "WalletTopup" ADD CONSTRAINT "WalletTopup_status_valid"
    CHECK ("status" IN ('created', 'attempted', 'captured', 'failed', 'refunded', 'disputed', 'expired'));

-- Inbound payment webhook events (dedupe & forensic audit)
CREATE TABLE "PaymentWebhookEvent" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'razorpay',
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "razorpayOrderId" TEXT,
    "razorpayPaymentId" TEXT,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'received',
    "processedAt" TIMESTAMP(3),
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentWebhookEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PaymentWebhookEvent_eventId_key" ON "PaymentWebhookEvent"("eventId");
CREATE INDEX "PaymentWebhookEvent_provider_eventType_createdAt_idx" ON "PaymentWebhookEvent"("provider", "eventType", "createdAt");
CREATE INDEX "PaymentWebhookEvent_razorpayOrderId_idx" ON "PaymentWebhookEvent"("razorpayOrderId");
CREATE INDEX "PaymentWebhookEvent_razorpayPaymentId_idx" ON "PaymentWebhookEvent"("razorpayPaymentId");

ALTER TABLE "PaymentWebhookEvent" ADD CONSTRAINT "PaymentWebhookEvent_status_valid"
    CHECK ("status" IN ('received', 'processed', 'ignored', 'failed'));

-- DTDC wholesale partner pool
CREATE TABLE "CourierAccount" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "balancePaise" INTEGER NOT NULL DEFAULT 0,
    "lowBalanceThresholdPaise" INTEGER NOT NULL DEFAULT 2500000,
    "criticalStopThresholdPaise" INTEGER NOT NULL DEFAULT 200000,
    "lastSyncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourierAccount_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CourierAccount_provider_key" ON "CourierAccount"("provider");

CREATE TABLE "CourierLedgerEntry" (
    "id" TEXT NOT NULL,
    "courierAccountId" TEXT NOT NULL,
    "adminId" TEXT,
    "type" TEXT NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "brandChargedPaise" INTEGER,
    "shipmentId" TEXT,
    "reference" TEXT,
    "reason" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourierLedgerEntry_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CourierLedgerEntry_courierAccountId_idempotencyKey_key"
    ON "CourierLedgerEntry"("courierAccountId", "idempotencyKey");
CREATE INDEX "CourierLedgerEntry_courierAccountId_createdAt_idx"
    ON "CourierLedgerEntry"("courierAccountId", "createdAt");
CREATE INDEX "CourierLedgerEntry_type_createdAt_idx"
    ON "CourierLedgerEntry"("type", "createdAt");
CREATE INDEX "CourierLedgerEntry_shipmentId_idx"
    ON "CourierLedgerEntry"("shipmentId");

ALTER TABLE "CourierLedgerEntry" ADD CONSTRAINT "CourierLedgerEntry_courierAccountId_fkey"
    FOREIGN KEY ("courierAccountId") REFERENCES "CourierAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourierLedgerEntry" ADD CONSTRAINT "CourierLedgerEntry_adminId_fkey"
    FOREIGN KEY ("adminId") REFERENCES "AdminUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CourierLedgerEntry" ADD CONSTRAINT "CourierLedgerEntry_shipmentId_fkey"
    FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "CourierLedgerEntry" ADD CONSTRAINT "CourierLedgerEntry_amountPaise_positive"
    CHECK ("amountPaise" > 0);
ALTER TABLE "CourierLedgerEntry" ADD CONSTRAINT "CourierLedgerEntry_type_valid"
    CHECK ("type" IN ('topup', 'shipment_cost', 'shipment_refund', 'rto_cost', 'adjustment_credit', 'adjustment_debit'));

-- CourierLedgerEntry is append-only, mirroring LedgerEntry.
CREATE OR REPLACE FUNCTION "prevent_courier_ledger_entry_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'CourierLedgerEntry is append-only; % is not allowed', TG_OP;
END;
$$;

CREATE TRIGGER "CourierLedgerEntry_no_update"
    BEFORE UPDATE ON "CourierLedgerEntry"
    FOR EACH ROW EXECUTE FUNCTION "prevent_courier_ledger_entry_mutation"();

CREATE TRIGGER "CourierLedgerEntry_no_delete"
    BEFORE DELETE ON "CourierLedgerEntry"
    FOR EACH ROW EXECUTE FUNCTION "prevent_courier_ledger_entry_mutation"();

CREATE TRIGGER "CourierLedgerEntry_no_truncate"
    BEFORE TRUNCATE ON "CourierLedgerEntry"
    FOR EACH STATEMENT EXECUTE FUNCTION "prevent_courier_ledger_entry_mutation"();

-- Seed the universal DTDC partner pool account row
INSERT INTO "CourierAccount" ("id", "provider", "displayName", "balancePaise", "lowBalanceThresholdPaise", "criticalStopThresholdPaise", "updatedAt")
VALUES ('00000000-0000-4000-8000-00000000d7dc', 'dtdc', 'DTDC Universal Account', 0, 2500000, 200000, CURRENT_TIMESTAMP)
ON CONFLICT ("provider") DO NOTHING;

-- Maintain restricted rati_app role grants if role exists
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rati_app') THEN
    RETURN;
  END IF;

  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO rati_app';
  EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "AuditLog", "LedgerEntry", "CourierLedgerEntry" FROM rati_app';
  EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO rati_app';
END
$$;
