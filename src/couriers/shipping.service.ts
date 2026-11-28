import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { walletEnforced } from "../config/env";
import { PrismaService } from "../prisma/prisma.service";
import { WalletService } from "../wallet/wallet.service";
import { WebhooksService } from "../webhooks/webhooks.service";
import type {
  BookingRequest,
  CourierAdapter,
  LabelBrand,
  LabelOrder,
  LabelShipment,
  RateInput,
  RateQuote,
} from "./adapter";
import { DEMO_RATE_NOTE } from "./demo-rates";
import { CourierRegistry } from "./registry";
import type { BookShipmentDto, ShippingOptionsDto, ShippingRatesDto } from "./shipping.dto";

/** A courier call that outlives this budget has an unknown outcome. */
const BOOKING_TIMEOUT_MS = 15_000;

class BookingTimeoutError extends Error {}

@Injectable()
export class ShippingService {
  private readonly logger = new Logger(ShippingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: CourierRegistry,
    private readonly webhooks: WebhooksService,
    private readonly wallets: WalletService,
  ) {}

  // ---------------------------------------------------------------------------
  // Quotes
  // ---------------------------------------------------------------------------

  async options(brandId: string, dto: ShippingOptionsDto) {
    const pickup = await this.resolvePickup(brandId, dto.pickupAddressId);
    const input: RateInput = {
      pickupPincode: pickup.pincode,
      deliveryPincode: dto.deliveryPincode,
      weightGrams: dto.weightGrams,
      dimensionsCm: { length: dto.lengthCm, width: dto.widthCm, height: dto.heightCm },
      paymentMode: dto.paymentMode ?? "cod",
      codAmountPaise: dto.codAmountPaise,
    };

    const quotes = await this.collectQuotes(input);
    return { pickup, quotes, meta: { demo: true, note: DEMO_RATE_NOTE } };
  }

  /** Rate calculator: brand's default pickup, optional pin override, default dims. */
  async rates(brandId: string, dto: ShippingRatesDto) {
    const pickup = await this.resolvePickup(brandId);
    const input: RateInput = {
      pickupPincode: dto.pickupPincode ?? pickup.pincode,
      deliveryPincode: dto.deliveryPincode,
      weightGrams: dto.weightGrams,
      dimensionsCm: {
        length: dto.lengthCm ?? 10,
        width: dto.widthCm ?? 10,
        height: dto.heightCm ?? 10,
      },
      paymentMode: dto.paymentMode ?? "prepaid",
    };

    const quotes = await this.collectQuotes(input);
    return { pickup, quotes, meta: { demo: true, note: DEMO_RATE_NOTE } };
  }

  private async collectQuotes(input: RateInput): Promise<RateQuote[]> {
    const adapters = this.registry.available();
    if (adapters.length === 0) {
      throw new ServiceUnavailableException("No courier is configured");
    }

    const settled = await Promise.allSettled(adapters.map((adapter) => adapter.getRates(input)));
    const quotes: RateQuote[] = [];
    settled.forEach((result, index) => {
      if (result.status === "fulfilled") {
        quotes.push(...result.value);
      } else {
        // A courier that cannot quote is simply not shown. It never falls back
        // to a made-up price.
        this.logger.warn(
          `Rate request failed for ${adapters[index].id}: ${String(result.reason)}`,
        );
      }
    });

    if (quotes.length === 0) {
      throw new ServiceUnavailableException("No courier returned a quote for this pincode");
    }

    // Recommended = cheapest Surface option. The dashboard preselects Surface.
    const surface = quotes.filter((quote) => quote.service === "Surface");
    if (surface.length > 0) {
      const cheapest = surface.reduce((best, next) =>
        next.amountPaise < best.amountPaise ? next : best,
      );
      cheapest.recommended = true;
    }

    return quotes;
  }

  // ---------------------------------------------------------------------------
  // Booking
  // ---------------------------------------------------------------------------

  async book(brandId: string, orderRef: string, dto: BookShipmentDto) {
    const order = await this.prisma.order.findFirst({
      where: { orderId: orderRef, brandId },
      include: { shipment: true, brand: { include: { pickupAddresses: true } } },
    });
    if (!order) throw new NotFoundException(`Order ${orderRef} not found`);

    if (order.status === "Cancelled") {
      throw new BadRequestException("Cannot ship a cancelled order");
    }
    if (["Delivered", "RTO"].includes(order.status)) {
      throw new BadRequestException(`Order is already ${order.status}`);
    }
    if (order.shipment) {
      // Already booked: replaying a confirmation is not an error.
      return { shipment: toShipmentDto(order.shipment, order.orderId), idempotent: true };
    }

    const adapter = this.registry.get(dto.provider);
    if (!adapter) throw new BadRequestException(`Unknown courier ${dto.provider}`);
    if (!adapter.isAvailable()) {
      throw new ServiceUnavailableException(`${adapter.capabilities().name} is not configured`);
    }

    const pickup = this.pickDefaultPickup(order.brand?.pickupAddresses ?? []);
    if (!pickup) {
      throw new BadRequestException("Add a pickup address before booking a shipment");
    }

    const attempt = await this.claimAttempt(brandId, order.id, order.orderId, dto);

    const items = parseItems(order.items);
    // Prefer the package the operator quoted in the dashboard; fall back to the
    // stored order values for callers that do not send a package.
    const weightGrams = dto.weightGrams ?? Math.max(1, Math.round(order.weight * 1000));
    const dimensionsCm = {
      length: dto.lengthCm ?? Math.max(1, Math.round(order.length)),
      width: dto.widthCm ?? Math.max(1, Math.round(order.breadth)),
      height: dto.heightCm ?? Math.max(1, Math.round(order.height)),
    };

    const request: BookingRequest = {
      orderRef: order.orderId,
      pickup: {
        label: pickup.label,
        house: pickup.house,
        landmark: pickup.landmark,
        city: pickup.city,
        state: pickup.state,
        pincode: pickup.pincode,
      },
      delivery: {
        name: order.customerName,
        phone: order.customerPhone,
        house: order.addressHouse,
        landmark: order.addressLandmark,
        city: order.city,
        state: order.state,
        pincode: order.pincode,
      },
      weightGrams,
      dimensionsCm,
      paymentMode: order.paymentMode === "cod" ? "cod" : "prepaid",
      codAmountPaise:
        order.paymentMode === "cod" ? Math.round(Number(order.codAmount ?? order.amount) * 100) : 0,
      declaredValuePaise: Math.round(Number(order.amount) * 100),
      items,
      serviceCode: dto.serviceCode,
    };

    let result;
    try {
      result = await this.withTimeout(adapter.book(request, attempt.idempotencyKey));
    } catch (error) {
      const timedOut = error instanceof BookingTimeoutError;
      await this.prisma.bookingAttempt.update({
        where: { id: attempt.id },
        data: {
          state: timedOut ? "unknown" : "failed",
          errorCode: timedOut ? "timeout" : "provider_error",
          errorMessage: error instanceof Error ? error.message.slice(0, 500) : "Booking failed",
        },
      });

      if (timedOut) {
        // We do not know whether the courier accepted the parcel. Retrying
        // blindly is how double bookings happen, so the operator is told to
        // check the courier panel first.
        throw new GatewayTimeoutException(
          "The courier did not answer in time. The booking may or may not exist; check the courier panel before retrying.",
        );
      }
      throw new BadGatewayException(
        error instanceof Error ? error.message : "The courier rejected the booking",
      );
    }

    const capabilities = adapter.capabilities();
    const pickupDate = new Date().toISOString().slice(0, 10);
    const enforceWallet = walletEnforced();
    const freightPaise = result.chargedAmountPaise ?? 0;

    let walletId: string | null = null;
    if (enforceWallet) {
      if (!Number.isInteger(freightPaise) || freightPaise <= 0) {
        await this.abortBookedShipment(
          adapter,
          result.providerShipmentId,
          result.awb,
          attempt.id,
          "freight_missing",
          "The courier did not return a freight amount.",
        );
        throw new ServiceUnavailableException(
          "The courier did not return a freight amount. The shipment was not recorded; check the courier panel before retrying.",
        );
      }

      const wallet = await this.wallets.ensureWallet(brandId);
      walletId = wallet.id;
      if (wallet.balancePaise < freightPaise) {
        await this.abortBookedShipment(
          adapter,
          result.providerShipmentId,
          result.awb,
          attempt.id,
          "insufficient_wallet",
          `Insufficient wallet balance. Required ${freightPaise} paise, available ${wallet.balancePaise} paise.`,
        );
        throw new BadRequestException({
          code: "INSUFFICIENT_WALLET_BALANCE",
          message: `Insufficient wallet balance. Required ${freightPaise} paise, available ${wallet.balancePaise} paise.`,
        });
      }
    }

    try {
      const shipment = await this.prisma.$transaction(async (tx) => {
        if (enforceWallet && walletId) {
          await this.wallets.applyInTransaction(tx, walletId, {
            type: "debit",
            amountPaise: freightPaise,
            reason: `Shipping ${order.orderId}`,
            reference: result.awb,
            idempotencyKey: `ship:${attempt.idempotencyKey}`,
          });
        }

        const created = await tx.shipment.create({
          data: {
            awb: result.awb,
            orderId: order.id,
            courier: capabilities.name,
            provider: adapter.id,
            service:
              capabilities.services.find((service) => service.code === dto.serviceCode)?.mode ??
              "Surface",
            serviceCode: dto.serviceCode,
            providerShipmentId: result.providerShipmentId,
            pickupDate,
            expectedDelivery: result.expectedDelivery ?? "",
            status: "Pickup Scheduled",
            scans: [
              {
                status: "Shipment Booked",
                location: `${capabilities.name} — awaiting pickup scan`,
                time: new Date().toISOString(),
              },
            ],
            quotedAmountPaise: result.chargedAmountPaise ?? null,
            rtoAmountPaise: result.rtoAmountPaise ?? null,
            chargeableWeightGrams: result.chargeableWeightGrams ?? null,
            isDemo: capabilities.isDemo,
          },
        });

        await tx.order.update({
          where: { id: order.id },
          data: {
            status: "Pickup Scheduled",
            courier: capabilities.name,
            awb: result.awb,
            pickupDate,
            expectedDelivery: result.expectedDelivery ?? "",
            weight: weightGrams / 1000,
            length: dimensionsCm.length,
            breadth: dimensionsCm.width,
            height: dimensionsCm.height,
          },
        });

        await tx.bookingAttempt.update({
          where: { id: attempt.id },
          data: { state: "booked", awb: result.awb },
        });

        return created;
      });

      await this.notifyShipped(brandId, order.orderId, shipment);
      return { shipment: toShipmentDto(shipment, order.orderId), idempotent: false };
    } catch (error) {
      if (
        enforceWallet &&
        error instanceof BadRequestException &&
        error.message.includes("Insufficient wallet balance")
      ) {
        await this.abortBookedShipment(
          adapter,
          result.providerShipmentId,
          result.awb,
          attempt.id,
          "insufficient_wallet",
          error.message,
        );
        throw error;
      }

      if (isUniqueViolation(error)) {
        const existing = await this.prisma.shipment.findUnique({ where: { orderId: order.id } });
        if (existing) {
          await this.prisma.bookingAttempt.update({
            where: { id: attempt.id },
            data: {
              state: "booked",
              awb: existing.awb,
              errorCode: "concurrent",
              errorMessage: "Another request completed this booking first",
            },
          });
          return { shipment: toShipmentDto(existing, order.orderId), idempotent: true };
        }
      }

      await this.prisma.bookingAttempt.update({
        where: { id: attempt.id },
        data: {
          state: "failed",
          errorCode: "persist_failed",
          errorMessage: error instanceof Error ? error.message.slice(0, 500) : "Could not save shipment",
        },
      });
      throw error;
    }
  }

  /**
   * Best-effort compensation when a courier booking succeeded but Rati could
   * not record it (for example, the wallet debit failed). If cancellation also
   * fails the attempt is marked `unknown` so a human reconciles it instead of
   * a retry creating a second parcel.
   */
  private async abortBookedShipment(
    adapter: CourierAdapter,
    providerShipmentId: string | undefined,
    awb: string,
    attemptId: string,
    errorCode: string,
    errorMessage: string,
  ): Promise<void> {
    let cancelled = false;
    if (providerShipmentId) {
      try {
        const result = await adapter.cancel(providerShipmentId);
        cancelled = result.cancelled;
      } catch {
        cancelled = false;
      }
    }

    await this.prisma.bookingAttempt
      .update({
        where: { id: attemptId },
        data: {
          state: cancelled ? "failed" : "unknown",
          awb,
          errorCode,
          errorMessage: `${errorMessage}${cancelled ? " Booking cancelled." : " Cancellation was not confirmed; check the courier panel."}`.slice(
            0,
            500,
          ),
        },
      })
      .catch(() => undefined);
  }

  /**
   * Claims the idempotency key before any courier call.
   *
   * - same key, already booked  → replay the shipment
   * - same key, still pending   → a duplicate click, refuse to call the courier
   * - same key, state unknown   → refuse; a human must reconcile first
   * - same key, failed          → allowed to retry
   */
  private async claimAttempt(
    brandId: string,
    orderId: string,
    orderRef: string,
    dto: BookShipmentDto,
  ) {
    const existing = await this.prisma.bookingAttempt.findUnique({
      where: { idempotencyKey: dto.idempotencyKey },
    });

    if (existing) {
      if (existing.orderId !== orderId) {
        throw new ConflictException("This idempotency key belongs to another order");
      }
      if (existing.state === "booked") {
        throw new ConflictException("This booking request was already completed");
      }
      if (existing.state === "pending") {
        throw new ConflictException("A booking for this order is already in progress");
      }
      if (existing.state === "unknown") {
        throw new ConflictException(
          "The previous attempt has an unknown outcome. Check the courier panel before retrying.",
        );
      }
      return this.prisma.bookingAttempt.update({
        where: { id: existing.id },
        data: {
          state: "pending",
          errorCode: null,
          errorMessage: null,
          provider: dto.provider,
          serviceCode: dto.serviceCode,
        },
      });
    }

    try {
      return await this.prisma.bookingAttempt.create({
        data: {
          brandId,
          orderId,
          orderRef,
          idempotencyKey: dto.idempotencyKey,
          provider: dto.provider,
          serviceCode: dto.serviceCode,
          state: "pending",
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException("A booking for this order is already in progress");
      }
      throw error;
    }
  }

  // ---------------------------------------------------------------------------
  // Label / cancel
  // ---------------------------------------------------------------------------

  async label(brandId: string, orderRef: string): Promise<string> {
    const order = await this.prisma.order.findFirst({
      where: { orderId: orderRef, brandId },
      include: { shipment: true, brand: { include: { pickupAddresses: true } } },
    });
    if (!order) throw new NotFoundException(`Order ${orderRef} not found`);
    if (!order.shipment) throw new NotFoundException("This order has no shipment yet");
    if (!order.brand) throw new NotFoundException("Brand not found for this order");

    const adapter = this.registry.get(order.shipment.provider);
    const pickup = this.pickDefaultPickup(order.brand.pickupAddresses);
    if (!pickup) throw new BadRequestException("Add a pickup address before printing a label");

    const shipment: LabelShipment = {
      awb: order.shipment.awb ?? "",
      courier: order.shipment.courier,
      service: order.shipment.service,
      serviceCode: order.shipment.serviceCode,
      pickupDate: order.shipment.pickupDate,
      expectedDelivery: order.shipment.expectedDelivery,
      weightGrams:
        order.shipment.chargeableWeightGrams ?? Math.round(Number(order.weight) * 1000),
      isDemo: order.shipment.isDemo,
    };

    const labelOrder: LabelOrder = {
      orderRef: order.orderId,
      customer: { name: order.customerName, phone: order.customerPhone },
      address: { house: order.addressHouse, landmark: order.addressLandmark },
      city: order.city,
      state: order.state,
      pincode: order.pincode,
      paymentMode: order.paymentMode === "cod" ? "cod" : "prepaid",
      codAmountPaise: Math.round(Number(order.codAmount ?? order.amount) * 100),
      items: parseItems(order.items),
    };

    const brand: LabelBrand = {
      name: order.brand.name,
      pickup: {
        label: pickup.label,
        house: pickup.house,
        landmark: pickup.landmark,
        city: pickup.city,
        state: pickup.state,
        pincode: pickup.pincode,
      },
    };

    if (adapter) return adapter.label(shipment, labelOrder, brand);

    // Legacy shipments recorded before the adapter existed still need a label.
    const { renderLabelHtml } = await import("./label");
    return renderLabelHtml(shipment, labelOrder, brand);
  }

  /**
   * Cancels a booking with the courier. Only valid before pickup; called by
   * OrdersService before it marks the order Cancelled.
   */
  async cancelBooking(order: {
    shipment: {
      provider: string;
      providerShipmentId: string | null;
      status: string;
      awb: string | null;
    } | null;
  }): Promise<void> {
    if (!order.shipment) return;

    if (order.shipment.status !== "Pickup Scheduled") {
      throw new BadRequestException(
        `Cancellation is only allowed before pickup. This shipment is ${order.shipment.status}.`,
      );
    }

    const adapter: CourierAdapter | undefined = this.registry.get(order.shipment.provider);
    if (!adapter || !order.shipment.providerShipmentId) {
      // Legacy manual record: nothing was booked, so nothing to cancel remotely.
      return;
    }

    const result = await adapter.cancel(order.shipment.providerShipmentId);
    if (!result.cancelled) {
      throw new BadRequestException(result.reason ?? "The courier refused cancellation");
    }
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private async resolvePickup(brandId: string, pickupAddressId?: string) {
    const addresses = await this.prisma.pickupAddress.findMany({ where: { brandId } });
    if (addresses.length === 0) {
      throw new BadRequestException("Add a pickup address before requesting rates");
    }
    if (pickupAddressId) {
      const selected = addresses.find((address) => address.id === pickupAddressId);
      if (!selected) throw new NotFoundException("Pickup address not found");
      return selected;
    }
    return this.pickDefaultPickup(addresses);
  }

  private pickDefaultPickup<T extends { isDefault: boolean }>(addresses: T[]): T {
    return addresses.find((address) => address.isDefault) ?? addresses[0];
  }

  private async withTimeout<T>(promise: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new BookingTimeoutError("Courier timeout")), BOOKING_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async notifyShipped(
    brandId: string,
    orderRef: string,
    shipment: { awb: string | null; courier: string; service: string; pickupDate: string; expectedDelivery: string; isDemo: boolean; quotedAmountPaise: number | null },
  ) {
    try {
      const brand = await this.prisma.brand.findUnique({ where: { id: brandId } });
      if (!brand?.webhookUrl) return;
      await this.webhooks.deliverAsync(
        { brandId: brand.id, url: brand.webhookUrl, secret: brand.webhookSecret },
        "order.shipped",
        {
          orderId: orderRef,
          awb: shipment.awb,
          courier: shipment.courier,
          service: shipment.service,
          pickupDate: shipment.pickupDate,
          expectedDelivery: shipment.expectedDelivery,
          isDemo: shipment.isDemo,
          freightPaise: shipment.quotedAmountPaise,
        },
      );
    } catch (error) {
      this.logger.warn(`Could not deliver order.shipped webhook: ${String(error)}`);
    }
  }
}

function parseItems(items: unknown): { name: string; quantity: number }[] {
  if (!Array.isArray(items)) return [];
  return items.map((item) => {
    const line = (item ?? {}) as { name?: unknown; quantity?: unknown };
    return {
      name: String(line.name ?? "Item").slice(0, 200),
      quantity: Math.max(1, Math.floor(Number(line.quantity) || 1)),
    };
  });
}

function toShipmentDto(shipment: {
  id: string;
  awb: string | null;
  orderId: string;
  courier: string;
  provider: string;
  service: string;
  serviceCode: string | null;
  pickupDate: string;
  expectedDelivery: string;
  status: string;
  scans: unknown;
  quotedAmountPaise: number | null;
  rtoAmountPaise: number | null;
  chargeableWeightGrams: number | null;
  isDemo: boolean;
  cancelledAt: Date | null;
  cancelReason: string | null;
}, orderRef: string) {
  return {
    id: shipment.id,
    awb: shipment.awb,
    orderId: orderRef,
    courier: shipment.courier,
    provider: shipment.provider,
    service: shipment.service,
    serviceCode: shipment.serviceCode,
    pickupDate: shipment.pickupDate,
    expectedDelivery: shipment.expectedDelivery,
    status: shipment.status,
    scans: shipment.scans,
    quotedAmountPaise: shipment.quotedAmountPaise,
    rtoAmountPaise: shipment.rtoAmountPaise,
    chargeableWeightGrams: shipment.chargeableWeightGrams,
    isDemo: shipment.isDemo,
    cancelledAt: shipment.cancelledAt,
    cancelReason: shipment.cancelReason,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}
