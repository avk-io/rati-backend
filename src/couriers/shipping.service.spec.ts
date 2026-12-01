import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";

import { ShippingService } from "./shipping.service";

const capabilities = {
  id: "bluedart",
  name: "Blue Dart",
  services: [{ code: "bluedart-surface", name: "Blue Dart Surface", mode: "Surface" as const }],
  maxWeightGrams: 50_000,
  maxDimensionsCm: { length: 120, width: 120, height: 120 },
  supportsCod: true,
  label: { format: "4x6" as const },
  isDemo: true,
};

function makeAdapter(overrides: Record<string, unknown> = {}) {
  return {
    id: "bluedart",
    capabilities: () => capabilities,
    isAvailable: () => true,
    getRates: vi.fn().mockResolvedValue([
      {
        provider: "bluedart",
        courier: "Blue Dart",
        serviceCode: "bluedart-surface",
        service: "Surface",
        amountPaise: 6200,
        rtoAmountPaise: 4500,
        deliveryDays: 5,
        etaDate: "2026-11-16",
        chargeableWeightGrams: 500,
        isDemo: true,
        recommended: false,
      },
      {
        provider: "bluedart",
        courier: "Blue Dart",
        serviceCode: "bluedart-air",
        service: "Air",
        amountPaise: 9500,
        rtoAmountPaise: 6000,
        deliveryDays: 2,
        etaDate: "2026-11-13",
        chargeableWeightGrams: 500,
        isDemo: true,
        recommended: false,
      },
    ]),
    book: vi.fn().mockResolvedValue({
      providerShipmentId: "demo-bluedart-1",
      awb: "12345678901",
      bookedAt: new Date("2026-11-11T10:00:00Z"),
      chargedAmountPaise: 6200,
      rtoAmountPaise: 4500,
      expectedDelivery: "2026-11-16",
      chargeableWeightGrams: 500,
    }),
    label: () => "<html>label</html>",
    track: vi.fn().mockResolvedValue([]),
    cancel: vi.fn().mockResolvedValue({ cancelled: true }),
    ...overrides,
  };
}

function makeOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: "db-order-1",
    orderId: "RATI-500001",
    brandId: "brand-1",
    customerName: "Test Customer",
    customerPhone: "9876500000",
    city: "Pune",
    state: "Maharashtra",
    pincode: "411001",
    addressHouse: "1 Test Lane",
    addressLandmark: null,
    items: [{ name: "Tee", quantity: 2 }],
    amount: 499,
    paymentMode: "cod",
    codAmount: 499,
    status: "Ready to Ship",
    weight: 0.4,
    length: 20,
    breadth: 15,
    height: 10,
    shipment: null,
    brand: {
      id: "brand-1",
      name: "Montecarlo",
      pickupAddresses: [
        {
          id: "pickup-1",
          label: "Main",
          house: "12 Demo Lane",
          landmark: null,
          city: "Pune",
          state: "Maharashtra",
          pincode: "411001",
          isDefault: true,
        },
      ],
    },
    ...overrides,
  };
}

function makePrisma(order: ReturnType<typeof makeOrder>) {
  const shipment = {
    id: "shipment-1",
    awb: "12345678901",
    orderId: order.id,
    courier: "Blue Dart",
    provider: "bluedart",
    service: "Surface",
    serviceCode: "bluedart-surface",
    providerShipmentId: "demo-bluedart-1",
    pickupDate: "2026-11-11",
    expectedDelivery: "2026-11-16",
    status: "Pickup Scheduled",
    scans: [],
    quotedAmountPaise: 6200,
    rtoAmountPaise: 4500,
    chargeableWeightGrams: 500,
    isDemo: true,
    cancelledAt: null,
    cancelReason: null,
  };

  const tx = {
    shipment: { create: vi.fn().mockResolvedValue(shipment) },
    order: {
      findUnique: vi.fn().mockResolvedValue({ status: order.status }),
      update: vi.fn().mockResolvedValue({}),
    },
    bookingAttempt: { update: vi.fn().mockResolvedValue({}) },
    $queryRaw: vi.fn().mockResolvedValue([]),
  };

  const prisma = {
    order: { findFirst: vi.fn().mockResolvedValue(order) },
    pickupAddress: { findMany: vi.fn().mockResolvedValue(order.brand.pickupAddresses) },
    bookingAttempt: {
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "attempt-1", idempotencyKey: "key-1" }),
      update: vi.fn().mockResolvedValue({}),
    },
    shipment: { findUnique: vi.fn().mockResolvedValue(null) },
    brand: { findUnique: vi.fn().mockResolvedValue(null) },
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
  };

  return { prisma, tx, shipment };
}

function makeService(
  prisma: unknown,
  adapter = makeAdapter(),
  overrides: { wallets?: Record<string, unknown>; courierPool?: Record<string, unknown> } = {},
) {
  const registry = {
    get: vi.fn().mockReturnValue(adapter),
    available: vi.fn().mockReturnValue([adapter]),
  };
  const webhooks = { deliverAsync: vi.fn().mockResolvedValue(undefined) };
  const wallets = {
    ensureWallet: vi.fn().mockResolvedValue({ id: "wallet-1", balancePaise: 1_000_000, heldPaise: 0 }),
    applyInTransaction: vi.fn().mockResolvedValue({ balancePaise: 993_800 }),
    createHoldInTransaction: vi.fn().mockResolvedValue({
      hold: { id: "hold-1", amountPaise: 6200, status: "active" },
      heldPaise: 6200,
      spendablePaise: 993_800,
    }),
    captureHoldInTransaction: vi.fn().mockResolvedValue({
      hold: { id: "hold-1", amountPaise: 6200, status: "captured" },
    }),
    releaseHoldInTransaction: vi.fn().mockResolvedValue({
      hold: { id: "hold-1", amountPaise: 6200, status: "released" },
    }),
    ...(overrides.wallets ?? {}),
  };
  const courierPool = {
    assertBookingAllowed: vi.fn().mockResolvedValue(undefined),
    applyInTransaction: vi.fn().mockResolvedValue({ balancePaise: 50_000 }),
    ...(overrides.courierPool ?? {}),
  };
  const service = new ShippingService(
    prisma as never,
    registry as never,
    webhooks as never,
    wallets as never,
    courierPool as never,
  );
  return { service, adapter, registry, webhooks, wallets, courierPool };
}

const bookDto = { provider: "bluedart", serviceCode: "bluedart-surface", idempotencyKey: "key-1" };

afterEach(() => {
  vi.useRealTimers();
  delete process.env.WALLET_ENFORCED;
  delete process.env.NODE_ENV;
});

describe("ShippingService.options", () => {
  it("marks the cheapest surface quote as recommended", async () => {
    const { prisma } = makePrisma(makeOrder());
    const { service } = makeService(prisma);

    const result = await service.options("brand-1", {
      deliveryPincode: "400001",
      weightGrams: 400,
      lengthCm: 20,
      widthCm: 15,
      heightCm: 10,
      paymentMode: "cod",
      codAmountPaise: 49900,
    });

    expect(result.quotes).toHaveLength(2);
    expect(result.quotes.find((quote) => quote.recommended)?.serviceCode).toBe("bluedart-surface");
    expect(result.meta.demo).toBe(true);
  });

  it("refuses a pickup address that belongs to another brand", async () => {
    const { prisma } = makePrisma(makeOrder());
    const { service } = makeService(prisma);

    await expect(
      service.options("brand-1", {
        pickupAddressId: "someone-elses",
        deliveryPincode: "400001",
        weightGrams: 400,
        lengthCm: 20,
        widthCm: 15,
        heightCm: 10,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe("ShippingService.book", () => {
  it("books once and marks the shipment as demo", async () => {
    const { prisma, tx, shipment } = makePrisma(makeOrder());
    const { service, adapter } = makeService(prisma);

    const result = await service.book("brand-1", "RATI-500001", bookDto);

    expect(adapter.book).toHaveBeenCalledTimes(1);
    expect(adapter.book.mock.calls[0][1]).toBe("key-1");
    expect(tx.shipment.create.mock.calls[0][0].data.isDemo).toBe(true);
    expect(tx.shipment.create.mock.calls[0][0].data.awb).toBe("12345678901");
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: "db-order-1" },
      data: expect.objectContaining({ status: "Pickup Scheduled", awb: "12345678901" }),
    });
    expect(result.idempotent).toBe(false);
    expect(result.shipment.id).toBe(shipment.id);
  });

  it("books with the package quoted in the dashboard and stores it on the order", async () => {
    const { prisma, tx } = makePrisma(makeOrder());
    const { service, adapter } = makeService(prisma);

    await service.book("brand-1", "RATI-500001", {
      ...bookDto,
      weightGrams: 2000,
      lengthCm: 30,
      widthCm: 20,
      heightCm: 10,
    });

    expect(adapter.book.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        weightGrams: 2000,
        dimensionsCm: { length: 30, width: 20, height: 10 },
      }),
    );
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: "db-order-1" },
      data: expect.objectContaining({ weight: 2, length: 30, breadth: 20, height: 10 }),
    });
  });

  it("returns the existing shipment instead of booking twice", async () => {
    const order = makeOrder({
      shipment: {
        id: "shipment-existing",
        awb: "99999999999",
        orderId: "db-order-1",
        courier: "DTDC",
        provider: "dtdc",
        service: "Air",
        serviceCode: "dtdc-air",
        pickupDate: "2026-11-11",
        expectedDelivery: "2026-11-14",
        status: "Pickup Scheduled",
        scans: [],
        quotedAmountPaise: 8200,
        rtoAmountPaise: 5500,
        chargeableWeightGrams: 500,
        isDemo: true,
        cancelledAt: null,
        cancelReason: null,
      },
    });
    const { prisma, tx } = makePrisma(order);
    const { service, adapter } = makeService(prisma);

    const result = await service.book("brand-1", "RATI-500001", bookDto);

    expect(adapter.book).not.toHaveBeenCalled();
    expect(tx.shipment.create).not.toHaveBeenCalled();
    expect(result.idempotent).toBe(true);
    expect(result.shipment.id).toBe("shipment-existing");
  });

  it("refuses to book or replay a cancelled order", async () => {
    const order = makeOrder({
      status: "Cancelled",
      shipment: {
        id: "shipment-cancelled",
        awb: "99999999998",
        orderId: "db-order-1",
        courier: "Blue Dart",
        provider: "bluedart",
        service: "Surface",
        serviceCode: "bluedart-surface",
        pickupDate: "2026-11-11",
        expectedDelivery: "2026-11-16",
        status: "Cancelled",
        scans: [],
        quotedAmountPaise: 6200,
        rtoAmountPaise: 4500,
        chargeableWeightGrams: 500,
        isDemo: true,
        cancelledAt: new Date("2026-11-11T11:00:00Z"),
        cancelReason: "Cancelled from the Rati dashboard",
      },
    });
    const { prisma } = makePrisma(order);
    const { service, adapter } = makeService(prisma);

    await expect(service.book("brand-1", "RATI-500001", bookDto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(adapter.book).not.toHaveBeenCalled();
  });

  it("refuses a duplicate click while the first attempt is still pending", async () => {
    const { prisma } = makePrisma(makeOrder());
    prisma.bookingAttempt.findUnique.mockResolvedValue({
      id: "attempt-1",
      orderId: "db-order-1",
      state: "pending",
      idempotencyKey: "key-1",
    });
    const { service, adapter } = makeService(prisma);

    await expect(service.book("brand-1", "RATI-500001", bookDto)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(adapter.book).not.toHaveBeenCalled();
  });

  it("keeps the order Ready to Ship and records the reason when booking fails", async () => {
    const { prisma, tx } = makePrisma(makeOrder());
    const adapter = makeAdapter({
      book: vi.fn().mockRejectedValue(new Error("Pincode not serviceable")),
    });
    const { service } = makeService(prisma, adapter);

    await expect(service.book("brand-1", "RATI-500001", bookDto)).rejects.toBeInstanceOf(
      BadGatewayException,
    );

    expect(tx.order.update).not.toHaveBeenCalled();
    expect(tx.shipment.create).not.toHaveBeenCalled();
    expect(tx.bookingAttempt.update).toHaveBeenCalledWith({
      where: { id: "attempt-1" },
      data: expect.objectContaining({ state: "failed", errorMessage: "Pincode not serviceable" }),
    });
  });

  it("treats a courier timeout as an unknown outcome, not a failure", async () => {
    vi.useFakeTimers();
    const { prisma, tx } = makePrisma(makeOrder());
    const adapter = makeAdapter({ book: vi.fn().mockReturnValue(new Promise(() => {})) });
    const { service } = makeService(prisma, adapter);

    const promise = service.book("brand-1", "RATI-500001", bookDto);
    const assertion = expect(promise).rejects.toBeInstanceOf(GatewayTimeoutException);
    await vi.advanceTimersByTimeAsync(15_001);
    await assertion;

    expect(tx.shipment.create).not.toHaveBeenCalled();
    expect(prisma.bookingAttempt.update).toHaveBeenCalledWith({
      where: { id: "attempt-1" },
      data: expect.objectContaining({ state: "unknown", errorCode: "timeout" }),
    });
  });

  it("is brand scoped: another brand's order is not found", async () => {
    const { prisma } = makePrisma(makeOrder());
    prisma.order.findFirst.mockResolvedValue(null);
    const { service, adapter } = makeService(prisma);

    await expect(service.book("brand-2", "RATI-500001", bookDto)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(adapter.book).not.toHaveBeenCalled();
  });

  it("enforces wallet hold BEFORE calling courier when WALLET_ENFORCED=true", async () => {
    process.env.WALLET_ENFORCED = "true";
    const { prisma } = makePrisma(makeOrder());
    const { service, adapter, wallets } = makeService(prisma, makeAdapter(), {
      wallets: {
        createHoldInTransaction: vi
          .fn()
          .mockRejectedValue(new BadRequestException({ code: "INSUFFICIENT_WALLET_BALANCE" })),
      },
    });

    await expect(service.book("brand-1", "RATI-500001", bookDto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(adapter.book).not.toHaveBeenCalled();
    expect(wallets.createHoldInTransaction).toHaveBeenCalledTimes(1);
    expect(prisma.bookingAttempt.update).toHaveBeenCalledWith({
      where: { id: "attempt-1" },
      data: expect.objectContaining({ state: "failed", errorCode: "insufficient_wallet" }),
    });
  });

  it("captures hold, debits brand wallet and DTDC pool on live DTDC booking success", async () => {
    process.env.WALLET_ENFORCED = "true";
    const { prisma, tx } = makePrisma(makeOrder());
    const dtdcAdapter = makeAdapter({
      id: "dtdc",
      capabilities: () => ({ ...capabilities, id: "dtdc", name: "DTDC", isDemo: false }),
      getRates: vi.fn().mockResolvedValue([
        {
          provider: "dtdc",
          courier: "DTDC",
          serviceCode: "dtdc-surface",
          service: "Surface",
          amountPaise: 7500,
          wholesaleAmountPaise: 6000,
          rtoAmountPaise: 4000,
          deliveryDays: 5,
          etaDate: "2026-11-16",
          chargeableWeightGrams: 500,
          isDemo: false,
          recommended: false,
        },
      ]),
      book: vi.fn().mockResolvedValue({
        providerShipmentId: "D12345678",
        awb: "D12345678",
        bookedAt: new Date("2026-11-11T10:00:00Z"),
        chargedAmountPaise: 7500,
        wholesaleCostPaise: 6000,
        rtoAmountPaise: 4000,
        expectedDelivery: "2026-11-16",
        chargeableWeightGrams: 500,
      }),
    });
    const { service, wallets, courierPool } = makeService(prisma, dtdcAdapter);

    await service.book("brand-1", "RATI-500001", {
      provider: "dtdc",
      serviceCode: "dtdc-surface",
      idempotencyKey: "dtdc-key-1",
    });

    expect(wallets.createHoldInTransaction).toHaveBeenCalledTimes(1);
    expect(wallets.captureHoldInTransaction).toHaveBeenCalledWith(tx, "attempt-1");
    expect(wallets.applyInTransaction).toHaveBeenCalledWith(
      tx,
      "wallet-1",
      expect.objectContaining({
        type: "debit",
        amountPaise: 7500,
        idempotencyKey: "ship:key-1",
      }),
    );
    expect(courierPool.applyInTransaction).toHaveBeenCalledWith(
      tx,
      "dtdc",
      expect.objectContaining({
        type: "shipment_cost",
        amountPaise: 6000,
        brandChargedPaise: 7500,
        idempotencyKey: "dtdc:ship:key-1",
      }),
    );
  });

  it("releases hold on explicit courier booking failure (Case B)", async () => {
    process.env.WALLET_ENFORCED = "true";
    const { prisma, tx } = makePrisma(makeOrder());
    const adapter = makeAdapter({
      book: vi.fn().mockRejectedValue(new Error("DTDC rejected consignment")),
    });
    const { service, wallets } = makeService(prisma, adapter);

    await expect(service.book("brand-1", "RATI-500001", bookDto)).rejects.toBeInstanceOf(
      BadGatewayException,
    );
    expect(wallets.releaseHoldInTransaction).toHaveBeenCalledWith(tx, "attempt-1");
    expect(wallets.captureHoldInTransaction).not.toHaveBeenCalled();
  });

  it("keeps hold active on courier timeout (Case C)", async () => {
    process.env.WALLET_ENFORCED = "true";
    vi.useFakeTimers();
    const { prisma } = makePrisma(makeOrder());
    const adapter = makeAdapter({ book: vi.fn().mockReturnValue(new Promise(() => {})) });
    const { service, wallets } = makeService(prisma, adapter);

    const promise = service.book("brand-1", "RATI-500001", bookDto);
    const assertion = expect(promise).rejects.toBeInstanceOf(GatewayTimeoutException);
    await vi.advanceTimersByTimeAsync(15_001);
    await assertion;

    expect(wallets.releaseHoldInTransaction).not.toHaveBeenCalled();
    expect(wallets.captureHoldInTransaction).not.toHaveBeenCalled();
  });

  it("rejects suspended brands and DTDC pool circuit breaker stops", async () => {
    const suspendedOrder = makeOrder({
      brand: { ...makeOrder().brand, status: "suspended" },
    });
    const { prisma: prisma1 } = makePrisma(suspendedOrder);
    const { service: service1, adapter: adapter1 } = makeService(prisma1);
    await expect(service1.book("brand-1", "RATI-500001", bookDto)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(adapter1.book).not.toHaveBeenCalled();

    const { prisma: prisma2 } = makePrisma(makeOrder());
    const { service: service2, adapter: adapter2 } = makeService(prisma2, makeAdapter(), {
      courierPool: {
        assertBookingAllowed: vi
          .fn()
          .mockRejectedValue(new ServiceUnavailableException("Shipping partner temporarily unavailable")),
      },
    });
    await expect(service2.book("brand-1", "RATI-500001", bookDto)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(adapter2.book).not.toHaveBeenCalled();
  });

  it("refuses demo adapters when NODE_ENV=production", async () => {
    process.env.NODE_ENV = "production";
    const { prisma } = makePrisma(makeOrder());
    const { service, adapter } = makeService(prisma);

    await expect(service.book("brand-1", "RATI-500001", bookDto)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(adapter.book).not.toHaveBeenCalled();
  });

  it("rejects a second booking attempt on the same order with a different idempotency key", async () => {
    const { prisma } = makePrisma(makeOrder());
    prisma.bookingAttempt.findFirst.mockResolvedValue({
      id: "attempt-other",
      orderId: "db-order-1",
      state: "pending",
      idempotencyKey: "other-key",
    });
    const { service, adapter } = makeService(prisma);

    await expect(service.book("brand-1", "RATI-500001", bookDto)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(adapter.book).not.toHaveBeenCalled();
  });

  it("uses allowNegative: true on settleBookedAttempt so live AWBs cannot get stuck in persist_failed", async () => {
    process.env.WALLET_ENFORCED = "true";
    const { prisma, tx } = makePrisma(makeOrder());
    const { service, wallets } = makeService(prisma);

    await service.book("brand-1", "RATI-500001", bookDto);

    expect(wallets.applyInTransaction).toHaveBeenCalledWith(
      tx,
      "wallet-1",
      expect.objectContaining({
        type: "debit",
        allowNegative: true,
      }),
    );
  });

  it("cancels courier booking and releases hold if order was cancelled in flight", async () => {
    process.env.WALLET_ENFORCED = "true";
    const { prisma, tx } = makePrisma(makeOrder());
    tx.order.findUnique.mockResolvedValue({ status: "Cancelled" });
    const { service, adapter, wallets } = makeService(prisma);

    await expect(service.book("brand-1", "RATI-500001", bookDto)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(adapter.cancel).toHaveBeenCalledWith("demo-bluedart-1");
    expect(wallets.releaseHoldInTransaction).toHaveBeenCalledWith(tx, "attempt-1");
    expect(tx.shipment.create).not.toHaveBeenCalled();
  });
});

describe("ShippingService.cancelBooking", () => {
  it("refuses to cancel after pickup", async () => {
    const { prisma } = makePrisma(makeOrder());
    const { service, adapter } = makeService(prisma);

    await expect(
      service.cancelBooking({
        shipment: {
          provider: "bluedart",
          providerShipmentId: "demo-1",
          status: "In Transit",
          awb: "12345678901",
        },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(adapter.cancel).not.toHaveBeenCalled();
  });

  it("cancels with the adapter before pickup", async () => {
    const { prisma } = makePrisma(makeOrder());
    const { service, adapter } = makeService(prisma);

    await service.cancelBooking({
      shipment: {
        provider: "bluedart",
        providerShipmentId: "demo-1",
        status: "Pickup Scheduled",
        awb: "12345678901",
      },
    });

    expect(adapter.cancel).toHaveBeenCalledWith("demo-1");
  });

  it("surfaces a courier refusal without changing local state", async () => {
    const { prisma } = makePrisma(makeOrder());
    const adapter = makeAdapter({
      cancel: vi.fn().mockResolvedValue({ cancelled: false, reason: "Pickup already assigned" }),
    });
    const { service } = makeService(prisma, adapter);

    await expect(
      service.cancelBooking({
        shipment: {
          provider: "bluedart",
          providerShipmentId: "demo-1",
          status: "Pickup Scheduled",
          awb: "12345678901",
        },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
