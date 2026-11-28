import { Controller, Get } from "@nestjs/common";
import { WalletService } from "./wallet.service";
import { CurrentBrand } from "../auth/current-brand.decorator";
import { requireBrandId } from "../auth/brand-context";

@Controller("wallet")
export class WalletController {
  constructor(private service: WalletService) {}

  @Get("balance")
  getBalance(@CurrentBrand("id") brandId: string | undefined) {
    return this.service.getBalance(requireBrandId(brandId));
  }

  @Get("ledger")
  getLedger(@CurrentBrand("id") brandId: string | undefined) {
    return this.service.getLedger(requireBrandId(brandId));
  }
}
