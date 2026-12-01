import { Test, TestingModule } from "@nestjs/testing";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import request from "supertest";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/prisma/prisma.service";
import * as crypto from "crypto";

const API_KEY_A = `rati_test_sk_a_${crypto.randomBytes(8).toString("hex")}`;
const API_KEY_B = `rati_test_sk_b_${crypto.randomBytes(8).toString("hex")}`;
const BRAND_A_NAME = `E2E Brand A ${Date.now()}`;
const BRAND_B_NAME = `E2E Brand B ${Date.now()}`;

function hash(key: string) {
  return crypto.createHash("sha256").update(key).digest("hex");
}

describe("Checkout flow (e2e)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let brandA: any;
  let brandB: any;

  beforeAll(async () => {
    process.env.OTP_DEV_MODE = "true";
    process.env.MSG91_AUTH_KEY = "";
    process.env.MSG91_TEMPLATE_ID = "";

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: false,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();

    prisma = app.get(PrismaService);

    brandA = await prisma.brand.create({
      data: {
        name: BRAND_A_NAME,
        city: "Pune",
        state: "Maharashtra",
        pincode: "411037",
        apiKeyHash: hash(API_KEY_A),
        apiKeyPrefix: API_KEY_A.slice(0, 20),
        returnUrl: "https://brand-a.example/order-success",
        codFee: 49,
      },
    });

    brandB = await prisma.brand.create({
      data: {
        name: BRAND_B_NAME,
        city: "Pune",
        state: "Maharashtra",
        pincode: "411037",
        apiKeyHash: hash(API_KEY_B),
        apiKeyPrefix: API_KEY_B.slice(0, 20),
        codFee: 0,
      },
    });
  });

  afterAll(async () => {
    if (prisma && brandA) {
      await prisma.order.deleteMany({ where: { brandId: brandA.id } });
      await prisma.checkoutSession.deleteMany({ where: { brandId: brandA.id } });
      await prisma.customerAddress.deleteMany({
        where: { customer: { brandId: brandA.id } },
      });
      await prisma.customer.deleteMany({ where: { brandId: brandA.id } });
      await prisma.otpVerification.deleteMany({ where: { brandId: brandA.id } });
      await prisma.webhookDelivery.deleteMany({ where: { tenantId: brandA.id } });
      await prisma.brand.delete({ where: { id: brandA.id } });
      await prisma.brand.delete({ where: { id: brandB.id } });
    }
    await app?.close();
  });

  async function createSession(key = API_KEY_A) {
    const res = await request(app.getHttpServer())
      .post("/checkout/sessions")
      .set("X-API-Key", key)
      .send({
        items: [
          { name: "Pure Aloe Vera Gel (200g)", qty: 2, unitPrice: 49900 },
          { name: "Rose Water Toner (100ml)", qty: 1, unitPrice: 29900 },
        ],
        weight: 0.8,
      })
      .expect(201);
    return res.body;
  }

  describe("Authentication", () => {
    it("rejects session creation without an API key", async () => {
      await request(app.getHttpServer())
        .post("/checkout/sessions")
        .send({ items: [{ name: "X", unitPrice: 100 }] })
        .expect(401);
    });

    it("rejects an invalid API key", async () => {
      await request(app.getHttpServer())
        .post("/checkout/sessions")
        .set("X-API-Key", "rati_test_sk_invalid")
        .send({ items: [{ name: "X", unitPrice: 100 }] })
        .expect(401);
    });

    it("rejects API keys passed in the query string", async () => {
      await request(app.getHttpServer())
        .get(`/orders?api_key=${API_KEY_A}`)
        .expect(401);
    });

    it("keeps old inbound webhook routes behind authentication", async () => {
      await request(app.getHttpServer())
        .post("/webhooks/orders")
        .send({ customerPhone: "9876543210", amount: 100 })
        .expect(401);

      await request(app.getHttpServer()).post("/webhooks/deliver").send({}).expect(404);
    });
  });

  describe("Session creation and public read", () => {
    it("computes totals server-side and applies the brand COD fee", async () => {
      const session = await createSession();
      expect(session.sessionId).toMatch(/^chk_/);
      expect(session.checkoutUrl).toContain(session.sessionId);

      const res = await request(app.getHttpServer())
        .get(`/checkout/session/${session.sessionId}`)
        .expect(200);

      expect(res.body.cart.subtotal).toBe(1297);
      expect(res.body.cart.codFee).toBe(49);
      expect(res.body.cart.amount).toBe(1346);
      expect(res.body.brand.returnUrl).toBe("https://brand-a.example/order-success");
      expect(res.body.brand).not.toHaveProperty("webhookSecret");
      expect(res.body.brand).not.toHaveProperty("webhookUrl");
      expect(res.body.cart.items).toHaveLength(2);
    });

    it("returns 404 for an unknown session id", async () => {
      await request(app.getHttpServer()).get("/checkout/session/chk_does_not_exist").expect(404);
    });
  });

  describe("OTP and order integrity", () => {
    const phone = "98765" + String(Math.floor(10000 + Math.random() * 89999));

    it("does not create an order before the phone is verified", async () => {
      const session = await createSession();
      await request(app.getHttpServer())
        .post("/checkout/order")
        .send({
          sessionId: session.sessionId,
          name: "Unverified Buyer",
          phone,
          house: "House 42, Sector 15",
          city: "Pune",
          state: "Maharashtra",
          pincode: "411038",
        })
        .expect(400)
        .expect((res) => {
          expect(res.body.message).toMatch(/Phone verification is required/i);
        });
    });

    it("creates exactly one order, ignores a tampered price and supports idempotent replay", async () => {
      const session = await createSession();

      const otpRes = await request(app.getHttpServer())
        .post("/checkout/send-otp")
        .send({ phone, sessionId: session.sessionId })
        .expect(201);
      expect(otpRes.body.devOtp).toMatch(/^\d{6}$/);

      await request(app.getHttpServer())
        .post("/checkout/verify-otp")
        .send({ phone, otp: otpRes.body.devOtp, sessionId: session.sessionId })
        .expect(201)
        .expect((res) => expect(res.body.verified).toBe(true));

      const payload = {
        sessionId: session.sessionId,
        name: "Saurabh Verma",
        phone: "9876543210", // deliberately differs from the verified phone -> must fail
        house: "House 42, Sector 15",
        city: "Pune",
        state: "Maharashtra",
        pincode: "411038",
      };

      await request(app.getHttpServer()).post("/checkout/order").send(payload).expect(400);

      const goodPayload = { ...payload, phone, amount: 1 };
      const first = await request(app.getHttpServer())
        .post("/checkout/order")
        .send(goodPayload)
        .expect(201);

      expect(first.body.order.amount).toBe(1346);
      expect(first.body.order.codAmount).toBe(1346);
      expect(first.body.order.paymentMode).toBe("cod");
      expect(first.body.order.id).toMatch(/^RATI-\d{6}$/);
      expect(first.body.returnUrl).toBe(
        `https://brand-a.example/order-success?order=${first.body.order.id}`,
      );

      const second = await request(app.getHttpServer())
        .post("/checkout/order")
        .send(goodPayload)
        .expect(201);
      expect(second.body.order.id).toBe(first.body.order.id);
      expect(second.body.isIdempotentReplay).toBe(true);

      const count = await prisma.order.count({ where: { sessionId: session.sessionId } });
      expect(count).toBe(1);
    });

    it("binds the OTP to the session, so it cannot be reused on another session", async () => {
      const sessionOne = await createSession();
      const sessionTwo = await createSession();
      const otherPhone = "97" + String(Math.floor(10000000 + Math.random() * 89999999));

      const otpRes = await request(app.getHttpServer())
        .post("/checkout/send-otp")
        .send({ phone: otherPhone, sessionId: sessionOne.sessionId })
        .expect(201);

      await request(app.getHttpServer())
        .post("/checkout/verify-otp")
        .send({ phone: otherPhone, otp: otpRes.body.devOtp, sessionId: sessionOne.sessionId })
        .expect(201);

      await request(app.getHttpServer())
        .post("/checkout/order")
        .send({
          sessionId: sessionTwo.sessionId,
          name: "Session Switcher",
          phone: otherPhone,
          house: "House 1, Test Road",
          city: "Pune",
          state: "Maharashtra",
          pincode: "411001",
        })
        .expect(400);
    });
  });

  describe("Tenant isolation", () => {
    it("does not expose another brand's order", async () => {
      const session = await createSession();
      const phone = "98" + String(Math.floor(10000000 + Math.random() * 89999999));

      const otpRes = await request(app.getHttpServer())
        .post("/checkout/send-otp")
        .send({ phone, sessionId: session.sessionId })
        .expect(201);
      await request(app.getHttpServer())
        .post("/checkout/verify-otp")
        .send({ phone, otp: otpRes.body.devOtp, sessionId: session.sessionId })
        .expect(201);

      const created = await request(app.getHttpServer())
        .post("/checkout/order")
        .send({
          sessionId: session.sessionId,
          name: "Tenant Test",
          phone,
          house: "House 1, Test Road",
          city: "Pune",
          state: "Maharashtra",
          pincode: "411001",
        })
        .expect(201);

      await request(app.getHttpServer())
        .get(`/orders/${created.body.order.id}`)
        .set("X-API-Key", API_KEY_B)
        .expect(404);

      const listB = await request(app.getHttpServer())
        .get("/orders")
        .set("X-API-Key", API_KEY_B)
        .expect(200);
      expect(listB.body).toEqual([]);
    });
  });

  describe("Public surface", () => {
    it("serves checkout.js without secrets", async () => {
      const res = await request(app.getHttpServer()).get("/checkout.js").expect(200);
      expect(res.headers["content-type"]).toContain("javascript");
      expect(res.text).toContain("Rati Checkout");
      expect(res.text).not.toContain("rati_demo_key");
      expect(res.text).not.toContain("X-API-Key");
    });

    it("exposes health and readiness", async () => {
      await request(app.getHttpServer()).get("/health").expect(200);
      await request(app.getHttpServer()).get("/health/ready").expect(200);
    });

    it("does not expose mutation endpoints for the wallet", async () => {
      await request(app.getHttpServer())
        .post("/wallet/recharge")
        .set("X-API-Key", API_KEY_A)
        .send({ amount: 10000, method: "UPI" })
        .expect(404);
      await request(app.getHttpServer())
        .post("/wallet/deduct")
        .set("X-API-Key", API_KEY_A)
        .send({ amount: 10, description: "x" })
        .expect(404);
    });
  });
});
