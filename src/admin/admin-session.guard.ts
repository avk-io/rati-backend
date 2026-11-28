import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ADMIN_PUBLIC_METADATA } from "./admin.constants";
import { AdminSessionService } from "./admin-session.service";
import type { AdminRequest } from "./admin.types";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const PASSWORD_CHANGE_ALLOWED_PATHS = new Set([
  "/admin/auth/me",
  "/admin/auth/change-password",
  "/admin/auth/logout",
]);

/**
 * Authenticates /admin by the httpOnly session cookie.
 *
 * This guard also enforces the CSRF header requirement. It runs before the
 * role guard so no handler can be reached with a brand API key.
 */
@Injectable()
export class AdminSessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: AdminSessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AdminRequest>();

    if (MUTATING_METHODS.has(String(request.method).toUpperCase())) {
      const requestedWith = request.headers["x-requested-with"];
      if (!requestedWith || (typeof requestedWith === "string" && !requestedWith.trim())) {
        throw new BadRequestException({
          code: "CSRF_HEADER_REQUIRED",
          message: "X-Requested-With header is required for mutating admin requests",
        });
      }
    }

    const isPublic = this.reflector.getAllAndOverride<boolean>(ADMIN_PUBLIC_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    if (MUTATING_METHODS.has(String(request.method).toUpperCase())) {
      const idempotencyKey = request.headers["idempotency-key"];
      if (
        !idempotencyKey ||
        (typeof idempotencyKey === "string" && !idempotencyKey.trim())
      ) {
        throw new BadRequestException({
          code: "IDEMPOTENCY_KEY_REQUIRED",
          message: "Idempotency-Key header is required for mutating admin requests",
        });
      }
    }

    const cookie = request.headers.cookie;
    const session = await this.sessions.validateSession(
      typeof cookie === "string" ? cookie : undefined,
    );
    if (!session) {
      throw new UnauthorizedException({
        code: "ADMIN_SESSION_REQUIRED",
        message: "Admin authentication required",
      });
    }

    await this.sessions.touchSession(session.session);

    request.admin = session.admin;
    request.adminId = session.admin.id;
    request.adminSessionId = session.session.id;

    if (session.admin.mustChangePassword) {
      const path = String(request.originalUrl || request.url || "").split("?")[0];
      if (!PASSWORD_CHANGE_ALLOWED_PATHS.has(path)) {
        throw new ForbiddenException({
          code: "PASSWORD_CHANGE_REQUIRED",
          message: "You must change your temporary password before using the admin API",
        });
      }
    }

    return true;
  }
}
