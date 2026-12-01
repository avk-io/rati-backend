import { Global, Module } from "@nestjs/common";
import { CronLockService } from "../common/cron-lock.service";
import { PrismaService } from "./prisma.service";

@Global()
@Module({
  providers: [PrismaService, CronLockService],
  exports: [PrismaService, CronLockService],
})
export class PrismaModule {}
