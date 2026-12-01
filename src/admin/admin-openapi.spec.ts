import { Test } from "@nestjs/testing";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { describe, expect, it } from "vitest";
import { ADMIN_COOKIE_NAME } from "./admin.constants";
import { AdminAuditService } from "./admin-audit.service";
import { AdminAnalyticsService } from "./admin-analytics.service";
import { AdminBrandsController } from "./admin-brands.controller";
import { AdminQueryService } from "./admin-query.service";
import { AdminReadController } from "./admin-read.controller";
import { AdminRolesGuard } from "./admin-roles.guard";
import { AdminSessionGuard } from "./admin-session.guard";
import { BrandService } from "../brand/brand.service";
import { WalletService } from "../wallet/wallet.service";
import { WebhooksService } from "../webhooks/webhooks.service";

describe("Admin OpenAPI spec", () => {
  it("documents brand-orders routes and query parameters", async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminBrandsController, AdminReadController],
      providers: [
        { provide: BrandService, useValue: {} },
        { provide: WalletService, useValue: {} },
        { provide: WebhooksService, useValue: {} },
        { provide: AdminQueryService, useValue: {} },
        { provide: AdminAnalyticsService, useValue: {} },
        { provide: AdminAuditService, useValue: {} },
      ],
    })
      .overrideGuard(AdminSessionGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(AdminRolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    const config = new DocumentBuilder()
      .setTitle("Rati Admin API")
      .setVersion("1.0")
      .addCookieAuth(ADMIN_COOKIE_NAME)
      .build();
    const doc = SwaggerModule.createDocument(app, config);

    expect(doc.paths["/admin/brands/stats"]?.get).toBeDefined();
    expect(doc.paths["/admin/orders"]?.get).toBeDefined();
    expect(doc.paths["/admin/orders/export"]?.get).toBeDefined();
    expect(doc.paths["/admin/orders/{id}"]?.get).toBeDefined();
    expect(doc.paths["/admin/overview"]?.get).toBeDefined();

    const orderParams = (doc.paths["/admin/orders"]?.get?.parameters ?? []).map((p: any) => p.name);
    expect(orderParams).toEqual(
      expect.arrayContaining(["brandId", "status", "paymentMode", "dateFrom", "dateTo", "search"]),
    );

    const statsParams = (doc.paths["/admin/brands/stats"]?.get?.parameters ?? []).map(
      (p: any) => p.name,
    );
    expect(statsParams).toEqual(expect.arrayContaining(["from", "to", "sortBy", "sortDir"]));

    await app.close();
  });
});
