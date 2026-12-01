import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { CronLockService } from "../common/cron-lock.service";
import { notifyAdminAlert } from "../common/operational-alert";
import { walletEnforced } from "../config/env";
import { PrismaService } from "../prisma/prisma.service";
import { WalletService } from "../wallet/wallet.service";
import { WebhooksService } from "../webhooks/webhooks.service";
import { CourierRegistry } from "./registry";
import { ShippingService } from "./shipping.service";

function mapDtdcScanToRatiStatus(rawStatus: string): string | null {
  const s = rawStatus.trim().toLowerCase();
  if (!s) return null;
  if (s.includes("delivered") && !s.includes("not delivered") && !s.includes("rto")) {
    return "Delivered";
  }
  if (s.includes("rto") || s.includes("return to origin") || s.includes("returned")) {
    return "RTO";
  }
  if (s.includes("out for delivery") || s.includes("ofd")) {
    return "Out for Delivery";
  }
  if (
    s.includes("not delivered") ||
    s.includes("ndr") ||
    s.includes("undelivered") ||
    s.includes("refused") ||
    s.includes("address incomplete")
  ) {
    return "NDR";
  }
  if (
    s.includes("in transit") ||
    s.includes("dispatched") ||
    s.includes("picked up") ||
    s.includes("reached") ||
    s.includes("manifest")
  ) {
    return "In Transit";
  }
  return null;
}

@Injectable()
export class ShippingReconciliationService {
  private readonly logger = new Logger(ShippingReconciliationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: CourierRegistry,
    private readonly wallets: WalletService,
    private readonly shipping: ShippingService,
    private readonly webhooks: WebhooksService,
    @Optional() private readonly cronLock?: CronLockService,
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async scheduledReconcileUnknownBookings() {
    if (this.cronLock) {
      return this.cronLock.withLock("shipping:reconcile_unknown", 4 * 60_000, () =>
        this.reconcileUnknownBookings(),
      );
    }
    return this.reconcileUnknownBookings();
  }

  /**
   * Reconciles timed-out (`unknown`) booking attempts against courier lookup APIs
   * and sweeps orphaned expired holds whose booking attempt already failed.
   */
  async reconcileUnknownBookings() {
    const unknownAttempts = await this.prisma.bookingAttempt.findMany({
      where: { state: "unknown" },
      orderBy: { createdAt: "asc" },
      take: 50,
    });

    let settled = 0;
    let released = 0;

    for (const attempt of unknownAttempts) {
      try {
        const existingShipment = await this.prisma.shipment.findUnique({
          where: { orderId: attempt.orderId },
        });
        if (existingShipment) {
          await this.prisma.$transaction(async (tx) => {
            await this.wallets.captureHoldInTransaction(tx, attempt.id);
            await tx.bookingAttempt.update({
              where: { id: attempt.id },
              data: { state: "booked", awb: existingShipment.awb },
            });
          });
          settled += 1;
          continue;
        }

        const adapter = this.registry.get(attempt.provider);
        if (!adapter || !adapter.isAvailable() || !adapter.lookupBooking) continue;

        const lookup = await adapter.lookupBooking(attempt.orderRef, attempt.idempotencyKey);
        if (lookup.found === "unknown") continue;

        if (lookup.found === false) {
          await this.prisma.$transaction(async (tx) => {
            await this.wallets.releaseHoldInTransaction(tx, attempt.id);
            await tx.bookingAttempt.update({
              where: { id: attempt.id },
              data: {
                state: "failed",
                errorCode: "reconciled_not_found",
                errorMessage: "Courier confirmed no booking exists for this reference",
              },
            });
          });
          released += 1;
          continue;
        }

        const order = await this.prisma.order.findUnique({
          where: { id: attempt.orderId },
          include: { brand: { include: { pickupAddresses: true } } },
        });
        if (!order) continue;

        if (order.status === "Cancelled") {
          const cancelled = await adapter
            .cancel(lookup.booking.providerShipmentId)
            .catch(() => ({ cancelled: false, reason: "Cancel call failed" }));
          if (cancelled.cancelled) {
            await this.prisma.$transaction(async (tx) => {
              await this.wallets.releaseHoldInTransaction(tx, attempt.id);
              await tx.bookingAttempt.update({
                where: { id: attempt.id },
                data: {
                  state: "failed",
                  awb: lookup.booking.awb,
                  errorCode: "cancelled_during_unknown",
                  errorMessage: "Order was cancelled before reconciliation; courier booking cancelled",
                },
              });
            });
            released += 1;
          } else {
            await notifyAdminAlert(
              this.logger,
              "RECONCILE_CANCELLED_ORDER_BOOKED",
              {
                brandId: attempt.brandId,
                orderId: order.orderId,
                attemptId: attempt.id,
                awb: lookup.booking.awb,
                reason: cancelled.reason ?? "Could not cancel courier booking on cancelled order",
              },
              "critical",
            );
          }
          continue;
        }

        const hold = await this.prisma.walletHold.findUnique({
          where: { bookingAttemptId: attempt.id },
        });
        const pickup =
          order.brand?.pickupAddresses.find((a) => a.isDefault) ??
          order.brand?.pickupAddresses[0];
        const weightGrams = Math.max(1, Math.round(order.weight * 1000));
        const dimensionsCm = {
          length: Math.max(1, Math.round(order.length)),
          width: Math.max(1, Math.round(order.breadth)),
          height: Math.max(1, Math.round(order.height)),
        };

        let matchedQuote;
        if (pickup) {
          const quotes = await adapter
            .getRates({
              pickupPincode: pickup.pincode,
              deliveryPincode: order.pincode,
              weightGrams,
              dimensionsCm,
              paymentMode: order.paymentMode === "cod" ? "cod" : "prepaid",
              codAmountPaise:
                order.paymentMode === "cod"
                  ? Math.round(Number(order.codAmount ?? order.amount) * 100)
                  : 0,
            })
            .catch(() => []);
          matchedQuote = quotes.find((q) => q.serviceCode === attempt.serviceCode);
        }

        await this.shipping.settleBookedAttempt({
          order: { id: order.id, orderId: order.orderId },
          brandId: attempt.brandId,
          attempt: { id: attempt.id, idempotencyKey: attempt.idempotencyKey },
          adapterId: adapter.id,
          capabilities: adapter.capabilities(),
          serviceCode: attempt.serviceCode,
          weightGrams,
          dimensionsCm,
          result: {
            ...lookup.booking,
            chargedAmountPaise:
              lookup.booking.chargedAmountPaise ?? hold?.amountPaise ?? matchedQuote?.amountPaise,
          },
          matchedQuote,
          enforceWallet: walletEnforced(),
          walletId: hold?.walletId ?? null,
        });
        settled += 1;
      } catch (error) {
        this.logger.warn(
          `Reconciliation failed for attempt ${attempt.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const expiredOrphanHolds = await this.prisma.walletHold.findMany({
      where: {
        status: "active",
        expiresAt: { lt: new Date() },
        bookingAttempt: { state: "failed" },
      },
      take: 100,
    });

    for (const hold of expiredOrphanHolds) {
      await this.prisma
        .$transaction((tx) => this.wallets.releaseHoldInTransaction(tx, hold.bookingAttemptId))
        .catch(() => undefined);
      released += 1;
    }

    if (settled > 0 || released > 0) {
      this.logger.log(`Booking reconciliation: settled=${settled}, released=${released}`);
    }

    return { checked: unknownAttempts.length, settled, released };
  }

  @Cron("*/15 * * * *")
  async scheduledPollActiveDtdcTracking() {
    if (this.cronLock) {
      return this.cronLock.withLock("shipping:poll_dtdc_tracking", 14 * 60_000, () =>
        this.pollActiveDtdcTracking(),
      );
    }
    return this.pollActiveDtdcTracking();
  }

  /** Polls active live DTDC shipments and routes transitions through tracking handler (including RTO). */
  async pollActiveDtdcTracking() {
    const adapter = this.registry.get("dtdc");
    if (!adapter || !adapter.isAvailable()) return { polled: 0, updated: 0 };

    const shipments = await this.prisma.shipment.findMany({
      where: {
        provider: "dtdc",
        isDemo: false,
        awb: { not: null },
        status: { in: ["Pickup Scheduled", "In Transit", "Out for Delivery", "NDR"] },
      },
      orderBy: { updatedAt: "asc" },
      take: 50,
    });

    let updated = 0;
    for (const shipment of shipments) {
      if (!shipment.awb) continue;
      try {
        const scans = await adapter.track(shipment.awb);
        if (scans.length === 0) continue;
        const latest = scans[scans.length - 1];
        const mapped = mapDtdcScanToRatiStatus(latest.status);
        if (!mapped || mapped === shipment.status) continue;

        await this.webhooks.receiveTracking({
          awb: shipment.awb,
          status: mapped,
          location: latest.location,
          timestamp: latest.time,
        });
        updated += 1;
      } catch (error) {
        this.logger.warn(
          `DTDC tracking poll failed for ${shipment.awb}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    return { polled: shipments.length, updated };
  }
}
