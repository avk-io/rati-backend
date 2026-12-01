import { Controller, Get, Post, Param, Body, Req } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request } from "express";
import { CacheKey, CacheTTL } from "@nestjs/cache-manager";
import { CheckoutService } from "./checkout.service";
import { CurrentBrand } from "../auth/current-brand.decorator";
import {
  CreateSessionDto,
  SendOtpDto,
  VerifyOtpDto,
  RatesDto,
  CreateCheckoutOrderDto,
} from "./dto/checkout.dto";

function getClientIp(req: Request): string | undefined {
  return req.ip || req.socket?.remoteAddress;
}

@Controller("checkout")
export class CheckoutController {
  constructor(private service: CheckoutService) {}

  // S2S cart session creation (requires X-API-Key).
  @Post("sessions")
  createSessions(@CurrentBrand() brand: any, @Body() dto: CreateSessionDto) {
    return this.service.createSession(brand, dto);
  }

  @Post("session")
  createSession(@CurrentBrand() brand: any, @Body() dto: CreateSessionDto) {
    return this.service.createSession(brand, dto);
  }

  // Hosted checkout fetches its own session.
  @Get("session/:sessionId")
  @CacheKey("session")
  @CacheTTL(60)
  getSession(@Param("sessionId") sessionId: string) {
    return this.service.getSession(sessionId);
  }

  @Get("sessions/:sessionId")
  @CacheKey("sessions")
  @CacheTTL(60)
  getSessions(@Param("sessionId") sessionId: string) {
    return this.service.getSession(sessionId);
  }

  @Post("rates")
  getRates(@Body() dto: RatesDto) {
    return this.service.getRates(dto.pincode, dto.weight || 0.5, dto.sessionId);
  }

  @Post("send-otp")
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  sendOtp(@Body() dto: SendOtpDto, @Req() req: Request) {
    return this.service.sendOtp(dto.phone, dto.sessionId, getClientIp(req));
  }

  @Post("verify-otp")
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  verifyOtp(@Body() dto: VerifyOtpDto) {
    return this.service.verifyOtp(dto.phone, dto.otp, dto.sessionId);
  }

  // Buy Now (uses session totals; never prices from the request body).
  @Post("order")
  createOrder(@Body() dto: CreateCheckoutOrderDto) {
    return this.service.createOrder(dto);
  }

  @Post("orders")
  createOrders(@Body() dto: CreateCheckoutOrderDto) {
    return this.service.createOrder(dto);
  }
}