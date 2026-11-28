import { Module } from "@nestjs/common";

import { CouriersModule } from "../couriers/couriers.module";
import { WebhooksModule } from "../webhooks/webhooks.module";
import { OrdersController } from "./orders.controller";
import { OrdersService } from "./orders.service";

@Module({
  imports: [WebhooksModule, CouriersModule],
  controllers: [OrdersController],
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}
