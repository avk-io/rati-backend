import { Injectable, BadRequestException, ConflictException, Logger, NotFoundException, Optional } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import type { Prisma } from "@prisma/client";
import { CronLockService } from "../common/cron-lock.service";
import { notifyAdminAlert } from "../common/operational-alert";
import { PrismaService } from "../prisma/prisma.service";
import { walletMaxCreditPaise, walletMaxDebitPaise } from "../config/env";

export type LedgerType =
  | "credit"
  | "debit"
  | "refund"
  | "adjustment_credit"
  | "adjustment_debit";

const CREDIT_TYPES = new Set<LedgerType>(["credit", "refund", "adjustment_credit"]);
const VALID_TYPES = new Set<LedgerType>([
  "credit",
  "debit",
  "refund",
  "adjustment_credit",
  "adjustment_debit",
]);

export interface LedgerInput {
  type: LedgerType;
  amountPaise: number;
  reason: string;
  idempotencyKey: string;
  reference?: string | null;
  adminId?: string | null;
  allowNegative?: boolean;
  bypassMaxLimit?: boolean;
}

type Tx = Prisma.TransactionClient;

@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);

  constructor(
    private prisma: PrismaService,
    @Optional() private readonly cronLock?: CronLockService,
  ) {}

  async ensureWallet(brandId: string) {
    const existing = await this.prisma.wallet.findUnique({ where: { brandId } });
    if (existing) return existing;

    try {
      return await this.prisma.wallet.create({ data: { brandId, balancePaise: 0, heldPaise: 0 } });
    } catch (error: any) {
      if (error?.code === "P2002") {
        const raced = await this.prisma.wallet.findUnique({ where: { brandId } });
        if (raced) return raced;
      }
      throw error;
    }
  }

  async getWalletByBrand(brandId: string) {
    return this.ensureWallet(brandId);
  }

  /** Brand-facing API keeps its existing rupee number contract. */
  async getBalance(brandId: string) {
    const wallet = await this.ensureWallet(brandId);
    return wallet.balancePaise / 100;
  }

  async getSummary(brandId: string) {
    const wallet = await this.ensureWallet(brandId);
    const heldPaise = wallet.heldPaise ?? 0;
    const spendablePaise = wallet.balancePaise - heldPaise;
    return {
      walletId: wallet.id,
      balancePaise: wallet.balancePaise,
      heldPaise,
      spendablePaise,
      balanceRupees: wallet.balancePaise / 100,
      heldRupees: heldPaise / 100,
      spendableRupees: spendablePaise / 100,
    };
  }

  /** Brand-facing ledger shape is unchanged for the existing dashboard. */
  async getLedger(brandId: string) {
    const wallet = await this.ensureWallet(brandId);
    const entries = await this.prisma.ledgerEntry.findMany({
      where: { walletId: wallet.id },
      orderBy: { createdAt: "desc" },
      take: 200,
    });

    return entries.map((entry) => ({
      id: entry.id,
      type:
        entry.type === "adjustment_credit"
          ? "credit"
          : entry.type === "adjustment_debit"
            ? "debit"
            : entry.type,
      amount: entry.amountPaise / 100,
      description: entry.reason,
      reference: entry.reference,
      createdAt: entry.createdAt,
    }));
  }

  async adjust(
    brandId: string,
    input: {
      type: "adjustment_credit" | "adjustment_debit";
      amountPaise: number;
      reason: string;
      idempotencyKey: string;
      adminId: string;
    },
  ) {
    const wallet = await this.ensureWallet(brandId);
    return this.apply(wallet.id, {
      type: input.type,
      amountPaise: input.amountPaise,
      reason: input.reason,
      idempotencyKey: input.idempotencyKey,
      adminId: input.adminId,
    });
  }

  async credit(
    walletId: string,
    input: Omit<LedgerInput, "type"> & { type?: "credit" | "refund" | "adjustment_credit" },
  ) {
    return this.apply(walletId, {
      ...input,
      type: input.type || "credit",
    });
  }

  async debit(
    walletId: string,
    input: Omit<LedgerInput, "type"> & { type?: "debit" | "adjustment_debit" },
  ) {
    return this.apply(walletId, {
      ...input,
      type: input.type || "debit",
    });
  }

  /**
   * Applies one immutable ledger entry and updates the cached balance inside a
   * serializable transaction. The wallet row is locked first, so concurrent
   * debits cannot both read the same balance.
   */
  async apply(walletId: string, input: LedgerInput) {
    try {
      return await this.prisma.$transaction((tx) => this.applyInTransaction(tx, walletId, input));
    } catch (error: any) {
      if (error?.code === "P2002") {
        const existing = await this.findByKey(walletId, input.idempotencyKey);
        if (existing) {
          this.assertSameReplay(existing, input);
          const wallet = await this.prisma.wallet.findUnique({ where: { id: walletId } });
          return {
            entry: existing,
            balancePaise: wallet?.balancePaise ?? 0,
            idempotent: true,
          };
        }
      }
      throw error;
    }
  }

  /** Used by Ship Now so the debit and shipment commit atomically. */
  async applyInTransaction(tx: Tx, walletId: string, input: LedgerInput) {
    if (!VALID_TYPES.has(input.type)) {
      throw new BadRequestException("Invalid ledger entry type");
    }
    if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) {
      throw new BadRequestException("amountPaise must be a positive integer");
    }
    if (!input.reason || input.reason.trim().length < 3) {
      throw new BadRequestException("reason is required");
    }
    if (!input.idempotencyKey || input.idempotencyKey.trim().length < 8) {
      throw new BadRequestException("idempotencyKey is required");
    }

    await tx.$queryRaw`SELECT "id" FROM "Wallet" WHERE "id" = ${walletId} FOR UPDATE`;
    const wallet = await tx.wallet.findUnique({ where: { id: walletId } });
    if (!wallet) throw new NotFoundException("Wallet not found");

    const existing = await tx.ledgerEntry.findUnique({
      where: { walletId_idempotencyKey: { walletId, idempotencyKey: input.idempotencyKey } },
    });
    if (existing) {
      this.assertSameReplay(existing, input);
      return { entry: existing, balancePaise: wallet.balancePaise, idempotent: true };
    }

    const isCredit = CREDIT_TYPES.has(input.type);
    const max = isCredit ? walletMaxCreditPaise() : walletMaxDebitPaise();
    if (!input.bypassMaxLimit && input.amountPaise > max) {
      throw new BadRequestException(
        `${input.type} amount exceeds the configured maximum of ${max} paise`,
      );
    }

    const nextBalance = isCredit
      ? wallet.balancePaise + input.amountPaise
      : wallet.balancePaise - input.amountPaise;
    const heldPaise = wallet.heldPaise ?? 0;

    if (!isCredit && !input.allowNegative) {
      if (nextBalance < 0) {
        throw new BadRequestException(
          `Insufficient wallet balance: ${wallet.balancePaise} paise. Attempted debit: ${input.amountPaise} paise.`,
        );
      }
      if (nextBalance - heldPaise < 0) {
        const spendable = wallet.balancePaise - heldPaise;
        throw new BadRequestException(
          `Insufficient spendable wallet balance: ${spendable} paise (${heldPaise} paise held). Attempted debit: ${input.amountPaise} paise.`,
        );
      }
    }

    const entry = await tx.ledgerEntry.create({
      data: {
        walletId,
        adminId: input.adminId || null,
        type: input.type,
        amountPaise: input.amountPaise,
        reason: input.reason.trim().slice(0, 500),
        reference: input.reference ? String(input.reference).slice(0, 200) : null,
        idempotencyKey: input.idempotencyKey.trim().slice(0, 200),
      },
    });

    await tx.wallet.update({
      where: { id: walletId },
      data: { balancePaise: nextBalance },
    });

    return { entry, balancePaise: nextBalance, idempotent: false };
  }

  private async findByKey(walletId: string, idempotencyKey: string) {
    return this.prisma.ledgerEntry.findUnique({
      where: { walletId_idempotencyKey: { walletId, idempotencyKey } },
    });
  }

  private assertSameReplay(
    existing: { type: string; amountPaise: number },
    input: { type: string; amountPaise: number },
  ) {
    if (existing.type !== input.type || existing.amountPaise !== input.amountPaise) {
      throw new ConflictException(
        "This idempotency key was already used with different ledger parameters",
      );
    }
  }

  /**
   * Reserves spendable funds for a pending courier booking without holding a
   * PostgreSQL row lock across the external HTTP call.
   */
  async createHoldInTransaction(
    tx: Tx,
    walletId: string,
    input: { bookingAttemptId: string; amountPaise: number; expiresAt: Date },
  ) {
    if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) {
      throw new BadRequestException("Hold amountPaise must be a positive integer");
    }

    await tx.$queryRaw`SELECT "id" FROM "Wallet" WHERE "id" = ${walletId} FOR UPDATE`;
    const wallet = await tx.wallet.findUnique({ where: { id: walletId } });
    if (!wallet) throw new NotFoundException("Wallet not found");

    const existing = await tx.walletHold.findUnique({
      where: { bookingAttemptId: input.bookingAttemptId },
    });
    if (existing) {
      if (existing.status === "active" && existing.amountPaise === input.amountPaise) {
        return {
          hold: existing,
          heldPaise: wallet.heldPaise ?? 0,
          spendablePaise: wallet.balancePaise - (wallet.heldPaise ?? 0),
          idempotent: true,
        };
      }
      throw new ConflictException("A wallet hold already exists for this booking attempt");
    }

    const currentHeld = wallet.heldPaise ?? 0;
    const spendable = wallet.balancePaise - currentHeld;
    if (spendable < input.amountPaise) {
      throw new BadRequestException({
        code: "INSUFFICIENT_WALLET_BALANCE",
        message: `Insufficient wallet balance. Required ${input.amountPaise} paise, available ${spendable} paise.`,
      });
    }

    const hold = await tx.walletHold.create({
      data: {
        walletId,
        bookingAttemptId: input.bookingAttemptId,
        amountPaise: input.amountPaise,
        status: "active",
        expiresAt: input.expiresAt,
      },
    });

    const nextHeld = currentHeld + input.amountPaise;
    await tx.wallet.update({
      where: { id: walletId },
      data: { heldPaise: nextHeld },
    });

    return {
      hold,
      heldPaise: nextHeld,
      spendablePaise: wallet.balancePaise - nextHeld,
      idempotent: false,
    };
  }

  /** Marks an active hold as captured and decrements Wallet.heldPaise atomically. */
  async captureHoldInTransaction(tx: Tx, bookingAttemptId: string) {
    const existing = await tx.walletHold.findUnique({ where: { bookingAttemptId } });
    if (!existing) return null;

    await tx.$queryRaw`SELECT "id" FROM "Wallet" WHERE "id" = ${existing.walletId} FOR UPDATE`;
    const hold = await tx.walletHold.findUnique({ where: { id: existing.id } });
    if (!hold) return null;

    if (hold.status === "captured") {
      return { hold, alreadySettled: true };
    }
    if (hold.status !== "active") {
      throw new ConflictException(`Cannot capture wallet hold in status ${hold.status}`);
    }

    const wallet = await tx.wallet.findUnique({ where: { id: hold.walletId } });
    if (!wallet) throw new NotFoundException("Wallet not found");

    const updatedHold = await tx.walletHold.update({
      where: { id: hold.id },
      data: { status: "captured" },
    });

    const nextHeld = Math.max(0, (wallet.heldPaise ?? 0) - hold.amountPaise);
    await tx.wallet.update({
      where: { id: wallet.id },
      data: { heldPaise: nextHeld },
    });

    return { hold: updatedHold, alreadySettled: false };
  }

  /** Releases an active hold when a courier booking fails or is confirmed absent. */
  async releaseHoldInTransaction(tx: Tx, bookingAttemptId: string) {
    const existing = await tx.walletHold.findUnique({ where: { bookingAttemptId } });
    if (!existing) return null;

    await tx.$queryRaw`SELECT "id" FROM "Wallet" WHERE "id" = ${existing.walletId} FOR UPDATE`;
    const hold = await tx.walletHold.findUnique({ where: { id: existing.id } });
    if (!hold) return null;

    if (hold.status === "released") {
      return { hold, alreadySettled: true };
    }
    if (hold.status === "captured") {
      return { hold, alreadyCaptured: true };
    }

    const wallet = await tx.wallet.findUnique({ where: { id: hold.walletId } });
    if (!wallet) throw new NotFoundException("Wallet not found");

    const updatedHold = await tx.walletHold.update({
      where: { id: hold.id },
      data: { status: "released" },
    });

    const nextHeld = Math.max(0, (wallet.heldPaise ?? 0) - hold.amountPaise);
    await tx.wallet.update({
      where: { id: wallet.id },
      data: { heldPaise: nextHeld },
    });

    return { hold: updatedHold, alreadySettled: false };
  }

  /**
   * Nightly invariant check across all four financial guarantees:
   *  1. Wallet.balancePaise === SUM(signed LedgerEntry)
   *  2. Wallet.heldPaise === SUM(active WalletHold)
   *  3. CourierAccount.balancePaise === SUM(signed CourierLedgerEntry)
   *  4. Every captured WalletTopup has a matching "rzp:<paymentId>" LedgerEntry
   * Mismatches are logged loudly and never repaired silently.
   */
  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  async scheduledReconcileAll() {
    if (this.cronLock) {
      return this.cronLock.withLock("wallet:reconcile_all", 10 * 60_000, () => this.reconcileAll());
    }
    return this.reconcileAll();
  }

  async reconcileAll() {
    const [rows, holdRows, courierRows, missingTopupRows] = await Promise.all([
      this.prisma.$queryRaw<Array<{ id: string; cached: number; ledger: number }>>`
        SELECT w."id" AS id,
               w."balancePaise" AS cached,
               COALESCE(SUM(
                 CASE
                   WHEN le."type" IN ('credit', 'refund', 'adjustment_credit')
                     THEN le."amountPaise"
                   ELSE -le."amountPaise"
                 END
               ), 0)::int AS ledger
        FROM "Wallet" w
        LEFT JOIN "LedgerEntry" le ON le."walletId" = w."id"
        GROUP BY w."id", w."balancePaise"
      `,
      this.prisma.$queryRaw<Array<{ id: string; held: number; activeHolds: number }>>`
        SELECT w."id" AS id,
               w."heldPaise" AS held,
               COALESCE(SUM(wh."amountPaise"), 0)::int AS "activeHolds"
        FROM "Wallet" w
        LEFT JOIN "WalletHold" wh ON wh."walletId" = w."id" AND wh."status" = 'active'
        GROUP BY w."id", w."heldPaise"
      `,
      this.prisma.$queryRaw<Array<{ id: string; provider: string; cached: number; ledger: number }>>`
        SELECT ca."id" AS id,
               ca."provider" AS provider,
               ca."balancePaise" AS cached,
               COALESCE(SUM(
                 CASE
                   WHEN cle."type" IN ('topup', 'shipment_refund', 'adjustment_credit')
                     THEN cle."amountPaise"
                   ELSE -cle."amountPaise"
                 END
               ), 0)::int AS ledger
        FROM "CourierAccount" ca
        LEFT JOIN "CourierLedgerEntry" cle ON cle."courierAccountId" = ca."id"
        GROUP BY ca."id", ca."provider", ca."balancePaise"
      `,
      this.prisma.$queryRaw<
        Array<{ topupId: string; walletId: string; razorpayPaymentId: string | null }>
      >`
        SELECT wt."id" AS "topupId",
               wt."walletId" AS "walletId",
               wt."razorpayPaymentId" AS "razorpayPaymentId"
        FROM "WalletTopup" wt
        LEFT JOIN "LedgerEntry" le
          ON le."walletId" = wt."walletId"
         AND le."idempotencyKey" = ('rzp:' || wt."razorpayPaymentId")
        WHERE wt."status" = 'captured'
          AND (wt."razorpayPaymentId" IS NULL OR le."id" IS NULL)
      `,
    ]);

    const mismatches = rows.filter((row) => Number(row.cached) !== Number(row.ledger));
    const holdMismatches = holdRows.filter((row) => Number(row.held) !== Number(row.activeHolds));
    const courierPoolMismatches = courierRows.filter(
      (row) => Number(row.cached) !== Number(row.ledger),
    );

    for (const row of mismatches) {
      this.logger.error(
        `Wallet ${row.id} balance mismatch: cached=${row.cached} ledger=${row.ledger}`,
      );
    }
    for (const row of holdMismatches) {
      this.logger.error(
        `Wallet ${row.id} heldPaise mismatch: cached=${row.held} activeHolds=${row.activeHolds}`,
      );
    }
    for (const row of courierPoolMismatches) {
      this.logger.error(
        `CourierAccount ${row.provider} (${row.id}) balance mismatch: cached=${row.cached} ledger=${row.ledger}`,
      );
    }
    for (const row of missingTopupRows) {
      this.logger.error(
        `Captured WalletTopup ${row.topupId} (wallet=${row.walletId}) missing ledger entry rzp:${row.razorpayPaymentId}`,
      );
    }

    if (
      mismatches.length === 0 &&
      holdMismatches.length === 0 &&
      courierPoolMismatches.length === 0 &&
      missingTopupRows.length === 0
    ) {
      this.logger.log(
        `Reconciliation passed: ${rows.length} wallets, ${courierRows.length} courier accounts`,
      );
    } else {
      await notifyAdminAlert(
        this.logger,
        "FINANCIAL_RECONCILIATION_MISMATCH",
        {
          walletMismatches: mismatches.length,
          holdMismatches: holdMismatches.length,
          courierPoolMismatches: courierPoolMismatches.length,
          missingTopupCredits: missingTopupRows.length,
        },
        "critical",
      );
    }

    return {
      checked: rows.length,
      mismatches,
      holdMismatches,
      courierChecked: courierRows.length,
      courierPoolMismatches,
      missingTopupCredits: missingTopupRows,
    };
  }

  async reconcileWallet(walletId: string) {
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; cached: number; ledger: number }>
    >`
      SELECT w."id" AS id,
             w."balancePaise" AS cached,
             COALESCE(SUM(
               CASE
                 WHEN le."type" IN ('credit', 'refund', 'adjustment_credit')
                   THEN le."amountPaise"
                 ELSE -le."amountPaise"
               END
             ), 0)::int AS ledger
      FROM "Wallet" w
      LEFT JOIN "LedgerEntry" le ON le."walletId" = w."id"
      WHERE w."id" = ${walletId}
      GROUP BY w."id", w."balancePaise"
    `;
    const row = rows[0];
    if (!row) throw new NotFoundException("Wallet not found");
    return {
      walletId: row.id,
      cachedBalancePaise: Number(row.cached),
      ledgerBalancePaise: Number(row.ledger),
      ok: Number(row.cached) === Number(row.ledger),
    };
  }
}
