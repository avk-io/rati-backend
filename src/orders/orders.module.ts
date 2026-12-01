import { Module } from "@nestjs/common";

import { CourierPoolModule } from "../couriers/courier-pool.module";
import { CouriersModule } from "../couriers/couriers.module";
import { WalletModule } from "../wallet/wallet.module";
import { WebhooksModule } from "../webhooks/webhooks.module";
import { OrdersController } from "./orders.controller";
import { OrdersService } from "./orders.service";

@Module({
  imports: [WebhooksModule, CouriersModule, WalletModule, CourierPoolModule],
  controllers: [OrdersController],
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}
