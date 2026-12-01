import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import * as crypto from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminQueryService } from "../../src/admin/admin-query.service";
import { AdminSessionService } from "../../src/admin/admin-session.service";
import { AppModule } from "../../src/app.module";
import { AllExceptionsFilter } from "../../src/common/all-exceptions.filter";
import { PrismaService } from "../../src/prisma/prisma.service";

const PASSWORD = "AdminPassw0rd!123";
const RUN = `${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

describe("Admin orders CSV export & audit (e2e)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let queries: AdminQueryService;
  let adminAgent: ReturnType<typeof request.agent>;
  let adminId: string;
  let adminEmail: string;
  let brandId: string;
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
    queries = app.get(AdminQueryService);
    const sessions = app.get(AdminSessionService);
    const passwordHash = await sessions.hashPassword(PASSWORD);
    adminEmail = `e2e-export-${RUN}@example.com`;
    const admin = await prisma.adminUser.create({
      data: {
        email: adminEmail,
        passwordHash,
        role: "admin",
        status: "active",
        mustChangePassword: false,
      },
    });
    adminId = admin.id;

    adminAgent = request.agent(app.getHttpServer());
    await adminAgent
      .post("/admin/auth/login")
      .set("X-Requested-With", "XMLHttpRequest")
      .send({ email: adminEmail, password: PASSWORD })
      .expect(200);

    const brand = await prisma.brand.create({
      data: { name: `Export, "Brand" ${RUN}`, city: "Pune", state: "MH", pincode: "411001" },
    });
    brandId = brand.id;

    const seeded = [
      {
        orderId: `EXP-1-${RUN}`,
        customerName: "=SUM(A1:A2)",
        customerPhone: "+919999999999",
        status: "Delivered",
        paymentMode: "cod",
        amount: 450,
        codAmount: 450,
      },
      {
        orderId: `EXP-2-${RUN}`,
        customerName: "@cmd, \"quoted\"",
        customerPhone: "9888888888",
        status: "Delivered",
        paymentMode: "cod",
        amount: 600,
        codAmount: 600,
      },
      {
        orderId: `EXP-3-${RUN}`,
        customerName: "Excluded Prepaid",
        customerPhone: "9777777777",
        status: "New",
        paymentMode: "prepaid",
        amount: 300,
        codAmount: null,
      },
    ];

    for (const item of seeded) {
      const created = await prisma.order.create({
        data: {
          ...item,
          brandId,
          city: "Pune",
          state: "MH",
          pincode: "411001",
          addressHouse: "1 Main",
          items: [{ name: "Widget", quantity: 1, price: item.amount }],
        },
      });
      orderIds.push(created.id);
    }
  }, 60_000);

  afterAll(async () => {
    if (orderIds.length) await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
    if (brandId) await prisma.brand.deleteMany({ where: { id: brandId } });
    await app?.close();
  });

  it("streams escaped CSV matching filters and writes an AuditLog entry", async () => {
    const res = await adminAgent
      .get(`/admin/orders/export?brandId=${brandId}&status=Delivered&paymentMode=cod`)
      .expect(200);

    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toContain("attachment;");

    const lines = res.text.trim().split("\r\n");
    expect(lines).toHaveLength(3); // header + 2 matching orders
    expect(lines[0]).toContain("orderId,createdAt,brandId,brandName");

    // Formula injection & CSV quote/comma escaping verified
    expect(res.text).toContain("'=SUM(A1:A2)");
    expect(res.text).toContain("'+919999999999");
    expect(res.text).toContain('"\'@cmd, ""quoted"""');
    expect(res.text).toContain('"Export, ""Brand""');
    expect(res.text).not.toContain(`EXP-3-${RUN}`);

    const auditRow = await prisma.auditLog.findFirst({
      where: { adminId, action: "order.export" },
      orderBy: { createdAt: "desc" },
    });
    expect(auditRow).toBeTruthy();
    expect(auditRow?.metadata).toMatchObject({
      adminId,
      adminEmail,
      rowCount: 2,
      capped: false,
      filters: {
        brandId,
        status: "Delivered",
        paymentMode: "cod",
      },
    });
  });

  it("enforces the export row cap while streaming", async () => {
    let output = "";
    const result = await queries.streamOrdersCsv(
      { brandId },
      async (chunk) => {
        output += chunk;
      },
      2,
    );

    expect(result.rowCount).toBe(2);
    expect(result.capped).toBe(true);
    expect(output.trim().split("\r\n")).toHaveLength(3); // 1 header + 2 capped rows
  });
});
