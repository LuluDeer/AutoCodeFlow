import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { Sop } from "../entities/sop.entity";
import { SopVersion } from "../entities/sop-version.entity";
import { SopStepDebugController } from "./sop-step-debug.controller";
import { SopStepDebugService } from "./sop-step-debug.service";

@Module({
  imports: [TypeOrmModule.forFeature([Sop, SopVersion])],
  controllers: [SopStepDebugController],
  providers: [SopStepDebugService],
  exports: [SopStepDebugService],
})
export class SopStepDebugModule {}
