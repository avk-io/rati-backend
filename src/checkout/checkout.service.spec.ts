import { describe, it, expect, beforeEach, vi } from "vitest";
import { CheckoutService } from "./checkout.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { Msg91Service } from "../msg91/msg91.service.js";
import { BlueDartService } from "../blue-dart/blue-dart.service.js";
import { WebhooksService } from "../webhooks/webhooks.service.js";
import { BadRequestException, ConflictException, GoneException, ServiceUnavailableException } from "@nestjs/common";

describe("CheckoutService", () => {
  let service: CheckoutService;
  let mockPrisma: any;
  let mockMsg91: any;
  let mockBlueDart: any;
  let mockWebhooks: any;

  const mockBrand = {
    id: "brand-123",
    name: "Aarav Naturals",
    tagline: "Artisanal D2C Indian Skincare",
    city: "Pune",
    state: "Maharashtra",
    pincode: "411037",
    returnUrl: "https://brand.com/thank-you",
    webhookUrl: "https://brand.com/webhooks/orders",
    webhookSecret: "whsec_test",
    codFee: 50,
  };

  const mockSession = {
    id: "chk_test123",
    brandId: mockBrand.id,
    brand: mockBrand,
    items: [{ name: "Serum", price: 500, quantity: 1, unitPricePaise: 50000 }],
    subtotal: 500,
    codFee: 50,
    totalAmount: 550,
    weight: 0.5,
    status: "active",
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  };

  const mockOrder = {
    id: "order-db-id",
    orderId: "RATI-100234",
    customerName: "Rahul Sharma",
    customerPhone: "9876543210",
    addressHouse: "Flat 101, MG Road",
    city: "Pune",
    state: "Maharashtra",
    pincode: "411001",
    amount: 550,
    paymentMode: "cod",
    codAmount: 550,
    status: "New",
    sessionId: "chk_test123",
    brandId: mockBrand.id,
    items: [{ name: "Serum", price: 500, quantity: 1 }],
    createdAt: new Date(),
  };

  beforeEach(() => {
    mockPrisma = {
      checkoutSession: {
        create: vi.fn().mockImplementation(({ data }) => Promise.resolve(data)),
        findUnique: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      order: {
        create: vi.fn().mockResolvedValue(mockOrder),
        findUnique: vi.fn(),
      },
      otpVerification: {
        count: vi.fn().mockResolvedValue(0),
        create: vi.fn().mockResolvedValue({ id: "otp-1" }),
        findFirst: vi.fn(),
        update: vi.fn().mockResolvedValue({}),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      customer: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: "cust-1" }),
        update: vi.fn(),
      },
      customerAddress: { create: vi.fn().mockResolvedValue({ id: "addr-1" }) },
    };
    mockPrisma.$transaction = vi.fn(async (cb: any) => cb(mockPrisma));

    mockMsg91 = {
      isConfigured: vi.fn().mockReturnValue(false),
      isDevFallbackEnabled: vi.fn().mockReturnValue(true),
      sendOtp: vi.fn().mockResolvedValue({ success: true, message: "dev" }),
    };
    mockBlueDart = { getRates: vi.fn() };
    mockWebhooks = {
      deliver: vi.fn().mockResolvedValue({ success: true }),
      deliverAsync: vi.fn(),
    };

    service = new CheckoutService(
      mockPrisma as unknown as PrismaService,
      mockMsg91 as unknown as Msg91Service,
      mockBlueDart as unknown as BlueDartService,
      mockWebhooks as unknown as WebhooksService,
    );
  });

  it("computes session totals from paise and applies the brand COD fee", async () => {
    const result = await service.createSession(mockBrand, {
      items: [
        { name: "Serum", unitPrice: 49900, qty: 2 },
        { name: "Toner", unitPrice: 25000, qty: 1 },
      ],
      weight: 0.6,
    });

    expect(result.sessionId).toMatch(/^chk_/);
    expect(result.checkoutUrl).toContain(result.sessionId);
    expect(mockPrisma.checkoutSession.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        brandId: "brand-123",
        subtotal: 1248,
        codFee: 50,
        totalAmount: 1298,
        weight: 0.6,
        status: "active",
      }),
    });
  });

  it("rejects empty carts and invalid quantities", async () => {
    await expect(service.createSession(mockBrand, { items: [] })).rejects.toThrow(BadRequestException);
    await expect(
      service.createSession(mockBrand, { items: [{ name: "Serum", unitPrice: 50000, qty: -1 }] }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.createSession(mockBrand, { items: [{ name: "Serum", unitPrice: 10.5 }] }),
    ).rejects.toThrow(BadRequestException);
  });

  it("requires an active session to send an OTP and enforces the phone cooldown", async () => {
    mockPrisma.checkoutSession.findUnique.mockResolvedValue(mockSession);
    mockPrisma.otpVerification.findFirst.mockResolvedValue({
      createdAt: new Date(Date.now() - 10 * 1000),
    });

    await expect(service.sendOtp("9876543210", "chk_test123")).rejects.toThrow(/Please wait/);

    mockPrisma.otpVerification.findFirst.mockResolvedValue(null);
    mockPrisma.otpVerification.count.mockResolvedValue(5);
    await expect(service.sendOtp("9876543210", "chk_test123")).rejects.toThrow(
      /Too many OTP requests/,
    );
  });

  it("stores only a hash of the OTP and returns the dev code only in dev fallback", async () => {
    mockPrisma.checkoutSession.findUnique.mockResolvedValue(mockSession);
    mockPrisma.otpVerification.findFirst.mockResolvedValue(null);

    const res = await service.sendOtp("9876543210", "chk_test123", "127.0.0.1");
    expect(res.sent).toBe(true);
    expect(res.devOtp).toMatch(/^\d{6}$/);

    const created = mockPrisma.otpVerification.create.mock.calls[0][0].data;
    expect(created.otpHash).toHaveLength(64);
    expect(created.sessionId).toBe("chk_test123");
    expect(created.brandId).toBe("brand-123");
    expect(created).not.toHaveProperty("otp");
  });

  it("caps OTP verification attempts at 3", async () => {
    mockPrisma.checkoutSession.findUnique.mockResolvedValue(mockSession);
    mockPrisma.otpVerification.findFirst.mockResolvedValue({
      id: "otp-1",
      phone: "9876543210",
      otpHash: "x".repeat(64),
      attempts: 3,
      expiresAt: new Date(Date.now() + 60000),
      verified: false,
    });

    const res = await service.verifyOtp("9876543210", "123456", "chk_test123");
    expect(res.verified).toBe(false);
    expect(res.error).toMatch(/Too many failed attempts/);
  });

  it("creates the order from the session total and ignores a manipulated client price", async () => {
    mockPrisma.checkoutSession.findUnique.mockResolvedValue(mockSession);
    mockPrisma.order.findUnique.mockResolvedValue(null);
    mockPrisma.otpVerification.findFirst.mockResolvedValue({ id: "otp-1" });

    const res = await service.createOrder({
      sessionId: "chk_test123",
      name: "Rahul Sharma",
      phone: "9876543210",
      house: "Flat 101, MG Road",
      pincode: "411001",
      city: "Pune",
      state: "Maharashtra",
      amount: 1, // malicious client price, must be ignored
    });

    expect(res.order.amount).toBe(550);
    expect(mockPrisma.order.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        amount: 550,
        codAmount: 550,
        paymentMode: "cod",
        sessionId: "chk_test123",
        brandId: "brand-123",
        status: "New",
      }),
    });
    expect(res.returnUrl).toBe("https://brand.com/thank-you?order=RATI-100234");
    expect(mockWebhooks.deliverAsync).toHaveBeenCalledWith(
      expect.objectContaining({ brandId: "brand-123", url: "https://brand.com/webhooks/orders" }),
      "order.created",
      expect.objectContaining({ id: "RATI-100234" }),
    );
  });

  it("refuses to place an order when the phone was never verified for the session", async () => {
    mockPrisma.checkoutSession.findUnique.mockResolvedValue(mockSession);
    mockPrisma.order.findUnique.mockResolvedValue(null);
    mockPrisma.otpVerification.findFirst.mockResolvedValue(null);

    await expect(
      service.createOrder({
        sessionId: "chk_test123",
        name: "Rahul Sharma",
        phone: "9876543210",
        house: "Flat 101, MG Road",
        pincode: "411001",
        city: "Pune",
        state: "Maharashtra",
      }),
    ).rejects.toThrow(/Phone verification is required/);

    expect(mockPrisma.order.create).not.toHaveBeenCalled();
  });

  it("returns the existing order on a double tap without creating another one", async () => {
    mockPrisma.checkoutSession.findUnique.mockResolvedValue(mockSession);
    mockPrisma.order.findUnique.mockResolvedValue(mockOrder);

    const res = await service.createOrder({
      sessionId: "chk_test123",
      name: "Rahul Sharma",
      phone: "9876543210",
      house: "Flat 101, MG Road",
      pincode: "411001",
      city: "Pune",
      state: "Maharashtra",
    });

    expect(mockPrisma.order.create).not.toHaveBeenCalled();
    expect(res.order.id).toBe("RATI-100234");
    expect(res.isIdempotentReplay).toBe(true);
    expect(res.returnUrl).toBe("https://brand.com/thank-you?order=RATI-100234");
  });

  it("returns the winner's order when two requests race for the same session", async () => {
    mockPrisma.checkoutSession.findUnique.mockResolvedValue(mockSession);
    mockPrisma.order.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(mockOrder);
    mockPrisma.otpVerification.findFirst.mockResolvedValue({ id: "otp-1" });
    mockPrisma.checkoutSession.updateMany.mockResolvedValue({ count: 0 });

    const res = await service.createOrder({
      sessionId: "chk_test123",
      name: "Rahul Sharma",
      phone: "9876543210",
      house: "Flat 101, MG Road",
      pincode: "411001",
      city: "Pune",
      state: "Maharashtra",
    });

    expect(res.order.id).toBe("RATI-100234");
    expect(res.isIdempotentReplay).toBe(true);
  });

  it("rejects an expired session", async () => {
    mockPrisma.checkoutSession.findUnique.mockResolvedValue({
      ...mockSession,
      expiresAt: new Date(Date.now() - 1000),
    });
    mockPrisma.order.findUnique.mockResolvedValue(null);

    await expect(
      service.createOrder({
        sessionId: "chk_test123",
        name: "Rahul Sharma",
        phone: "9876543210",
        house: "Flat 101, MG Road",
        pincode: "411001",
        city: "Pune",
        state: "Maharashtra",
      }),
    ).rejects.toThrow(GoneException);
  });

  it("rejects an already completed session without an order", async () => {
    mockPrisma.checkoutSession.findUnique.mockResolvedValue({ ...mockSession, status: "completed" });
    mockPrisma.order.findUnique.mockResolvedValue(null);

    await expect(
      service.createOrder({
        sessionId: "chk_test123",
        name: "Rahul Sharma",
        phone: "9876543210",
        house: "Flat 101, MG Road",
        pincode: "411001",
        city: "Pune",
        state: "Maharashtra",
      }),
    ).rejects.toThrow(ConflictException);
  });

  it("refuses demo estimate fallback in production when no live courier quotes exist", async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await expect(service.getRates("400001", 0.5)).rejects.toThrow(ServiceUnavailableException);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });
});
