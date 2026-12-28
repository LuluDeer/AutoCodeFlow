import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { Sop } from "../entities/sop.entity";
import { SopVersion } from "../entities/sop-version.entity";
import { SopDiffController } from "./sop-diff.controller";
import { SopDiffService } from "./sop-diff.service";

@Module({
  imports: [TypeOrmModule.forFeature([Sop, SopVersion])],
  controllers: [SopDiffController],
  providers: [SopDiffService],
  exports: [SopDiffService],
})
export class SopDiffModule {}
