import { Module } from "@nestjs/common";
import { BrandModule } from "../brand/brand.module";
import { CourierPoolModule } from "../couriers/courier-pool.module";
import { CouriersModule } from "../couriers/couriers.module";
import { WalletModule } from "../wallet/wallet.module";
import { WebhooksModule } from "../webhooks/webhooks.module";
import { AdminAnalyticsService } from "./admin-analytics.service";
import { AdminAuditInterceptor } from "./admin-audit.interceptor";
import { AdminAuditService } from "./admin-audit.service";
import { AdminAuthController } from "./admin-auth.controller";
import { AdminBrandsController } from "./admin-brands.controller";
import { AdminCouriersController } from "./admin-couriers.controller";
import { AdminManagementController } from "./admin-management.controller";
import { AdminQueryService } from "./admin-query.service";
import { AdminReadController } from "./admin-read.controller";
import { AdminRolesGuard } from "./admin-roles.guard";
import { AdminSessionGuard } from "./admin-session.guard";
import { AdminSessionService } from "./admin-session.service";

@Module({
  imports: [BrandModule, WalletModule, WebhooksModule, CourierPoolModule, CouriersModule],
  controllers: [
    AdminAuthController,
    AdminManagementController,
    AdminBrandsController,
    AdminCouriersController,
    AdminReadController,
  ],
  providers: [
    AdminSessionService,
    AdminQueryService,
    AdminAnalyticsService,
    AdminAuditService,
    AdminSessionGuard,
    AdminRolesGuard,
    AdminAuditInterceptor,
  ],
  exports: [AdminSessionService],
})
export class AdminModule {}
