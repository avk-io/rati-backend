import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from "@nestjs/common";
import * as crypto from "crypto";
import { WalletTopupService } from "./wallet-topup.service";

describe("WalletTopupService", () => {
  const originalEnv = { ...process.env };
  let prisma: any;
  let wallets: any;
  let razorpay: any;
  let service: WalletTopupService;

  beforeEach(() => {
    process.env.RAZORPAY_KEY_ID = "rzp_test_123456";
    process.env.RAZORPAY_KEY_SECRET = "secret_key_for_tests";
    process.env.RAZORPAY_WEBHOOK_SECRET = "webhook_secret_for_tests";

    prisma = {
      brand: {
        findUnique: vi.fn().mockResolvedValue({ id: "brand-1", status: "active" }),
        update: vi.fn().mockResolvedValue({}),
      },
      wallet: {
        findUnique: vi.fn().mockResolvedValue({ id: "w-1", balancePaise: 100_000 }),
      },
      walletTopup: {
        findUnique: vi.fn().mockResolvedValue(null),
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({
          id: "topup-1",
          brandId: "brand-1",
          walletId: "w-1",
          requestedAmountPaise: 100_000,
          gatewayFeePaise: 0,
          payableAmountPaise: 100_000,
          currency: "INR",
          status: "created",
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      ledgerEntry: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
      paymentWebhookEvent: {
        create: vi.fn().mockResolvedValue({ id: "evt-row-1" }),
        findUnique: vi.fn(),
        update: vi.fn().mockResolvedValue({}),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      $queryRaw: vi.fn().mockResolvedValue([]),
      $transaction: vi.fn(async (cb: any) => cb(prisma)),
    };

    wallets = {
      ensureWallet: vi.fn().mockResolvedValue({ id: "w-1", balancePaise: 0 }),
      applyInTransaction: vi.fn().mockResolvedValue({
        entry: { id: "le-1" },
        balancePaise: 100_000,
        idempotent: false,
      }),
    };

    razorpay = {
      isConfigured: vi.fn().mockReturnValue(true),
      isWebhookConfigured: vi.fn().mockReturnValue(true),
      getKeyId: vi.fn().mockReturnValue("rzp_test_123456"),
      createOrder: vi.fn().mockResolvedValue({
        id: "order_rzp_1",
        amount: 100_000,
        currency: "INR",
        status: "created",
      }),
      fetchPayment: vi.fn(),
      fetchOrderPayments: vi.fn().mockResolvedValue([]),
      verifyPaymentSignature: vi.fn(),
      verifyWebhookSignature: vi.fn(),
    };

    service = new WalletTopupService(prisma, wallets, razorpay);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("creates a Razorpay order and returns keyId without exposing secret", async () => {
    const res = await service.createTopup("brand-1", {
      amountPaise: 100_000,
      idempotencyKey: "topup-key-1",
    });

    expect(res).toEqual({
      topupId: "topup-1",
      razorpayOrderId: "order_rzp_1",
      amountPaise: 100_000,
      requestedAmountPaise: 100_000,
      gatewayFeePaise: 0,
      currency: "INR",
      keyId: "rzp_test_123456",
      idempotent: false,
    });
    expect(JSON.stringify(res)).not.toContain("secret_key_for_tests");
    expect(razorpay.createOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        amountPaise: 100_000,
        currency: "INR",
        receipt: "topup-1",
      }),
    );
  });

  it("reuses existing Razorpay order on duplicate idempotencyKey", async () => {
    prisma.walletTopup.findUnique.mockResolvedValue({
      id: "topup-1",
      razorpayOrderId: "order_rzp_1",
      requestedAmountPaise: 100_000,
      payableAmountPaise: 100_000,
      gatewayFeePaise: 0,
      currency: "INR",
      status: "created",
    });

    const res = await service.createTopup("brand-1", {
      amountPaise: 100_000,
      idempotencyKey: "topup-key-1",
    });

    expect(res.idempotent).toBe(true);
    expect(razorpay.createOrder).not.toHaveBeenCalled();
  });

  it("rejects suspended brands and amounts below minimum", async () => {
    prisma.brand.findUnique.mockResolvedValue({ id: "brand-1", status: "suspended" });
    await expect(
      service.createTopup("brand-1", { amountPaise: 100_000, idempotencyKey: "topup-key-2" }),
    ).rejects.toThrow(ForbiddenException);

    prisma.brand.findUnique.mockResolvedValue({ id: "brand-1", status: "active" });
    await expect(
      service.createTopup("brand-1", { amountPaise: 500, idempotencyKey: "topup-key-3" }),
    ).rejects.toThrow(BadRequestException);
  });

  it("verifies signature against DB razorpayOrderId, checks Razorpay payment API, and credits wallet", async () => {
    const storedTopup = {
      id: "topup-1",
      brandId: "brand-1",
      walletId: "w-1",
      requestedAmountPaise: 100_000,
      payableAmountPaise: 100_000,
      currency: "INR",
      razorpayOrderId: "order_rzp_1",
      status: "created",
    };
    prisma.walletTopup.findFirst.mockResolvedValue(storedTopup);
    prisma.walletTopup.findUnique.mockResolvedValue(storedTopup);
    razorpay.verifyPaymentSignature.mockReturnValue(true);
    razorpay.fetchPayment.mockResolvedValue({
      id: "pay_123",
      order_id: "order_rzp_1",
      amount: 100_000,
      currency: "INR",
      status: "captured",
    });

    const res = await service.verifyTopup("brand-1", "topup-1", {
      razorpayOrderId: "order_rzp_1",
      razorpayPaymentId: "pay_123",
      razorpaySignature: "valid_sig_hex",
    });

    expect(res.captured).toBe(true);
    expect(wallets.applyInTransaction).toHaveBeenCalledWith(
      prisma,
      "w-1",
      expect.objectContaining({
        type: "credit",
        amountPaise: 100_000,
        reference: "pay_123",
        idempotencyKey: "rzp:pay_123",
      }),
    );
  });

  it("rejects webhooks with invalid HMAC signature", async () => {
    razorpay.verifyWebhookSignature.mockReturnValue(false);
    const raw = Buffer.from('{"event":"payment.captured"}');

    await expect(
      service.handleRazorpayWebhook(raw, "bad-sig", "evt_1", { event: "payment.captured" }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it("deduplicates already-processed Razorpay webhook events", async () => {
    razorpay.verifyWebhookSignature.mockReturnValue(true);
    const dupErr = Object.assign(new Error("unique"), { code: "P2002" });
    // simulate Prisma P2002 check via non-instance fallback or check existing
    prisma.paymentWebhookEvent.create.mockRejectedValue(
      new (await import("@prisma/client")).Prisma.PrismaClientKnownRequestError("dup", {
        code: "P2002",
        clientVersion: "7.10.0",
      }),
    );
    prisma.paymentWebhookEvent.findUnique.mockResolvedValue({
      id: "evt-row-1",
      eventId: "evt_1",
      status: "processed",
    });

    const raw = Buffer.from('{"event":"payment.captured"}');
    const res = await service.handleRazorpayWebhook(raw, "good-sig", "evt_1", {
      event: "payment.captured",
    });
    expect(res).toEqual({ status: "duplicate", eventId: "evt_1", ok: true });
    expect(wallets.applyInTransaction).not.toHaveBeenCalled();
  });

  it("suspends brand and credits negative deficit on chargeback/dispute when funds were already spent", async () => {
    razorpay.verifyWebhookSignature.mockReturnValue(true);
    prisma.walletTopup.findUnique.mockResolvedValue({
      id: "topup-1",
      brandId: "brand-1",
      walletId: "w-1",
      requestedAmountPaise: 100_000,
      razorpayPaymentId: "pay_123",
      status: "captured",
    });
    wallets.applyInTransaction.mockResolvedValue({
      entry: { id: "le-rev" },
      balancePaise: -40_000,
      idempotent: false,
    });

    const payload = {
      event: "payment.dispute.created",
      payload: {
        dispute: { entity: { id: "disp_1", payment_id: "pay_123", amount: 100_000 } },
      },
    };
    const raw = Buffer.from(JSON.stringify(payload));
    const sig = crypto
      .createHmac("sha256", "webhook_secret_for_tests")
      .update(raw)
      .digest("hex");

    const res = await service.handleRazorpayWebhook(raw, sig, "evt_disp_1", payload);

    expect(res.status).toBe("processed");
    expect(wallets.applyInTransaction).toHaveBeenCalledWith(
      prisma,
      "w-1",
      expect.objectContaining({
        type: "debit",
        amountPaise: 100_000,
        idempotencyKey: "rzp_rev:disp_1",
        allowNegative: true,
        bypassMaxLimit: true,
      }),
    );
    expect(prisma.brand.update).toHaveBeenCalledWith({
      where: { id: "brand-1" },
      data: { status: "suspended" },
    });
  });

  it("sweeper settles captured stuck top-ups and expires unpaid top-ups older than 48h", async () => {
    const oldDate = new Date(Date.now() - 49 * 60 * 60 * 1000);
    const recentStuckDate = new Date(Date.now() - 10 * 60 * 1000);

    prisma.walletTopup.findMany.mockResolvedValue([
      {
        id: "topup-settled",
        walletId: "w-1",
        requestedAmountPaise: 50_000,
        payableAmountPaise: 50_000,
        currency: "INR",
        razorpayOrderId: "order_settled",
        status: "created",
        createdAt: recentStuckDate,
      },
      {
        id: "topup-expired",
        walletId: "w-1",
        requestedAmountPaise: 50_000,
        payableAmountPaise: 50_000,
        currency: "INR",
        razorpayOrderId: "order_expired",
        status: "created",
        createdAt: oldDate,
      },
    ]);

    prisma.walletTopup.findUnique
      .mockResolvedValueOnce({
        id: "topup-settled",
        walletId: "w-1",
        requestedAmountPaise: 50_000,
        payableAmountPaise: 50_000,
        currency: "INR",
        status: "created",
      });

    razorpay.fetchOrderPayments
      .mockResolvedValueOnce([
        { id: "pay_swept_1", amount: 50_000, currency: "INR", status: "captured" },
      ])
      .mockResolvedValueOnce([]);

    const result = await service.sweepStuckTopups();
    expect(result).toEqual({ checked: 2, settled: 1, expired: 1 });
    expect(prisma.walletTopup.update).toHaveBeenCalledWith({
      where: { id: "topup-expired" },
      data: { status: "expired" },
    });
  });

  it("does not overwrite disputed or refunded top-ups back to captured", async () => {
    prisma.walletTopup.findFirst.mockResolvedValue({
      id: "topup-disp",
      brandId: "brand-1",
      walletId: "w-1",
      status: "disputed",
    });

    const verifyRes = await service.verifyTopup("brand-1", "topup-disp", {
      razorpayOrderId: "order_rzp_1",
      razorpayPaymentId: "pay_123",
      razorpaySignature: "sig_1234567890",
    });
    expect(verifyRes.captured).toBe(false);
    expect(verifyRes.status).toBe("disputed");

    prisma.walletTopup.findUnique.mockResolvedValue({
      id: "topup-disp",
      walletId: "w-1",
      status: "refunded",
    });
    const settleRes = await service.settleCapturedTopup("topup-disp", "pay_123");
    expect(settleRes.captured).toBe(false);
    expect(settleRes.status).toBe("refunded");
    expect(prisma.walletTopup.update).not.toHaveBeenCalled();
  });

  it("credits back funds and restores captured status on payment.dispute.won", async () => {
    razorpay.verifyWebhookSignature.mockReturnValue(true);
    prisma.walletTopup.findUnique.mockResolvedValue({
      id: "topup-1",
      brandId: "brand-1",
      walletId: "w-1",
      requestedAmountPaise: 100_000,
      razorpayPaymentId: "pay_123",
      status: "disputed",
    });
    prisma.ledgerEntry.findUnique.mockResolvedValue({ amountPaise: 100_000 });

    const payload = {
      event: "payment.dispute.won",
      payload: {
        dispute: { entity: { id: "disp_1", payment_id: "pay_123", amount: 100_000 } },
      },
    };
    const raw = Buffer.from(JSON.stringify(payload));
    const res = await service.handleRazorpayWebhook(raw, "good-sig", "evt_disp_won", payload);

    expect(res.status).toBe("processed");
    expect(wallets.applyInTransaction).toHaveBeenCalledWith(
      prisma,
      "w-1",
      expect.objectContaining({
        type: "credit",
        amountPaise: 100_000,
        idempotencyKey: "rzp_rev_won:disp_1",
        bypassMaxLimit: true,
      }),
    );
    expect(prisma.walletTopup.update).toHaveBeenCalledWith({
      where: { id: "topup-1" },
      data: { status: "captured" },
    });
  });

  it("skips concurrent webhook deliveries while another worker is still in received state", async () => {
    razorpay.verifyWebhookSignature.mockReturnValue(true);
    prisma.paymentWebhookEvent.create.mockRejectedValue(
      new (await import("@prisma/client")).Prisma.PrismaClientKnownRequestError("dup", {
        code: "P2002",
        clientVersion: "7.10.0",
      }),
    );
    prisma.paymentWebhookEvent.findUnique.mockResolvedValue({
      id: "evt-row-1",
      eventId: "evt_in_flight",
      status: "received",
      createdAt: new Date(),
    });

    const raw = Buffer.from('{"event":"payment.captured"}');
    const res = await service.handleRazorpayWebhook(raw, "good-sig", "evt_in_flight", {
      event: "payment.captured",
    });
    expect(res).toEqual({ status: "in_progress", eventId: "evt_in_flight", ok: true });
    expect(wallets.applyInTransaction).not.toHaveBeenCalled();
  });
});
