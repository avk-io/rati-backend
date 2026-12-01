import { Module } from "@nestjs/common";
import { RazorpayClient } from "./razorpay.client";
import { WalletTopupService } from "./wallet-topup.service";
import { WalletController } from "./wallet.controller";
import { WalletService } from "./wallet.service";

@Module({
  controllers: [WalletController],
  providers: [WalletService, RazorpayClient, WalletTopupService],
  exports: [WalletService, RazorpayClient, WalletTopupService],
})
export class WalletModule {}
