import { Module } from "@nestjs/common";

import { PrismaModule } from "../prisma/prisma.module";
import { WalletModule } from "../wallet/wallet.module";
import { WebhooksModule } from "../webhooks/webhooks.module";
import { BlueDartDemoAdapter } from "./bluedart.adapter";
import { DtdcDemoAdapter } from "./dtdc.adapter";
import { CourierRegistry } from "./registry";
import { ShippingController } from "./shipping.controller";
import { ShippingService } from "./shipping.service";

@Module({
  imports: [PrismaModule, WebhooksModule, WalletModule],
  controllers: [ShippingController],
  providers: [BlueDartDemoAdapter, DtdcDemoAdapter, CourierRegistry, ShippingService],
  exports: [CourierRegistry, ShippingService],
})
export class CouriersModule {}
