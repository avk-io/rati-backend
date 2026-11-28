import { Controller, Get, Patch, Post, Body } from "@nestjs/common";
import { BrandService } from "./brand.service";
import { CurrentBrand } from "../auth/current-brand.decorator";
import { requireBrandId } from "../auth/brand-context";

@Controller("brand")
export class BrandController {
  constructor(private service: BrandService) {}

  @Get()
  getBrand(@CurrentBrand("id") brandId: string | undefined) {
    return this.service.getBrand(requireBrandId(brandId));
  }

  @Patch()
  updateSettings(
    @CurrentBrand("id") brandId: string | undefined,
    @Body()
    body: {
      returnUrl?: string | null;
      webhookUrl?: string | null;
      codFee?: number;
      name?: string;
      tagline?: string | null;
    },
  ) {
    return this.service.updateSettings(requireBrandId(brandId), body);
  }

  @Post("api-key")
  generateApiKey(@CurrentBrand("id") brandId: string | undefined) {
    return this.service.generateApiKey(requireBrandId(brandId));
  }

  @Get("pickup-addresses")
  getPickupAddresses(@CurrentBrand("id") brandId: string | undefined) {
    return this.service.getPickupAddresses(requireBrandId(brandId));
  }
}
