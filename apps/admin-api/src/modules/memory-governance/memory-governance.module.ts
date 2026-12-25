import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { Memory } from "../memory/entities/memory.entity";
import { MemoryConsolidateController } from "./memory-consolidate.controller";
import { MemoryConsolidateService } from "./memory-consolidate.service";
import { MemoryGovernanceController } from "./memory-governance.controller";
import { MemoryGovernanceService } from "./memory-governance.service";

/**
 * W4-8 · 记忆治理模块（打分 / 冲突对 / 合并 supersede / 归档恢复 / 治理列表）。
 *
 * 独立模块：不改 `memory.module.ts` / `app.module.ts`，由 lead 集成时在
 * `app.module.ts` 的 `imports` 接入本模块。`forFeature` 只登记 `Memory` 实体；
 * 审计走 `@Optional()` 注入，standalone 装配没有 AuditModule 时静默跳过。
 */
@Module({
  imports: [TypeOrmModule.forFeature([Memory])],
  controllers: [MemoryGovernanceController, MemoryConsolidateController],
  providers: [MemoryGovernanceService, MemoryConsolidateService],
  exports: [MemoryGovernanceService, MemoryConsolidateService],
})
export class MemoryGovernanceModule {}
