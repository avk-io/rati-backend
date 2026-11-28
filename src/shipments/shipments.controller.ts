import { Controller, Get, Param } from "@nestjs/common";
import { ShipmentsService } from "./shipments.service";
import { CurrentBrand } from "../auth/current-brand.decorator";
import { requireBrandId } from "../auth/brand-context";

@Controller("shipments")
export class ShipmentsController {
  constructor(private service: ShipmentsService) {}

  @Get()
  findAll(@CurrentBrand("id") brandId: string | undefined) {
    return this.service.findAll(requireBrandId(brandId));
  }

  @Get("by-order/:orderId")
  findByOrder(@CurrentBrand("id") brandId: string | undefined, @Param("orderId") orderId: string) {
    return this.service.findByOrderId(requireBrandId(brandId), orderId);
  }

  @Get(":id")
  findOne(@CurrentBrand("id") brandId: string | undefined, @Param("id") id: string) {
    return this.service.findOne(requireBrandId(brandId), id);
  }
}
