-- ---------------------------------------------------------------------------
-- Super admin backend
-- ---------------------------------------------------------------------------

-- Brand suspension
ALTER TABLE "Brand" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'active';
CREATE INDEX "Brand_status_idx" ON "Brand"("status");
CREATE INDEX "Brand_createdAt_idx" ON "Brand"("createdAt");

-- Wallets move from rupee floats to integer paise. The cached balance is
-- recalculated from the ledger below so the two can never disagree.
ALTER TABLE "Wallet" ADD COLUMN "balancePaise" INTEGER NOT NULL DEFAULT 0;

-- Admin users and sessions
CREATE TABLE "AdminUser" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'admin',
    "status" TEXT NOT NULL DEFAULT 'active',
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "lastLoginAt" TIMESTAMP(3),
    "totpSecret" TEXT,
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdminUser_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AdminUser_email_key" ON "AdminUser"("email");
CREATE INDEX "AdminUser_status_idx" ON "AdminUser"("status");
CREATE INDEX "AdminUser_createdAt_idx" ON "AdminUser"("createdAt");

CREATE TABLE "AdminSession" (
    "id" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "AdminSession_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AdminSession_tokenHash_key" ON "AdminSession"("tokenHash");
CREATE INDEX "AdminSession_adminId_revokedAt_idx" ON "AdminSession"("adminId", "revokedAt");
CREATE INDEX "AdminSession_expiresAt_idx" ON "AdminSession"("expiresAt");

ALTER TABLE "AdminSession" ADD CONSTRAINT "AdminSession_adminId_fkey"
    FOREIGN KEY ("adminId") REFERENCES "AdminUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Append-only audit log. The triggers are the database-level guarantee; the
-- restricted application role is an additional deployment-time control.
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "adminId" TEXT,
    "action" TEXT NOT NULL,
    "targetType" TEXT,
    "targetId" TEXT,
    "metadata" JSONB,
    "ip" TEXT,
    "userAgent" TEXT,
    "requestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AuditLog_adminId_createdAt_idx" ON "AuditLog"("adminId", "createdAt");
CREATE INDEX "AuditLog_action_createdAt_idx" ON "AuditLog"("action", "createdAt");
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_adminId_fkey"
    FOREIGN KEY ("adminId") REFERENCES "AdminUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION "prevent_audit_log_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'AuditLog is append-only; % is not allowed', TG_OP;
END;
$$;

CREATE TRIGGER "AuditLog_no_update"
    BEFORE UPDATE ON "AuditLog"
    FOR EACH ROW EXECUTE FUNCTION "prevent_audit_log_mutation"();

CREATE TRIGGER "AuditLog_no_delete"
    BEFORE DELETE ON "AuditLog"
    FOR EACH ROW EXECUTE FUNCTION "prevent_audit_log_mutation"();

CREATE TRIGGER "AuditLog_no_truncate"
    BEFORE TRUNCATE ON "AuditLog"
    FOR EACH STATEMENT EXECUTE FUNCTION "prevent_audit_log_mutation"();

-- Wallet ledger in integer paise
CREATE TABLE "LedgerEntry" (
    "id" TEXT NOT NULL,
    "walletId" TEXT NOT NULL,
    "adminId" TEXT,
    "type" TEXT NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "reference" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerEntry_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "LedgerEntry_walletId_idempotencyKey_key"
    ON "LedgerEntry"("walletId", "idempotencyKey");
CREATE INDEX "LedgerEntry_walletId_createdAt_idx" ON "LedgerEntry"("walletId", "createdAt");
CREATE INDEX "LedgerEntry_type_createdAt_idx" ON "LedgerEntry"("type", "createdAt");

ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_walletId_fkey"
    FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_adminId_fkey"
    FOREIGN KEY ("adminId") REFERENCES "AdminUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_amountPaise_positive"
    CHECK ("amountPaise" > 0);
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_type_valid"
    CHECK ("type" IN ('credit', 'debit', 'refund', 'adjustment_credit', 'adjustment_debit'));

-- The wallet ledger is append-only. Corrections are new entries, never edits.
CREATE OR REPLACE FUNCTION "prevent_ledger_entry_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'LedgerEntry is append-only; % is not allowed', TG_OP;
END;
$$;

CREATE TRIGGER "LedgerEntry_no_update"
    BEFORE UPDATE ON "LedgerEntry"
    FOR EACH ROW EXECUTE FUNCTION "prevent_ledger_entry_mutation"();

CREATE TRIGGER "LedgerEntry_no_delete"
    BEFORE DELETE ON "LedgerEntry"
    FOR EACH ROW EXECUTE FUNCTION "prevent_ledger_entry_mutation"();

CREATE TRIGGER "LedgerEntry_no_truncate"
    BEFORE TRUNCATE ON "LedgerEntry"
    FOR EACH STATEMENT EXECUTE FUNCTION "prevent_ledger_entry_mutation"();

-- Preserve old rupee ledger rows as paise entries. Rows without a wallet cannot
-- be represented by the new model and are intentionally not carried over.
INSERT INTO "LedgerEntry" (
    "id", "walletId", "adminId", "type", "amountPaise", "reason",
    "reference", "idempotencyKey", "createdAt"
)
SELECT
    wl."id",
    w."id",
    NULL,
    CASE
        WHEN wl."type" IN ('credit', 'refund', 'adjustment_credit', 'adjustment_debit', 'debit')
            THEN wl."type"
        ELSE 'credit'
    END,
    GREATEST(1, ROUND(wl."amount" * 100)::integer),
    wl."description",
    wl."reference",
    'legacy:' || wl."id",
    wl."createdAt"
FROM "WalletLedger" wl
JOIN "Wallet" w ON w."brandId" = wl."brandId";

-- The ledger is the source of truth. Recalculate every cached balance.
UPDATE "Wallet" w
SET "balancePaise" = COALESCE((
    SELECT SUM(
        CASE
            WHEN le."type" IN ('credit', 'refund', 'adjustment_credit') THEN le."amountPaise"
            ELSE -le."amountPaise"
        END
    )
    FROM "LedgerEntry" le
    WHERE le."walletId" = w."id"
), 0);

ALTER TABLE "Wallet" DROP COLUMN "balance";
DROP TABLE "WalletLedger";

-- Webhook deliveries need a stable delivery id separate from the row id so a
-- retry can be recorded without changing the id sent to the brand.
ALTER TABLE "WebhookDelivery" ADD COLUMN "deliveryId" TEXT;
UPDATE "WebhookDelivery" SET "deliveryId" = "id";
ALTER TABLE "WebhookDelivery" ALTER COLUMN "deliveryId" SET NOT NULL;
CREATE INDEX "WebhookDelivery_deliveryId_idx" ON "WebhookDelivery"("deliveryId");

-- Role/status checks
ALTER TABLE "AdminUser" ADD CONSTRAINT "AdminUser_role_valid"
    CHECK ("role" IN ('admin', 'finance'));
ALTER TABLE "AdminUser" ADD CONSTRAINT "AdminUser_status_valid"
    CHECK ("status" IN ('active', 'disabled'));
ALTER TABLE "Brand" ADD CONSTRAINT "Brand_status_valid"
    CHECK ("status" IN ('active', 'suspended'));
