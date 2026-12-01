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

describe("Admin orders list & filters (e2e)", () => {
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
        email: `e2e-orders-${RUN}@example.com`,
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

    const [brand1, brand2] = await Promise.all([
      prisma.brand.create({
        data: { name: `List Brand One ${RUN}`, city: "Pune", state: "MH", pincode: "411001" },
      }),
      prisma.brand.create({
        data: { name: `List Brand Two ${RUN}`, city: "Surat", state: "GJ", pincode: "395001" },
      }),
    ]);
    brandIds.push(brand1.id, brand2.id);

    const rows = [
      {
        orderId: `ORD-A-${RUN}`,
        brandId: brand1.id,
        customerName: `Rohan Sharma ${RUN}`,
        customerPhone: "9811111111",
        awb: `AWB100-${RUN}`,
        status: "In Transit",
        paymentMode: "cod",
        amount: 750,
        codAmount: 750,
        createdAt: new Date("2026-10-05T10:00:00.000Z"),
      },
      {
        orderId: `ORD-B-${RUN}`,
        brandId: brand1.id,
        customerName: `Priya Nair ${RUN}`,
        customerPhone: "9822222222",
        awb: `AWB200-${RUN}`,
        status: "Delivered",
        paymentMode: "prepaid",
        amount: 500,
        codAmount: null,
        createdAt: new Date("2026-10-06T10:00:00.000Z"),
      },
      {
        orderId: `ORD-C-${RUN}`,
        brandId: brand2.id,
        customerName: `Vikram Patel ${RUN}`,
        customerPhone: "9833333333",
        awb: `AWB300-${RUN}`,
        status: "In Transit",
        paymentMode: "cod",
        amount: 900,
        codAmount: 900,
        createdAt: new Date("2026-10-07T10:00:00.000Z"),
      },
    ];

    for (const row of rows) {
      const created = await prisma.order.create({
        data: {
          ...row,
          city: "Pune",
          state: "MH",
          pincode: "411001",
          addressHouse: "10 Park Rd",
          items: [{ name: "Item", quantity: 1, price: row.amount }],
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

  it("filters by brandId, status, paymentMode, dateFrom, dateTo and includes brandName", async () => {
    const res = await adminAgent
      .get(
        `/admin/orders?brandId=${brandIds[0]}&status=In%20Transit&paymentMode=cod&dateFrom=2026-10-05&dateTo=2026-10-05`,
      )
      .expect(200);

    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].orderId).toBe(`ORD-A-${RUN}`);
    expect(res.body.data[0].brandName).toBe(`List Brand One ${RUN}`);
    expect(res.body.data[0].codAmountPaise).toBe(75000);
  });

  it("searches by orderId, customerName, phone, and AWB", async () => {
    const byOrderId = await adminAgent
      .get(`/admin/orders?search=${encodeURIComponent(`ORD-B-${RUN}`)}`)
      .expect(200);
    expect(byOrderId.body.data).toHaveLength(1);
    expect(byOrderId.body.data[0].orderId).toBe(`ORD-B-${RUN}`);

    const byName = await adminAgent
      .get(`/admin/orders?search=${encodeURIComponent(`Rohan Sharma ${RUN}`)}`)
      .expect(200);
    expect(byName.body.data).toHaveLength(1);
    expect(byName.body.data[0].orderId).toBe(`ORD-A-${RUN}`);

    const byPhone = await adminAgent
      .get(`/admin/orders?brandId=${brandIds[1]}&search=9833333333`)
      .expect(200);
    expect(byPhone.body.data).toHaveLength(1);
    expect(byPhone.body.data[0].orderId).toBe(`ORD-C-${RUN}`);

    const byAwb = await adminAgent
      .get(`/admin/orders?search=${encodeURIComponent(`AWB200-${RUN}`)}`)
      .expect(200);
    expect(byAwb.body.data).toHaveLength(1);
    expect(byAwb.body.data[0].orderId).toBe(`ORD-B-${RUN}`);
  });

  it("paginates with cursor across pages without duplicates", async () => {
    const page1 = await adminAgent
      .get(`/admin/orders?brandId=${brandIds[0]}&limit=1`)
      .expect(200);
    expect(page1.body.data).toHaveLength(1);
    expect(page1.body.nextCursor).toBeTruthy();

    const page2 = await adminAgent
      .get(
        `/admin/orders?brandId=${brandIds[0]}&limit=1&cursor=${encodeURIComponent(page1.body.nextCursor)}`,
      )
      .expect(200);
    expect(page2.body.data).toHaveLength(1);
    expect(page2.body.data[0].id).not.toBe(page1.body.data[0].id);
    expect(page2.body.nextCursor).toBeNull();
  });
});
