import { Module, MiddlewareConsumer, NestModule } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { validateEnv } from "./config/env";
import { RequestIdMiddleware } from "./common/request-id.middleware";
import { RequestLoggerMiddleware } from "./common/request-logger.middleware";
import { ScheduleModule } from "@nestjs/schedule";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { CacheModule } from "@nestjs/cache-manager";
import { APP_GUARD } from "@nestjs/core";
import { PrismaModule } from "./prisma/prisma.module";
import { AuthModule } from "./auth/auth.module";
import { ApiKeyGuard } from "./auth/api-key.guard";
import { OrdersModule } from "./orders/orders.module";
import { ShipmentsModule } from "./shipments/shipments.module";
import { NdrModule } from "./ndr/ndr.module";
import { ReturnsModule } from "./returns/returns.module";
import { WalletModule } from "./wallet/wallet.module";
import { CustomersModule } from "./customers/customers.module";
import { BrandModule } from "./brand/brand.module";
import { BlueDartModule } from "./blue-dart/blue-dart.module";
import { CheckoutModule } from "./checkout/checkout.module";
import { Msg91Module } from "./msg91/msg91.module";
import { TrackingModule } from "./tracking/tracking.module";
import { WebhooksModule } from "./webhooks/webhooks.module";
import { ChannelsModule } from "./channels/channels.module";
import { CouriersModule } from "./couriers/couriers.module";
import { MaintenanceModule } from "./maintenance/maintenance.module";
import { AdminModule } from "./admin/admin.module";

import { AppController } from "./app.controller";
import { AppService } from "./app.service";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    PrismaModule,
    AuthModule,
    OrdersModule,
    ShipmentsModule,
    NdrModule,
    ReturnsModule,
    WalletModule,
    CustomersModule,
    BrandModule,
    BlueDartModule,
    CheckoutModule,
    Msg91Module,
    WebhooksModule,
    TrackingModule,
    ChannelsModule,
    CouriersModule,
    MaintenanceModule,
    AdminModule,
    CacheModule.register({ ttl: 300, max: 100 }),
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_GUARD, useClass: ApiKeyGuard },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestIdMiddleware, RequestLoggerMiddleware).forRoutes("*");
  }
}
