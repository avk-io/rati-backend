import { Body, Controller, Get, Param, Post, Res } from "@nestjs/common";
import type { Response } from "express";

import { CurrentBrand } from "../auth/current-brand.decorator";
import { requireBrandId } from "../auth/brand-context";
import { CourierRegistry } from "./registry";
import { BookShipmentDto, ShippingOptionsDto, ShippingRatesDto } from "./shipping.dto";
import { ShippingService } from "./shipping.service";

@Controller()
export class ShippingController {
  constructor(
    private readonly shipping: ShippingService,
    private readonly registry: CourierRegistry,
  ) {}

  /** Couriers that are actually configured. Unavailable ones are absent. */
  @Get("couriers")
  couriers() {
    return { couriers: this.registry.available().map((adapter) => adapter.capabilities()) };
  }

  @Post("shipping/options")
  options(
    @CurrentBrand("id") brandId: string | undefined,
    @Body() dto: ShippingOptionsDto,
  ) {
    return this.shipping.options(requireBrandId(brandId), dto);
  }

  @Post("shipping/rates")
  rates(@CurrentBrand("id") brandId: string | undefined, @Body() dto: ShippingRatesDto) {
    return this.shipping.rates(requireBrandId(brandId), dto);
  }

  @Post("orders/:orderRef/book")
  book(
    @CurrentBrand("id") brandId: string | undefined,
    @Param("orderRef") orderRef: string,
    @Body() dto: BookShipmentDto,
  ) {
    return this.shipping.book(requireBrandId(brandId), orderRef, dto);
  }

  /** 4x6 label rendered on demand. Nothing is stored on disk. */
  @Get("orders/:orderRef/label")
  async label(
    @CurrentBrand("id") brandId: string | undefined,
    @Param("orderRef") orderRef: string,
    @Res() res: Response,
  ) {
    const html = await this.shipping.label(requireBrandId(brandId), orderRef);
    res
      .status(200)
      .type("text/html; charset=utf-8")
      .setHeader("Cache-Control", "no-store")
      .send(html);
  }
}
