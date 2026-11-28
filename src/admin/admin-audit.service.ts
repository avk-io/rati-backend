import { Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import type { AdminRequest } from "./admin.types";

export interface AuditRecord {
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: unknown;
}

@Injectable()
export class AdminAuditService {
  private readonly logger = new Logger(AdminAuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  clientIp(request: AdminRequest): string | null {
    const forwarded = request.headers["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.length > 0) {
      return forwarded.split(",")[0].trim().slice(0, 100);
    }
    return (request.ip || request.socket?.remoteAddress || "").slice(0, 100) || null;
  }

  userAgent(request: AdminRequest): string | null {
    const value = request.headers["user-agent"];
    return typeof value === "string" ? value.slice(0, 500) : null;
  }

  /** Append one audit row. Auditing must never break the request it records. */
  async record(request: AdminRequest, record: AuditRecord): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          adminId: request.adminId || request.admin?.id || null,
          action: record.action.slice(0, 100),
          targetType: record.targetType ? record.targetType.slice(0, 100) : null,
          targetId: record.targetId ? String(record.targetId).slice(0, 200) : null,
          metadata: record.metadata === undefined ? undefined : (record.metadata as any),
          ip: this.clientIp(request),
          userAgent: this.userAgent(request),
          requestId: request.requestId?.slice(0, 128) ?? null,
        },
      });
    } catch (error) {
      this.logger.error(
        `Could not write audit log for ${record.action}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
