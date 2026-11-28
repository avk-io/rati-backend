import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import * as crypto from "crypto";

/**
 * Demo seed. Never runs unless SEED_DEMO_DATA=true, so a production deploy
 * cannot accidentally create fake brands or orders.
 */
const DEMO_ENABLED = process.env.SEED_DEMO_DATA === "true";

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });

function hashApiKey(key: string) {
  return crypto.createHash("sha256").update(key.trim()).digest("hex");
}

async function main() {
  if (!DEMO_ENABLED) {
    console.log(
      "Refusing to seed demo data. Set SEED_DEMO_DATA=true to load the demo dataset.\n" +
        "For a real brand use: npm run brand:create",
    );
    return;
  }

  const demoApiKey = process.env.SEED_API_KEY || "";
  if (demoApiKey && !demoApiKey.startsWith("rati_")) {
    throw new Error("SEED_API_KEY must start with 'rati_'");
  }

  console.log("Seeding demo data (SEED_DEMO_DATA=true)...");

  let brand = await prisma.brand.findFirst({ where: { name: "Aarav Naturals (Demo)" } });
  if (!brand) {
    brand = await prisma.brand.create({
      data: {
        name: "Aarav Naturals (Demo)",
        tagline: "Natural skin and hair care, crafted in Pune",
        city: "Pune",
        state: "Maharashtra",
        pincode: "411037",
        returnUrl: process.env.SEED_RETURN_URL || null,
        codFee: 49,
        webhookSecret: crypto.randomBytes(32).toString("hex"),
        ...(demoApiKey
          ? { apiKeyHash: hashApiKey(demoApiKey), apiKeyPrefix: demoApiKey.slice(0, 20) }
          : {}),
        pickupAddresses: {
          create: [
            {
              label: "Main Warehouse",
              house: "S.No. 14, MIDC, Chakan",
              landmark: "Near Tata Motors Gate",
              city: "Pune",
              state: "Maharashtra",
              pincode: "410506",
              isDefault: true,
            },
          ],
        },
      },
    });
  }

  let wallet = await prisma.wallet.findUnique({ where: { brandId: brand.id } });
  if (!wallet) {
    wallet = await prisma.wallet.create({ data: { brandId: brand.id, balancePaise: 0 } });
  }

  const ledgerCount = await prisma.ledgerEntry.count({ where: { walletId: wallet.id } });
  if (ledgerCount === 0) {
    await prisma.ledgerEntry.createMany({
      data: [
        {
          walletId: wallet.id,
          type: "credit",
          amountPaise: 2_000_000,
          reason: "Demo opening balance",
          idempotencyKey: "seed:opening",
          createdAt: new Date("2026-10-01"),
        },
        {
          walletId: wallet.id,
          type: "debit",
          amountPaise: 8_900,
          reason: "Demo shipping debit RATI-100234",
          reference: "DEMO-0001",
          idempotencyKey: "seed:shipping-1",
          createdAt: new Date("2026-10-15"),
        },
      ],
    });
  }

  // The cached balance is derived from the ledger, exactly like the runtime
  // wallet service does. That keeps the demo fixture reconciliation-clean.
  const ledger = await prisma.ledgerEntry.findMany({ where: { walletId: wallet.id } });
  const balancePaise = ledger.reduce(
    (sum, entry) =>
      sum +
      (["credit", "refund", "adjustment_credit"].includes(entry.type)
        ? entry.amountPaise
        : -entry.amountPaise),
    0,
  );
  if (wallet.balancePaise !== balancePaise) {
    wallet = await prisma.wallet.update({
      where: { id: wallet.id },
      data: { balancePaise },
    });
  }

  const orders = [
    {
      orderId: "RATI-100234",
      customerName: "Pooja Verma",
      customerPhone: "9820012345",
      city: "Mumbai",
      state: "Maharashtra",
      pincode: "400053",
      addressHouse: "B-204, Oberoi Springs, Andheri West",
      items: [{ name: "Saffron Youth Dew Serum (30ml)", sku: "SYD-30", quantity: 1, price: 1899 }],
      amount: 1899,
      paymentMode: "prepaid",
      status: "Delivered",
      awb: "DEMO0000001",
      deliveredAt: "2026-10-18",
      source: "Shopify",
    },
    {
      orderId: "RATI-100378",
      customerName: "Kavita Rao",
      customerPhone: "9650067890",
      city: "New Delhi",
      state: "Delhi",
      pincode: "110001",
      addressHouse: "12, Barakhamba Road, Connaught Place",
      items: [{ name: "Pure Sandalwood Body Butter", sku: "SBB-200", quantity: 2, price: 950 }],
      amount: 1900,
      paymentMode: "cod",
      codAmount: 1900,
      status: "NDR",
      awb: "DEMO0000002",
      ndrReason: "Customer not available",
      ndrAttempts: 2,
      source: "Rati Checkout",
    },
    {
      orderId: "RATI-100401",
      customerName: "Deepika Padukone",
      customerPhone: "9820099881",
      city: "Bengaluru",
      state: "Karnataka",
      pincode: "560034",
      addressHouse: "101, Prestige Palms, Whitefield",
      items: [{ name: "Rose Water Mist (200ml)", sku: "RWM-200", quantity: 2, price: 450 }],
      amount: 900,
      paymentMode: "cod",
      codAmount: 900,
      status: "New",
      source: "Rati Checkout",
    },
  ];

  for (const o of orders) {
    const exists = await prisma.order.findUnique({ where: { orderId: o.orderId } });
    if (exists) continue;

    const order = await prisma.order.create({
      data: {
        ...o,
        brandId: brand.id,
        addressType: "residential",
        courier: "Blue Dart",
      } as any,
    });

    if (o.awb) {
      await prisma.shipment.upsert({
        where: { orderId: order.id },
        create: {
          awb: o.awb,
          orderId: order.id,
          courier: "Blue Dart",
          provider: "manual",
          service: "Surface",
          pickupDate: "2026-10-15",
          expectedDelivery: "18 Oct",
          status: o.status,
          scans: [{ status: o.status, location: "Demo hub", time: new Date().toISOString() }],
        },
        update: {},
      });
    }

    await prisma.customer.upsert({
      where: { brandId_phone: { brandId: brand.id, phone: o.customerPhone } },
      create: {
        brandId: brand.id,
        name: o.customerName,
        phone: o.customerPhone,
        city: o.city,
        state: o.state,
        orderIds: [order.orderId],
        totalOrders: 1,
        totalSpent: o.amount,
        lastOrderDate: new Date().toISOString().split("T")[0],
        tag: "New",
        addresses: {
          create: [
            {
              house: o.addressHouse,
              city: o.city,
              state: o.state,
              pincode: o.pincode,
              type: "residential",
              isDefault: true,
            },
          ],
        },
      },
      update: {},
    });
  }

  console.log(`Demo data ready for brand ${brand.id}.`);
  if (!demoApiKey) {
    console.log("No SEED_API_KEY set, so the demo brand has no API key. Run: npm run brand:create");
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
