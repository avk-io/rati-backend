import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import * as crypto from "crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../../src/app.module";
import { AllExceptionsFilter } from "../../src/common/all-exceptions.filter";
import { PrismaService } from "../../src/prisma/prisma.service";

const API_KEY = `rati_test_e2e_${crypto.randomBytes(8).toString("hex")}`;
const WEBHOOK_SECRET = "e2e_razorpay_webhook_secret_32_chars";

function hashKey(key: string): string {
  return crypto.createHash("sha256").update(key).digest("hex");
}

function signRazorpay(rawBody: Buffer, secret: string): string {
  return crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
}

describe("Razorpay webhooks, wallet reversals, and order state guards (e2e)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let brandId: string;
  let walletId: string;

  beforeAll(async () => {
    process.env.RAZORPAY_KEY_ID = "rzp_test_e2e_key";
    process.env.RAZORPAY_KEY_SECRET = "rzp_test_e2e_secret";
    process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
    process.env.WALLET_ENFORCED = "true";
    process.env.WALLET_MAX_DEBIT_PAISE = "50000";

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication({ rawBody: true });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: false,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();

    prisma = app.get(PrismaService);
    const brand = await prisma.brand.create({
      data: {
        name: `E2E Wallet Brand ${Date.now()}`,
        city: "Pune",
        state: "Maharashtra",
        pincode: "411001",
        apiKeyHash: hashKey(API_KEY),
        apiKeyPrefix: API_KEY.slice(0, 20),
        status: "active",
      },
    });
    brandId = brand.id;
    const wallet = await prisma.wallet.create({
      data: { brandId, balancePaise: 0, heldPaise: 0 },
    });
    walletId = wallet.id;
  });

  afterAll(async () => {
    if (prisma && brandId) {
      await prisma.paymentWebhookEvent.deleteMany({
        where: { eventId: { startsWith: "evt_e2e_" } },
      });
      await prisma.walletTopup.deleteMany({ where: { brandId } });
      await prisma.order.deleteMany({ where: { brandId } });
      await prisma.brand.delete({ where: { id: brandId } });
    }
    await app?.close();
  });

  it("verifies raw-body HMAC, credits wallet once, and reverses charges above WALLET_MAX_DEBIT_PAISE", async () => {
    const rzpOrderId = `order_e2e_${Date.now()}`;
    const rzpPayId = `pay_e2e_${Date.now()}`;
    await prisma.walletTopup.create({
      data: {
        brandId,
        walletId,
        requestedAmountPaise: 200_000,
        gatewayFeePaise: 0,
        payableAmountPaise: 200_000,
        currency: "INR",
        razorpayOrderId: rzpOrderId,
        status: "created",
        idempotencyKey: `e2e-topup-${Date.now()}`,
      },
    });

    const capturePayload = Buffer.from(
      JSON.stringify({
        event: "payment.captured",
        payload: {
          payment: {
            entity: {
              id: rzpPayId,
              order_id: rzpOrderId,
              amount: 200_000,
              currency: "INR",
              status: "captured",
            },
          },
        },
      }),
    );

    await request(app.getHttpServer())
      .post("/webhooks/razorpay")
      .set("Content-Type", "application/json")
      .set("X-Razorpay-Signature", "invalid_sig")
      .set("X-Razorpay-Event-Id", `evt_e2e_bad_${Date.now()}`)
      .send(capturePayload)
      .expect(401);

    const evtCapture = `evt_e2e_cap_${Date.now()}`;
    await request(app.getHttpServer())
      .post("/webhooks/razorpay")
      .set("Content-Type", "application/json")
      .set("X-Razorpay-Signature", signRazorpay(capturePayload, WEBHOOK_SECRET))
      .set("X-Razorpay-Event-Id", evtCapture)
      .send(capturePayload)
      .expect(200);

    // Duplicate event replay must not double credit
    const dupRes = await request(app.getHttpServer())
      .post("/webhooks/razorpay")
      .set("Content-Type", "application/json")
      .set("X-Razorpay-Signature", signRazorpay(capturePayload, WEBHOOK_SECRET))
      .set("X-Razorpay-Event-Id", evtCapture)
      .send(capturePayload)
      .expect(200);
    expect(dupRes.body.status).toBe("duplicate");

    const afterCapture = await prisma.wallet.findUnique({ where: { id: walletId } });
    expect(afterCapture?.balancePaise).toBe(200_000);

    // Reversal exceeds WALLET_MAX_DEBIT_PAISE (50_000) but must still succeed
    const disputePayload = Buffer.from(
      JSON.stringify({
        event: "payment.dispute.created",
        payload: {
          dispute: {
            entity: {
              id: `disp_e2e_${Date.now()}`,
              payment_id: rzpPayId,
              amount: 200_000,
            },
          },
        },
      }),
    );

    await request(app.getHttpServer())
      .post("/webhooks/razorpay")
      .set("Content-Type", "application/json")
      .set("X-Razorpay-Signature", signRazorpay(disputePayload, WEBHOOK_SECRET))
      .set("X-Razorpay-Event-Id", `evt_e2e_disp_${Date.now()}`)
      .send(disputePayload)
      .expect(200);

    const afterReversal = await prisma.wallet.findUnique({ where: { id: walletId } });
    expect(afterReversal?.balancePaise).toBe(0);
  });

  it("blocks arbitrary status overrides via PATCH /orders/:id", async () => {
    const created = await request(app.getHttpServer())
      .post("/orders")
      .set("X-API-Key", API_KEY)
      .send({
        customer: { name: "Test Buyer", phone: "9876543210" },
        city: "Pune",
        state: "Maharashtra",
        pincode: "411001",
        address: { house: "10 MG Road" },
        items: [{ name: "Widget", quantity: 1, price: 499 }],
        amount: 499,
      })
      .expect(201);

    await request(app.getHttpServer())
      .patch(`/orders/${created.body.id}`)
      .set("X-API-Key", API_KEY)
      .send({ status: "Cancelled" })
      .expect(400);

    await request(app.getHttpServer())
      .patch(`/orders/${created.body.id}`)
      .set("X-API-Key", API_KEY)
      .send({ status: "Ready to Ship" })
      .expect(200);
  });
});
