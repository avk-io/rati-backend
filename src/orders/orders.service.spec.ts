import { describe, expect, it, vi } from "vitest";
import { BadRequestException } from "@nestjs/common";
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
    shipment: { update: vi.fn().mockResolvedValue({}) },
    walletLedger: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({}),
    },
    wallet: {
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue({}),
    },
    order: { update: vi.fn().mockResolvedValue({}) },
  };

  const prisma = {
    order: {
      findFirst: vi.fn().mockResolvedValue(order),
      findUnique: vi.fn().mockResolvedValue({ ...order, status: "Cancelled" }),
    },
    brand: { findUnique: vi.fn().mockResolvedValue(null) },
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
  };

  return { prisma, tx };
}

function makeService(prisma: unknown, shipping = { cancelBooking: vi.fn().mockResolvedValue(undefined) }) {
  return {
    service: new OrdersService(
      prisma as never,
      { deliverAsync: vi.fn() } as never,
      shipping as never,
    ),
    shipping,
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
});
