import {
  Controller,
  Post,
  Body,
  Headers,
  UnauthorizedException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { WebhooksService } from "./webhooks.service";
import { CurrentBrand } from "../auth/current-brand.decorator";
import { requireBrandId } from "../auth/brand-context";
import { safeEquals } from "../auth/api-key.guard";

@Controller("webhooks")
export class WebhooksController {
  constructor(
    private service: WebhooksService,
    private config: ConfigService,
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
}
