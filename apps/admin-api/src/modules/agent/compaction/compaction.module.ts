import { forwardRef, Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AiModule } from "../../ai/ai.module";
import { AgentModule } from "../agent.module";
import { AgentCompactionController } from "./agent-compaction.controller";
import { AgentCompactionService } from "./agent-compaction.service";
import { AgentSessionCompaction } from "./entities/agent-session-compaction.entity";

/**
 * W19 / W45-2：持久化 LLM 摘要式上下文压缩模块。
 *
 * 依赖面：
 *  - `TypeOrmModule.forFeature([AgentSessionCompaction])` 注册本模块唯一实体；
 *  - `AgentModule` 导出 `AgentSessionService`（listSteps / requireById）；
 *  - `AiModule` 导出 `AiService`（可选注入，生成结构化摘要，缺席或出错无缝降级）；
 *  - 全局 JwtAuthGuard + RolesGuard 负责认证与角色门。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([AgentSessionCompaction]),
    forwardRef(() => AgentModule),
    AiModule,
  ],
  controllers: [AgentCompactionController],
  providers: [AgentCompactionService],
  exports: [AgentCompactionService],
})
export class CompactionModule {}
