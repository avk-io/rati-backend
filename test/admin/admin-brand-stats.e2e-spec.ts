import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import * as crypto from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminSessionService } from "../../src/admin/admin-session.service";
import { ORDER_STATUSES, SHIPPED_ORDER_STATUSES } from "../../src/admin/admin.constants";
import { AppModule } from "../../src/app.module";
import { AllExceptionsFilter } from "../../src/common/all-exceptions.filter";
import { PrismaService } from "../../src/prisma/prisma.service";

const PASSWORD = "AdminPassw0rd!123";
const RUN = `${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

describe("Admin brand stats (e2e)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminAgent: ReturnType<typeof request.agent>;
  const brandIds: string[] = [];
  const orderIds: string[] = [];

  const fromBoundary = new Date("2026-10-01T00:00:00.000Z");
  const toBoundary = new Date("2026-10-15T23:59:59.999Z");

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
        email: `e2e-stats-${RUN}@example.com`,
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

    const [brandA, brandB, brandZero] = await Promise.all([
      prisma.brand.create({
        data: { name: `Stats Alpha ${RUN}`, city: "Pune", state: "MH", pincode: "411001" },
      }),
      prisma.brand.create({
        data: { name: `Stats Beta ${RUN}`, city: "Mumbai", state: "MH", pincode: "400001" },
      }),
      prisma.brand.create({
        data: { name: `Stats Zero ${RUN}`, city: "Delhi", state: "DL", pincode: "110001" },
      }),
    ]);
    brandIds.push(brandA.id, brandB.id, brandZero.id);

    const seedSpec: Array<{
      brandId: string;
      status: string;
      paymentMode: "prepaid" | "cod";
      amount: number;
      codAmount: number | null;
      createdAt: Date;
    }> = [
      // Brand A: 9 orders in range (1 per status), 2 out of range (1ms outside each boundary)
      ...ORDER_STATUSES.map((status, idx) => ({
        brandId: brandA.id,
        status,
        paymentMode: (idx % 2 === 0 ? "cod" : "prepaid") as "cod" | "prepaid",
        amount: 200 + idx,
        codAmount: idx % 2 === 0 ? 200.5 + idx : null,
        createdAt: idx === 0 ? fromBoundary : idx === 8 ? toBoundary : new Date("2026-10-08T12:00:00.000Z"),
      })),
      {
        brandId: brandA.id,
        status: "Delivered",
        paymentMode: "cod",
        amount: 999,
        codAmount: 999,
        createdAt: new Date(fromBoundary.getTime() - 1),
      },
      {
        brandId: brandA.id,
        status: "Delivered",
        paymentMode: "cod",
        amount: 999,
        codAmount: 999,
        createdAt: new Date(toBoundary.getTime() + 1),
      },
      // Brand B: 2 shipped orders + 1 New
      {
        brandId: brandB.id,
        status: "In Transit",
        paymentMode: "cod",
        amount: 500,
        codAmount: 500,
        createdAt: new Date("2026-10-10T10:00:00.000Z"),
      },
      {
        brandId: brandB.id,
        status: "Delivered",
        paymentMode: "prepaid",
        amount: 300,
        codAmount: null,
        createdAt: new Date("2026-10-12T10:00:00.000Z"),
      },
      {
        brandId: brandB.id,
        status: "New",
        paymentMode: "cod",
        amount: 150,
        codAmount: null, // tests fallback to amount when codAmount is null
        createdAt: new Date("2026-10-11T10:00:00.000Z"),
      },
    ];

    for (let i = 0; i < seedSpec.length; i++) {
      const item = seedSpec[i];
      const created = await prisma.order.create({
        data: {
          orderId: `STAT-${RUN}-${i}`,
          brandId: item.brandId,
          customerName: `Customer ${i}`,
          customerPhone: "9876543210",
          city: "Pune",
          state: "MH",
          pincode: "411001",
          addressHouse: "101 Main St",
          items: [{ name: "Widget", quantity: 1, price: item.amount }],
          amount: item.amount,
          paymentMode: item.paymentMode,
          codAmount: item.codAmount,
          status: item.status,
          createdAt: item.createdAt,
        },
      });
      orderIds.push(created.id);
    }
  }, 60_000);

  afterAll(async () => {
    if (orderIds.length) await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
    if (brandIds.length) await prisma.brand.deleteMany({ where: { id: { in: brandIds } } });
    await app?.close();
  });

  it("matches raw counts per brand and status at exact date boundaries", async () => {
    const res = await adminAgent
      .get("/admin/brands/stats?from=2026-10-01&to=2026-10-15")
      .expect(200);

    const rows = res.body.data as Array<any>;
    const rowA = rows.find((r) => r.brandId === brandIds[0]);
    const rowB = rows.find((r) => r.brandId === brandIds[1]);
    const rowZero = rows.find((r) => r.brandId === brandIds[2]);

    expect(rowA).toBeDefined();
    expect(rowB).toBeDefined();
    expect(rowZero).toBeDefined();

    // Raw DB comparison for Brand A & Brand B
    for (const [bId, row] of [
      [brandIds[0], rowA],
      [brandIds[1], rowB],
      [brandIds[2], rowZero],
    ] as const) {
      const rawOrders = await prisma.order.findMany({
        where: {
          brandId: bId,
          createdAt: { gte: fromBoundary, lte: toBoundary },
        },
      });

      expect(row.totalOrders).toBe(rawOrders.length);
      for (const status of ORDER_STATUSES) {
        expect(row.statusCounts[status]).toBe(rawOrders.filter((o) => o.status === status).length);
      }
      const expectedShipped = rawOrders.filter((o) =>
        (SHIPPED_ORDER_STATUSES as readonly string[]).includes(o.status),
      ).length;
      expect(row.shippedCount).toBe(expectedShipped);

      const expectedCodPaise = rawOrders
        .filter((o) => o.paymentMode === "cod")
        .reduce((sum, o) => sum + Math.round(Number(o.codAmount ?? o.amount) * 100), 0);
      expect(row.codAmountPaise).toBe(expectedCodPaise);
    }

    expect(rowA.totalOrders).toBe(9);
    expect(rowA.shippedCount).toBe(6);
    expect(rowB.totalOrders).toBe(3);
    expect(rowB.shippedCount).toBe(2);
    expect(rowB.codAmountPaise).toBe(65_000);
    expect(rowZero.totalOrders).toBe(0);
    expect(rowZero.lastOrderAt).toBeNull();
  });

  it("sorts by shippedCount descending by default and supports custom sort options", async () => {
    const defaultRes = await adminAgent
      .get("/admin/brands/stats?from=2026-10-01&to=2026-10-15")
      .expect(200);
    const defaultIds = (defaultRes.body.data as Array<any>)
      .filter((r) => brandIds.includes(r.brandId))
      .map((r) => r.brandId);
    expect(defaultIds).toEqual([brandIds[0], brandIds[1], brandIds[2]]);

    const ascRes = await adminAgent
      .get("/admin/brands/stats?from=2026-10-01&to=2026-10-15&sortBy=totalOrders&sortDir=asc")
      .expect(200);
    const ascIds = (ascRes.body.data as Array<any>)
      .filter((r) => brandIds.includes(r.brandId))
      .map((r) => r.brandId);
    expect(ascIds).toEqual([brandIds[2], brandIds[1], brandIds[0]]);
  });

  it("rejects inverted or over-limit date ranges", async () => {
    await adminAgent
      .get("/admin/brands/stats?from=2026-10-20&to=2026-10-01")
      .expect(400);
    await adminAgent
      .get("/admin/brands/stats?from=2026-01-01&to=2026-06-01")
      .expect(400);
  });
});
