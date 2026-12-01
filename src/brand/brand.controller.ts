import { Controller, Get, Patch, Post, Body } from "@nestjs/common";
import { BrandService } from "./brand.service";
import { UpdateBrandSettingsDto } from "./dto/update-brand.dto";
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
    @Body() dto: UpdateBrandSettingsDto,
  ) {
    return this.service.updateSettings(requireBrandId(brandId), dto);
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
