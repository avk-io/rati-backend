import "dotenv/config";
import { BrandService } from "../src/brand/brand.service";
import { assertPublicWebhookUrl } from "../src/common/url-safety";
import { PrismaService } from "../src/prisma/prisma.service";

/**
 * Creates one brand through the same BrandService.create() used by the admin
 * API. The API key and webhook secret are printed exactly once.
 *
 * Usage:
 *   BRAND_NAME="Montecarlo" \
 *   BRAND_CITY="Pune" BRAND_STATE="Maharashtra" BRAND_PINCODE="411001" \
 *   BRAND_RETURN_URL="https://store.example/order-success" \
 *   BRAND_WEBHOOK_URL="https://store.example/api/rati/webhook" \
 *   npm run brand:create
 */

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || !value.trim()) throw new Error(`${name} is required`);
  return value.trim();
}

function optionalUrl(name: string): string | null {
  const value = process.env[name]?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("protocol");
    return value;
  } catch {
    throw new Error(`${name} must be an absolute http(s) URL`);
  }
}

const prisma = new PrismaService();
const brands = new BrandService(prisma);

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  await prisma.$connect();

  const name = requireEnv("BRAND_NAME");
  const city = requireEnv("BRAND_CITY");
  const state = requireEnv("BRAND_STATE");
  const pincode = requireEnv("BRAND_PINCODE");

  if (!/^\d{6}$/.test(pincode)) throw new Error("BRAND_PINCODE must be 6 digits");

  const existing = await prisma.brand.findFirst({ where: { name } });
  if (existing) {
    throw new Error(`A brand named "${name}" already exists (${existing.id}). Refusing to duplicate.`);
  }

  if (process.env.BRAND_API_KEY?.trim()) {
    console.warn(
      "BRAND_API_KEY is ignored: keys are now generated as rati_live_<random> and shown once.",
    );
  }

  const codFee = Number(process.env.BRAND_COD_FEE || 0);
  if (!Number.isFinite(codFee) || codFee < 0 || codFee > 10_000) {
    throw new Error("BRAND_COD_FEE must be between 0 and 10000");
  }

  const initialBalance = Number(process.env.BRAND_WALLET_BALANCE || 0);
  if (!Number.isFinite(initialBalance) || initialBalance < 0) {
    throw new Error("BRAND_WALLET_BALANCE must be zero or greater");
  }

  const returnUrl = optionalUrl("BRAND_RETURN_URL");
  const webhookUrl = optionalUrl("BRAND_WEBHOOK_URL");
  if (webhookUrl) await assertPublicWebhookUrl(webhookUrl);

  const result = await brands.create({
    name,
    city,
    state,
    pincode,
    returnUrl,
    webhookUrl,
    codFee,
    initialBalanceRupees: initialBalance,
    pickup: {
      label: process.env.BRAND_PICKUP_LABEL || "Main Warehouse",
      house: process.env.BRAND_PICKUP_HOUSE || `${city} warehouse`,
      landmark: process.env.BRAND_PICKUP_LANDMARK || null,
      city: process.env.BRAND_PICKUP_CITY || city,
      state: process.env.BRAND_PICKUP_STATE || state,
      pincode: process.env.BRAND_PICKUP_PINCODE || pincode,
    },
  });

  const apiPublicUrl = process.env.API_PUBLIC_URL || "http://localhost:3002";
  const dashboardUrl = process.env.CHECKOUT_BASE_URL || "http://localhost:3100";

  console.log("");
  console.log("Brand created.");
  console.log("  id:            ", result.brand.id);
  console.log("  name:          ", result.brand.name);
  console.log("  wallet (paise):", result.wallet.balancePaise);
  console.log("  dashboard:     ", `${dashboardUrl}/login`);
  console.log("");
  console.log("API key (shown once, Rati stores only its hash):");
  console.log("  " + result.apiKey);
  console.log("");
  console.log("Webhook signing secret (set X-Rati-Signature verification with this):");
  console.log("  " + result.webhookSecret);
  console.log("");
  console.log("Brand server snippet:");
  console.log(`  POST ${apiPublicUrl}/checkout/sessions`);
  console.log("  X-API-Key: <the API key above>");
  console.log(`  body: { "items": [{ "name": "...", "quantity": 1, "unitPrice": 49900 }] }`);
  console.log("  response: { sessionId, checkoutUrl, expiresAt }");
  console.log("");
}

main()
  .catch((e) => {
    console.error(`\n${e instanceof Error ? e.message : e}`);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
