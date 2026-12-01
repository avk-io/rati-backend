import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { dtdcConfig, dtdcPoolEnforced } from "../config/env";
import { notifyAdminAlert } from "../common/operational-alert";
import { PrismaService } from "../prisma/prisma.service";

export type CourierLedgerType =
  | "topup"
  | "shipment_cost"
  | "shipment_refund"
  | "rto_cost"
  | "adjustment_credit"
  | "adjustment_debit";

const COURIER_CREDIT_TYPES = new Set<CourierLedgerType>([
  "topup",
  "shipment_refund",
  "adjustment_credit",
]);

const VALID_COURIER_TYPES = new Set<CourierLedgerType>([
  "topup",
  "shipment_cost",
  "shipment_refund",
  "rto_cost",
  "adjustment_credit",
  "adjustment_debit",
]);

export interface CourierLedgerInput {
  type: CourierLedgerType;
  amountPaise: number;
  reason: string;
  idempotencyKey: string;
  reference?: string | null;
  adminId?: string | null;
  shipmentId?: string | null;
  brandChargedPaise?: number | null;
  updateLastSyncedAt?: boolean;
}

type Tx = Prisma.TransactionClient;

@Injectable()
export class CourierPoolService {
  private readonly logger = new Logger(CourierPoolService.name);

  constructor(private readonly prisma: PrismaService) {}

  async ensureAccount(provider = "dtdc", tx?: Tx) {
    const client = tx ?? this.prisma;
    const existing = await client.courierAccount.findUnique({ where: { provider } });
    if (existing) return existing;

    const cfg = dtdcConfig();
    try {
      return await client.courierAccount.create({
        data: {
          provider,
          displayName: provider === "dtdc" ? "DTDC Universal Account" : provider.toUpperCase(),
          balancePaise: 0,
          lowBalanceThresholdPaise: cfg.lowBalanceThresholdPaise,
          criticalStopThresholdPaise: cfg.criticalStopThresholdPaise,
        },
      });
    } catch (error: any) {
      if (error?.code === "P2002") {
        const raced = await client.courierAccount.findUnique({ where: { provider } });
        if (raced) return raced;
      }
      throw error;
    }
  }

  /**
   * Circuit breaker before external booking calls: refuses new bookings when the
   * wholesale DTDC pool is below criticalStopThresholdPaise (when pool tracking is enforced).
   */
  async assertBookingAllowed(provider = "dtdc"): Promise<void> {
    if (provider !== "dtdc") return;

    const enforced = dtdcPoolEnforced();
    const account = await this.prisma.courierAccount.findUnique({ where: { provider } });
    if (!account) {
      if (!enforced) return;
      const created = await this.ensureAccount(provider);
      await this.evaluateAccountThresholds(created, enforced);
      return;
    }

    await this.evaluateAccountThresholds(account, enforced);
  }

  private async evaluateAccountThresholds(
    account: {
      provider: string;
      balancePaise: number;
      lowBalanceThresholdPaise: number;
      criticalStopThresholdPaise: number;
    },
    enforced: boolean,
  ) {
    if (account.balancePaise < account.criticalStopThresholdPaise) {
      if (enforced) {
        await notifyAdminAlert(
          this.logger,
          "DTDC_POOL_CRITICAL_STOP",
          {
            provider: account.provider,
            balancePaise: account.balancePaise,
            criticalStopThresholdPaise: account.criticalStopThresholdPaise,
          },
          "critical",
        );
        throw new ServiceUnavailableException("Shipping partner temporarily unavailable");
      }
    } else if (account.balancePaise < account.lowBalanceThresholdPaise) {
      await notifyAdminAlert(
        this.logger,
        "DTDC_POOL_LOW_BALANCE",
        {
          provider: account.provider,
          balancePaise: account.balancePaise,
          lowBalanceThresholdPaise: account.lowBalanceThresholdPaise,
        },
        "warn",
      );
    }
  }

  async apply(provider: string, input: CourierLedgerInput) {
    try {
      return await this.prisma.$transaction((tx) =>
        this.applyInTransaction(tx, provider, input),
      );
    } catch (error: any) {
      if (error?.code === "P2002") {
        const account = await this.prisma.courierAccount.findUnique({ where: { provider } });
        if (account) {
          const existing = await this.prisma.courierLedgerEntry.findUnique({
            where: {
              courierAccountId_idempotencyKey: {
                courierAccountId: account.id,
                idempotencyKey: input.idempotencyKey,
              },
            },
          });
          if (existing) {
            this.assertSameReplay(existing, input);
            return {
              entry: existing,
              balancePaise: account.balancePaise,
              idempotent: true,
            };
          }
        }
      }
      throw error;
    }
  }

  async applyInTransaction(tx: Tx, provider: string, input: CourierLedgerInput) {
    if (!VALID_COURIER_TYPES.has(input.type)) {
      throw new BadRequestException("Invalid courier ledger entry type");
    }
    if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) {
      throw new BadRequestException("amountPaise must be a positive integer");
    }
    if (!input.reason || input.reason.trim().length < 3) {
      throw new BadRequestException("reason is required");
    }
    if (!input.idempotencyKey || input.idempotencyKey.trim().length < 4) {
      throw new BadRequestException("idempotencyKey is required");
    }

    const ensured = await this.ensureAccount(provider, tx);
    await tx.$queryRaw`SELECT "id" FROM "CourierAccount" WHERE "id" = ${ensured.id} FOR UPDATE`;
    const account = await tx.courierAccount.findUnique({ where: { id: ensured.id } });
    if (!account) throw new BadRequestException("Courier account not found");

    const idempotencyKey = input.idempotencyKey.trim().slice(0, 200);
    const existing = await tx.courierLedgerEntry.findUnique({
      where: {
        courierAccountId_idempotencyKey: {
          courierAccountId: account.id,
          idempotencyKey,
        },
      },
    });
    if (existing) {
      this.assertSameReplay(existing, input);
      return { entry: existing, balancePaise: account.balancePaise, idempotent: true };
    }

    const isCredit = COURIER_CREDIT_TYPES.has(input.type);
    const nextBalance = isCredit
      ? account.balancePaise + input.amountPaise
      : account.balancePaise - input.amountPaise;

    const entry = await tx.courierLedgerEntry.create({
      data: {
        courierAccountId: account.id,
        adminId: input.adminId || null,
        type: input.type,
        amountPaise: input.amountPaise,
        brandChargedPaise: input.brandChargedPaise ?? null,
        shipmentId: input.shipmentId ?? null,
        reference: input.reference ? String(input.reference).slice(0, 200) : null,
        reason: input.reason.trim().slice(0, 500),
        idempotencyKey,
      },
    });

    await tx.courierAccount.update({
      where: { id: account.id },
      data: {
        balancePaise: nextBalance,
        ...(input.updateLastSyncedAt ? { lastSyncedAt: new Date() } : {}),
      },
    });

    return { entry, balancePaise: nextBalance, idempotent: false };
  }

  private assertSameReplay(
    existing: { type: string; amountPaise: number },
    input: { type: string; amountPaise: number },
  ) {
    if (existing.type !== input.type || existing.amountPaise !== input.amountPaise) {
      throw new ConflictException(
        "This idempotency key was already used with different courier ledger parameters",
      );
    }
  }

  async getOverview(provider = "dtdc") {
    const account = await this.ensureAccount(provider);
    const now = new Date();
    const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

    const [
      walletSums,
      topupsToday,
      topupsMonth,
      marginRows,
      recentLedger,
    ] = await Promise.all([
      this.prisma.wallet.aggregate({
        _sum: { balancePaise: true, heldPaise: true },
      }),
      this.prisma.walletTopup.aggregate({
        where: { status: "captured", capturedAt: { gte: todayStart } },
        _sum: { requestedAmountPaise: true, payableAmountPaise: true },
        _count: { _all: true },
      }),
      this.prisma.walletTopup.aggregate({
        where: { status: "captured", capturedAt: { gte: monthStart } },
        _sum: { requestedAmountPaise: true, payableAmountPaise: true },
        _count: { _all: true },
      }),
      this.prisma.$queryRaw<
        Array<{
          shipmentCount: number;
          totalBrandChargedPaise: bigint;
          totalWholesaleCostPaise: bigint;
        }>
      >`
        SELECT
          COUNT(*)::int AS "shipmentCount",
          COALESCE(SUM("quotedAmountPaise"), 0)::bigint AS "totalBrandChargedPaise",
          COALESCE(SUM("wholesaleCostPaise"), 0)::bigint AS "totalWholesaleCostPaise"
        FROM "Shipment"
        WHERE "provider" = ${provider}
          AND "status" <> 'Cancelled'
          AND "wholesaleCostPaise" IS NOT NULL
      `,
      this.prisma.courierLedgerEntry.findMany({
        where: { courierAccountId: account.id },
        orderBy: { createdAt: "desc" },
        take: 25,
        include: { admin: { select: { id: true, email: true } } },
      }),
    ]);

    const marginRow = marginRows[0];
    const totalBrandChargedPaise = Number(marginRow?.totalBrandChargedPaise ?? 0);
    const totalWholesaleCostPaise = Number(marginRow?.totalWholesaleCostPaise ?? 0);
    const totalMarginPaise = totalBrandChargedPaise - totalWholesaleCostPaise;

    const poolStatus =
      account.balancePaise < account.criticalStopThresholdPaise
        ? "critical"
        : account.balancePaise < account.lowBalanceThresholdPaise
          ? "low"
          : "healthy";

    return {
      account: {
        id: account.id,
        provider: account.provider,
        displayName: account.displayName,
        balancePaise: account.balancePaise,
        lowBalanceThresholdPaise: account.lowBalanceThresholdPaise,
        criticalStopThresholdPaise: account.criticalStopThresholdPaise,
        status: poolStatus,
        poolEnforced: dtdcPoolEnforced(),
        lastSyncedAt: account.lastSyncedAt,
        updatedAt: account.updatedAt,
      },
      alerts: {
        lowBalance: poolStatus === "low" || poolStatus === "critical",
        criticalStop: poolStatus === "critical",
      },
      brandWallets: {
        totalLiabilitiesPaise: walletSums._sum.balancePaise ?? 0,
        totalActiveHoldsPaise: walletSums._sum.heldPaise ?? 0,
      },
      razorpayTopups: {
        settledTodayPaise: topupsToday._sum.requestedAmountPaise ?? 0,
        settledTodayPayablePaise: topupsToday._sum.payableAmountPaise ?? 0,
        settledTodayCount: topupsToday._count._all,
        settledMonthPaise: topupsMonth._sum.requestedAmountPaise ?? 0,
        settledMonthPayablePaise: topupsMonth._sum.payableAmountPaise ?? 0,
        settledMonthCount: topupsMonth._count._all,
      },
      grossMargin: {
        shipmentCount: Number(marginRow?.shipmentCount ?? 0),
        totalBrandChargedPaise,
        totalWholesaleCostPaise,
        totalMarginPaise,
      },
      recentLedger: recentLedger.map((entry) => ({
        id: entry.id,
        type: entry.type,
        amountPaise: entry.amountPaise,
        brandChargedPaise: entry.brandChargedPaise,
        shipmentId: entry.shipmentId,
        reference: entry.reference,
        reason: entry.reason,
        idempotencyKey: entry.idempotencyKey,
        adminEmail: entry.admin?.email ?? null,
        createdAt: entry.createdAt,
      })),
    };
  }

  async recordTopup(input: {
    provider?: string;
    amountPaise: number;
    utrOrReference: string;
    reason: string;
    idempotencyKey: string;
    adminId: string;
  }) {
    const provider = input.provider ?? "dtdc";
    return this.apply(provider, {
      type: "topup",
      amountPaise: input.amountPaise,
      reference: input.utrOrReference,
      reason: input.reason,
      idempotencyKey: input.idempotencyKey,
      adminId: input.adminId,
    });
  }

  async reconcileOrAdjust(input: {
    provider?: string;
    type?: "credit" | "debit";
    amountPaise?: number;
    actualBalancePaise?: number;
    reference?: string | null;
    reason: string;
    idempotencyKey: string;
    adminId: string;
    lowBalanceThresholdPaise?: number;
    criticalStopThresholdPaise?: number;
  }) {
    const provider = input.provider ?? "dtdc";

    return this.prisma.$transaction(async (tx) => {
      const ensured = await this.ensureAccount(provider, tx);
      await tx.$queryRaw`SELECT "id" FROM "CourierAccount" WHERE "id" = ${ensured.id} FOR UPDATE`;
      const account = await tx.courierAccount.findUnique({ where: { id: ensured.id } });
      if (!account) throw new BadRequestException("Courier account not found");

      if (
        input.lowBalanceThresholdPaise !== undefined ||
        input.criticalStopThresholdPaise !== undefined
      ) {
        const nextLow = input.lowBalanceThresholdPaise ?? account.lowBalanceThresholdPaise;
        const nextCritical =
          input.criticalStopThresholdPaise ?? account.criticalStopThresholdPaise;
        if (nextCritical > nextLow) {
          throw new BadRequestException(
            "criticalStopThresholdPaise cannot exceed lowBalanceThresholdPaise",
          );
        }
        await tx.courierAccount.update({
          where: { id: account.id },
          data: {
            lowBalanceThresholdPaise: nextLow,
            criticalStopThresholdPaise: nextCritical,
          },
        });
      }

      if (input.actualBalancePaise !== undefined) {
        const diff = input.actualBalancePaise - account.balancePaise;
        if (diff === 0) {
          await tx.courierAccount.update({
            where: { id: account.id },
            data: { lastSyncedAt: new Date() },
          });
          return {
            balancePaise: account.balancePaise,
            adjustmentPaise: 0,
            idempotent: false,
            entry: null,
          };
        }
        const result = await this.applyInTransaction(tx, provider, {
          type: diff > 0 ? "adjustment_credit" : "adjustment_debit",
          amountPaise: Math.abs(diff),
          reference: input.reference ?? null,
          reason: input.reason,
          idempotencyKey: input.idempotencyKey,
          adminId: input.adminId,
          updateLastSyncedAt: true,
        });
        return {
          ...result,
          adjustmentPaise: diff,
        };
      }

      if (input.type && input.amountPaise) {
        return this.applyInTransaction(tx, provider, {
          type: input.type === "credit" ? "adjustment_credit" : "adjustment_debit",
          amountPaise: input.amountPaise,
          reference: input.reference ?? null,
          reason: input.reason,
          idempotencyKey: input.idempotencyKey,
          adminId: input.adminId,
          updateLastSyncedAt: true,
        });
      }

      const refreshed = await tx.courierAccount.findUnique({ where: { id: account.id } });
      return {
        balancePaise: refreshed?.balancePaise ?? account.balancePaise,
        adjustmentPaise: 0,
        idempotent: false,
        entry: null,
      };
    });
  }
}
