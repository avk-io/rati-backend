import { describe, it, expect, beforeEach, vi } from "vitest";
import { WalletService } from "./wallet.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { BadRequestException } from "@nestjs/common";

describe("WalletService", () => {
  let service: WalletService;
  let mockPrisma: any;

  beforeEach(() => {
    mockPrisma = {
      wallet: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      ledgerEntry: {
        findUnique: vi.fn(),
        findMany: vi.fn(),
        create: vi.fn(),
      },
      $queryRaw: vi.fn().mockResolvedValue([]),
      $transaction: vi.fn(async (cb: any) => cb(mockPrisma)),
    };
    service = new WalletService(mockPrisma as unknown as PrismaService);
  });

  it("returns the brand wallet balance in rupees for the brand API", async () => {
    mockPrisma.wallet.findUnique.mockResolvedValue({
      id: "w-1",
      brandId: "brand-1",
      balancePaise: 500_000,
    });
    expect(await service.getBalance("brand-1")).toBe(5000);
    expect(mockPrisma.wallet.findUnique).toHaveBeenCalledWith({ where: { brandId: "brand-1" } });
  });

  it("credits the wallet and writes an integer-paise ledger entry", async () => {
    mockPrisma.wallet.findUnique.mockResolvedValue({ id: "w-1", balancePaise: 5000 });
    mockPrisma.ledgerEntry.findUnique.mockResolvedValue(null);
    mockPrisma.ledgerEntry.create.mockResolvedValue({
      id: "l-1",
      type: "credit",
      amountPaise: 1000,
    });
    mockPrisma.wallet.update.mockResolvedValue({ id: "w-1", balancePaise: 6000 });

    const result = await service.credit("w-1", {
      amountPaise: 1000,
      reason: "UPI top-up",
      idempotencyKey: "credit-key-1",
    });

    expect(result.balancePaise).toBe(6000);
    expect(mockPrisma.ledgerEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        walletId: "w-1",
        type: "credit",
        amountPaise: 1000,
        idempotencyKey: "credit-key-1",
      }),
    });
    expect(mockPrisma.wallet.update).toHaveBeenCalledWith({
      where: { id: "w-1" },
      data: { balancePaise: 6000 },
    });
  });

  it("replays the same idempotency key without writing or double-crediting", async () => {
    mockPrisma.wallet.findUnique.mockResolvedValue({ id: "w-1", balancePaise: 6000 });
    mockPrisma.ledgerEntry.findUnique.mockResolvedValue({
      id: "l-1",
      type: "credit",
      amountPaise: 1000,
    });

    const result = await service.credit("w-1", {
      amountPaise: 1000,
      reason: "UPI top-up",
      idempotencyKey: "credit-key-1",
    });

    expect(result.idempotent).toBe(true);
    expect(result.balancePaise).toBe(6000);
    expect(mockPrisma.ledgerEntry.create).not.toHaveBeenCalled();
    expect(mockPrisma.wallet.update).not.toHaveBeenCalled();
  });

  it("rejects a non-positive amount", async () => {
    await expect(
      service.credit("w-1", {
        amountPaise: -500,
        reason: "Bad amount",
        idempotencyKey: "credit-key-2",
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it("rejects a debit that exceeds the balance", async () => {
    mockPrisma.wallet.findUnique.mockResolvedValue({ id: "w-1", balancePaise: 50 });
    mockPrisma.ledgerEntry.findUnique.mockResolvedValue(null);

    await expect(
      service.debit("w-1", {
        amountPaise: 100,
        reason: "Shipping deduction",
        idempotencyKey: "debit-key-1",
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it("debits the wallet when the balance is sufficient", async () => {
    mockPrisma.wallet.findUnique.mockResolvedValue({ id: "w-1", balancePaise: 1000 });
    mockPrisma.ledgerEntry.findUnique.mockResolvedValue(null);
    mockPrisma.ledgerEntry.create.mockResolvedValue({
      id: "l-2",
      type: "debit",
      amountPaise: 142,
    });
    mockPrisma.wallet.update.mockResolvedValue({ id: "w-1", balancePaise: 858 });

    const result = await service.debit("w-1", {
      amountPaise: 142,
      reason: "Shipping: RATI-123",
      idempotencyKey: "debit-key-2",
    });

    expect(result.entry.type).toBe("debit");
    expect(mockPrisma.wallet.update).toHaveBeenCalledWith({
      where: { id: "w-1" },
      data: { balancePaise: 858 },
    });
  });

  it("records an admin adjustment with its admin id", async () => {
    mockPrisma.wallet.findUnique.mockResolvedValue({
      id: "w-1",
      brandId: "brand-1",
      balancePaise: 1000,
    });
    mockPrisma.ledgerEntry.findUnique.mockResolvedValue(null);
    mockPrisma.ledgerEntry.create.mockResolvedValue({
      id: "l-3",
      type: "adjustment_credit",
      amountPaise: 1000,
    });
    mockPrisma.wallet.update.mockResolvedValue({ id: "w-1", balancePaise: 2000 });

    const result = await service.adjust("brand-1", {
      type: "adjustment_credit",
      amountPaise: 1000,
      reason: "Goodwill credit for delayed pickup",
      idempotencyKey: "adjust-key-1",
      adminId: "admin-1",
    });

    expect(result.balancePaise).toBe(2000);
    expect(mockPrisma.ledgerEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        walletId: "w-1",
        adminId: "admin-1",
        type: "adjustment_credit",
      }),
    });
  });
});
