import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as crypto from "crypto";
import * as http from "http";
import type { AddressInfo } from "net";
import request from "supertest";
import { AppModule } from "../../src/app.module";
import { AdminSessionService } from "../../src/admin/admin-session.service";
import { AllExceptionsFilter } from "../../src/common/all-exceptions.filter";
import { PrismaService } from "../../src/prisma/prisma.service";

const PASSWORD = "AdminPassw0rd!123";
const RUN = Date.now();

interface BrandResult {
  id: string;
  name: string;
  apiKey: string;
}

describe("Super admin (e2e)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminAgent: ReturnType<typeof request.agent>;
  let financeAgent: ReturnType<typeof request.agent>;

  let admin: any;
  let finance: any;
  let lockAdmin: any;
  let mainBrand: BrandResult;
  let suspensionBrand: BrandResult;

  const auth = (req: request.Test) =>
    req.set("X-Requested-With", "XMLHttpRequest").set("Idempotency-Key", crypto.randomUUID());

  const login = async (email: string, password: string) => {
    const agent = request.agent(app.getHttpServer());
    const response = await agent
      .post("/admin/auth/login")
      .set("X-Requested-With", "XMLHttpRequest")
      .send({ email, password })
      .expect(200);
    return { agent, response };
  };

  const createBrand = async (
    agent: ReturnType<typeof request.agent>,
    name: string,
    initialBalanceRupees = 0,
    webhookUrl?: string,
  ): Promise<BrandResult> => {
    const response = await auth(agent.post("/admin/brands"))
      .send({
        name,
        city: "Pune",
        state: "Maharashtra",
        pincode: "411001",
        codFee: 49,
        initialBalanceRupees,
        ...(webhookUrl ? { webhookUrl } : {}),
      })
      .expect(201);

    return {
      id: response.body.brand.id,
      name: response.body.brand.name,
      apiKey: response.body.apiKey,
    };
  };

  beforeAll(async () => {
    process.env.WALLET_ENFORCED = "false";
    process.env.ADMIN_UI_ORIGIN = "http://localhost:3400";
    process.env.ADMIN_SESSION_SECRET =
      process.env.ADMIN_SESSION_SECRET || "e2e-admin-session-secret-at-least-32-characters";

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
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();

    prisma = app.get(PrismaService);
    await prisma.adminLoginAttempt.deleteMany({
      where: { ip: { in: ["127.0.0.1", "::ffff:127.0.0.1", "::1"] } },
    });
    const sessions = app.get(AdminSessionService);
    const passwordHash = await sessions.hashPassword(PASSWORD);

    admin = await prisma.adminUser.create({
      data: {
        email: `e2e-admin-${RUN}@example.com`,
        passwordHash,
        role: "admin",
        status: "active",
        mustChangePassword: false,
      },
    });
    finance = await prisma.adminUser.create({
      data: {
        email: `e2e-finance-${RUN}@example.com`,
        passwordHash,
        role: "finance",
        status: "active",
        mustChangePassword: false,
      },
    });
    lockAdmin = await prisma.adminUser.create({
      data: {
        email: `e2e-lock-${RUN}@example.com`,
        passwordHash,
        role: "admin",
        status: "active",
        mustChangePassword: false,
      },
    });

    const adminLogin = await login(admin.email, PASSWORD);
    adminAgent = adminLogin.agent;
    const financeLogin = await login(finance.email, PASSWORD);
    financeAgent = financeLogin.agent;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  it("sets an httpOnly, SameSite=Lax admin cookie scoped to /admin", async () => {
    const { response } = await login(admin.email, PASSWORD);
    const cookies = response.headers["set-cookie"] as unknown as string[];
    const cookie = cookies.find((value) => value.startsWith("rati_admin_session="));
    expect(cookie).toBeTruthy();
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/admin");
    expect(cookie).not.toContain("Secure"); // local ADMIN_UI_ORIGIN is http
  });

  it("creates a brand with a one-time rati_live_ key and an opening wallet balance", async () => {
    mainBrand = await createBrand(adminAgent, `E2E Main ${RUN}`, 1000);
    expect(mainBrand.apiKey).toMatch(/^rati_live_[A-Za-z0-9_-]{43}$/);

    const response = await adminAgent.get(`/admin/brands/${mainBrand.id}`).expect(200);
    expect(response.body.status).toBe("active");
    expect(response.body.hasApiKey).toBe(true);
    expect(response.body.wallet.balancePaise).toBe(100_000);
    expect(response.body.hasWebhookSecret).toBe(true);

    const wallet = await prisma.wallet.findUnique({ where: { brandId: mainBrand.id } });
    expect(wallet?.balancePaise).toBe(100_000);
    const opening = await prisma.ledgerEntry.findFirst({
      where: { walletId: wallet!.id, type: "credit" },
    });
    expect(opening?.amountPaise).toBe(100_000);
  });

  it("rejects a brand API key on /admin", async () => {
    const response = await request(app.getHttpServer())
      .post("/admin/brands")
      .set("X-API-Key", mainBrand.apiKey)
      .set("X-Requested-With", "XMLHttpRequest")
      .set("Idempotency-Key", crypto.randomUUID())
      .send({ name: "Nope", city: "Pune", state: "MH", pincode: "411001" })
      .expect(401);
    expect(response.body.code).toBe("ADMIN_SESSION_REQUIRED");
  });

  it("rejects an admin cookie on brand routes", async () => {
    await adminAgent.get("/orders").expect(401);
  });

  it("requires X-Requested-With and Idempotency-Key on admin mutations", async () => {
    const noCsrf = await adminAgent
      .post("/admin/brands")
      .set("Idempotency-Key", crypto.randomUUID())
      .send({ name: "No CSRF", city: "Pune", state: "MH", pincode: "411001" })
      .expect(400);
    expect(noCsrf.body.code).toBe("CSRF_HEADER_REQUIRED");

    const noKey = await adminAgent
      .post("/admin/brands")
      .set("X-Requested-With", "XMLHttpRequest")
      .send({ name: "No Key", city: "Pune", state: "MH", pincode: "411001" })
      .expect(400);
    expect(noKey.body.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
    expect(typeof noKey.body.requestId).toBe("string");
  });

  it("validates request bodies and uses the admin error shape", async () => {
    const response = await auth(adminAgent.post("/admin/brands"))
      .send({ name: "Bad Pin", city: "Pune", state: "MH", pincode: "12" })
      .expect(400);
    expect(response.body.code).toBe("BAD_REQUEST");
    expect(typeof response.body.message).toBe("string");
    expect(typeof response.body.requestId).toBe("string");
  });

  it("credits an adjustment exactly once for a repeated idempotency key", async () => {
    const key = `adjust-once-${RUN}`;
    const before = await prisma.wallet.findUnique({ where: { brandId: mainBrand.id } });

    const first = await adminAgent
      .post(`/admin/brands/${mainBrand.id}/wallet/adjustments`)
      .set("X-Requested-With", "XMLHttpRequest")
      .set("Idempotency-Key", key)
      .send({ type: "credit", amountPaise: 5000, reason: "Goodwill credit for late pickup" })
      .expect(201);
    expect(first.body.idempotent).toBe(false);

    const second = await adminAgent
      .post(`/admin/brands/${mainBrand.id}/wallet/adjustments`)
      .set("X-Requested-With", "XMLHttpRequest")
      .set("Idempotency-Key", key)
      .send({ type: "credit", amountPaise: 5000, reason: "Goodwill credit for late pickup" })
      .expect(201);
    expect(second.body.idempotent).toBe(true);

    const after = await prisma.wallet.findUnique({ where: { brandId: mainBrand.id } });
    expect(after!.balancePaise - before!.balancePaise).toBe(5000);
    const count = await prisma.ledgerEntry.count({
      where: { walletId: before!.id, idempotencyKey: key },
    });
    expect(count).toBe(1);
  });

  it("serialises concurrent adjustments against one wallet", async () => {
    const before = await prisma.wallet.findUnique({ where: { brandId: mainBrand.id } });
    const requests = Array.from({ length: 5 }, (_, index) =>
      adminAgent
        .post(`/admin/brands/${mainBrand.id}/wallet/adjustments`)
        .set("X-Requested-With", "XMLHttpRequest")
        .set("Idempotency-Key", `concurrent-${RUN}-${index}`)
        .send({ type: "credit", amountPaise: 1000, reason: `Concurrent credit ${index}` }),
    );

    const responses = await Promise.all(requests);
    for (const response of responses) expect(response.status).toBe(201);

    const after = await prisma.wallet.findUnique({ where: { brandId: mainBrand.id } });
    expect(after!.balancePaise - before!.balancePaise).toBe(5000);
  });

  it("rejects a debit that would make the wallet negative", async () => {
    const before = await prisma.wallet.findUnique({ where: { brandId: mainBrand.id } });
    const key = `overdraft-${RUN}`;

    const response = await adminAgent
      .post(`/admin/brands/${mainBrand.id}/wallet/adjustments`)
      .set("X-Requested-With", "XMLHttpRequest")
      .set("Idempotency-Key", key)
      .send({
        type: "debit",
        amountPaise: Math.min(9_000_000, before!.balancePaise + 1),
        reason: "Attempt to overdraw the wallet",
      })
      .expect(400);

    expect(response.body.code).toBe("BAD_REQUEST");
    const after = await prisma.wallet.findUnique({ where: { brandId: mainBrand.id } });
    expect(after!.balancePaise).toBe(before!.balancePaise);
    expect(await prisma.ledgerEntry.count({ where: { idempotencyKey: key } })).toBe(0);
  });

  it("lets finance read and adjust but not manage brands or retry webhooks", async () => {
    await financeAgent.get("/admin/wallets").expect(200);
    await financeAgent.get(`/admin/brands/${mainBrand.id}/wallet/ledger`).expect(200);

    await financeAgent
      .post(`/admin/brands/${mainBrand.id}/wallet/adjustments`)
      .set("X-Requested-With", "XMLHttpRequest")
      .set("Idempotency-Key", `finance-adjust-${RUN}`)
      .send({ type: "credit", amountPaise: 700, reason: "Finance adjustment for review" })
      .expect(201);

    const forbidden = await auth(financeAgent.post("/admin/brands"))
      .send({ name: "Finance Brand", city: "Pune", state: "MH", pincode: "411001" })
      .expect(403);
    expect(forbidden.body.code).toBe("INSUFFICIENT_ROLE");

    await auth(financeAgent.post("/admin/webhook-deliveries/does-not-exist/retry")).expect(403);
  });

  it("exports ledger CSV with formula-injection escaping", async () => {
    await adminAgent
      .post(`/admin/brands/${mainBrand.id}/wallet/adjustments`)
      .set("X-Requested-With", "XMLHttpRequest")
      .set("Idempotency-Key", `csv-formula-${RUN}`)
      .send({
        type: "credit",
        amountPaise: 100,
        reason: "=SUM(1,2) formula test credit",
      })
      .expect(201);

    const response = await adminAgent
      .get(`/admin/brands/${mainBrand.id}/wallet/ledger/export?type=adjustment_credit`)
      .expect(200);

    expect(String(response.headers["content-type"])).toContain("text/csv");
    expect(response.text).toContain("'=SUM(1,2) formula test credit");
    expect(response.text.split("\n")[0]).toContain("amountPaise");
  });

  it("rotates the API key and invalidates the old key immediately", async () => {
    const oldKey = mainBrand.apiKey;
    const rotated = await auth(
      adminAgent.post(`/admin/brands/${mainBrand.id}/api-key/rotate`),
    ).expect(201);

    expect(rotated.body.apiKey).toMatch(/^rati_live_[A-Za-z0-9_-]{43}$/);
    expect(rotated.body.apiKey).not.toBe(oldKey);

    await request(app.getHttpServer())
      .get("/orders")
      .set("X-API-Key", oldKey)
      .expect(401);

    await request(app.getHttpServer())
      .get("/orders")
      .set("X-API-Key", rotated.body.apiKey)
      .expect(200);

    mainBrand.apiKey = rotated.body.apiKey;
  });

  it("rejects private/internal webhook URLs", async () => {
    const response = await auth(
      adminAgent.patch(`/admin/brands/${mainBrand.id}`),
    )
      .send({ webhookUrl: "https://127.0.0.1/hook" })
      .expect(400);
    expect(response.body.code).toBe("BAD_REQUEST");
  });

  it("blocks a suspended brand's API key and its existing checkout session", async () => {
    suspensionBrand = await createBrand(adminAgent, `E2E Suspend ${RUN}`, 0);

    const sessionResponse = await request(app.getHttpServer())
      .post("/checkout/sessions")
      .set("X-API-Key", suspensionBrand.apiKey)
      .send({ items: [{ name: "Suspension test item", qty: 1, unitPrice: 10000 }] })
      .expect(201);

    await request(app.getHttpServer())
      .get(`/checkout/session/${sessionResponse.body.sessionId}`)
      .expect(200);

    await auth(adminAgent.patch(`/admin/brands/${suspensionBrand.id}`))
      .send({ status: "suspended" })
      .expect(200);

    await request(app.getHttpServer())
      .get("/orders")
      .set("X-API-Key", suspensionBrand.apiKey)
      .expect(403);

    const blocked = await request(app.getHttpServer())
      .get(`/checkout/session/${sessionResponse.body.sessionId}`)
      .expect(403);
    expect(blocked.body.message).toContain("suspended");
  });

  it("retries a webhook with the same delivery id and no business side effects", async () => {
    let capturedHeaders: http.IncomingHttpHeaders | null = null;
    let capturedBody: any = null;

    const receiver = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        capturedHeaders = req.headers;
        capturedBody = JSON.parse(body);
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("ok");
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    const port = (receiver.address() as AddressInfo).port;

    try {
      const deliveryId = crypto.randomUUID();
      const original = await prisma.webhookDelivery.create({
        data: {
          deliveryId,
          tenantId: mainBrand.id,
          eventType: "order.created",
          payload: { orderId: "RATI-RETRY-TEST" },
          url: `http://127.0.0.1:${port}/hook`,
          attemptNumber: 3,
          httpStatus: 500,
          errorMessage: "HTTP 500",
        },
      });

      const countsBefore = {
        orders: await prisma.order.count({ where: { brandId: mainBrand.id } }),
        ledger: await prisma.ledgerEntry.count(),
        customers: await prisma.customer.count({ where: { brandId: mainBrand.id } }),
      };

      const response = await adminAgent
        .post(`/admin/webhook-deliveries/${original.id}/retry`)
        .set("X-Requested-With", "XMLHttpRequest")
        .set("Idempotency-Key", crypto.randomUUID())
        .expect(201);

      expect(response.body.success).toBe(true);
      expect(response.body.deliveryId).toBe(deliveryId);
      expect(response.body.attemptNumber).toBe(4);
      expect(capturedHeaders?.["x-rati-delivery-id"]).toBe(deliveryId);
      expect(capturedBody?.id).toBe(deliveryId);

      const attempts = await prisma.webhookDelivery.findMany({
        where: { deliveryId },
        orderBy: { attemptNumber: "asc" },
      });
      expect(attempts).toHaveLength(2);
      expect(attempts[0].id).toBe(original.id);
      expect(attempts[0].attemptNumber).toBe(3);
      expect(attempts[0].errorMessage).toBe("HTTP 500");
      expect(attempts[1].attemptNumber).toBe(4);
      expect(attempts[1].deliveredAt).not.toBeNull();

      expect(await prisma.order.count({ where: { brandId: mainBrand.id } })).toBe(
        countsBefore.orders,
      );
      expect(await prisma.ledgerEntry.count()).toBe(countsBefore.ledger);
      expect(await prisma.customer.count({ where: { brandId: mainBrand.id } })).toBe(
        countsBefore.customers,
      );
    } finally {
      await new Promise<void>((resolve) => receiver.close(() => resolve()));
    }
  });

  it("serves read endpoints with cursor pagination", async () => {
    const overview = await adminAgent.get("/admin/overview").expect(200);
    expect(overview.body.brands.total).toBeGreaterThanOrEqual(2);
    expect(typeof overview.body.wallets.totalBalancePaise).toBe("number");

    await adminAgent.get("/admin/orders").expect(200);
    await adminAgent.get("/admin/webhook-deliveries").expect(200);
    await adminAgent.get("/admin/audit-logs?limit=5").expect(200);

    const first = await adminAgent.get("/admin/brands?limit=1").expect(200);
    expect(first.body.data).toHaveLength(1);
    expect(first.body.nextCursor).toBeTruthy();
    const second = await adminAgent
      .get(`/admin/brands?limit=1&cursor=${encodeURIComponent(first.body.nextCursor)}`)
      .expect(200);
    expect(second.body.data[0].id).not.toBe(first.body.data[0].id);
  });

  it("keeps AuditLog append-only at the database level", async () => {
    const response = await adminAgent.get("/admin/audit-logs?limit=5").expect(200);
    expect(response.body.data.length).toBeGreaterThan(0);
    const row = response.body.data[0];

    await expect(
      prisma.$executeRawUnsafe(
        `UPDATE "AuditLog" SET "action" = 'tampered' WHERE "id" = '${row.id}'`,
      ),
    ).rejects.toThrow(/append-only/i);

    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE "id" = '${row.id}'`),
    ).rejects.toThrow(/append-only/i);

    const after = await prisma.auditLog.findUnique({ where: { id: row.id } });
    expect(after?.action).toBe(row.action);
  });

  it("locks an account after five failed logins and keeps one generic message", async () => {
    for (let attempt = 1; attempt <= 5; attempt++) {
      const response = await request(app.getHttpServer())
        .post("/admin/auth/login")
        .set("X-Requested-With", "XMLHttpRequest")
        .send({ email: lockAdmin.email, password: "wrong-password-123" })
        .expect(401);
      expect(response.body.message).toBe("Invalid email or password");
    }

    const locked = await prisma.adminUser.findUnique({ where: { id: lockAdmin.id } });
    expect(locked?.failedAttempts).toBe(5);
    expect(locked?.lockedUntil?.getTime()).toBeGreaterThan(Date.now());

    const correct = await request(app.getHttpServer())
      .post("/admin/auth/login")
      .set("X-Requested-With", "XMLHttpRequest")
      .send({ email: lockAdmin.email, password: PASSWORD })
      .expect(401);
    expect(correct.body.message).toBe("Invalid email or password");
  });

  it("redacts secret fields not on the allowlist from AuditLog metadata", async () => {
    const fakeSecret = "super-secret-api-key-12345";
    const result = await adminAgent
      .post("/admin/brands")
      .set("X-Requested-With", "XMLHttpRequest")
      .set("Idempotency-Key", crypto.randomUUID())
      .send({ name: `Test Brand ${RUN}`, city: "Pune", state: "MH", pincode: "411001", foo: fakeSecret })
      .expect(201);
    expect(result.body.brand).toBeDefined();
    expect(result.body.brand.name).toBe(`Test Brand ${RUN}`);

    const auditResponse = await adminAgent.get("/admin/audit-logs?limit=1").expect(200);
    const latestRow = auditResponse.body.data[0];
    const metadata = latestRow.metadata as Record<string, unknown>;

    const metadataString = JSON.stringify(metadata);
    expect(metadataString).not.toContain(fakeSecret);

    expect(metadata.method).toBeDefined();
    expect(metadata.path).toBeDefined();
    expect(metadata.adminId).toBeDefined();
    expect(metadata.foo).toBeUndefined();
  });

  it("serves analytics, logistics lists, wallet reconciliation, checkout config, and pickup addresses", async () => {
    const analytics = await adminAgent.get("/admin/analytics?windowDays=14").expect(200);
    expect(analytics.body.windowDays).toBe(14);
    expect(typeof analytics.body.summary.totalOrders).toBe("number");
    expect(Array.isArray(analytics.body.dailySeries)).toBe(true);
    expect(analytics.body.dailySeries).toHaveLength(14);
    expect(analytics.body.funnel).toBeDefined();
    expect(analytics.body.alerts).toBeDefined();

    await adminAgent.get("/admin/shipments").expect(200);
    await adminAgent.get("/admin/ndr").expect(200);
    await adminAgent.get("/admin/returns").expect(200);

    const reconcile = await financeAgent.get("/admin/wallets/reconcile").expect(200);
    expect(typeof reconcile.body.checked).toBe("number");
    expect(Array.isArray(reconcile.body.mismatches)).toBe(true);

    const updatedBrand = await auth(adminAgent.patch(`/admin/brands/${mainBrand.id}`))
      .send({
        checkoutConfig: {
          prepaidDiscountPct: 7.5,
          freeShippingThreshold: 799,
          codEnabled: true,
          couponsEnabled: true,
          addonsEnabled: true,
          allowedOrigins: "https://shop.example.com",
        },
      })
      .expect(200);
    expect(updatedBrand.body.checkoutConfig.prepaidDiscountPct).toBe(7.5);
    expect(updatedBrand.body.checkoutConfig.freeShippingThreshold).toBe(799);

    const pickup = await auth(adminAgent.post(`/admin/brands/${mainBrand.id}/pickup-addresses`))
      .send({
        label: "Secondary Hub",
        house: "Plot 22, Baner Road",
        city: "Pune",
        state: "Maharashtra",
        pincode: "411045",
        isDefault: true,
      })
      .expect(201);
    expect(pickup.body.label).toBe("Secondary Hub");
    expect(pickup.body.isDefault).toBe(true);
  });
});
