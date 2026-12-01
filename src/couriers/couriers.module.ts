import { Module } from "@nestjs/common";

import { PrismaModule } from "../prisma/prisma.module";
import { WalletModule } from "../wallet/wallet.module";
import { WebhooksModule } from "../webhooks/webhooks.module";
import { BlueDartDemoAdapter } from "./bluedart.adapter";
import { CourierPoolModule } from "./courier-pool.module";
import { DtdcAdapter } from "./dtdc.adapter";
import { CourierRegistry } from "./registry";
import { ShippingReconciliationService } from "./shipping-reconciliation.service";
import { ShippingController } from "./shipping.controller";
import { ShippingService } from "./shipping.service";

@Module({
  imports: [PrismaModule, WebhooksModule, WalletModule, CourierPoolModule],
  controllers: [ShippingController],
  providers: [
    BlueDartDemoAdapter,
    DtdcAdapter,
    CourierRegistry,
    ShippingService,
    ShippingReconciliationService,
  ],
  exports: [CourierRegistry, ShippingService, ShippingReconciliationService],
})
export class CouriersModule {}
