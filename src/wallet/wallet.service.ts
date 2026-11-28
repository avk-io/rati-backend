import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import type { Prisma } from "@prisma/client";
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
}

type Tx = Prisma.TransactionClient;

@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);

  constructor(private prisma: PrismaService) {}

  async ensureWallet(brandId: string) {
    const existing = await this.prisma.wallet.findUnique({ where: { brandId } });
    if (existing) return existing;

    try {
      return await this.prisma.wallet.create({ data: { brandId, balancePaise: 0 } });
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
    if (input.amountPaise > max) {
      throw new BadRequestException(
        `${input.type} amount exceeds the configured maximum of ${max} paise`,
      );
    }

    const nextBalance = isCredit
      ? wallet.balancePaise + input.amountPaise
      : wallet.balancePaise - input.amountPaise;

    if (nextBalance < 0) {
      throw new BadRequestException(
        `Insufficient wallet balance: ${wallet.balancePaise} paise. Attempted debit: ${input.amountPaise} paise.`,
      );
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
   * Nightly invariant check: cached balance must equal the signed ledger sum.
   * A mismatch is logged loudly; it is never repaired silently.
   */
  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  async reconcileAll() {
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
      GROUP BY w."id", w."balancePaise"
    `;

    const mismatches = rows.filter((row) => Number(row.cached) !== Number(row.ledger));
    if (mismatches.length > 0) {
      for (const row of mismatches) {
        this.logger.error(
          `Wallet ${row.id} balance mismatch: cached=${row.cached} ledger=${row.ledger}`,
        );
      }
    } else {
      this.logger.log(`Wallet reconciliation passed for ${rows.length} wallets`);
    }
    return { checked: rows.length, mismatches };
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
