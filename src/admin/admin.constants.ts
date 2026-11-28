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

export type AdminRole = "admin" | "finance";
