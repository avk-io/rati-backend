import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { DtdcAdapter } from "./dtdc.adapter";

describe("DtdcAdapter", () => {
  const originalEnv = { ...process.env };
  let adapter: DtdcAdapter;

  beforeEach(() => {
    adapter = new DtdcAdapter();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("is unavailable when credentials are missing or placeholders", () => {
    process.env.DTDC_API_BASE_URL = "YOUR_DTDC_API_BASE_URL";
    process.env.DTDC_API_KEY = "YOUR_DTDC_API_KEY";
    process.env.DTDC_CUSTOMER_CODE = "YOUR_DTDC_CUSTOMER_CODE";

    expect(adapter.isAvailable()).toBe(false);
    expect(adapter.capabilities().isDemo).toBe(false);
  });

  it("becomes available and computes wholesale + markup quotes once real keys are provided", async () => {
    process.env.DTDC_API_BASE_URL = "https://dtdc.example.com";
    process.env.DTDC_API_KEY = "real-key";
    process.env.DTDC_CUSTOMER_CODE = "CUST01";
    process.env.DTDC_MARKUP_PCT = "25";
    process.env.DTDC_MARKUP_FLAT_PAISE = "500";

    expect(adapter.isAvailable()).toBe(true);

    const quotes = await adapter.getRates({
      pickupPincode: "411001",
      deliveryPincode: "400001",
      weightGrams: 400,
      dimensionsCm: { length: 10, width: 10, height: 10 },
      paymentMode: "prepaid",
    });

    expect(quotes).toHaveLength(2);
    const surface = quotes.find((q) => q.serviceCode === "dtdc-surface")!;
    expect(surface.isDemo).toBe(false);
    expect(surface.wholesaleAmountPaise).toBe(4200);
    // 4200 + 25% (1050) + 500 flat = 5750
    expect(surface.amountPaise).toBe(5750);
  });
});
