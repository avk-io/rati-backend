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
      walletHold: {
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

  it("reserves, captures, and releases wallet holds while protecting heldPaise from concurrent debits", async () => {
    mockPrisma.wallet.findUnique.mockResolvedValue({
      id: "w-1",
      balancePaise: 10_000,
      heldPaise: 4_000,
    });
    mockPrisma.walletHold.findUnique.mockResolvedValue(null);
    mockPrisma.walletHold.create.mockResolvedValue({
      id: "hold-1",
      walletId: "w-1",
      bookingAttemptId: "attempt-1",
      amountPaise: 5_000,
      status: "active",
    });

    const created = await service.createHoldInTransaction(mockPrisma, "w-1", {
      bookingAttemptId: "attempt-1",
      amountPaise: 5_000,
      expiresAt: new Date("2026-12-01T12:30:00Z"),
    });
    expect(created.heldPaise).toBe(9_000);
    expect(created.spendablePaise).toBe(1_000);

    // A second concurrent hold exceeding spendable balance fails
    mockPrisma.wallet.findUnique.mockResolvedValue({
      id: "w-1",
      balancePaise: 10_000,
      heldPaise: 9_000,
    });
    await expect(
      service.createHoldInTransaction(mockPrisma, "w-1", {
        bookingAttemptId: "attempt-2",
        amountPaise: 2_000,
        expiresAt: new Date("2026-12-01T12:30:00Z"),
      }),
    ).rejects.toThrow(BadRequestException);

    // Capturing decrements heldPaise
    mockPrisma.walletHold.findUnique.mockResolvedValue({
      id: "hold-1",
      walletId: "w-1",
      bookingAttemptId: "attempt-1",
      amountPaise: 5_000,
      status: "active",
    });
    mockPrisma.walletHold.update.mockResolvedValue({
      id: "hold-1",
      status: "captured",
      amountPaise: 5_000,
    });
    await service.captureHoldInTransaction(mockPrisma, "attempt-1");
    expect(mockPrisma.wallet.update).toHaveBeenCalledWith({
      where: { id: "w-1" },
      data: { heldPaise: 4_000 },
    });

    // Releasing decrements heldPaise
    mockPrisma.walletHold.update.mockResolvedValue({
      id: "hold-1",
      status: "released",
      amountPaise: 5_000,
    });
    await service.releaseHoldInTransaction(mockPrisma, "attempt-1");
    expect(mockPrisma.walletHold.update).toHaveBeenCalledWith({
      where: { id: "hold-1" },
      data: { status: "released" },
    });
  });

  it("allows forced negative debit for chargeback/RTO recovery only when allowNegative is true", async () => {
    mockPrisma.wallet.findUnique.mockResolvedValue({ id: "w-1", balancePaise: 500, heldPaise: 0 });
    mockPrisma.ledgerEntry.findUnique.mockResolvedValue(null);
    mockPrisma.ledgerEntry.create.mockResolvedValue({ id: "l-4", type: "debit", amountPaise: 2000 });

    const res = await service.applyInTransaction(mockPrisma, "w-1", {
      type: "debit",
      amountPaise: 2000,
      reason: "Razorpay dispute reversal",
      idempotencyKey: "rzp_rev:disp_1",
      allowNegative: true,
    });

    expect(res.balancePaise).toBe(-1500);
    expect(mockPrisma.wallet.update).toHaveBeenCalledWith({
      where: { id: "w-1" },
      data: { balancePaise: -1500 },
    });
  });

  it("enforces max debit limit normally but allows bypassMaxLimit for reversals", async () => {
    process.env.WALLET_MAX_DEBIT_PAISE = "1000";
    try {
      mockPrisma.wallet.findUnique.mockResolvedValue({ id: "w-1", balancePaise: 5000, heldPaise: 0 });
      mockPrisma.ledgerEntry.findUnique.mockResolvedValue(null);
      mockPrisma.ledgerEntry.create.mockResolvedValue({ id: "l-5", type: "debit", amountPaise: 2500 });

      await expect(
        service.applyInTransaction(mockPrisma, "w-1", {
          type: "debit",
          amountPaise: 2500,
          reason: "Normal debit",
          idempotencyKey: "debit-over-max",
        }),
      ).rejects.toThrow(BadRequestException);

      const res = await service.applyInTransaction(mockPrisma, "w-1", {
        type: "debit",
        amountPaise: 2500,
        reason: "Razorpay reversal",
        idempotencyKey: "rzp_rev:disp_big",
        allowNegative: true,
        bypassMaxLimit: true,
      });
      expect(res.balancePaise).toBe(2500);
    } finally {
      delete process.env.WALLET_MAX_DEBIT_PAISE;
    }
  });
});
