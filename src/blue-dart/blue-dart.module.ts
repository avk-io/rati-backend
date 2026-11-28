import { Module } from "@nestjs/common";
import { BlueDartService } from "./blue-dart.service";
import { BlueDartController } from "./blue-dart.controller";
@Module({ controllers: [BlueDartController], providers: [BlueDartService], exports: [BlueDartService] })
export class BlueDartModule {}
