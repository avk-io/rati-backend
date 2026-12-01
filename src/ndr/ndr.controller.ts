import { Controller, Get, Patch, Param, Body } from "@nestjs/common";
import { NdrService } from "./ndr.service";
import { UpdateNdrDto } from "./dto/update-ndr.dto";
import { CurrentBrand } from "../auth/current-brand.decorator";
import { requireBrandId } from "../auth/brand-context";

@Controller("ndr")
export class NdrController {
  constructor(private service: NdrService) {}

  @Get()
  findAll(@CurrentBrand("id") brandId: string | undefined) {
    return this.service.findAll(requireBrandId(brandId));
  }

  @Patch(":id")
  update(
    @CurrentBrand("id") brandId: string | undefined,
    @Param("id") id: string,
    @Body() dto: UpdateNdrDto,
  ) {
    return this.service.update(requireBrandId(brandId), id, dto);
  }
}
