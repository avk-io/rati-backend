import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { CronLockService } from "../common/cron-lock.service";
import { PrismaService } from "../prisma/prisma.service";
import { envInt } from "../config/env";

@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger(MaintenanceService.name);

  constructor(
    private prisma: PrismaService,
    @Optional() private readonly cronLock?: CronLockService,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async scheduledCleanup() {
    if (this.cronLock) {
      return this.cronLock.withLock("maintenance:cleanup", 50 * 60_000, () => this.cleanup());
    }
    return this.cleanup();
  }

  async cleanup() {
    const now = new Date();
    const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const abandonedCutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const retentionDays = envInt("DATA_RETENTION_DAYS", 180);
    const retentionCutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);

    const [otps, expiredSessions, oldSessions, oldDeliveries] = await Promise.all([
      this.prisma.otpVerification.deleteMany({
        where: {
          OR: [{ expiresAt: { lt: dayAgo } }, { consumedAt: { lt: dayAgo } }],
        },
      }),
      this.prisma.checkoutSession.updateMany({
        where: { status: "active", expiresAt: { lt: now } },
        data: { status: "expired" },
      }),
      this.prisma.checkoutSession.deleteMany({
        where: { status: "expired", createdAt: { lt: abandonedCutoff }, order: { is: null } },
      }),
      this.prisma.webhookDelivery.deleteMany({ where: { createdAt: { lt: retentionCutoff } } }),
    ]);

    if (otps.count || expiredSessions.count || oldSessions.count || oldDeliveries.count) {
      this.logger.log(
        `Cleanup: ${expiredSessions.count} sessions expired, ${oldSessions.count} abandoned sessions deleted, ` +
          `${otps.count} OTP rows deleted, ${oldDeliveries.count} webhook deliveries purged`,
      );
    }
  }
}
