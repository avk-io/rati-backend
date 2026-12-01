import { Injectable, Logger } from "@nestjs/common";
import * as crypto from "crypto";
import * as os from "os";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class CronLockService {
  private readonly logger = new Logger(CronLockService.name);
  private readonly instancePrefix = `${os.hostname()}-${process.pid}`;

  constructor(private readonly prisma: PrismaService) {}

  async withLock<T>(
    name: string,
    ttlMs: number,
    fn: () => Promise<T>,
  ): Promise<T | { skipped: true }> {
    const owner = `${this.instancePrefix}-${crypto.randomUUID()}`;
    const now = new Date();
    const lockedUntil = new Date(now.getTime() + ttlMs);

    try {
      const acquired = await this.prisma.$queryRaw<Array<{ name: string }>>`
        INSERT INTO "CronLock" ("name", "lockedUntil", "lockedBy", "updatedAt")
        VALUES (${name}, ${lockedUntil}, ${owner}, ${now})
        ON CONFLICT ("name") DO UPDATE
        SET "lockedUntil" = ${lockedUntil},
            "lockedBy" = ${owner},
            "updatedAt" = ${now}
        WHERE "CronLock"."lockedUntil" < ${now}
        RETURNING "name"
      `;
      if (!acquired || acquired.length === 0) {
        return { skipped: true };
      }
    } catch (error) {
      this.logger.warn(
        `Could not acquire cron lock ${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { skipped: true };
    }

    try {
      return await fn();
    } finally {
      await this.prisma.$executeRaw`
        UPDATE "CronLock"
        SET "lockedUntil" = ${new Date(0)}, "updatedAt" = ${new Date()}
        WHERE "name" = ${name} AND "lockedBy" = ${owner}
      `.catch(() => undefined);
    }
  }
}
