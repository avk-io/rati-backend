export const ADMIN_COOKIE_NAME = "rati_admin_session";
export const ADMIN_ROLES_METADATA = "rati_admin_roles";
export const ADMIN_PUBLIC_METADATA = "rati_admin_public";
export const ADMIN_AUDIT_ACTION_METADATA = "rati_admin_audit_action";

export const ADMIN_SESSION_IDLE_MS = 8 * 60 * 60 * 1000;
export const ADMIN_SESSION_ABSOLUTE_MS = 12 * 60 * 60 * 1000;
export const ADMIN_COOKIE_PATH = "/admin";

export const ADMIN_LOGIN_LOCK_MS = 15 * 60 * 1000;
export const ADMIN_LOGIN_MAX_FAILURES = 5;
export const ADMIN_LOGIN_IP_MAX_ATTEMPTS = 20;
export const ADMIN_LOGIN_EMAIL_MAX_ATTEMPTS = 10;
export const ADMIN_LOGIN_WINDOW_MS = 15 * 60 * 1000;

export const ADMIN_PASSWORD_MIN_LENGTH = 12;
export const ADMIN_PASSWORD_MAX_LENGTH = 128;

export const ADMIN_DEFAULT_STATS_RANGE_DAYS = 30;
export const ADMIN_MAX_STATS_RANGE_DAYS = 90;
export const ADMIN_ORDERS_EXPORT_ROW_CAP = 10_000;

export const ORDER_STATUSES = [
  "New",
  "Ready to Ship",
  "Pickup Scheduled",
  "In Transit",
  "Out for Delivery",
  "Delivered",
  "NDR",
  "RTO",
  "Cancelled",
] as const;

export const SHIPPED_ORDER_STATUSES = [
  "Pickup Scheduled",
  "In Transit",
  "Out for Delivery",
  "Delivered",
  "NDR",
  "RTO",
] as const;

export const BRAND_STATS_SORT_FIELDS = [
  "shippedCount",
  "totalOrders",
  "codAmountPaise",
  "lastOrderAt",
  "name",
] as const;

export type BrandStatsSortField = (typeof BRAND_STATS_SORT_FIELDS)[number];
export type AdminRole = "admin" | "finance";
