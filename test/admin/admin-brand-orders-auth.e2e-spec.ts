import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import * as crypto from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminSessionService } from "../../src/admin/admin-session.service";
import { AppModule } from "../../src/app.module";
import { BrandService } from "../../src/brand/brand.service";
import { AllExceptionsFilter } from "../../src/common/all-exceptions.filter";
import { PrismaService } from "../../src/prisma/prisma.service";

const PASSWORD = "AdminPassw0rd!123";
const RUN = `${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

describe("Admin brand orders RBAC & brand API key rejection (e2e)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let financeAgent: ReturnType<typeof request.agent>;
  let brandId: string;
  let brandApiKey: string;
  let orderId: string;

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
    const brands = app.get(BrandService);

    const passwordHash = await sessions.hashPassword(PASSWORD);
    const finance = await prisma.adminUser.create({
      data: {
        email: `e2e-rbac-finance-${RUN}@example.com`,
        passwordHash,
        role: "finance",
        status: "active",
        mustChangePassword: false,
      },
    });

    financeAgent = request.agent(app.getHttpServer());
    await financeAgent
      .post("/admin/auth/login")
      .set("X-Requested-With", "XMLHttpRequest")
      .send({ email: finance.email, password: PASSWORD })
      .expect(200);

    const createdBrand = await brands.create({
      name: `RBAC Brand ${RUN}`,
      city: "Pune",
      state: "MH",
      pincode: "411001",
    });
    brandId = createdBrand.brand.id;
    brandApiKey = createdBrand.apiKey;

    const order = await prisma.order.create({
      data: {
        orderId: `RBAC-${RUN}`,
        brandId,
        customerName: "Finance Viewer",
        customerPhone: "9876543210",
        city: "Pune",
        state: "MH",
        pincode: "411001",
        addressHouse: "1 Main",
        items: [{ name: "Item", quantity: 1, price: 200 }],
        amount: 200,
        paymentMode: "prepaid",
        status: "Delivered",
      },
    });
    orderId = order.id;
  }, 60_000);

  afterAll(async () => {
    if (orderId) await prisma.order.deleteMany({ where: { id: orderId } });
    if (brandId) {
      await prisma.pickupAddress.deleteMany({ where: { brandId } });
      await prisma.wallet.deleteMany({ where: { brandId } });
      await prisma.brand.deleteMany({ where: { id: brandId } });
    }
    await app?.close();
  });

  it("allows finance role to read all brand-order endpoints and export", async () => {
    await financeAgent.get("/admin/brands/stats").expect(200);
    await financeAgent.get(`/admin/orders?brandId=${brandId}`).expect(200);
    await financeAgent.get(`/admin/orders/${orderId}`).expect(200);
    await financeAgent.get("/admin/overview").expect(200);
    await financeAgent.get(`/admin/orders/export?brandId=${brandId}`).expect(200);
  });

  it("rejects a brand API key on all new and updated admin endpoints", async () => {
    const endpoints = [
      "/admin/brands/stats",
      "/admin/orders",
      `/admin/orders/${orderId}`,
      "/admin/overview",
      "/admin/orders/export",
    ];

    for (const path of endpoints) {
      const res = await request(app.getHttpServer())
        .get(path)
        .set("X-API-Key", brandApiKey)
        .set("Authorization", `Bearer ${brandApiKey}`)
        .expect(401);
      expect(res.body.code).toBe("ADMIN_SESSION_REQUIRED");
    }
  });
});
