import { Injectable } from "@nestjs/common";
import * as crypto from "crypto";
import * as undici from "undici";
import { razorpayConfig } from "../config/env";
import { safeEquals } from "../auth/api-key.guard";

const RAZORPAY_API_BASE = "https://api.razorpay.com/v1";
const RAZORPAY_TIMEOUT_MS = 15_000;

export interface RazorpayOrderResponse {
  id: string;
  amount: number;
  currency: string;
  receipt?: string;
  status: string;
}

export interface RazorpayPaymentResponse {
  id: string;
  order_id: string | null;
  amount: number;
  currency: string;
  status: string;
  error_code?: string | null;
  error_description?: string | null;
}

@Injectable()
export class RazorpayClient {
  isConfigured(): boolean {
    const cfg = razorpayConfig();
    return Boolean(cfg.keyId && cfg.keySecret);
  }

  isWebhookConfigured(): boolean {
    const cfg = razorpayConfig();
    return Boolean(cfg.webhookSecret);
  }

  getKeyId(): string {
    return razorpayConfig().keyId;
  }

  private authHeader(): string {
    const { keyId, keySecret } = razorpayConfig();
    return `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`;
  }

  async createOrder(input: {
    amountPaise: number;
    currency: "INR";
    receipt: string;
    notes: Record<string, string>;
  }): Promise<RazorpayOrderResponse> {
    const res = await undici.fetch(`${RAZORPAY_API_BASE}/orders`, {
      method: "POST",
      signal: AbortSignal.timeout(RAZORPAY_TIMEOUT_MS),
      headers: {
        Authorization: this.authHeader(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        amount: input.amountPaise,
        currency: input.currency,
        receipt: input.receipt,
        notes: input.notes,
      }),
    });

    const data = (await res.json().catch(() => ({}))) as RazorpayOrderResponse & {
      error?: { description?: string; code?: string };
    };
    if (!res.ok || !data?.id) {
      throw new Error(data?.error?.description || `Razorpay order creation failed (${res.status})`);
    }
    return data;
  }

  async fetchPayment(paymentId: string): Promise<RazorpayPaymentResponse> {
    const res = await undici.fetch(
      `${RAZORPAY_API_BASE}/payments/${encodeURIComponent(paymentId)}`,
      {
        method: "GET",
        signal: AbortSignal.timeout(RAZORPAY_TIMEOUT_MS),
        headers: { Authorization: this.authHeader() },
      },
    );

    const data = (await res.json().catch(() => ({}))) as RazorpayPaymentResponse & {
      error?: { description?: string };
    };
    if (!res.ok || !data?.id) {
      throw new Error(data?.error?.description || `Razorpay payment fetch failed (${res.status})`);
    }
    return data;
  }

  async fetchOrderPayments(orderId: string): Promise<RazorpayPaymentResponse[]> {
    const res = await undici.fetch(
      `${RAZORPAY_API_BASE}/orders/${encodeURIComponent(orderId)}/payments`,
      {
        method: "GET",
        signal: AbortSignal.timeout(RAZORPAY_TIMEOUT_MS),
        headers: { Authorization: this.authHeader() },
      },
    );

    const data = (await res.json().catch(() => ({}))) as {
      items?: RazorpayPaymentResponse[];
      error?: { description?: string };
    };
    if (!res.ok) {
      throw new Error(
        data?.error?.description || `Razorpay order payments fetch failed (${res.status})`,
      );
    }
    return Array.isArray(data?.items) ? data.items : [];
  }

  verifyPaymentSignature(orderId: string, paymentId: string, signature: string): boolean {
    const { keySecret } = razorpayConfig();
    if (!keySecret || !orderId || !paymentId || !signature) return false;
    const expected = crypto
      .createHmac("sha256", keySecret)
      .update(`${orderId}|${paymentId}`)
      .digest("hex");
    return safeEquals(expected, signature.trim());
  }

  verifyWebhookSignature(rawBody: Buffer, signature: string): boolean {
    const { webhookSecret } = razorpayConfig();
    if (!webhookSecret || !rawBody || !Buffer.isBuffer(rawBody) || !signature) return false;
    const expected = crypto.createHmac("sha256", webhookSecret).update(rawBody).digest("hex");
    return safeEquals(expected, signature.trim());
  }
}
