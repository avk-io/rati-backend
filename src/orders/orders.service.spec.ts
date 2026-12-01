import { describe, expect, it, vi } from "vitest";
import { BadRequestException, ConflictException } from "@nestjs/common";
import { OrdersService } from "./orders.service";

function makeOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: "db-order-1",
    orderId: "RATI-500001",
    brandId: "brand-1",
    customerName: "Test Customer",
    customerPhone: "9876500000",
    customerEmail: null,
    city: "Pune",
    state: "Maharashtra",
    pincode: "411001",
    addressHouse: "1 Test Lane",
    addressLandmark: null,
    addressType: "residential",
    items: [],
    amount: 499,
    paymentMode: "cod",
    codAmount: 499,
    status: "New",
    courier: "Blue Dart",
    awb: null,
    pickupDate: null,
    expectedDelivery: null,
    weight: 0.5,
    length: 10,
    breadth: 10,
    height: 10,
    shippedAt: null,
    deliveredAt: null,
    ndrReason: null,
    ndrAttempts: 0,
    isDuplicate: false,
    isOnHold: false,
    incompleteAddress: false,
    source: "Rati Checkout",
    createdAt: new Date("2026-11-11T00:00:00Z"),
    shipment: null,
    ...overrides,
  };
}

function makePrisma(order: ReturnType<typeof makeOrder>) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    shipment: { update: vi.fn().mockResolvedValue({}) },
    walletLedger: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({}),
    },
    ledgerEntry: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
    bookingAttempt: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
    wallet: {
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: vi.fn().mockResolvedValue({ id: "wallet-1", brandId: "brand-1", balancePaise: 5000 }),
      update: vi.fn().mockResolvedValue({}),
    },
    order: {
      findUnique: vi.fn().mockResolvedValue(order),
      update: vi.fn().mockResolvedValue({}),
    },
  };

  const prisma = {
    order: {
      findFirst: vi.fn().mockResolvedValue(order),
      findUnique: vi.fn().mockResolvedValue({ ...order, status: "Cancelled" }),
      update: vi.fn().mockResolvedValue(order),
    },
    bookingAttempt: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
    brand: { findUnique: vi.fn().mockResolvedValue(null) },
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
  };

  return { prisma, tx };
}

function makeService(
  prisma: unknown,
  shipping = { cancelBooking: vi.fn().mockResolvedValue(undefined) },
  wallets = { applyInTransaction: vi.fn().mockResolvedValue({ balancePaise: 12500 }) },
  courierPool = { applyInTransaction: vi.fn().mockResolvedValue({ balancePaise: 50000 }) },
) {
  return {
    service: new OrdersService(
      prisma as never,
      { deliverAsync: vi.fn() } as never,
      shipping as never,
      wallets as never,
      courierPool as never,
    ),
    shipping,
    wallets,
    courierPool,
  };
}

describe("OrdersService.cancel", () => {
  it("asks the courier adapter to cancel, then marks the shipment cancelled", async () => {
    const order = makeOrder({
      status: "Pickup Scheduled",
      shipment: {
        id: "shipment-1",
        provider: "bluedart",
        providerShipmentId: "demo-bluedart-1",
        status: "Pickup Scheduled",
        awb: "12345678901",
      },
    });
    const { prisma, tx } = makePrisma(order);
    const { service, shipping } = makeService(prisma);

    const result = await service.cancel("brand-1", "RATI-500001");

    expect(result.status).toBe("Cancelled");
    expect(shipping.cancelBooking).toHaveBeenCalledTimes(1);
    expect(tx.shipment.update).toHaveBeenCalledWith({
      where: { id: "shipment-1" },
      data: {
        status: "Cancelled",
        cancelledAt: expect.any(Date),
        cancelReason: "Cancelled from the Rati dashboard",
      },
    });
    // No wallet exists in this flow at all.
    expect(tx.walletLedger.create).not.toHaveBeenCalled();
    expect(tx.wallet.update).not.toHaveBeenCalled();
  });

  it("refuses to cancel once the parcel is in transit", async () => {
    const order = makeOrder({
      status: "In Transit",
      shipment: { id: "shipment-2", provider: "dtdc", status: "In Transit", awb: "22345678901" },
    });
    const { prisma, tx } = makePrisma(order);
    const { service, shipping } = makeService(prisma);

    await expect(service.cancel("brand-1", "RATI-500001")).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(shipping.cancelBooking).not.toHaveBeenCalled();
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  it("refuses to cancel a delivered order", async () => {
    const order = makeOrder({ status: "Delivered" });
    const { prisma } = makePrisma(order);
    const { service } = makeService(prisma);

    await expect(service.cancel("brand-1", "RATI-500001")).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("does not change local state when the courier refuses cancellation", async () => {
    const order = makeOrder({
      status: "Pickup Scheduled",
      shipment: { id: "shipment-3", provider: "bluedart", status: "Pickup Scheduled", awb: "32345678901" },
    });
    const { prisma, tx } = makePrisma(order);
    const shipping = {
      cancelBooking: vi.fn().mockRejectedValue(new BadRequestException("Pickup already assigned")),
    };
    const { service } = makeService(prisma, shipping);

    await expect(service.cancel("brand-1", "RATI-500001")).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(tx.shipment.update).not.toHaveBeenCalled();
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  it("refunds quotedAmountPaise to brand wallet and wholesaleCostPaise to courier pool on cancel", async () => {
    process.env.WALLET_ENFORCED = "true";
    try {
      const order = makeOrder({
        status: "Pickup Scheduled",
        shipment: {
          id: "ship-99",
          provider: "dtdc",
          providerShipmentId: "D999",
          status: "Pickup Scheduled",
          awb: "D999",
          isDemo: false,
          quotedAmountPaise: 7500,
          wholesaleCostPaise: 6000,
        },
      });
      const { prisma, tx } = makePrisma(order);
      tx.ledgerEntry.findFirst.mockResolvedValue({ id: "le-debit-1" });
      const { service, wallets, courierPool } = makeService(prisma);

      const result = await service.cancel("brand-1", "RATI-500001");

      expect(result.status).toBe("Cancelled");
      expect(wallets.applyInTransaction).toHaveBeenCalledWith(
        tx,
        "wallet-1",
        expect.objectContaining({
          type: "refund",
          amountPaise: 7500,
          reference: "D999",
          idempotencyKey: "refund:ship:ship-99",
        }),
      );
      expect(courierPool.applyInTransaction).toHaveBeenCalledWith(
        tx,
        "dtdc",
        expect.objectContaining({
          type: "shipment_refund",
          amountPaise: 6000,
          shipmentId: "ship-99",
          reference: "D999",
          idempotencyKey: "dtdc:refund:ship-99",
        }),
      );
    } finally {
      delete process.env.WALLET_ENFORCED;
    }
  });

  it("does not issue a free refund if no prior shipping debit ledger entry exists", async () => {
    process.env.WALLET_ENFORCED = "true";
    try {
      const order = makeOrder({
        status: "Pickup Scheduled",
        shipment: {
          id: "ship-free",
          provider: "dtdc",
          providerShipmentId: "D888",
          status: "Pickup Scheduled",
          awb: "D888",
          isDemo: false,
          quotedAmountPaise: 7500,
          wholesaleCostPaise: 0,
        },
      });
      const { prisma, tx } = makePrisma(order);
      tx.ledgerEntry.findFirst.mockResolvedValue(null);
      const { service, wallets } = makeService(prisma);

      const result = await service.cancel("brand-1", "RATI-500001");
      expect(result.status).toBe("Cancelled");
      expect(wallets.applyInTransaction).not.toHaveBeenCalled();
    } finally {
      delete process.env.WALLET_ENFORCED;
    }
  });

  it("refuses to cancel while a booking attempt is pending or unknown", async () => {
    const { prisma } = makePrisma(makeOrder({ status: "Ready to Ship" }));
    prisma.bookingAttempt.findFirst.mockResolvedValue({ id: "att-1", state: "unknown" });
    const { service, shipping } = makeService(prisma);

    await expect(service.cancel("brand-1", "RATI-500001")).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(shipping.cancelBooking).not.toHaveBeenCalled();
  });
});

describe("OrdersService.update", () => {
  it("rejects arbitrary status transitions via PATCH", async () => {
    const { prisma } = makePrisma(makeOrder({ status: "Pickup Scheduled", shipment: { id: "s-1" } }));
    const { service } = makeService(prisma);

    await expect(
      service.update("brand-1", "RATI-500001", { status: "Cancelled" as never }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.update("brand-1", "RATI-500001", { status: "Ready to Ship" }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("allows toggling between New and Ready to Ship before a shipment exists", async () => {
    const order = makeOrder({ status: "New", shipment: null });
    const { prisma } = makePrisma(order);
    prisma.order.update.mockResolvedValue({ ...order, status: "Ready to Ship" });
    const { service } = makeService(prisma);

    const updated = await service.update("brand-1", "RATI-500001", { status: "Ready to Ship" });
    expect(updated.status).toBe("Ready to Ship");
  });
});
