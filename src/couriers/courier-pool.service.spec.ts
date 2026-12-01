import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ServiceUnavailableException } from "@nestjs/common";
import { CourierPoolService } from "./courier-pool.service";

describe("CourierPoolService", () => {
  const originalEnv = { ...process.env };
  let prisma: any;
  let service: CourierPoolService;

  beforeEach(() => {
    prisma = {
      courierAccount: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn().mockResolvedValue({}),
      },
      courierLedgerEntry: {
        findUnique: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({ id: "cle-1", type: "topup", amountPaise: 500_000 }),
      },
      wallet: {
        aggregate: vi.fn().mockResolvedValue({ _sum: { balancePaise: 200_000, heldPaise: 15_000 } }),
      },
      walletTopup: {
        aggregate: vi.fn().mockResolvedValue({
          _sum: { requestedAmountPaise: 100_000, payableAmountPaise: 100_000 },
          _count: { _all: 2 },
        }),
      },
      $queryRaw: vi.fn().mockResolvedValue([]),
      $transaction: vi.fn(async (cb: any) => cb(prisma)),
    };
    service = new CourierPoolService(prisma);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("blocks DTDC bookings when pool balance drops below criticalStopThresholdPaise", async () => {
    process.env.DTDC_POOL_ENFORCED = "true";
    prisma.courierAccount.findUnique.mockResolvedValue({
      id: "ca-1",
      provider: "dtdc",
      balancePaise: 150_000,
      lowBalanceThresholdPaise: 2_500_000,
      criticalStopThresholdPaise: 200_000,
    });

    await expect(service.assertBookingAllowed("dtdc")).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it("records a Super Admin top-up and increments CourierAccount.balancePaise", async () => {
    prisma.courierAccount.findUnique.mockResolvedValue({
      id: "ca-1",
      provider: "dtdc",
      balancePaise: 100_000,
      lowBalanceThresholdPaise: 2_500_000,
      criticalStopThresholdPaise: 200_000,
    });

    const result = await service.recordTopup({
      amountPaise: 500_000,
      utrOrReference: "UTR12345678",
      reason: "NEFT float recharge to DTDC",
      idempotencyKey: "admin-topup-1",
      adminId: "admin-1",
    });

    expect(result.balancePaise).toBe(600_000);
    expect(prisma.courierLedgerEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        courierAccountId: "ca-1",
        adminId: "admin-1",
        type: "topup",
        amountPaise: 500_000,
        reference: "UTR12345678",
      }),
    });
  });

  it("returns full overview including liabilities, holds, Razorpay settlements, and gross margin", async () => {
    prisma.courierAccount.findUnique.mockResolvedValue({
      id: "ca-1",
      provider: "dtdc",
      displayName: "DTDC Universal Account",
      balancePaise: 3_000_000,
      lowBalanceThresholdPaise: 2_500_000,
      criticalStopThresholdPaise: 200_000,
      lastSyncedAt: null,
      updatedAt: new Date("2026-12-01T12:00:00Z"),
    });
    prisma.$queryRaw.mockResolvedValue([
      {
        shipmentCount: 10,
        totalBrandChargedPaise: 75_000n,
        totalWholesaleCostPaise: 60_000n,
      },
    ]);

    const overview = await service.getOverview("dtdc");
    expect(overview.account.status).toBe("healthy");
    expect(overview.brandWallets.totalLiabilitiesPaise).toBe(200_000);
    expect(overview.brandWallets.totalActiveHoldsPaise).toBe(15_000);
    expect(overview.grossMargin.totalMarginPaise).toBe(15_000);
  });
});
