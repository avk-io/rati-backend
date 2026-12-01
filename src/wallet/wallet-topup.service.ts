import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { Prisma } from "@prisma/client";
import * as crypto from "crypto";
import {
  razorpayFeeBps,
  razorpayFeePolicy,
  walletMaxCreditPaise,
  walletTopupMinPaise,
} from "../config/env";
import { CronLockService } from "../common/cron-lock.service";
import { notifyAdminAlert } from "../common/operational-alert";
import { PrismaService } from "../prisma/prisma.service";
import { RazorpayClient } from "./razorpay.client";
import type { CreateTopupDto, VerifyTopupDto } from "./wallet.dto";
import { WalletService } from "./wallet.service";

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;

@Injectable()
export class WalletTopupService {
  private readonly logger = new Logger(WalletTopupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wallets: WalletService,
    private readonly razorpay: RazorpayClient,
    @Optional() private readonly cronLock?: CronLockService,
  ) {}

  async listTopups(brandId: string) {
    return this.prisma.walletTopup.findMany({
      where: { brandId },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        requestedAmountPaise: true,
        gatewayFeePaise: true,
        payableAmountPaise: true,
        currency: true,
        razorpayOrderId: true,
        razorpayPaymentId: true,
        status: true,
        failureCode: true,
        failureReason: true,
        capturedAt: true,
        createdAt: true,
      },
    });
  }

  async createTopup(brandId: string, dto: CreateTopupDto) {
    if (!this.razorpay.isConfigured()) {
      throw new ServiceUnavailableException("Razorpay recharge is not configured");
    }

    const brand = await this.prisma.brand.findUnique({
      where: { id: brandId },
      select: { id: true, status: true },
    });
    if (!brand) throw new NotFoundException("Brand not found");
    if (brand.status === "suspended") {
      throw new ForbiddenException("Suspended brands cannot recharge their wallet");
    }

    const minPaise = walletTopupMinPaise();
    const maxPaise = walletMaxCreditPaise();
    if (!Number.isInteger(dto.amountPaise) || dto.amountPaise < minPaise || dto.amountPaise > maxPaise) {
      throw new BadRequestException(
        `amountPaise must be an integer between ${minPaise} and ${maxPaise}`,
      );
    }

    const idempotencyKey = dto.idempotencyKey.trim();
    if (idempotencyKey.length < 8) {
      throw new BadRequestException("idempotencyKey must be at least 8 characters");
    }

    const existing = await this.prisma.walletTopup.findUnique({
      where: { brandId_idempotencyKey: { brandId, idempotencyKey } },
    });
    if (existing) {
      if (existing.requestedAmountPaise !== dto.amountPaise) {
        throw new ConflictException(
          "This idempotencyKey was already used with a different top-up amount",
        );
      }
      if (existing.status === "created" && existing.razorpayOrderId) {
        return {
          topupId: existing.id,
          razorpayOrderId: existing.razorpayOrderId,
          amountPaise: existing.payableAmountPaise,
          requestedAmountPaise: existing.requestedAmountPaise,
          gatewayFeePaise: existing.gatewayFeePaise,
          currency: existing.currency,
          keyId: this.razorpay.getKeyId(),
          idempotent: true,
        };
      }
      throw new ConflictException(`Top-up already exists with status ${existing.status}`);
    }

    const wallet = await this.wallets.ensureWallet(brandId);
    const feePolicy = razorpayFeePolicy();
    const gatewayFeePaise =
      feePolicy === "pass_on"
        ? Math.round((dto.amountPaise * razorpayFeeBps()) / 10_000)
        : 0;
    const payableAmountPaise = dto.amountPaise + gatewayFeePaise;

    let topup: { id: string; payableAmountPaise: number; requestedAmountPaise: number; gatewayFeePaise: number; currency: string };
    try {
      topup = await this.prisma.walletTopup.create({
        data: {
          brandId,
          walletId: wallet.id,
          requestedAmountPaise: dto.amountPaise,
          gatewayFeePaise,
          payableAmountPaise,
          currency: "INR",
          status: "created",
          idempotencyKey,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        const raced = await this.prisma.walletTopup.findUnique({
          where: { brandId_idempotencyKey: { brandId, idempotencyKey } },
        });
        if (raced && raced.requestedAmountPaise === dto.amountPaise && raced.razorpayOrderId) {
          return {
            topupId: raced.id,
            razorpayOrderId: raced.razorpayOrderId,
            amountPaise: raced.payableAmountPaise,
            requestedAmountPaise: raced.requestedAmountPaise,
            gatewayFeePaise: raced.gatewayFeePaise,
            currency: raced.currency,
            keyId: this.razorpay.getKeyId(),
            idempotent: true,
          };
        }
        throw new ConflictException("Duplicate top-up request");
      }
      throw error;
    }

    let order;
    try {
      order = await this.razorpay.createOrder({
        amountPaise: payableAmountPaise,
        currency: "INR",
        receipt: topup.id,
        notes: {
          brandId,
          walletId: wallet.id,
          topupId: topup.id,
        },
      });
    } catch (error) {
      await this.prisma.walletTopup
        .update({
          where: { id: topup.id },
          data: {
            status: "failed",
            failureCode: "razorpay_order_create_failed",
            failureReason: error instanceof Error ? error.message.slice(0, 500) : "Order create failed",
          },
        })
        .catch(() => undefined);
      throw new BadGatewayException(
        error instanceof Error ? error.message : "Could not create Razorpay order",
      );
    }

    await this.prisma.walletTopup.update({
      where: { id: topup.id },
      data: { razorpayOrderId: order.id },
    });

    return {
      topupId: topup.id,
      razorpayOrderId: order.id,
      amountPaise: payableAmountPaise,
      requestedAmountPaise: dto.amountPaise,
      gatewayFeePaise,
      currency: "INR",
      keyId: this.razorpay.getKeyId(),
      idempotent: false,
    };
  }

  async verifyTopup(brandId: string, topupId: string, dto: VerifyTopupDto) {
    if (!this.razorpay.isConfigured()) {
      throw new ServiceUnavailableException("Razorpay recharge is not configured");
    }

    const topup = await this.prisma.walletTopup.findFirst({
      where: { id: topupId, brandId },
    });
    if (!topup) throw new NotFoundException("Wallet top-up not found");

    if (topup.status === "captured") {
      const wallet = await this.wallets.ensureWallet(brandId);
      return {
        topupId: topup.id,
        status: "captured",
        captured: true,
        creditedPaise: topup.requestedAmountPaise,
        balancePaise: wallet.balancePaise,
        idempotent: true,
      };
    }
    if (topup.status === "refunded" || topup.status === "disputed") {
      return {
        topupId: topup.id,
        status: topup.status,
        captured: false,
        message: `Top-up is already ${topup.status}`,
      };
    }

    if (!topup.razorpayOrderId) {
      throw new BadRequestException("Top-up does not have a Razorpay order ID");
    }
    if (dto.razorpayOrderId !== topup.razorpayOrderId) {
      throw new BadRequestException("Razorpay order ID mismatch");
    }

    const signatureValid = this.razorpay.verifyPaymentSignature(
      topup.razorpayOrderId,
      dto.razorpayPaymentId,
      dto.razorpaySignature,
    );
    if (!signatureValid) {
      throw new BadRequestException("Invalid Razorpay payment signature");
    }

    let payment;
    try {
      payment = await this.razorpay.fetchPayment(dto.razorpayPaymentId);
    } catch (error) {
      throw new BadGatewayException(
        error instanceof Error ? error.message : "Could not verify payment with Razorpay",
      );
    }

    if (payment.order_id !== topup.razorpayOrderId) {
      throw new BadRequestException("Payment does not belong to this Razorpay order");
    }
    if (payment.amount !== topup.payableAmountPaise || payment.currency !== "INR") {
      throw new BadRequestException("Payment amount or currency mismatch");
    }

    if (payment.status !== "captured") {
      if (payment.status === "failed") {
        await this.prisma.walletTopup.update({
          where: { id: topup.id },
          data: {
            status: "failed",
            razorpayPaymentId: payment.id,
            failureCode: payment.error_code ?? "payment_failed",
            failureReason: payment.error_description ?? "Payment failed",
          },
        });
        throw new BadRequestException(payment.error_description || "Razorpay payment failed");
      }

      if (topup.status === "created") {
        await this.prisma.walletTopup.update({
          where: { id: topup.id },
          data: { status: "attempted", razorpayPaymentId: payment.id },
        });
      }

      return {
        topupId: topup.id,
        status: payment.status,
        captured: false,
        message: "Payment is not captured yet; wallet will credit once captured",
      };
    }

    return this.settleCapturedTopup(topup.id, payment.id);
  }

  async settleCapturedTopup(topupId: string, razorpayPaymentId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "WalletTopup" WHERE "id" = ${topupId} FOR UPDATE`;
      const topup = await tx.walletTopup.findUnique({ where: { id: topupId } });
      if (!topup) throw new NotFoundException("Wallet top-up not found");

      if (topup.status === "captured") {
        const wallet = await tx.wallet.findUnique({ where: { id: topup.walletId } });
        return {
          topupId: topup.id,
          status: "captured",
          captured: true,
          creditedPaise: topup.requestedAmountPaise,
          balancePaise: wallet?.balancePaise ?? 0,
          idempotent: true,
        };
      }
      if (topup.status === "refunded" || topup.status === "disputed") {
        const wallet = await tx.wallet.findUnique({ where: { id: topup.walletId } });
        return {
          topupId: topup.id,
          status: topup.status,
          captured: false,
          creditedPaise: 0,
          balancePaise: wallet?.balancePaise ?? 0,
          idempotent: true,
        };
      }

      await tx.walletTopup.update({
        where: { id: topup.id },
        data: {
          status: "captured",
          razorpayPaymentId,
          capturedAt: new Date(),
          failureCode: null,
          failureReason: null,
        },
      });

      const ledgerResult = await this.wallets.applyInTransaction(tx, topup.walletId, {
        type: "credit",
        amountPaise: topup.requestedAmountPaise,
        reason: "Razorpay wallet top-up",
        reference: razorpayPaymentId,
        idempotencyKey: `rzp:${razorpayPaymentId}`,
      });

      return {
        topupId: topup.id,
        status: "captured",
        captured: true,
        creditedPaise: topup.requestedAmountPaise,
        balancePaise: ledgerResult.balancePaise,
        idempotent: ledgerResult.idempotent,
      };
    });
  }

  async handleRazorpayWebhook(
    rawBody: Buffer | undefined,
    signature: string | undefined,
    eventIdHeader: string | undefined,
    payload: any,
  ) {
    if (!this.razorpay.isWebhookConfigured()) {
      throw new ServiceUnavailableException("Razorpay webhooks are not configured");
    }
    if (!rawBody || !Buffer.isBuffer(rawBody) || !signature) {
      throw new UnauthorizedException("Missing Razorpay signature or raw body");
    }
    if (!this.razorpay.verifyWebhookSignature(rawBody, signature)) {
      throw new UnauthorizedException("Invalid Razorpay webhook signature");
    }

    const eventType = String(payload?.event || "").trim();
    if (!eventType) {
      throw new BadRequestException("Missing Razorpay webhook event type");
    }

    const paymentEntity = payload?.payload?.payment?.entity;
    const orderEntity = payload?.payload?.order?.entity;
    const refundEntity = payload?.payload?.refund?.entity;
    const disputeEntity = payload?.payload?.dispute?.entity;

    const razorpayOrderId: string | null =
      paymentEntity?.order_id || orderEntity?.id || null;
    const razorpayPaymentId: string | null =
      paymentEntity?.id || refundEntity?.payment_id || disputeEntity?.payment_id || null;

    const eventId =
      (eventIdHeader || "").trim() ||
      crypto.createHash("sha256").update(rawBody).digest("hex");

    let webhookEventId: string;
    try {
      const created = await this.prisma.paymentWebhookEvent.create({
        data: {
          provider: "razorpay",
          eventId,
          eventType,
          razorpayOrderId,
          razorpayPaymentId,
          payload: payload as Prisma.InputJsonValue,
          status: "received",
        },
      });
      webhookEventId = created.id;
    } catch (error) {
      if (isUniqueViolation(error)) {
        const existing = await this.prisma.paymentWebhookEvent.findUnique({
          where: { eventId },
        });
        if (existing && (existing.status === "processed" || existing.status === "ignored")) {
          return { status: "duplicate", eventId, ok: true };
        }
        if (existing) {
          const twoMinutesAgo = Date.now() - 2 * 60 * 1000;
          if (
            existing.status === "received" &&
            existing.createdAt instanceof Date &&
            existing.createdAt.getTime() > twoMinutesAgo
          ) {
            return { status: "in_progress", eventId, ok: true };
          }
          if (this.prisma.paymentWebhookEvent.updateMany) {
            const claimed = await this.prisma.paymentWebhookEvent.updateMany({
              where: { id: existing.id, status: existing.status },
              data: { status: "received", errorMessage: null },
            });
            if (claimed.count === 0) {
              return { status: "duplicate", eventId, ok: true };
            }
          } else {
            await this.prisma.paymentWebhookEvent.update({
              where: { id: existing.id },
              data: { status: "received", errorMessage: null },
            });
          }
          webhookEventId = existing.id;
        } else {
          throw error;
        }
      } else {
        throw error;
      }
    }

    try {
      if (eventType === "payment.captured" || eventType === "order.paid") {
        const result = await this.processCapturedWebhook(
          razorpayOrderId,
          razorpayPaymentId,
          paymentEntity,
        );
        await this.markWebhookEvent(webhookEventId, result.ignored ? "ignored" : "processed", result.reason);
        return { ok: true, status: result.ignored ? "ignored" : "processed", eventId };
      }

      if (eventType === "payment.failed") {
        if (!razorpayOrderId) {
          await this.markWebhookEvent(webhookEventId, "ignored", "Missing order_id on payment.failed");
          return { ok: true, status: "ignored", eventId };
        }
        const topup = await this.prisma.walletTopup.findUnique({
          where: { razorpayOrderId },
        });
        if (!topup) {
          await this.markWebhookEvent(webhookEventId, "ignored", "Unknown razorpayOrderId");
          return { ok: true, status: "ignored", eventId };
        }
        if (topup.status !== "captured") {
          await this.prisma.walletTopup.update({
            where: { id: topup.id },
            data: {
              status: "failed",
              razorpayPaymentId: razorpayPaymentId ?? topup.razorpayPaymentId,
              failureCode: paymentEntity?.error_code ? String(paymentEntity.error_code) : "payment_failed",
              failureReason: paymentEntity?.error_description
                ? String(paymentEntity.error_description).slice(0, 500)
                : "Payment failed",
            },
          });
        }
        await this.markWebhookEvent(webhookEventId, "processed");
        return { ok: true, status: "processed", eventId };
      }

      if (
        eventType === "refund.processed" ||
        eventType === "payment.dispute.created" ||
        eventType === "payment.dispute.lost"
      ) {
        const result = await this.processReversalWebhook(
          eventType,
          eventId,
          razorpayPaymentId,
          refundEntity,
          disputeEntity,
        );
        await this.markWebhookEvent(webhookEventId, result.ignored ? "ignored" : "processed", result.reason);
        return { ok: true, status: result.ignored ? "ignored" : "processed", eventId };
      }

      if (
        eventType === "payment.dispute.won" ||
        (eventType === "payment.dispute.closed" &&
          String(disputeEntity?.status || "").toLowerCase() === "won")
      ) {
        const result = await this.processDisputeWonWebhook(
          eventId,
          razorpayPaymentId,
          disputeEntity,
        );
        await this.markWebhookEvent(webhookEventId, result.ignored ? "ignored" : "processed", result.reason);
        return { ok: true, status: result.ignored ? "ignored" : "processed", eventId };
      }

      await this.markWebhookEvent(webhookEventId, "ignored", `Unhandled event type ${eventType}`);
      return { ok: true, status: "ignored", eventId };
    } catch (error) {
      await this.markWebhookEvent(
        webhookEventId,
        "failed",
        error instanceof Error ? error.message.slice(0, 500) : "Webhook processing failed",
      );
      throw error;
    }
  }

  private async processCapturedWebhook(
    razorpayOrderId: string | null,
    razorpayPaymentId: string | null,
    paymentEntity: any,
  ): Promise<{ ignored: boolean; reason?: string }> {
    if (!razorpayOrderId) {
      return { ignored: true, reason: "Missing order_id" };
    }
    const topup = await this.prisma.walletTopup.findUnique({
      where: { razorpayOrderId },
    });
    if (!topup) {
      return { ignored: true, reason: `Unknown razorpayOrderId ${razorpayOrderId}` };
    }

    let payment = paymentEntity;
    let paymentId = razorpayPaymentId;

    if (!payment && this.razorpay.isConfigured()) {
      const payments = await this.razorpay.fetchOrderPayments(razorpayOrderId);
      payment = payments.find((item) => item.status === "captured");
      paymentId = payment?.id ?? null;
    }

    if (!paymentId || !payment) {
      return { ignored: true, reason: "No captured payment entity in webhook" };
    }

    if (payment.status !== "captured") {
      return { ignored: true, reason: `Payment status is ${payment.status}` };
    }
    if (
      Number(payment.amount) !== topup.payableAmountPaise ||
      String(payment.currency || "").toUpperCase() !== topup.currency
    ) {
      throw new BadRequestException(
        `Webhook amount/currency mismatch for topup ${topup.id}: expected ${topup.payableAmountPaise} ${topup.currency}`,
      );
    }

    await this.settleCapturedTopup(topup.id, paymentId);
    return { ignored: false };
  }

  private async processReversalWebhook(
    eventType: "refund.processed" | "payment.dispute.created" | "payment.dispute.lost",
    eventId: string,
    razorpayPaymentId: string | null,
    refundEntity: any,
    disputeEntity: any,
  ): Promise<{ ignored: boolean; reason?: string }> {
    if (!razorpayPaymentId) {
      return { ignored: true, reason: "Missing payment_id on reversal event" };
    }

    const topup = await this.prisma.walletTopup.findUnique({
      where: { razorpayPaymentId },
    });
    if (!topup) {
      return { ignored: true, reason: `Unknown razorpayPaymentId ${razorpayPaymentId}` };
    }

    const reversalId = String(refundEntity?.id || disputeEntity?.id || eventId);
    const rawAmount = Number(refundEntity?.amount ?? disputeEntity?.amount ?? topup.requestedAmountPaise);
    const reversalAmountPaise = Math.min(
      topup.requestedAmountPaise,
      Math.max(1, Number.isInteger(rawAmount) ? rawAmount : topup.requestedAmountPaise),
    );
    const nextStatus = eventType === "refund.processed" ? "refunded" : "disputed";

    let deficitBalancePaise: number | null = null;

    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "WalletTopup" WHERE "id" = ${topup.id} FOR UPDATE`;
      await tx.walletTopup.update({
        where: { id: topup.id },
        data: { status: nextStatus },
      });

      const debit = await this.wallets.applyInTransaction(tx, topup.walletId, {
        type: "debit",
        amountPaise: reversalAmountPaise,
        reason: `Razorpay ${eventType} (${reversalId})`,
        reference: reversalId,
        idempotencyKey: `rzp_rev:${reversalId}`,
        allowNegative: true,
        bypassMaxLimit: true,
      });

      if (debit.balancePaise < 0) {
        deficitBalancePaise = debit.balancePaise;
        await tx.brand.update({
          where: { id: topup.brandId },
          data: { status: "suspended" },
        });
      }
    });

    if (deficitBalancePaise !== null) {
      await notifyAdminAlert(
        this.logger,
        "RAZORPAY_REVERSAL_DEFICIT",
        {
          brandId: topup.brandId,
          walletId: topup.walletId,
          topupId: topup.id,
          eventType,
          reversalId,
          reversalAmountPaise,
          resultingBalancePaise: deficitBalancePaise,
          actionTaken: "brand_suspended",
        },
        "critical",
      );
    }

    return { ignored: false };
  }

  private async processDisputeWonWebhook(
    eventId: string,
    razorpayPaymentId: string | null,
    disputeEntity: any,
  ): Promise<{ ignored: boolean; reason?: string }> {
    if (!razorpayPaymentId) {
      return { ignored: true, reason: "Missing payment_id on dispute won event" };
    }
    const topup = await this.prisma.walletTopup.findUnique({
      where: { razorpayPaymentId },
    });
    if (!topup) {
      return { ignored: true, reason: `Unknown razorpayPaymentId ${razorpayPaymentId}` };
    }
    if (topup.status !== "disputed") {
      return { ignored: true, reason: `Top-up status is ${topup.status}, not disputed` };
    }

    const disputeId = String(disputeEntity?.id || eventId);
    const reversalEntry = await this.prisma.ledgerEntry?.findUnique?.({
      where: {
        walletId_idempotencyKey: {
          walletId: topup.walletId,
          idempotencyKey: `rzp_rev:${disputeId}`,
        },
      },
    });
    const creditPaise = reversalEntry?.amountPaise ?? topup.requestedAmountPaise;

    let resultingBalancePaise = 0;
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "WalletTopup" WHERE "id" = ${topup.id} FOR UPDATE`;
      await tx.walletTopup.update({
        where: { id: topup.id },
        data: { status: "captured" },
      });

      const credit = await this.wallets.applyInTransaction(tx, topup.walletId, {
        type: "credit",
        amountPaise: creditPaise,
        reason: `Razorpay dispute won (${disputeId})`,
        reference: disputeId,
        idempotencyKey: `rzp_rev_won:${disputeId}`,
        bypassMaxLimit: true,
      });
      resultingBalancePaise = credit.balancePaise;
    });

    await notifyAdminAlert(
      this.logger,
      "RAZORPAY_DISPUTE_WON",
      {
        brandId: topup.brandId,
        walletId: topup.walletId,
        topupId: topup.id,
        disputeId,
        creditedPaise: creditPaise,
        resultingBalancePaise,
      },
      "warn",
    );

    return { ignored: false };
  }

  private async markWebhookEvent(id: string, status: string, errorMessage?: string) {
    await this.prisma.paymentWebhookEvent.update({
      where: { id },
      data: {
        status,
        processedAt: status === "processed" || status === "ignored" ? new Date() : null,
        errorMessage: errorMessage ? errorMessage.slice(0, 500) : null,
      },
    });
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async scheduledSweepStuckTopups() {
    if (this.cronLock) {
      return this.cronLock.withLock("wallet:sweep_topups", 4 * 60_000, () =>
        this.sweepStuckTopups(),
      );
    }
    return this.sweepStuckTopups();
  }

  /**
   * Safety net: polls Razorpay every 5 minutes for top-ups still in created/attempted
   * after 5 minutes, settling any captured payments and expiring those unpaid past 48h.
   */
  async sweepStuckTopups() {
    if (!this.razorpay.isConfigured()) return { checked: 0, settled: 0, expired: 0 };

    const now = Date.now();
    const minAgeCutoff = new Date(now - FIVE_MINUTES_MS);
    const maxAgeCutoff = new Date(now - FORTY_EIGHT_HOURS_MS);

    let checked = 0;
    let settled = 0;
    let expired = 0;
    let cursorId: string | undefined;

    for (let page = 0; page < 5; page++) {
      const candidates = await this.prisma.walletTopup.findMany({
        where: {
          status: { in: ["created", "attempted"] },
          razorpayOrderId: { not: null },
          createdAt: { lt: minAgeCutoff },
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
        take: 100,
      });
      if (candidates.length === 0) break;
      checked += candidates.length;
      cursorId = candidates[candidates.length - 1].id;

      for (const topup of candidates) {
        if (!topup.razorpayOrderId) continue;
        try {
          const payments = await this.razorpay.fetchOrderPayments(topup.razorpayOrderId);
          const captured = payments.find(
            (p) =>
              p.status === "captured" &&
              p.amount === topup.payableAmountPaise &&
              String(p.currency || "").toUpperCase() === topup.currency,
          );
          if (captured) {
            await this.settleCapturedTopup(topup.id, captured.id);
            settled += 1;
            continue;
          }

          if (topup.createdAt < maxAgeCutoff) {
            await this.prisma.walletTopup.update({
              where: { id: topup.id },
              data: { status: "expired" },
            });
            expired += 1;
          }
        } catch (error) {
          this.logger.warn(
            `Top-up sweeper failed for ${topup.id}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      if (candidates.length < 100) break;
    }

    if (settled > 0 || expired > 0) {
      this.logger.log(
        `Top-up sweeper checked ${checked}: settled=${settled}, expired=${expired}`,
      );
    }

    return { checked, settled, expired };
  }
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}
