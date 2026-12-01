import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import * as crypto from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminSessionService } from "../../src/admin/admin-session.service";
import { AppModule } from "../../src/app.module";
import { AllExceptionsFilter } from "../../src/common/all-exceptions.filter";
import { PrismaService } from "../../src/prisma/prisma.service";

const PASSWORD = "AdminPassw0rd!123";
const RUN = `${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

describe("Admin overview ordersByBrand (e2e)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminAgent: ReturnType<typeof request.agent>;
  const brandIds: string[] = [];
  const orderIds: string[] = [];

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
        email: `e2e-overview-${RUN}@example.com`,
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

    // Create 12 brands with 1..12 orders in a dedicated historical window (2025-05-01..2025-05-10)
    for (let b = 1; b <= 12; b++) {
      const brand = await prisma.brand.create({
        data: {
          name: `Overview Brand ${String(b).padStart(2, "0")} ${RUN}`,
          city: "Pune",
          state: "MH",
          pincode: "411001",
        },
      });
      brandIds.push(brand.id);

      for (let o = 0; o < b; o++) {
        const created = await prisma.order.create({
          data: {
            orderId: `OV-${RUN}-${b}-${o}`,
            brandId: brand.id,
            customerName: `Customer ${b}-${o}`,
            customerPhone: "9876543210",
            city: "Pune",
            state: "MH",
            pincode: "411001",
            addressHouse: "1 Main",
            items: [{ name: "Item", quantity: 1, price: 100 }],
            amount: 100,
            paymentMode: "prepaid",
            status: o === 0 ? "Delivered" : "New",
            createdAt: new Date("2025-05-05T12:00:00.000Z"),
          },
        });
        orderIds.push(created.id);
      }
    }
  }, 60_000);

  afterAll(async () => {
    if (orderIds.length) await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
    if (brandIds.length) await prisma.brand.deleteMany({ where: { id: { in: brandIds } } });
    await app?.close();
  });

  it("returns top 10 brands by orders in the selected range", async () => {
    const res = await adminAgent
      .get("/admin/overview?from=2025-05-01&to=2025-05-10")
      .expect(200);

    const chart = res.body.ordersByBrand as Array<{
      brandId: string;
      brandName: string;
      orderCount: number;
      shippedCount: number;
    }>;

    expect(Array.isArray(chart)).toBe(true);
    expect(chart).toHaveLength(10);
    // Top brand is #12 (12 orders), 10th brand is #3 (3 orders); #1 and #2 excluded
    expect(chart[0].brandId).toBe(brandIds[11]);
    expect(chart[0].orderCount).toBe(12);
    expect(chart[0].shippedCount).toBe(1);
    expect(chart[9].brandId).toBe(brandIds[2]);
    expect(chart[9].orderCount).toBe(3);
  });
});
