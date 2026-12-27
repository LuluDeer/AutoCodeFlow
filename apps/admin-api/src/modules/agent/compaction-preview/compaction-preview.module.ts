import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AuditModule } from "../../audit/audit.module";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentStep } from "../entities/agent-step.entity";
import { CompactionPreviewController } from "./compaction-preview.controller";
import { CompactionPreviewService } from "./compaction-preview.service";

/**
 * 上下文压缩干跑预览与选择性置顶保留独立子模块（零迁移、零循环依赖）。
 *
 * 装配说明：
 *  - 仅依赖 `TypeOrmModule.forFeature([AgentSession, AgentStep])` 与 `AuditModule`，
 *    不 import `AgentModule`，彻底避免循环依赖；
 *  - 由编排方将 `CompactionPreviewModule` 加入 `app.module.ts` 的 `imports`。
 */
@Module({
  imports: [TypeOrmModule.forFeature([AgentSession, AgentStep]), AuditModule],
  controllers: [CompactionPreviewController],
  providers: [CompactionPreviewService],
  exports: [CompactionPreviewService],
})
export class CompactionPreviewModule {}
