import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { hash, verify } from "@node-rs/argon2";
import type { AdminSession, AdminUser } from "@prisma/client";
import * as crypto from "crypto";
import { adminSessionSecret } from "../config/env";
import { PrismaService } from "../prisma/prisma.service";
import {
  ADMIN_COOKIE_NAME,
  ADMIN_LOGIN_EMAIL_MAX_ATTEMPTS,
  ADMIN_LOGIN_IP_MAX_ATTEMPTS,
  ADMIN_LOGIN_LOCK_MS,
  ADMIN_LOGIN_MAX_FAILURES,
  ADMIN_LOGIN_WINDOW_MS,
  ADMIN_PASSWORD_MAX_LENGTH,
  ADMIN_PASSWORD_MIN_LENGTH,
  ADMIN_SESSION_ABSOLUTE_MS,
  ADMIN_SESSION_IDLE_MS,
  type AdminRole,
} from "./admin.constants";
import type { AdminRequest } from "./admin.types";

// Argon2id is the default algorithm in @node-rs/argon2. The numeric 2 is used
// instead of the ambient const enum, which isolatedModules cannot reference.
const ARGON2_OPTIONS = {
  algorithm: 2,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

/** Deliberately the same message for every credential failure. */
export const GENERIC_LOGIN_ERROR = "Invalid email or password";

export interface PublicAdmin {
  id: string;
  email: string;
  role: AdminRole;
  status: string;
  mustChangePassword: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function clientIp(request: AdminRequest): string {
  const forwarded = request.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length > 0) {
    return forwarded.split(",")[0].trim();
  }
  return request.ip || request.socket?.remoteAddress || "unknown";
}

function userAgent(request: AdminRequest): string | null {
  const value = request.headers["user-agent"];
  return typeof value === "string" ? value.slice(0, 500) : null;
}

export function toPublicAdmin(admin: AdminUser): PublicAdmin {
  return {
    id: admin.id,
    email: admin.email,
    role: admin.role as AdminRole,
    status: admin.status,
    mustChangePassword: admin.mustChangePassword,
    lastLoginAt: admin.lastLoginAt,
    createdAt: admin.createdAt,
    updatedAt: admin.updatedAt,
  };
}

@Injectable()
export class AdminSessionService {
  private readonly logger = new Logger(AdminSessionService.name);
  private dummyHashPromise: Promise<string> | null = null;

  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------------------
  // Password helpers
  // ---------------------------------------------------------------------------

  async hashPassword(password: string): Promise<string> {
    return hash(password, ARGON2_OPTIONS);
  }

  async verifyPassword(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password, ARGON2_OPTIONS);
    } catch {
      return false;
    }
  }

  validatePasswordStrength(password: string): void {
    if (typeof password !== "string") {
      throw new BadRequestException("password must be a string");
    }
    if (password.length < ADMIN_PASSWORD_MIN_LENGTH) {
      throw new BadRequestException(
        `password must be at least ${ADMIN_PASSWORD_MIN_LENGTH} characters`,
      );
    }
    if (password.length > ADMIN_PASSWORD_MAX_LENGTH) {
      throw new BadRequestException(
        `password must be at most ${ADMIN_PASSWORD_MAX_LENGTH} characters`,
      );
    }
    if (!/[a-zA-Z]/.test(password) || !/\d/.test(password)) {
      throw new BadRequestException("password must contain at least one letter and one number");
    }
  }

  private async dummyHash(): Promise<string> {
    if (!this.dummyHashPromise) {
      this.dummyHashPromise = hash(
        crypto.randomBytes(32).toString("base64url"),
        ARGON2_OPTIONS,
      );
    }
    return this.dummyHashPromise;
  }

  // ---------------------------------------------------------------------------
  // Login rate limiting / account lockout
  // ---------------------------------------------------------------------------

  private async countRecentAttempts(key: "ip" | "email", value: string, now: Date): Promise<number> {
    const since = new Date(now.getTime() - ADMIN_LOGIN_WINDOW_MS);
    if (key === "ip") {
      return this.prisma.adminLoginAttempt.count({
        where: { ip: value, createdAt: { gte: since } },
      });
    }
    return this.prisma.adminLoginAttempt.count({
      where: { email: value, createdAt: { gte: since } },
    });
  }

  private async assertLoginRateLimits(email: string, request: AdminRequest): Promise<void> {
    const now = new Date();
    const ip = clientIp(request);

    const ipCount = await this.countRecentAttempts("ip", ip, now);
    if (ipCount >= ADMIN_LOGIN_IP_MAX_ATTEMPTS) {
      throw new HttpException(
        { code: "LOGIN_RATE_LIMITED", message: "Too many login attempts. Try again later." },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const emailCount = await this.countRecentAttempts("email", email, now);
    if (emailCount >= ADMIN_LOGIN_EMAIL_MAX_ATTEMPTS) {
      throw new HttpException(
        { code: "LOGIN_RATE_LIMITED", message: "Too many login attempts. Try again later." },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private async recordLoginAttempt(
    request: AdminRequest,
    email: string,
    success: boolean,
  ): Promise<void> {
    try {
      await this.prisma.adminLoginAttempt.create({
        data: {
          ip: clientIp(request),
          email,
          success,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Could not persist admin login attempt: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Session creation / validation
  // ---------------------------------------------------------------------------

  private sign(sessionId: string, token: string): string {
    return crypto
      .createHmac("sha256", adminSessionSecret())
      .update(`${sessionId}.${token}`)
      .digest("base64url");
  }

  private encodeCookie(sessionId: string, token: string): string {
    return `${sessionId}.${token}.${this.sign(sessionId, token)}`;
  }

  parseCookie(cookieHeader: string | undefined): { sessionId: string; token: string } | null {
    if (!cookieHeader) return null;

    let raw: string | null = null;
    for (const part of cookieHeader.split(";")) {
      const index = part.indexOf("=");
      if (index < 0) continue;
      const name = part.slice(0, index).trim();
      if (name === ADMIN_COOKIE_NAME) {
        raw = part.slice(index + 1).trim();
        break;
      }
    }
    if (!raw) return null;

    try {
      raw = decodeURIComponent(raw);
    } catch {
      return null;
    }

    const pieces = raw.split(".");
    if (pieces.length !== 3) return null;
    const [sessionId, token, signature] = pieces;
    if (!sessionId || !token || !signature) return null;

    const expected = this.sign(sessionId, token);
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    return { sessionId, token };
  }

  async createSession(admin: AdminUser, request: AdminRequest) {
    const token = crypto.randomBytes(32).toString("base64url");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ADMIN_SESSION_ABSOLUTE_MS);

    const session = await this.prisma.adminSession.create({
      data: {
        adminId: admin.id,
        tokenHash: sha256(token),
        ip: clientIp(request),
        userAgent: userAgent(request),
        createdAt: now,
        lastSeenAt: now,
        expiresAt,
      },
    });

    return {
      session,
      cookieValue: this.encodeCookie(session.id, token),
      expiresAt,
    };
  }

  async validateSession(cookieValue: string | undefined): Promise<{
    session: AdminSession;
    admin: AdminUser;
  } | null> {
    const parsed = this.parseCookie(cookieValue);
    if (!parsed) return null;

    const session = await this.prisma.adminSession.findUnique({
      where: { id: parsed.sessionId },
      include: { admin: true },
    });
    if (!session) return null;

    if (session.tokenHash !== sha256(parsed.token)) return null;

    const now = Date.now();
    const absoluteExpired = session.expiresAt.getTime() <= now;
    const idleExpired =
      session.lastSeenAt.getTime() + ADMIN_SESSION_IDLE_MS <= now;
    if (absoluteExpired || idleExpired) {
      await this.revokeSession(session.id);
      return null;
    }
    if (session.revokedAt) return null;
    if (session.admin.status !== "active") {
      await this.revokeSession(session.id);
      return null;
    }

    return { session, admin: session.admin };
  }

  /** Avoid a database write on every request from an active admin. */
  async touchSession(session: AdminSession): Promise<void> {
    if (Date.now() - session.lastSeenAt.getTime() < 60_000) return;
    await this.prisma.adminSession
      .update({
        where: { id: session.id },
        data: { lastSeenAt: new Date() },
      })
      .catch(() => undefined);
  }

  async revokeSession(sessionId: string): Promise<void> {
    await this.prisma.adminSession.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async revokeAllSessions(adminId: string, exceptSessionId?: string): Promise<void> {
    await this.prisma.adminSession.updateMany({
      where: {
        adminId,
        revokedAt: null,
        ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}),
      },
      data: { revokedAt: new Date() },
    });
  }

  // ---------------------------------------------------------------------------
  // Login / logout
  // ---------------------------------------------------------------------------

  async login(email: string, password: string, request: AdminRequest) {
    const normalizedEmail = String(email || "").trim().toLowerCase();
    await this.assertLoginRateLimits(normalizedEmail, request);

    const admin = await this.prisma.adminUser.findUnique({
      where: { email: normalizedEmail },
    });

    if (!admin) {
      // Keep timing close to a real password check and never reveal whether
      // the email exists.
      await this.verifyPassword(await this.dummyHash(), password).catch(() => false);
      await this.recordLoginAttempt(request, normalizedEmail, false);
      throw new UnauthorizedException({
        code: "INVALID_CREDENTIALS",
        message: GENERIC_LOGIN_ERROR,
      });
    }

    if (admin.status !== "active" || (admin.lockedUntil && admin.lockedUntil > new Date())) {
      // Do not disclose whether the account is disabled or locked.
      await this.verifyPassword(await this.dummyHash(), password).catch(() => false);
      await this.recordLoginAttempt(request, normalizedEmail, false);
      throw new UnauthorizedException({
        code: "INVALID_CREDENTIALS",
        message: GENERIC_LOGIN_ERROR,
      });
    }

    const valid = await this.verifyPassword(admin.passwordHash, password);
    if (!valid) {
      const updated = await this.prisma.adminUser.update({
        where: { id: admin.id },
        data: { failedAttempts: { increment: 1 } },
        select: { failedAttempts: true },
      });

      if (updated.failedAttempts >= ADMIN_LOGIN_MAX_FAILURES) {
        await this.prisma.adminUser.update({
          where: { id: admin.id },
          data: {
            failedAttempts: ADMIN_LOGIN_MAX_FAILURES,
            lockedUntil: new Date(Date.now() + ADMIN_LOGIN_LOCK_MS),
          },
        });
      }

      await this.recordLoginAttempt(request, normalizedEmail, false);
      throw new UnauthorizedException({
        code: "INVALID_CREDENTIALS",
        message: GENERIC_LOGIN_ERROR,
      });
    }

    const now = new Date();
    await this.prisma.adminUser.update({
      where: { id: admin.id },
      data: { failedAttempts: 0, lockedUntil: null, lastLoginAt: now },
    });

    await this.recordLoginAttempt(request, normalizedEmail, true);

    const { session, cookieValue, expiresAt } = await this.createSession(
      { ...admin, lastLoginAt: now, failedAttempts: 0, lockedUntil: null },
      request,
    );

    return {
      admin: { ...admin, lastLoginAt: now, failedAttempts: 0, lockedUntil: null },
      session,
      cookieValue,
      expiresAt,
    };
  }

  async changePassword(
    adminId: string,
    currentSessionId: string,
    currentPassword: string,
    newPassword: string,
  ) {
    const admin = await this.prisma.adminUser.findUnique({ where: { id: adminId } });
    if (!admin) throw new NotFoundException("Admin not found");

    const valid = await this.verifyPassword(admin.passwordHash, currentPassword);
    if (!valid) {
      throw new UnauthorizedException({
        code: "INVALID_CREDENTIALS",
        message: "Current password is incorrect",
      });
    }

    this.validatePasswordStrength(newPassword);
    if (currentPassword === newPassword) {
      throw new BadRequestException("new password must be different from the current password");
    }

    const passwordHash = await this.hashPassword(newPassword);
    await this.prisma.$transaction(async (tx) => {
      await tx.adminUser.update({
        where: { id: admin.id },
        data: {
          passwordHash,
          mustChangePassword: false,
          failedAttempts: 0,
          lockedUntil: null,
        },
      });
      await tx.adminSession.updateMany({
        where: { adminId: admin.id, revokedAt: null, id: { not: currentSessionId } },
        data: { revokedAt: new Date() },
      });
    });

    return { changed: true };
  }

  // ---------------------------------------------------------------------------
  // Admin management (admin role only; controllers enforce roles)
  // ---------------------------------------------------------------------------

  async listAdmins() {
    const admins = await this.prisma.adminUser.findMany({
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    return admins.map(toPublicAdmin);
  }

  async createAdmin(input: { email: string; role: AdminRole }) {
    const email = String(input.email || "").trim().toLowerCase();
    const role = input.role;
    if (!["admin", "finance"].includes(role)) {
      throw new BadRequestException("role must be admin or finance");
    }

    const existing = await this.prisma.adminUser.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictException("An admin with this email already exists");
    }

    const temporaryPassword = crypto.randomBytes(18).toString("base64url");
    const passwordHash = await this.hashPassword(temporaryPassword);
    const admin = await this.prisma.adminUser.create({
      data: {
        email,
        passwordHash,
        role,
        status: "active",
        mustChangePassword: true,
      },
    });

    this.logger.log(`Created admin ${admin.email} (${admin.role})`);
    return { admin: toPublicAdmin(admin), temporaryPassword };
  }

  async updateAdmin(
    actorId: string,
    adminId: string,
    input: { status?: "active" | "disabled"; role?: AdminRole },
  ) {
    if (actorId === adminId && input.status === "disabled") {
      throw new BadRequestException("You cannot disable your own admin account");
    }
    if (actorId === adminId && input.role && input.role !== "admin") {
      throw new BadRequestException("You cannot remove your own admin role");
    }

    const admin = await this.prisma.adminUser.findUnique({ where: { id: adminId } });
    if (!admin) throw new NotFoundException("Admin not found");

    const data: Record<string, unknown> = {};
    if (input.status !== undefined) {
      if (!["active", "disabled"].includes(input.status)) {
        throw new BadRequestException("status must be active or disabled");
      }
      data.status = input.status;
    }
    if (input.role !== undefined) {
      if (!["admin", "finance"].includes(input.role)) {
        throw new BadRequestException("role must be admin or finance");
      }
      data.role = input.role;
    }
    if (Object.keys(data).length === 0) {
      throw new BadRequestException("No updatable fields supplied");
    }

    const updated = await this.prisma.adminUser.update({
      where: { id: adminId },
      data,
    });
    if (input.status === "disabled") {
      await this.revokeAllSessions(adminId);
    }

    return toPublicAdmin(updated);
  }

  async resetAdminPassword(adminId: string) {
    const admin = await this.prisma.adminUser.findUnique({ where: { id: adminId } });
    if (!admin) throw new NotFoundException("Admin not found");

    const temporaryPassword = crypto.randomBytes(18).toString("base64url");
    const passwordHash = await this.hashPassword(temporaryPassword);

    await this.prisma.$transaction(async (tx) => {
      await tx.adminUser.update({
        where: { id: adminId },
        data: {
          passwordHash,
          mustChangePassword: true,
          failedAttempts: 0,
          lockedUntil: null,
        },
      });
      await tx.adminSession.updateMany({
        where: { adminId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });

    return { admin: toPublicAdmin(admin), temporaryPassword };
  }
}
