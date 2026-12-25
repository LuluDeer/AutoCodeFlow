import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { Memory } from "../entities/memory.entity";
import { MemoryIngestExclusion } from "./entities/memory-ingest-exclusion.entity";
import { MemoryOrigin } from "./entities/memory-origin.entity";
import { MemoryProvenanceController } from "./memory-provenance.controller";
import { MemoryProvenanceService } from "./memory-provenance.service";

/**
 * Wave 21（w21-memory-provenance）· 记忆来源血缘与按源遗忘模块。
 *
 * 独立模块：**不改** `app.module.ts`，由 lead 在集成时把
 * `MemoryProvenanceModule` 加入 imports（与 MemoryModule 同层并列）。
 * 自带 TypeOrmModule.forFeature 注册本切片两张新表 + 既有 Memory 实体
 * （后者用于把命中 memory 的 status 置 archived）。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([MemoryOrigin, MemoryIngestExclusion, Memory]),
  ],
  controllers: [MemoryProvenanceController],
  providers: [MemoryProvenanceService],
  exports: [MemoryProvenanceService],
})
export class MemoryProvenanceModule {}
