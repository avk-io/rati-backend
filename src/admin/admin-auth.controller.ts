import {
  Body,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Response } from "express";
import { adminUiOrigin } from "../config/env";
import { ADMIN_COOKIE_NAME, ADMIN_COOKIE_PATH, ADMIN_SESSION_ABSOLUTE_MS } from "./admin.constants";
import { AdminController, AdminPublic, AdminRoles, AuditAction } from "./admin.decorators";
import { ChangePasswordDto, LoginDto } from "./admin.dto";
import { AdminSessionService, toPublicAdmin } from "./admin-session.service";
import type { AdminRequest } from "./admin.types";

function cookieOptions() {
  return {
    httpOnly: true,
    secure: adminUiOrigin().startsWith("https://"),
    sameSite: "lax" as const,
    path: ADMIN_COOKIE_PATH,
    maxAge: ADMIN_SESSION_ABSOLUTE_MS,
  };
}

@AdminController("auth")
export class AdminAuthController {
  constructor(private readonly sessions: AdminSessionService) {}

  @Post("login")
  @HttpCode(200)
  @AdminPublic()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @AuditAction("admin.login")
  async login(
    @Body() dto: LoginDto,
    @Req() request: AdminRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.sessions.login(dto.email, dto.password, request);

    request.admin = result.admin;
    request.adminId = result.admin.id;
    request.adminSessionId = result.session.id;

    response.cookie(ADMIN_COOKIE_NAME, result.cookieValue, {
      ...cookieOptions(),
      expires: result.expiresAt,
    });

    return {
      admin: toPublicAdmin(result.admin),
      mustChangePassword: result.admin.mustChangePassword,
      expiresAt: result.expiresAt,
    };
  }

  @Post("logout")
  @HttpCode(200)
  @AdminRoles("admin", "finance")
  @AuditAction("admin.logout")
  async logout(
    @Req() request: AdminRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    if (request.adminSessionId) {
      await this.sessions.revokeSession(request.adminSessionId);
    }
    response.clearCookie(ADMIN_COOKIE_NAME, {
      httpOnly: true,
      secure: adminUiOrigin().startsWith("https://"),
      sameSite: "lax",
      path: ADMIN_COOKIE_PATH,
    });
    return { loggedOut: true };
  }

  @Get("me")
  @AdminRoles("admin", "finance")
  me(@Req() request: AdminRequest) {
    return { admin: request.admin ? toPublicAdmin(request.admin) : null };
  }

  @Post("change-password")
  @HttpCode(200)
  @AdminRoles("admin", "finance")
  @AuditAction("admin.password_change")
  changePassword(@Body() dto: ChangePasswordDto, @Req() request: AdminRequest) {
    return this.sessions.changePassword(
      request.adminId!,
      request.adminSessionId!,
      dto.currentPassword,
      dto.newPassword,
    );
  }
}
