import { Controller, Get, Patch, Param, Body } from "@nestjs/common";
import { ReturnsService } from "./returns.service";
import { UpdateReturnDto } from "./dto/update-return.dto";
import { CurrentBrand } from "../auth/current-brand.decorator";
import { requireBrandId } from "../auth/brand-context";

@Controller("returns")
export class ReturnsController {
  constructor(private service: ReturnsService) {}

  @Get()
  findAll(@CurrentBrand("id") brandId: string | undefined) {
    return this.service.findAll(requireBrandId(brandId));
  }

  @Patch(":id")
  update(
    @CurrentBrand("id") brandId: string | undefined,
    @Param("id") id: string,
    @Body() dto: UpdateReturnDto,
  ) {
    return this.service.update(requireBrandId(brandId), id, dto);
  }
}
