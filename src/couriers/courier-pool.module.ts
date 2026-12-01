import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module";
import { CourierPoolService } from "./courier-pool.service";

@Module({
  imports: [PrismaModule],
  providers: [CourierPoolService],
  exports: [CourierPoolService],
})
export class CourierPoolModule {}
