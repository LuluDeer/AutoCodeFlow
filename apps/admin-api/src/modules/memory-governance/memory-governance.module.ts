import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { KnowledgeBaseModule } from "../knowledge-base/knowledge-base.module";
import { Memory } from "../memory/entities/memory.entity";
import {
  MemoryAssetBridgeController,
  SessionFeedbackController,
} from "./memory-asset-bridge.controller";
import { MemoryAssetBridgeService } from "./memory-asset-bridge.service";
import { MemoryConsolidateController } from "./memory-consolidate.controller";
import { MemoryConsolidateService } from "./memory-consolidate.service";
import { MemoryConsolidationRevision } from "./memory-consolidation-revision.entity";
import { MemoryConsolidationRevisionService } from "./memory-consolidation-revision.service";
import { MemoryGovernanceController } from "./memory-governance.controller";
import { MemoryGovernanceService } from "./memory-governance.service";

/**
 * W4-8 / W46-7 · 记忆治理与资产桥接模块（打分 / 冲突对 / 合并 supersede / 归档恢复 /
 * 治理列表 / 整合版本修订与回滚 / 会话纠偏反馈反思 / 升格知识库文档 / SOP 修订建议预览）。
 *
 * 独立模块：不改 `memory.module.ts` / `app.module.ts`，由 lead 集成时在
 * `app.module.ts` 的 `imports` 接入本模块。`forFeature` 登记 `Memory` 与
 * `MemoryConsolidationRevision` 实体，并导入 `KnowledgeBaseModule` 以便向
 * `MemoryAssetBridgeService` 注入 `KbDocService`；
 * 审计走 `@Optional()` 注入，standalone 装配没有 AuditModule 时静默跳过。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Memory, MemoryConsolidationRevision]),
    KnowledgeBaseModule,
  ],
  controllers: [
    SessionFeedbackController,
    MemoryGovernanceController,
    MemoryConsolidateController,
    MemoryAssetBridgeController,
  ],
  providers: [
    MemoryGovernanceService,
    MemoryConsolidationRevisionService,
    MemoryConsolidateService,
    MemoryAssetBridgeService,
  ],
  exports: [
    MemoryGovernanceService,
    MemoryConsolidationRevisionService,
    MemoryConsolidateService,
    MemoryAssetBridgeService,
  ],
})
export class MemoryGovernanceModule {}
