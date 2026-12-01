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

describe("Admin order detail (e2e)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminAgent: ReturnType<typeof request.agent>;
  let brandId: string;
  let orderDbId: string;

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
        email: `e2e-detail-${RUN}@example.com`,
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

    const brand = await prisma.brand.create({
      data: { name: `Detail Brand ${RUN}`, city: "Pune", state: "MH", pincode: "411001" },
    });
    brandId = brand.id;

    const order = await prisma.order.create({
      data: {
        orderId: `DTL-${RUN}`,
        brandId: brand.id,
        customerName: "Ananya Verma",
        customerPhone: "9876501234",
        customerEmail: "ananya@example.com",
        city: "Bengaluru",
        state: "Karnataka",
        pincode: "560001",
        addressHouse: "42 MG Road",
        addressLandmark: "Near Metro",
        addressType: "residential",
        items: [{ name: "T-Shirt", sku: "TS-01", quantity: 2, price: 499 }],
        amount: 998,
        paymentMode: "cod",
        codAmount: 998,
        status: "In Transit",
        courier: "Blue Dart",
        awb: `AWB-DTL-${RUN}`,
        pickupDate: "2026-10-10",
        expectedDelivery: "2026-10-13",
        shippedAt: "2026-10-10T14:00:00.000Z",
        createdAt: new Date("2026-10-10T09:00:00.000Z"),
      },
    });
    orderDbId = order.id;

    await prisma.shipment.create({
      data: {
        orderId: order.id,
        awb: `AWB-DTL-${RUN}`,
        courier: "Blue Dart",
        provider: "bluedart",
        service: "Air",
        pickupDate: "2026-10-10",
        expectedDelivery: "2026-10-13",
        status: "In Transit",
        isDemo: true,
        scans: [
          {
            status: "Picked Up",
            location: "Pune Hub",
            time: "2026-10-10T12:00:00.000Z",
          },
          {
            status: "In Transit",
            location: "Bengaluru Gateway",
            time: "2026-10-11T08:30:00.000Z",
          },
        ],
        createdAt: new Date("2026-10-10T10:30:00.000Z"),
      },
    });
  }, 60_000);

  afterAll(async () => {
    if (orderDbId) {
      await prisma.shipment.deleteMany({ where: { orderId: orderDbId } });
      await prisma.order.deleteMany({ where: { id: orderDbId } });
    }
    if (brandId) await prisma.brand.deleteMany({ where: { id: brandId } });
    await app?.close();
  });

  it("returns full order detail with customer, address, items, COD, shipment, and statusTimeline", async () => {
    const res = await adminAgent.get(`/admin/orders/${orderDbId}`).expect(200);

    expect(res.body.id).toBe(orderDbId);
    expect(res.body.brand).toEqual({
      id: brandId,
      name: `Detail Brand ${RUN}`,
      status: "active",
    });
    expect(res.body.customer).toEqual({
      name: "Ananya Verma",
      phone: "9876501234",
      email: "ananya@example.com",
    });
    expect(res.body.deliveryAddress).toEqual({
      house: "42 MG Road",
      landmark: "Near Metro",
      city: "Bengaluru",
      state: "Karnataka",
      pincode: "560001",
      type: "residential",
    });
    expect(res.body.items).toHaveLength(1);
    expect(res.body.paymentMode).toBe("cod");
    expect(res.body.codAmountPaise).toBe(99800);
    expect(res.body.shipment).toMatchObject({
      courier: "Blue Dart",
      service: "Air",
      awb: `AWB-DTL-${RUN}`,
      pickupDate: "2026-10-10",
      expectedDelivery: "2026-10-13",
      isDemo: true,
    });

    const timeline = res.body.statusTimeline as Array<any>;
    expect(timeline.some((e) => e.type === "status" && e.status === "New")).toBe(true);
    expect(timeline.some((e) => e.type === "scan" && e.status === "Picked Up")).toBe(true);
    expect(timeline.some((e) => e.type === "scan" && e.location === "Bengaluru Gateway")).toBe(true);
  });

  it("returns 404 for an unknown order id", async () => {
    await adminAgent.get(`/admin/orders/${crypto.randomUUID()}`).expect(404);
  });
});
