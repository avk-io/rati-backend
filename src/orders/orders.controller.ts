import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Query,
  ParseIntPipe,
} from "@nestjs/common";
import { OrdersService } from "./orders.service";
import { CreateOrderDto } from "./dto/create-order.dto";
import { UpdateOrderDto } from "./dto/update-order.dto";
import { CurrentBrand } from "../auth/current-brand.decorator";
import { requireBrandId } from "../auth/brand-context";

@Controller("orders")
export class OrdersController {
  constructor(private ordersService: OrdersService) {}

  @Get()
  findAll(
    @CurrentBrand("id") brandId: string | undefined,
    @Query("status") status?: string,
    @Query("limit", new ParseIntPipe({ optional: true })) limit?: number,
    @Query("offset", new ParseIntPipe({ optional: true })) offset?: number,
  ) {
    return this.ordersService.findAll(requireBrandId(brandId), status, limit ?? 200, offset ?? 0);
  }

  @Get(":id")
  findOne(@CurrentBrand("id") brandId: string | undefined, @Param("id") id: string) {
    return this.ordersService.findOne(requireBrandId(brandId), id);
  }

  @Post()
  create(@CurrentBrand("id") brandId: string | undefined, @Body() dto: CreateOrderDto) {
    return this.ordersService.create(dto, requireBrandId(brandId));
  }

  @Patch(":id")
  update(
    @CurrentBrand("id") brandId: string | undefined,
    @Param("id") id: string,
    @Body() dto: UpdateOrderDto,
  ) {
    return this.ordersService.update(requireBrandId(brandId), id, dto);
  }

  @Post(":id/cancel")
  cancel(@CurrentBrand("id") brandId: string | undefined, @Param("id") id: string) {
    return this.ordersService.cancel(requireBrandId(brandId), id);
  }
}
