import { describe, it, expect } from "vitest";
import { validateEnv } from "./env";

function validProdEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    NODE_ENV: "production",
    DATABASE_URL: "postgresql://user:pass@localhost:5432/rati",
    API_PUBLIC_URL: "https://api.rati.in",
    CHECKOUT_BASE_URL: "https://checkout.rati.in",
    CORS_ORIGINS: "https://app.rati.in",
    ADMIN_UI_ORIGIN: "https://admin.rati.in",
    ADMIN_SESSION_SECRET: "a_very_long_production_admin_session_secret_32_plus",
    MSG91_AUTH_KEY: "msg91-live-key",
    MSG91_TEMPLATE_ID: "tpl-123",
    TRACKING_WEBHOOK_SECRET: "tracking-live-secret",
    WALLET_ENFORCED: "true",
    RAZORPAY_KEY_ID: "rzp_live_1234567890",
    RAZORPAY_KEY_SECRET: "live_secret",
    RAZORPAY_WEBHOOK_SECRET: "live_webhook_secret",
    DTDC_API_KEY: "dtdc_live_key",
    DTDC_CUSTOMER_CODE: "DTDC123",
    DTDC_API_BASE_URL: "https://api.dtdc.in",
    ...overrides,
  };
}

describe("validateEnv", () => {
  it("accepts a valid production environment", () => {
    expect(() => validateEnv(validProdEnv())).not.toThrow();
  });

  it("refuses to boot in production when WALLET_ENFORCED is false or missing", () => {
    expect(() => validateEnv(validProdEnv({ WALLET_ENFORCED: "false" }))).toThrow(
      /WALLET_ENFORCED must be "true"/,
    );
    expect(() => validateEnv(validProdEnv({ WALLET_ENFORCED: undefined }))).toThrow(
      /WALLET_ENFORCED must be "true"/,
    );
  });

  it("rejects rzp_test_ keys and placeholder secrets in production", () => {
    expect(() => validateEnv(validProdEnv({ RAZORPAY_KEY_ID: "rzp_test_12345" }))).toThrow(
      /RAZORPAY_KEY_ID must start with rzp_live_/,
    );
    expect(() => validateEnv(validProdEnv({ DTDC_API_KEY: "YOUR_DTDC_API_KEY" }))).toThrow(
      /DTDC_API_KEY must not be a placeholder/,
    );
  });

  it("allows placeholder keys in development mode", () => {
    expect(() =>
      validateEnv({
        NODE_ENV: "development",
        DATABASE_URL: "postgresql://localhost:5432/rati_dev",
        RAZORPAY_KEY_ID: "YOUR_RAZORPAY_KEY_ID",
        DTDC_API_BASE_URL: "YOUR_DTDC_API_BASE_URL",
        WALLET_ENFORCED: "false",
      }),
    ).not.toThrow();
  });

  it("rejects http CORS_ORIGINS, SEED_DEMO_DATA=true, and missing TRACKING_WEBHOOK_SECRET in production", () => {
    expect(() => validateEnv(validProdEnv({ CORS_ORIGINS: "http://app.rati.in" }))).toThrow(
      /CORS_ORIGINS must use https/,
    );
    expect(() => validateEnv(validProdEnv({ SEED_DEMO_DATA: "true" }))).toThrow(
      /SEED_DEMO_DATA must not be enabled/,
    );
    expect(() => validateEnv(validProdEnv({ TRACKING_WEBHOOK_SECRET: "" }))).toThrow(
      /TRACKING_WEBHOOK_SECRET is required/,
    );
  });
});
