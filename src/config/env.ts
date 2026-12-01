/**
 * Environment validation. Runs once at boot, before any provider is created.
 *
 * Rules:
 *  - Production refuses to start if a required secret or public URL is missing.
 *  - Development may omit integrations, but never silently invents production URLs.
 *  - Values that other modules parse (ports, TTLs, CORS) are validated here so a
 *    typo fails at boot instead of at request time.
 */

export type Env = Record<string, string | undefined>;

const PRODUCTION_REQUIRED = [
  "DATABASE_URL",
  "API_PUBLIC_URL",
  "CHECKOUT_BASE_URL",
  "CORS_ORIGINS",
  "ADMIN_UI_ORIGIN",
  "ADMIN_SESSION_SECRET",
  "MSG91_AUTH_KEY",
  "MSG91_TEMPLATE_ID",
  "TRACKING_WEBHOOK_SECRET",
  "RAZORPAY_KEY_ID",
  "RAZORPAY_KEY_SECRET",
  "RAZORPAY_WEBHOOK_SECRET",
  "DTDC_API_KEY",
  "DTDC_CUSTOMER_CODE",
  "DTDC_API_BASE_URL",
];

export function isPlaceholderValue(value: string | undefined): boolean {
  const trimmed = (value || "").trim();
  if (!trimmed) return true;
  return /^(YOUR_|REPLACE_|PLACEHOLDER_|CHANGEME)/i.test(trimmed);
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function parseInteger(
  env: Env,
  name: string,
  fallback: number,
  min: number,
  max: number,
  errors: string[],
): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    errors.push(`${name} must be an integer between ${min} and ${max} (received "${raw}")`);
    return fallback;
  }
  return parsed;
}

export function validateEnv(config: Env): Env {
  const env: Env = { ...config };
  const errors: string[] = [];
  const isProduction = (env.NODE_ENV || "development") === "production";

  if (isProduction) {
    for (const key of PRODUCTION_REQUIRED) {
      if (!env[key] || !String(env[key]).trim()) {
        errors.push(`${key} is required when NODE_ENV=production`);
      }
    }
  }

  if (!env.DATABASE_URL || !String(env.DATABASE_URL).trim()) {
    errors.push("DATABASE_URL is required");
  }

  for (const key of ["API_PUBLIC_URL", "CHECKOUT_BASE_URL"] as const) {
    const value = env[key]?.trim();
    if (value && !isHttpUrl(value)) {
      errors.push(`${key} must be an absolute http(s) URL (received "${value}")`);
    }
    if (value && isProduction && value.startsWith("http://")) {
      errors.push(`${key} must use https in production (received "${value}")`);
    }
  }

  if (env.CORS_ORIGINS) {
    const origins = env.CORS_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean);
    for (const origin of origins) {
      if (!isHttpUrl(origin)) {
        errors.push(`CORS_ORIGINS contains an invalid origin: "${origin}"`);
      } else if (isProduction && origin.startsWith("http://")) {
        errors.push(`CORS_ORIGINS must use https in production (received "${origin}")`);
      }
    }
  }

  const adminOrigin = env.ADMIN_UI_ORIGIN?.trim();
  if (adminOrigin) {
    if (!isHttpUrl(adminOrigin)) {
      errors.push(`ADMIN_UI_ORIGIN must be an absolute http(s) URL (received "${adminOrigin}")`);
    }
    if (isProduction && adminOrigin.startsWith("http://")) {
      errors.push(`ADMIN_UI_ORIGIN must use https in production (received "${adminOrigin}")`);
    }
  }

  const adminSecret = env.ADMIN_SESSION_SECRET?.trim();
  if (adminSecret && adminSecret.length < 32) {
    errors.push("ADMIN_SESSION_SECRET must be at least 32 characters");
  }

  parseInteger(env, "PORT", 3002, 1, 65535, errors);
  parseInteger(env, "WALLET_MAX_DEBIT_PAISE", 10_000_000, 1, 2_000_000_000, errors);
  parseInteger(env, "WALLET_MAX_CREDIT_PAISE", 50_000_000, 1, 2_000_000_000, errors);
  parseInteger(env, "WALLET_TOPUP_MIN_PAISE", 10_000, 100, 100_000_000, errors);
  parseInteger(env, "WALLET_HOLD_TTL_MINUTES", 30, 1, 24 * 60, errors);
  parseInteger(env, "RAZORPAY_FEE_BPS", 236, 0, 2000, errors);
  parseInteger(env, "DTDC_MARKUP_FLAT_PAISE", 0, 0, 10_000_000, errors);
  parseInteger(env, "DTDC_LOW_BALANCE_THRESHOLD_PAISE", 2_500_000, 0, 2_000_000_000, errors);
  parseInteger(env, "DTDC_CRITICAL_STOP_THRESHOLD_PAISE", 200_000, 0, 2_000_000_000, errors);
  parseInteger(env, "CHECKOUT_SESSION_TTL_MINUTES", 30, 1, 24 * 60, errors);
  parseInteger(env, "OTP_TTL_MINUTES", 5, 1, 60, errors);
  parseInteger(env, "OTP_VERIFIED_WINDOW_MINUTES", 30, 1, 24 * 60, errors);
  parseInteger(env, "WEBHOOK_TIMEOUT_MS", 10_000, 500, 30_000, errors);
  parseInteger(env, "WEBHOOK_MAX_ATTEMPTS", 5, 1, 10, errors);

  if (env.DTDC_MARKUP_PCT !== undefined && env.DTDC_MARKUP_PCT !== "") {
    const pct = Number(env.DTDC_MARKUP_PCT);
    if (!Number.isFinite(pct) || pct < 0 || pct > 500) {
      errors.push(`DTDC_MARKUP_PCT must be a number between 0 and 500 (received "${env.DTDC_MARKUP_PCT}")`);
    }
  }

  if (env.RAZORPAY_FEE_POLICY && !["absorb", "pass_on"].includes(env.RAZORPAY_FEE_POLICY.trim())) {
    errors.push(`RAZORPAY_FEE_POLICY must be "absorb" or "pass_on" (received "${env.RAZORPAY_FEE_POLICY}")`);
  }

  const dtdcBaseUrl = env.DTDC_API_BASE_URL?.trim();
  if (dtdcBaseUrl && !isPlaceholderValue(dtdcBaseUrl)) {
    if (!isHttpUrl(dtdcBaseUrl)) {
      errors.push(`DTDC_API_BASE_URL must be an absolute http(s) URL (received "${dtdcBaseUrl}")`);
    } else if (isProduction && dtdcBaseUrl.startsWith("http://")) {
      errors.push(`DTDC_API_BASE_URL must use https in production (received "${dtdcBaseUrl}")`);
    }
  }

  const alertWebhook = env.ADMIN_ALERT_WEBHOOK_URL?.trim();
  if (alertWebhook && !isPlaceholderValue(alertWebhook)) {
    if (!isHttpUrl(alertWebhook)) {
      errors.push(`ADMIN_ALERT_WEBHOOK_URL must be an absolute http(s) URL (received "${alertWebhook}")`);
    } else if (isProduction && alertWebhook.startsWith("http://")) {
      errors.push(`ADMIN_ALERT_WEBHOOK_URL must use https in production (received "${alertWebhook}")`);
    }
  }

  if (isProduction) {
    if ((env.WALLET_ENFORCED || "false") !== "true") {
      errors.push("WALLET_ENFORCED must be \"true\" when NODE_ENV=production");
    }
    const rzpKey = env.RAZORPAY_KEY_ID?.trim() || "";
    if (rzpKey && !rzpKey.startsWith("rzp_live_")) {
      errors.push("RAZORPAY_KEY_ID must start with rzp_live_ in production (test keys are rejected)");
    }
    for (const key of [
      "ADMIN_SESSION_SECRET",
      "MSG91_AUTH_KEY",
      "MSG91_TEMPLATE_ID",
      "TRACKING_WEBHOOK_SECRET",
      "RAZORPAY_KEY_ID",
      "RAZORPAY_KEY_SECRET",
      "RAZORPAY_WEBHOOK_SECRET",
      "DTDC_API_KEY",
      "DTDC_CUSTOMER_CODE",
      "DTDC_API_BASE_URL",
    ] as const) {
      if (env[key] && isPlaceholderValue(env[key])) {
        errors.push(`${key} must not be a placeholder value in production`);
      }
    }
  }

  if (env.SEED_DEMO_DATA === "true" && isProduction) {
    errors.push("SEED_DEMO_DATA must not be enabled in production");
  }
  if (env.OTP_DEV_MODE === "true" && isProduction) {
    errors.push("OTP_DEV_MODE must not be enabled in production");
  }
  if (!env.MSG91_AUTH_KEY && isProduction) {
    // Covered by PRODUCTION_REQUIRED, kept here so the reason is explicit.
    if (!errors.some((e) => e.startsWith("MSG91_AUTH_KEY"))) {
      errors.push("MSG91_AUTH_KEY is required in production so the development OTP fallback can never run");
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid environment configuration:\n  - ${errors.join("\n  - ")}`);
  }

  // Development-only defaults. These never apply in production because
  // API_PUBLIC_URL and CHECKOUT_BASE_URL are required there.
  if (!isProduction) {
    env.CHECKOUT_BASE_URL = env.CHECKOUT_BASE_URL || "http://localhost:3100";
    env.API_PUBLIC_URL = env.API_PUBLIC_URL || "http://localhost:3002";
    env.CORS_ORIGINS = env.CORS_ORIGINS || "http://localhost:3100";
    env.ADMIN_UI_ORIGIN = env.ADMIN_UI_ORIGIN || "http://localhost:3400";
    // Development-only fallback. Production requires an explicit value.
    env.ADMIN_SESSION_SECRET =
      env.ADMIN_SESSION_SECRET || "rati-admin-development-session-secret-change-me";
  }

  return env;
}

export function isProduction(): boolean {
  return (process.env.NODE_ENV || "development") === "production";
}

export function otpDevModeEnabled(): boolean {
  if (isProduction()) return false;
  return (process.env.OTP_DEV_MODE || "true") === "true";
}

export function envInt(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function corsOrigins(): string[] {
  return (process.env.CORS_ORIGINS || "http://localhost:3100")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export function adminUiOrigin(): string {
  return (process.env.ADMIN_UI_ORIGIN || "http://localhost:3400").replace(/\/+$/, "");
}

export function adminSessionSecret(): string {
  return process.env.ADMIN_SESSION_SECRET || "rati-admin-development-session-secret-change-me";
}

export function walletEnforced(): boolean {
  if (isProduction()) return true;
  return (process.env.WALLET_ENFORCED || "false") === "true";
}

export function dtdcPoolEnforced(): boolean {
  if (isProduction()) return true;
  return (process.env.DTDC_POOL_ENFORCED || "false") === "true";
}

export function walletMaxDebitPaise(): number {
  return envInt("WALLET_MAX_DEBIT_PAISE", 10_000_000);
}

export function walletMaxCreditPaise(): number {
  return envInt("WALLET_MAX_CREDIT_PAISE", 50_000_000);
}

export function walletTopupMinPaise(): number {
  return envInt("WALLET_TOPUP_MIN_PAISE", 10_000);
}

export function walletHoldTtlMinutes(): number {
  return envInt("WALLET_HOLD_TTL_MINUTES", 30);
}

export function razorpayFeePolicy(): "absorb" | "pass_on" {
  return process.env.RAZORPAY_FEE_POLICY === "pass_on" ? "pass_on" : "absorb";
}

export function razorpayFeeBps(): number {
  return envInt("RAZORPAY_FEE_BPS", 236);
}

export function razorpayConfig() {
  const keyId = (process.env.RAZORPAY_KEY_ID || "").trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || "").trim();
  const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET || "").trim();
  return {
    keyId: isPlaceholderValue(keyId) ? "" : keyId,
    keySecret: isPlaceholderValue(keySecret) ? "" : keySecret,
    webhookSecret: isPlaceholderValue(webhookSecret) ? "" : webhookSecret,
  };
}

export function dtdcConfig() {
  const baseUrl = (process.env.DTDC_API_BASE_URL || "").trim().replace(/\/+$/, "");
  const apiKey = (process.env.DTDC_API_KEY || "").trim();
  const customerCode = (process.env.DTDC_CUSTOMER_CODE || "").trim();
  const trackingApiKey = (process.env.DTDC_TRACKING_API_KEY || "").trim();
  const markupPct = Number(process.env.DTDC_MARKUP_PCT ?? 0);
  return {
    baseUrl: isPlaceholderValue(baseUrl) ? "" : baseUrl,
    apiKey: isPlaceholderValue(apiKey) ? "" : apiKey,
    customerCode: isPlaceholderValue(customerCode) ? "" : customerCode,
    trackingApiKey: isPlaceholderValue(trackingApiKey) ? "" : trackingApiKey,
    bookPath: (process.env.DTDC_BOOK_PATH || "/customer/integration/consignment/softdata").trim(),
    cancelPath: (process.env.DTDC_CANCEL_PATH || "/customer/integration/consignment/cancel").trim(),
    trackPath: (process.env.DTDC_TRACK_PATH || "/customer/integration/consignment/track").trim(),
    lookupPath: (process.env.DTDC_LOOKUP_PATH || "/customer/integration/consignment/track").trim(),
    surfaceServiceType: (process.env.DTDC_SURFACE_SERVICE_TYPE || "B2C SMART EXPRESS").trim(),
    airServiceType: (process.env.DTDC_AIR_SERVICE_TYPE || "B2C PRIORITY").trim(),
    markupPct: Number.isFinite(markupPct) && markupPct >= 0 ? markupPct : 0,
    markupFlatPaise: envInt("DTDC_MARKUP_FLAT_PAISE", 0),
    lowBalanceThresholdPaise: envInt("DTDC_LOW_BALANCE_THRESHOLD_PAISE", 2_500_000),
    criticalStopThresholdPaise: envInt("DTDC_CRITICAL_STOP_THRESHOLD_PAISE", 200_000),
  };
}

export function adminAlertWebhookUrl(): string {
  const url = (process.env.ADMIN_ALERT_WEBHOOK_URL || "").trim();
  return isPlaceholderValue(url) ? "" : url;
}
