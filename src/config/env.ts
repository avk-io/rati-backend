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
];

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
  parseInteger(env, "CHECKOUT_SESSION_TTL_MINUTES", 30, 1, 24 * 60, errors);
  parseInteger(env, "OTP_TTL_MINUTES", 5, 1, 60, errors);
  parseInteger(env, "OTP_VERIFIED_WINDOW_MINUTES", 30, 1, 24 * 60, errors);
  parseInteger(env, "WEBHOOK_TIMEOUT_MS", 10_000, 500, 30_000, errors);
  parseInteger(env, "WEBHOOK_MAX_ATTEMPTS", 5, 1, 10, errors);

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
  return (process.env.WALLET_ENFORCED || "false") === "true";
}

export function walletMaxDebitPaise(): number {
  return envInt("WALLET_MAX_DEBIT_PAISE", 10_000_000);
}

export function walletMaxCreditPaise(): number {
  return envInt("WALLET_MAX_CREDIT_PAISE", 50_000_000);
}
