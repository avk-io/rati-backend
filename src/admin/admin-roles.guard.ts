import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ADMIN_PUBLIC_METADATA, ADMIN_ROLES_METADATA, type AdminRole } from "./admin.constants";
import type { AdminRequest } from "./admin.types";

/**
 * Authorizes an already-authenticated admin against the route's role list.
 *
 * A route with no @AdminRoles() metadata is denied, so a newly added handler
 * cannot silently become accessible to every signed-in admin.
 */
@Injectable()
export class AdminRolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(ADMIN_PUBLIC_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const roles = this.reflector.getAllAndOverride<AdminRole[]>(ADMIN_ROLES_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!roles || roles.length === 0) {
      throw new ForbiddenException({
        code: "ADMIN_ROLE_REQUIRED",
        message: "This admin route has no role policy",
      });
    }

    const request = context.switchToHttp().getRequest<AdminRequest>();
    const admin = request.admin;
    if (!admin) {
      throw new UnauthorizedException({
        code: "ADMIN_SESSION_REQUIRED",
        message: "Admin authentication required",
      });
    }

    if (!roles.includes(admin.role as AdminRole)) {
      throw new ForbiddenException({
        code: "INSUFFICIENT_ROLE",
        message: "Your admin role is not allowed to perform this action",
      });
    }

    return true;
  }
}
