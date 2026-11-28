import { Controller, Get, Param } from "@nestjs/common";
import { TrackingService } from "./tracking.service";
import { CurrentBrand } from "../auth/current-brand.decorator";
import { requireBrandId } from "../auth/brand-context";

@Controller("tracking")
export class TrackingController {
  constructor(private service: TrackingService) {}

  @Get(":awb")
  getStatus(@CurrentBrand("id") brandId: string | undefined, @Param("awb") awb: string) {
    return this.service.getStatus(requireBrandId(brandId), awb);
  }
}
