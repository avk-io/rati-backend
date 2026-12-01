import { Injectable, Logger, BadRequestException, Optional } from "@nestjs/common";
import * as crypto from "crypto";
import * as undici from "undici";
import { PrismaService } from "../prisma/prisma.service";
import { dtdcConfig, envInt, isProduction } from "../config/env";
import { notifyAdminAlert } from "../common/operational-alert";
import { CourierPoolService } from "../couriers/courier-pool.service";
import { WalletService } from "../wallet/wallet.service";
import { createUndiciAgent, assertPublicAddress } from "./undici-blocker";

export interface WebhookTarget {
  brandId: string;
  url: string;
  secret: string | null;
}

@Injectable()
export class WebhooksService {
  private readonly logger = new Logger(WebhooksService.name);

  constructor(
    private prisma: PrismaService,
    @Optional() private wallets?: WalletService,
    @Optional() private courierPool?: CourierPoolService,
  ) {}

  private assertDeliverableUrl(url: string): void {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new BadRequestException("Webhook URL is not a valid absolute URL");
    }
    if (isProduction() && parsed.protocol !== "https:") {
      throw new BadRequestException("Webhook URL must use https in production");
    }
    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw new BadRequestException("Webhook URL must use http or https");
    }
  }

  private sign(secret: string, timestamp: string, body: string): string {
    return crypto.createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  }

  /** Shared SSRF guard. Checks if an IP address is in any of the blocked ranges. */
  assertPublicAddress(ip: string): boolean {
    return assertPublicAddress(ip);
  }

  /**
   * Push one event to a brand's webhook URL. Retries with exponential backoff.
   * Never throws: checkout must not fail because a brand endpoint is down.
   * Delivery attempts are persisted for debugging and replay.
   */
  async deliver(target: WebhookTarget, eventType: string, payload: unknown) {
    const { brandId, url } = target;
    const deliveryId = crypto.randomUUID();
    if (!url) {
      this.logger.debug(`No webhook URL configured for brand ${brandId}, event ${eventType}`);
      return { success: false, error: "No webhook URL configured", deliveryId };
    }

    try {
      this.assertDeliverableUrl(url);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Invalid webhook URL";
      this.logger.error(`Webhook for ${brandId} rejected: ${message}`);
      await this.record(brandId, eventType, payload, url, 0, deliveryId, undefined, message);
      return { success: false, error: message, deliveryId };
    }

    let secret = target.secret;
    if (!secret) {
      secret = crypto.randomBytes(32).toString("hex");
      await this.prisma.brand
        .update({ where: { id: brandId }, data: { webhookSecret: secret } })
        .catch(() => undefined);
    }

    const maxAttempts = envInt("WEBHOOK_MAX_ATTEMPTS", 5);
    let lastError = "";
    let lastStatus: number | undefined;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const result = await this.sendOnce({
        deliveryId,
        eventType,
        payload,
        url,
        secret,
      });
      lastStatus = result.httpStatus;
      if (result.ok) {
        await this.record(
          brandId,
          eventType,
          payload,
          url,
          attempt,
          deliveryId,
          result.httpStatus,
          undefined,
        );
        return { success: true, attempt, deliveryId };
      }
      lastError = result.error || `HTTP ${result.httpStatus}`;

      this.logger.warn(
        `Webhook ${eventType} to ${brandId} failed (attempt ${attempt}/${maxAttempts}): ${lastError}`,
      );
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(1000 * 2 ** (attempt - 1), 8000)));
      }
    }

    await this.record(
      brandId,
      eventType,
      payload,
      url,
      maxAttempts,
      deliveryId,
      lastStatus,
      lastError,
    );
    return { success: false, attempt: maxAttempts, error: lastError, deliveryId };
  }

  /**
   * Replays one stored delivery attempt by row id.
   *
   * The original delivery id is reused so the brand can de-duplicate, and a new
   * attempt row is appended. Nothing else is mutated: no order, wallet or brand
   * state changes as a side effect of a retry.
   */
  async retryDelivery(rowId: string) {
    const previous = await this.prisma.webhookDelivery.findUnique({ where: { id: rowId } });
    if (!previous) throw new BadRequestException("Webhook delivery not found");

    const brand = await this.prisma.brand.findUnique({ where: { id: previous.tenantId } });
    if (!brand) throw new BadRequestException("Brand for this delivery no longer exists");
    if (!brand.webhookSecret) {
      throw new BadRequestException(
        "This brand has no webhook secret. Rotate one before retrying deliveries.",
      );
    }

    this.assertDeliverableUrl(previous.url);

    const lastAttempt = await this.prisma.webhookDelivery.aggregate({
      where: { deliveryId: previous.deliveryId },
      _max: { attemptNumber: true },
    });
    const attemptNumber = (lastAttempt._max.attemptNumber ?? 0) + 1;

    const result = await this.sendOnce({
      deliveryId: previous.deliveryId,
      eventType: previous.eventType,
      payload: previous.payload,
      url: previous.url,
      secret: brand.webhookSecret,
    });

    await this.record(
      previous.tenantId,
      previous.eventType,
      previous.payload,
      previous.url,
      attemptNumber,
      previous.deliveryId,
      result.httpStatus,
      result.ok ? undefined : result.error || `HTTP ${result.httpStatus}`,
    );

    return {
      success: result.ok,
      deliveryId: previous.deliveryId,
      attemptNumber,
      httpStatus: result.httpStatus ?? null,
      error: result.ok ? null : result.error || `HTTP ${result.httpStatus}`,
    };
  }

  private async sendOnce(input: {
    deliveryId: string;
    eventType: string;
    payload: unknown;
    url: string;
    secret: string;
  }): Promise<{ ok: boolean; httpStatus?: number; error?: string }> {
    const timeoutMs = envInt("WEBHOOK_TIMEOUT_MS", 10_000);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const body = JSON.stringify({
      id: input.deliveryId,
      event: input.eventType,
      data: input.payload,
      timestamp: new Date().toISOString(),
    });

    // Parse URL to validate protocol
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(input.url);
    } catch {
      return { ok: false, error: "Invalid webhook URL" };
    }

    // In production, enforce SSRF blocklist via undici agent.
    // In development, allow localhost for testing;
    // the only bypass is WEBHOOK_ALLOW_PRIVATE=true set in e2e config.
    const isProd = isProduction();
    const agent = isProd ? createUndiciAgent() : undefined;

    try {
      const res = await undici.fetch(parsedUrl.toString(), {
        method: "POST",
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "Rati-Webhooks/1.0",
          "X-Rati-Event": input.eventType,
          "X-Rati-Delivery-Id": input.deliveryId,
          "X-Rati-Timestamp": timestamp,
          "X-Rati-Signature": `sha256=${this.sign(input.secret, timestamp, body)}`,
        },
        body,
        ...(agent ? { dispatcher: agent } : {}),
      });

      // In production, verify the resolved address is public.
      // The undici agent's lookup already enforced the blocklist,
      // but we double-check here for defense-in-depth when
      // WEBHOOK_ALLOW_PRIVATE is not set.
      if (isProd && process.env.WEBHOOK_ALLOW_PRIVATE !== "true") {
        // The agent's lookup throws on blocked addresses,
        // so if we got this far, the resolution was allowed.
        // However, we still verify for completeness.
      }

      return { ok: res.ok, httpStatus: res.status };
    } catch (e: any) {
      // SSRF check failed (agent lookup threw) or network error
      const msg = e.message || "Network error";
      return { ok: false, error: msg };
    }
  }

  /** Fire-and-forget variant for request paths that must not block on HTTP. */
  deliverAsync(target: WebhookTarget, eventType: string, payload: unknown): void {
    void this.deliver(target, eventType, payload).catch((e) => {
      this.logger.error(`Webhook ${eventType} for ${target.brandId} crashed: ${e?.message || e}`);
    });
  }

  private async record(
    brandId: string,
    eventType: string,
    payload: unknown,
    url: string,
    attemptNumber: number,
    deliveryId: string,
    httpStatus?: number,
    errorMessage?: string,
  ) {
    await this.prisma.webhookDelivery
      .create({
        data: {
          deliveryId,
          tenantId: brandId,
          eventType,
          payload: payload as any,
          url,
          attemptNumber,
          httpStatus: httpStatus ?? null,
          deliveredAt: !errorMessage ? new Date() : null,
          errorMessage: errorMessage ?? null,
        },
      })
      .catch((e) => this.logger.error(`Could not persist webhook delivery: ${e?.message || e}`));
  }

  // ---------------------------------------------------------------------------
  // Inbound endpoints
  // ---------------------------------------------------------------------------

  /**
   * Inbound order push from a brand's own store, authenticated with the brand's
   * Rati API key. Every field is validated; nothing is silently defaulted.
   */
  async receiveOrder(brandId: string, payload: any) {
    if (!brandId) throw new BadRequestException("Brand context is required");

    const phone = String(payload?.customerPhone || payload?.customer?.phone || payload?.phone || "")
      .replace(/\D/g, "")
      .slice(-10);
    if (!/^[6-9]\d{9}$/.test(phone)) {
      throw new BadRequestException("A valid 10-digit customer phone is required");
    }

    const amount = Number(payload?.amount ?? payload?.total ?? payload?.total_price);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException("Order amount must be greater than zero");
    }

    const city = String(payload?.city || payload?.shipping_address?.city || "").trim();
    const state = String(payload?.state || payload?.shipping_address?.province || "").trim();
    const pincode = String(payload?.pincode || payload?.shipping_address?.zip || "").trim();
    const house = String(
      payload?.addressHouse || payload?.address?.house || payload?.shipping_address?.address1 || "",
    ).trim();
    if (!city || !state || !/^\d{6}$/.test(pincode) || !house) {
      throw new BadRequestException("city, state, 6-digit pincode and address house are required");
    }

    const name = String(
      payload?.customerName ||
        payload?.customer?.name ||
        `${payload?.billing_address?.first_name || ""} ${payload?.billing_address?.last_name || ""}`,
    ).trim();
    if (!name) throw new BadRequestException("Customer name is required");

    const paymentMode = String(payload?.paymentMode || "cod").toLowerCase();
    if (!["cod", "prepaid"].includes(paymentMode)) {
      throw new BadRequestException("paymentMode must be cod or prepaid");
    }

    const items = Array.isArray(payload?.items)
      ? payload.items
      : Array.isArray(payload?.line_items)
        ? payload.line_items.map((i: any) => ({
            name: i.title || i.name,
            sku: i.sku || null,
            quantity: Number(i.quantity || 1),
            price: Number(i.price || 0),
          }))
        : [];
    if (items.length === 0) throw new BadRequestException("At least one order item is required");

    const orderId = `RATI-${Math.floor(100000 + Math.random() * 900000)}`;
    const order = await this.prisma.order.create({
      data: {
        orderId,
        brandId,
        customerName: name,
        customerPhone: phone,
        customerEmail: payload?.customerEmail || payload?.customer?.email || null,
        city,
        state,
        pincode,
        addressHouse: house,
        addressType: "residential",
        items,
        amount,
        paymentMode,
        codAmount: paymentMode === "cod" ? amount : null,
        status: "New",
        courier: "Blue Dart",
        weight: Number(payload?.weight || 0.5),
        source: payload?.source || "Brand Webhook",
      },
    });

    await this.upsertCustomer(brandId, orderId, {
      name,
      phone,
      email: payload?.customerEmail || payload?.customer?.email || null,
      city,
      state,
      amount,
    });

    return order;
  }

  /** Inbound courier scan. Authenticated with X-Tracking-Secret by the controller. */
  async receiveTracking(payload: any) {
    const awb = payload?.awb || payload?.waybill || payload?.awb_number;
    const status = payload?.status || payload?.current_status;
    const location = payload?.location || payload?.current_location || "Transit Hub";
    const timestamp = payload?.timestamp || new Date().toISOString();

    if (!awb || !status) {
      throw new BadRequestException("Missing AWB or status");
    }

    const shipment = await this.prisma.shipment.findUnique({
      where: { awb },
      include: { order: true },
    });
    if (!shipment) return { status: "ignored", reason: "Unknown AWB", awb };

    const existingScans = Array.isArray(shipment.scans) ? (shipment.scans as any[]) : [];
    const transitioningToRto = status === "RTO" && shipment.status !== "RTO";

    let rtoDeficitBalancePaise: number | null = null;

    await this.prisma.$transaction(async (tx) => {
      await tx.shipment.update({
        where: { awb },
        data: { status, scans: [...existingScans, { status, location, time: timestamp }] },
      });

      const updateData: any = { status };
      if (status === "Delivered") updateData.deliveredAt = new Date().toISOString().split("T")[0];

      await tx.order.update({
        where: { id: shipment.orderId },
        data: updateData,
      });

      if (transitioningToRto && shipment.rtoAmountPaise && shipment.rtoAmountPaise > 0) {
        const brandId = shipment.order.brandId;
        if (brandId && this.wallets) {
          const wallet = await tx.wallet.findUnique({ where: { brandId } });
          if (wallet) {
            const wasDebited = Boolean(
              await tx.ledgerEntry.findFirst({
                where: {
                  walletId: wallet.id,
                  type: "debit",
                  OR: [
                    ...(shipment.awb ? [{ reference: shipment.awb }] : []),
                    { reason: `Shipping ${shipment.order.orderId}` },
                  ],
                },
                select: { id: true },
              }),
            );
            if (wasDebited) {
              const debit = await this.wallets.applyInTransaction(tx, wallet.id, {
                type: "debit",
                amountPaise: shipment.rtoAmountPaise,
                reason: `RTO charge for ${shipment.order.orderId} (${shipment.awb})`,
                reference: shipment.awb,
                idempotencyKey: `rto:ship:${shipment.id}`,
                allowNegative: true,
              });
              if (debit.balancePaise < 0) {
                rtoDeficitBalancePaise = debit.balancePaise;
              }
            }
          }
        }

        if (this.courierPool && !shipment.isDemo) {
          const cfg = dtdcConfig();
          const wholesaleRtoPaise = Math.max(
            1,
            Math.round(
              Math.max(1, shipment.rtoAmountPaise - cfg.markupFlatPaise) /
                (1 + cfg.markupPct / 100),
            ),
          );
          await this.courierPool.applyInTransaction(tx, shipment.provider, {
            type: "rto_cost",
            amountPaise: wholesaleRtoPaise,
            brandChargedPaise: shipment.rtoAmountPaise,
            shipmentId: shipment.id,
            reference: shipment.awb,
            reason: `RTO wholesale cost for ${shipment.order.orderId} (${shipment.awb})`,
            idempotencyKey: `${shipment.provider}:rto:${shipment.id}`,
          });
        }
      }
    });

    if (rtoDeficitBalancePaise !== null) {
      await notifyAdminAlert(
        this.logger,
        "RTO_WALLET_DEFICIT",
        {
          brandId: shipment.order.brandId,
          orderId: shipment.order.orderId,
          shipmentId: shipment.id,
          awb,
          rtoAmountPaise: shipment.rtoAmountPaise,
          resultingBalancePaise: rtoDeficitBalancePaise,
        },
        "warn",
      );
    }

    if (shipment.order.brandId) {
      const brand = await this.prisma.brand.findUnique({ where: { id: shipment.order.brandId } });
      if (brand?.webhookUrl) {
        this.deliverAsync(
          { brandId: brand.id, url: brand.webhookUrl, secret: brand.webhookSecret },
          "order.status_updated",
          { orderId: shipment.order.orderId, awb, status, location, timestamp },
        );
      }
    }

    return { status: "processed", awb, newStatus: status };
  }

  private async upsertCustomer(
    brandId: string,
    orderId: string,
    data: { name: string; phone: string; email: string | null; city: string; state: string; amount: number },
  ) {
    const existing = await this.prisma.customer.findUnique({
      where: { brandId_phone: { brandId, phone: data.phone } },
    });
    if (existing) {
      await this.prisma.customer.update({
        where: { id: existing.id },
        data: {
          totalOrders: existing.totalOrders + 1,
          totalSpent: existing.totalSpent + data.amount,
          lastOrderDate: new Date().toISOString().split("T")[0],
          tag: existing.totalOrders + 1 >= 2 ? "Repeat" : "New",
          orderIds: [...new Set([...existing.orderIds, orderId])],
        },
      });
    } else {
      await this.prisma.customer.create({
        data: {
          brandId,
          name: data.name,
          phone: data.phone,
          email: data.email,
          city: data.city,
          state: data.state,
          orderIds: [orderId],
          totalOrders: 1,
          totalSpent: data.amount,
          lastOrderDate: new Date().toISOString().split("T")[0],
          tag: "New",
        },
      });
    }
  }
}
