import { applyDecorators, Controller, SetMetadata, UseGuards, UseInterceptors } from "@nestjs/common";
import type { AdminRole } from "./admin.constants";
import {
  ADMIN_AUDIT_ACTION_METADATA,
  ADMIN_PUBLIC_METADATA,
  ADMIN_ROLES_METADATA,
} from "./admin.constants";
import { AdminSessionGuard } from "./admin-session.guard";
import { AdminRolesGuard } from "./admin-roles.guard";
import { AdminAuditInterceptor } from "./admin-audit.interceptor";

/** Roles allowed to call a handler. The guard reads the most specific value. */
export const AdminRoles = (...roles: AdminRole[]) =>
  SetMetadata(ADMIN_ROLES_METADATA, roles);

/** Marks a route that does not require an admin session (only login). */
export const AdminPublic = () => SetMetadata(ADMIN_PUBLIC_METADATA, true);

/** Action name written to AuditLog for a successful mutating request. */
export const AuditAction = (action: string) =>
  SetMetadata(ADMIN_AUDIT_ACTION_METADATA, action);

/**
 * Shared controller decorator. Every admin controller gets the session guard,
 * the role guard (in that order) and the audit interceptor.
 */
export const AdminController = (path: string) =>
  applyDecorators(
    Controller(`admin/${path}`),
    UseGuards(AdminSessionGuard, AdminRolesGuard),
    UseInterceptors(AdminAuditInterceptor),
  );

export const AdminRootController = () =>
  applyDecorators(
    Controller("admin"),
    UseGuards(AdminSessionGuard, AdminRolesGuard),
    UseInterceptors(AdminAuditInterceptor),
  );
