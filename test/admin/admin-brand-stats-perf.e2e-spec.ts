import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import * as crypto from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ORDER_STATUSES } from "../../src/admin/admin.constants";
import { AdminSessionService } from "../../src/admin/admin-session.service";
import { AppModule } from "../../src/app.module";
import { AllExceptionsFilter } from "../../src/common/all-exceptions.filter";
import { PrismaService } from "../../src/prisma/prisma.service";

const PASSWORD = "AdminPassw0rd!123";
const RUN = `${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

describe("Admin brand stats 10,000-order performance (e2e)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminAgent: ReturnType<typeof request.agent>;
  const brandIds: string[] = [];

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
    const sessions = app.get(AdminSessionService);
    const passwordHash = await sessions.hashPassword(PASSWORD);
    const admin = await prisma.adminUser.create({
      data: {
        email: `e2e-perf-${RUN}@example.com`,
        passwordHash,
        role: "admin",
        status: "active",
        mustChangePassword: false,
      },
    });

    adminAgent = request.agent(app.getHttpServer());
    await adminAgent
      .post("/admin/auth/login")
      .set("X-Requested-With", "XMLHttpRequest")
      .send({ email: admin.email, password: PASSWORD })
      .expect(200);

    for (let i = 0; i < 4; i++) {
      const brand = await prisma.brand.create({
        data: { name: `Perf Brand ${i} ${RUN}`, city: "Pune", state: "MH", pincode: "411001" },
      });
      brandIds.push(brand.id);
    }

    const now = Date.now();
    const rows = Array.from({ length: 10_000 }, (_, i) => {
      const isCod = i % 3 === 0;
      const amount = 250 + (i % 500);
      return {
        orderId: `PERF-${RUN}-${i}`,
        brandId: brandIds[i % brandIds.length],
        customerName: `Perf Customer ${i}`,
        customerPhone: "9876543210",
        city: "Pune",
        state: "MH",
        pincode: "411001",
        addressHouse: "100 Main",
        items: [{ name: "SKU", quantity: 1, price: amount }],
        amount,
        paymentMode: isCod ? "cod" : "prepaid",
        codAmount: isCod ? amount : null,
        status: ORDER_STATUSES[i % ORDER_STATUSES.length],
        createdAt: new Date(now - (i % 25) * 24 * 60 * 60 * 1000),
      };
    });

    await prisma.order.createMany({ data: rows });
  }, 120_000);

  afterAll(async () => {
    if (brandIds.length) {
      await prisma.order.deleteMany({ where: { brandId: { in: brandIds } } });
      await prisma.brand.deleteMany({ where: { id: { in: brandIds } } });
    }
    await app?.close();
  }, 60_000);

  it("computes /admin/brands/stats over 10,000 orders in under 500 ms", async () => {
    const start = performance.now();
    const res = await adminAgent.get("/admin/brands/stats").expect(200);
    const elapsedMs = performance.now() - start;

    const seededRows = (res.body.data as Array<any>).filter((r) => brandIds.includes(r.brandId));
    expect(seededRows).toHaveLength(4);
    const seededTotal = seededRows.reduce((sum, r) => sum + r.totalOrders, 0);
    expect(seededTotal).toBe(10_000);

    console.info(`[perf] GET /admin/brands/stats over 10,000 orders took ${elapsedMs.toFixed(1)} ms`);
    expect(elapsedMs).toBeLessThan(500);
  });
});
