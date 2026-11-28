import { createParamDecorator, ExecutionContext } from "@nestjs/common";
import type { AdminUser } from "@prisma/client";

export interface AdminRequest {
  admin?: AdminUser;
  adminId?: string;
  adminSessionId?: string;
  requestId?: string;
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
  method: string;
  originalUrl?: string;
  url?: string;
  params?: Record<string, string>;
  body?: unknown;
  query?: Record<string, unknown>;
  socket?: { remoteAddress?: string };
}

export const CurrentAdmin = createParamDecorator(
  (field: keyof AdminUser | undefined, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest<AdminRequest>();
    return field ? request.admin?.[field] : request.admin;
  },
);
