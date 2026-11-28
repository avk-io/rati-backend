-- Add optional per-brand checkout & embed configuration
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "checkoutConfig" JSONB;
