import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { isProduction, walletEnforced, walletHoldTtlMinutes } from "../config/env";
import { notifyAdminAlert } from "../common/operational-alert";
import { PrismaService } from "../prisma/prisma.service";
import { WalletService } from "../wallet/wallet.service";
import { WebhooksService } from "../webhooks/webhooks.service";
import type {
  BookingRequest,
  BookingResult,
  CourierAdapter,
  CourierCapabilities,
  LabelBrand,
  LabelOrder,
  LabelShipment,
  RateInput,
  RateQuote,
} from "./adapter";
import { CourierPoolService } from "./courier-pool.service";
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
    private readonly courierPool?: CourierPoolService,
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
    const anyDemo = quotes.some((q) => q.isDemo);
    return {
      pickup,
      quotes,
      meta: anyDemo ? { demo: true, note: DEMO_RATE_NOTE } : { demo: false },
    };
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
    const anyDemo = quotes.some((q) => q.isDemo);
    return {
      pickup,
      quotes,
      meta: anyDemo ? { demo: true, note: DEMO_RATE_NOTE } : { demo: false },
    };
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
  // Booking (4-Phase: Validate & Quote -> Atomic Hold -> Courier API -> Settle)
  // ---------------------------------------------------------------------------

  async book(brandId: string, orderRef: string, dto: BookShipmentDto) {
    // Phase 1: Validate & Quote (before DB write)
    const order = await this.prisma.order.findFirst({
      where: { orderId: orderRef, brandId },
      include: { shipment: true, brand: { include: { pickupAddresses: true } } },
    });
    if (!order) throw new NotFoundException(`Order ${orderRef} not found`);

    if (order.brand?.status === "suspended") {
      throw new ForbiddenException("This brand is suspended");
    }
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
    if (isProduction() && adapter.capabilities().isDemo) {
      throw new ServiceUnavailableException("Demo couriers are disabled in production");
    }

    const pickup = this.pickDefaultPickup(order.brand?.pickupAddresses ?? []);
    if (!pickup) {
      throw new BadRequestException("Add a pickup address before booking a shipment");
    }

    // Circuit breaker: fail fast if universal DTDC wholesale float is below critical floor
    if (this.courierPool) {
      await this.courierPool.assertBookingAllowed(adapter.id);
    }

    const items = parseItems(order.items);
    // Prefer the package the operator quoted in the dashboard; fall back to the
    // stored order values for callers that do not send a package.
    const weightGrams = dto.weightGrams ?? Math.max(1, Math.round(order.weight * 1000));
    const dimensionsCm = {
      length: dto.lengthCm ?? Math.max(1, Math.round(order.length)),
      width: dto.widthCm ?? Math.max(1, Math.round(order.breadth)),
      height: dto.heightCm ?? Math.max(1, Math.round(order.height)),
    };
    const paymentMode: "prepaid" | "cod" = order.paymentMode === "cod" ? "cod" : "prepaid";
    const codAmountPaise =
      paymentMode === "cod" ? Math.round(Number(order.codAmount ?? order.amount) * 100) : 0;

    const enforceWallet = walletEnforced();
    const quotes = await adapter.getRates({
      pickupPincode: pickup.pincode,
      deliveryPincode: order.pincode,
      weightGrams,
      dimensionsCm,
      paymentMode,
      codAmountPaise,
    });
    const matchedQuote = quotes.find((q) => q.serviceCode === dto.serviceCode);
    const quotedAmountPaise = matchedQuote?.amountPaise ?? 0;

    if (enforceWallet && (!Number.isInteger(quotedAmountPaise) || quotedAmountPaise <= 0)) {
      throw new ServiceUnavailableException(
        `Courier could not provide a valid rate quote for ${dto.serviceCode}`,
      );
    }

    const attempt = await this.claimAttempt(brandId, order.id, order.orderId, dto);

    // Phase 2: Atomic Wallet Hold (short transaction, released before external I/O)
    let walletId: string | null = null;
    if (enforceWallet) {
      const wallet = await this.wallets.ensureWallet(brandId);
      walletId = wallet.id;
      const expiresAt = new Date(Date.now() + walletHoldTtlMinutes() * 60_000);
      try {
        await this.prisma.$transaction((tx) =>
          this.wallets.createHoldInTransaction(tx, wallet.id, {
            bookingAttemptId: attempt.id,
            amountPaise: quotedAmountPaise,
            expiresAt,
          }),
        );
      } catch (error) {
        await this.prisma.bookingAttempt
          .update({
            where: { id: attempt.id },
            data: {
              state: "failed",
              errorCode: "insufficient_wallet",
              errorMessage:
                error instanceof Error ? error.message.slice(0, 500) : "Insufficient wallet balance",
            },
          })
          .catch(() => undefined);
        throw error;
      }
    }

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
      paymentMode,
      codAmountPaise,
      declaredValuePaise: Math.round(Number(order.amount) * 100),
      items,
      serviceCode: dto.serviceCode,
    };

    // Phase 3: External Call to Courier API (outside transaction, 15s timeout)
    let result: BookingResult;
    try {
      result = await this.withTimeout(adapter.book(request, attempt.idempotencyKey));
    } catch (error) {
      const timedOut = error instanceof BookingTimeoutError;
      if (timedOut) {
        // Case C — Timeout: keep WalletHold "active" until reconciliation verifies DTDC state.
        await this.prisma.bookingAttempt.update({
          where: { id: attempt.id },
          data: {
            state: "unknown",
            errorCode: "timeout",
            errorMessage: error instanceof Error ? error.message.slice(0, 500) : "Booking timeout",
          },
        });
        throw new GatewayTimeoutException(
          "The courier did not answer in time. Wallet funds are held while Rati reconciles the booking.",
        );
      }

      // Case B — Explicit courier failure: release hold and restore spendable balance immediately.
      await this.prisma.$transaction(async (tx) => {
        if (enforceWallet) {
          await this.wallets.releaseHoldInTransaction(tx, attempt.id);
        }
        await tx.bookingAttempt.update({
          where: { id: attempt.id },
          data: {
            state: "failed",
            errorCode: "provider_error",
            errorMessage: error instanceof Error ? error.message.slice(0, 500) : "Booking failed",
          },
        });
      });

      throw new BadGatewayException(
        error instanceof Error ? error.message : "The courier rejected the booking",
      );
    }

    // Phase 4: Case A — Courier Succeeded: capture hold, debit wallet & courier pool, save shipment
    const capabilities = adapter.capabilities();
    try {
      const { shipment, idempotent } = await this.settleBookedAttempt({
        order,
        brandId,
        attempt,
        adapterId: adapter.id,
        capabilities,
        serviceCode: dto.serviceCode,
        weightGrams,
        dimensionsCm,
        result,
        matchedQuote,
        enforceWallet,
        walletId,
      });

      if (!idempotent) {
        await this.notifyShipped(brandId, order.orderId, shipment);
      }
      return { shipment: toShipmentDto(shipment, order.orderId), idempotent };
    } catch (error) {
      if (error instanceof ConflictException) {
        await this.prisma.$transaction(async (tx) => {
          if (enforceWallet) {
            await this.wallets.releaseHoldInTransaction(tx, attempt.id);
          }
          await tx.bookingAttempt.update({
            where: { id: attempt.id },
            data: {
              state: "failed",
              awb: result.awb,
              errorCode: "cancelled_in_flight",
              errorMessage: error.message.slice(0, 500),
            },
          });
        });

        const cancelled = await adapter
          .cancel(result.providerShipmentId)
          .catch(() => ({ cancelled: false, reason: "Cancel call failed" }));
        if (!cancelled.cancelled) {
          await notifyAdminAlert(
            this.logger,
            "ORPHAN_AWB_CANCELLED_ORDER",
            {
              brandId,
              orderId: order.orderId,
              provider: adapter.id,
              awb: result.awb,
              reason: cancelled.reason ?? "Courier cancel failed after order cancellation",
            },
            "critical",
          );
        }
        throw error;
      }

      if (isUniqueViolation(error)) {
        const existing = await this.prisma.shipment.findUnique({ where: { orderId: order.id } });
        if (existing) {
          await this.prisma.$transaction(async (tx) => {
            if (enforceWallet) {
              await this.wallets.releaseHoldInTransaction(tx, attempt.id);
            }
            await tx.bookingAttempt.update({
              where: { id: attempt.id },
              data: {
                state: "booked",
                awb: existing.awb,
                errorCode: "concurrent",
                errorMessage: "Another request completed this booking first",
              },
            });
          });
          return { shipment: toShipmentDto(existing, order.orderId), idempotent: true };
        }
      }

      await this.prisma.bookingAttempt
        .update({
          where: { id: attempt.id },
          data: {
            state: "unknown",
            awb: result.awb,
            errorCode: "persist_failed",
            errorMessage:
              error instanceof Error ? error.message.slice(0, 500) : "Could not save shipment",
          },
        })
        .catch(() => undefined);
      throw error;
    }
  }

  /**
   * Shared Case A settlement used by both `book()` and timeout reconciliation.
   * Atomically captures the hold, debits brand wallet + courier pool, and persists Shipment.
   */
  async settleBookedAttempt(params: {
    order: { id: string; orderId: string };
    brandId: string;
    attempt: { id: string; idempotencyKey: string };
    adapterId: string;
    capabilities: CourierCapabilities;
    serviceCode: string;
    weightGrams: number;
    dimensionsCm: { length: number; width: number; height: number };
    result: BookingResult;
    matchedQuote?: RateQuote;
    enforceWallet: boolean;
    walletId: string | null;
  }) {
    const {
      order,
      brandId,
      attempt,
      adapterId,
      capabilities,
      serviceCode,
      weightGrams,
      dimensionsCm,
      result,
      matchedQuote,
      enforceWallet,
    } = params;

    const pickupDate = new Date().toISOString().slice(0, 10);
    const resolvedBrandCharge =
      result.chargedAmountPaise ?? matchedQuote?.amountPaise ?? null;
    const resolvedWholesale =
      result.wholesaleCostPaise ?? matchedQuote?.wholesaleAmountPaise ?? null;
    const resolvedRto =
      result.rtoAmountPaise ?? matchedQuote?.rtoAmountPaise ?? null;
    const resolvedChargeableWeight =
      result.chargeableWeightGrams ?? matchedQuote?.chargeableWeightGrams ?? null;
    const expectedDelivery =
      result.expectedDelivery ?? matchedQuote?.etaDate ?? "";

    const resolvedWalletId =
      params.walletId ?? (enforceWallet ? (await this.wallets.ensureWallet(brandId)).id : null);

    let deficitBalancePaise: number | null = null;

    const shipment = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${order.id} FOR UPDATE`;
      const lockedOrder = await tx.order.findUnique({
        where: { id: order.id },
        select: { status: true },
      });
      if (lockedOrder?.status === "Cancelled") {
        throw new ConflictException("Order was cancelled while booking was in progress");
      }

      let capturedHoldAmount = 0;
      if (enforceWallet && resolvedWalletId) {
        const captured = await this.wallets.captureHoldInTransaction(tx, attempt.id);
        capturedHoldAmount = captured?.hold?.amountPaise ?? 0;

        const debitAmount = resolvedBrandCharge ?? capturedHoldAmount;
        if (debitAmount > 0) {
          const debit = await this.wallets.applyInTransaction(tx, resolvedWalletId, {
            type: "debit",
            amountPaise: debitAmount,
            reason: `Shipping ${order.orderId}`,
            reference: result.awb,
            idempotencyKey: `ship:${attempt.idempotencyKey}`,
            // The courier already issued a live AWB; never fail shipment persistence
            // if a concurrent chargeback/RTO reduced balance after hold creation.
            allowNegative: true,
            bypassMaxLimit: true,
          });
          if (debit.balancePaise < 0) {
            deficitBalancePaise = debit.balancePaise;
          }
        }
      }

      const created = await tx.shipment.create({
        data: {
          awb: result.awb,
          orderId: order.id,
          courier: capabilities.name,
          provider: adapterId,
          service:
            capabilities.services.find((service) => service.code === serviceCode)?.mode ??
            "Surface",
          serviceCode,
          providerShipmentId: result.providerShipmentId,
          pickupDate,
          expectedDelivery,
          status: "Pickup Scheduled",
          scans: [
            {
              status: "Shipment Booked",
              location: `${capabilities.name} — awaiting pickup scan`,
              time: new Date().toISOString(),
            },
          ],
          quotedAmountPaise: resolvedBrandCharge,
          wholesaleCostPaise: resolvedWholesale,
          rtoAmountPaise: resolvedRto,
          chargeableWeightGrams: resolvedChargeableWeight,
          isDemo: capabilities.isDemo,
        },
      });

      if (this.courierPool && !capabilities.isDemo && resolvedWholesale && resolvedWholesale > 0) {
        await this.courierPool.applyInTransaction(tx, adapterId, {
          type: "shipment_cost",
          amountPaise: resolvedWholesale,
          brandChargedPaise: resolvedBrandCharge,
          shipmentId: created.id,
          reference: result.awb,
          reason: `Shipping ${order.orderId} (${result.awb})`,
          idempotencyKey: `${adapterId}:ship:${attempt.idempotencyKey}`,
        });
      }

      await tx.order.update({
        where: { id: order.id },
        data: {
          status: "Pickup Scheduled",
          courier: capabilities.name,
          awb: result.awb,
          pickupDate,
          expectedDelivery,
          weight: weightGrams / 1000,
          length: dimensionsCm.length,
          breadth: dimensionsCm.width,
          height: dimensionsCm.height,
        },
      });

      await tx.bookingAttempt.update({
        where: { id: attempt.id },
        data: { state: "booked", awb: result.awb, errorCode: null, errorMessage: null },
      });

      return created;
    });

    if (deficitBalancePaise !== null) {
      await notifyAdminAlert(
        this.logger,
        "BOOKING_WALLET_DEFICIT",
        {
          brandId,
          orderId: order.orderId,
          awb: result.awb,
          resultingBalancePaise: deficitBalancePaise,
        },
        "critical",
      );
    }

    return { shipment, idempotent: false };
  }

  /**
   * Claims the idempotency key before any courier call.
   *
   * - same key, already booked  → replay the shipment
   * - same key, still pending   → a duplicate click, refuse to call the courier
   * - same key, state unknown   → refuse; reconciliation/admin must settle first
   * - different key, active/unknown/booked on same order → refuse duplicate booking
   * - same key, failed          → allowed to retry
   */
  private async claimAttempt(
    brandId: string,
    orderId: string,
    orderRef: string,
    dto: BookShipmentDto,
  ) {
    const activeForOrder = await this.prisma.bookingAttempt.findFirst?.({
      where: {
        orderId,
        state: { in: ["pending", "booked", "unknown"] },
        idempotencyKey: { not: dto.idempotencyKey },
      },
    });
    if (activeForOrder) {
      if (activeForOrder.state === "unknown") {
        throw new ConflictException(
          "A previous booking attempt has an unknown outcome. Reconcile before retrying.",
        );
      }
      throw new ConflictException("A booking for this order is already in progress or completed");
    }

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
      try {
        return await this.prisma.bookingAttempt.update({
          where: { id: existing.id },
          data: {
            state: "pending",
            errorCode: null,
            errorMessage: null,
            provider: dto.provider,
            serviceCode: dto.serviceCode,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ConflictException("A booking for this order is already in progress");
        }
        throw error;
      }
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
      this.webhooks.deliverAsync(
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
