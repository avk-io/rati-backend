import { Module } from "@nestjs/common";
import { NdrService } from "./ndr.service";
import { NdrController } from "./ndr.controller";
@Module({ controllers: [NdrController], providers: [NdrService], exports: [NdrService] })
export class NdrModule {}
