import { Controller, Get, Param } from "@nestjs/common";
import { CustomersService } from "./customers.service";
import { CurrentBrand } from "../auth/current-brand.decorator";
import { requireBrandId } from "../auth/brand-context";

@Controller("customers")
export class CustomersController {
  constructor(private service: CustomersService) {}

  @Get()
  findAll(@CurrentBrand("id") brandId: string | undefined) {
    return this.service.findAll(requireBrandId(brandId));
  }

  @Get(":id")
  findOne(@CurrentBrand("id") brandId: string | undefined, @Param("id") id: string) {
    return this.service.findOne(requireBrandId(brandId), id);
  }
}
