import {
  Controller,
  Post,
  Body,
  Headers,
  HttpCode,
  Req,
  UnauthorizedException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { SkipThrottle } from "@nestjs/throttler";
import type { Request } from "express";
import { WebhooksService } from "./webhooks.service";
import { CurrentBrand } from "../auth/current-brand.decorator";
import { requireBrandId } from "../auth/brand-context";
import { safeEquals } from "../auth/api-key.guard";
import { WalletTopupService } from "../wallet/wallet-topup.service";

type RawBodyRequest = Request & { rawBody?: Buffer };

@Controller("webhooks")
export class WebhooksController {
  constructor(
    private service: WebhooksService,
    private config: ConfigService,
    private walletTopups: WalletTopupService,
  ) {}

  /**
   * Inbound order push from a brand's store. Requires the brand's Rati API key;
   * the order is always written against that brand.
   */
  @Post("orders")
  receiveOrder(@CurrentBrand("id") brandId: string | undefined, @Body() payload: any) {
    return this.service.receiveOrder(requireBrandId(brandId), payload);
  }

  /**
   * Inbound courier tracking callback. Authenticated with a shared secret
   * (X-Tracking-Secret), not by obscurity of the URL.
   */
  @Post("tracking")
  receiveTracking(@Headers("x-tracking-secret") secret: string | undefined, @Body() payload: any) {
    const expected = this.config.get<string>("TRACKING_WEBHOOK_SECRET") || "";
    if (!expected) {
      throw new ServiceUnavailableException("Tracking callbacks are not configured");
    }
    if (!secret || !safeEquals(secret, expected)) {
      throw new UnauthorizedException("Invalid tracking webhook secret");
    }
    return this.service.receiveTracking(payload);
  }

  /**
   * Authoritative Razorpay payment webhook. Public route authenticated via
   * HMAC-SHA256 of the exact raw HTTP body bytes (X-Razorpay-Signature).
   */
  @Post("razorpay")
  @HttpCode(200)
  @SkipThrottle()
  receiveRazorpay(
    @Req() req: RawBodyRequest,
    @Headers("x-razorpay-signature") signature: string | undefined,
    @Headers("x-razorpay-event-id") eventId: string | undefined,
    @Body() payload: any,
  ) {
    return this.walletTopups.handleRazorpayWebhook(req.rawBody, signature, eventId, payload);
  }
}
