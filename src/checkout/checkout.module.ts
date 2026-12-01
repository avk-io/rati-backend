import { Module } from "@nestjs/common";
import { CheckoutService } from "./checkout.service";
import { CheckoutController } from "./checkout.controller";
import { OrdersModule } from "../orders/orders.module";
import { Msg91Module } from "../msg91/msg91.module";
import { BlueDartModule } from "../blue-dart/blue-dart.module";
import { CouriersModule } from "../couriers/couriers.module";
import { WebhooksModule } from "../webhooks/webhooks.module";
@Module({
  imports: [OrdersModule, Msg91Module, BlueDartModule, CouriersModule, WebhooksModule],
  controllers: [CheckoutController],
  providers: [CheckoutService],
})
export class CheckoutModule {}
