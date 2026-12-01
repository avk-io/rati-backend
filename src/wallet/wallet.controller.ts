import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { CurrentBrand } from "../auth/current-brand.decorator";
import { requireBrandId } from "../auth/brand-context";
import { CreateTopupDto, VerifyTopupDto } from "./wallet.dto";
import { WalletTopupService } from "./wallet-topup.service";
import { WalletService } from "./wallet.service";

@Controller("wallet")
export class WalletController {
  constructor(
    private readonly service: WalletService,
    private readonly topups: WalletTopupService,
  ) {}

  @Get("balance")
  getBalance(@CurrentBrand("id") brandId: string | undefined) {
    return this.service.getBalance(requireBrandId(brandId));
  }

  @Get("summary")
  getSummary(@CurrentBrand("id") brandId: string | undefined) {
    return this.service.getSummary(requireBrandId(brandId));
  }

  @Get("ledger")
  getLedger(@CurrentBrand("id") brandId: string | undefined) {
    return this.service.getLedger(requireBrandId(brandId));
  }

  @Get("topups")
  listTopups(@CurrentBrand("id") brandId: string | undefined) {
    return this.topups.listTopups(requireBrandId(brandId));
  }

  @Post("topups")
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  createTopup(
    @CurrentBrand("id") brandId: string | undefined,
    @Body() dto: CreateTopupDto,
  ) {
    return this.topups.createTopup(requireBrandId(brandId), dto);
  }

  @Post("topups/:id/verify")
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  verifyTopup(
    @CurrentBrand("id") brandId: string | undefined,
    @Param("id") id: string,
    @Body() dto: VerifyTopupDto,
  ) {
    return this.topups.verifyTopup(requireBrandId(brandId), id, dto);
  }
}
