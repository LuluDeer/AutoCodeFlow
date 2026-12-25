import { forwardRef, Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { AgentCompactionController } from "./agent-compaction.controller";
import { AgentCompactionService } from "./agent-compaction.service";
import { AgentSessionCompaction } from "./entities/agent-session-compaction.entity";

/**
 * W19-compaction：模型摘要式上下文压缩模块。
 *
 * 依赖面：
 *  - `TypeOrmModule.forFeature([AgentSessionCompaction])` 注册本模块唯一实体；
 *  - `AgentModule` 导出 `AgentSessionService`（listSteps / requireById）；
 *  - 全局 JwtAuthGuard + RolesGuard 负责认证与角色门。
 *
 * 由 lead 在 app.module.ts 的 imports 接一次（本片不改 app.module.ts）。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([AgentSessionCompaction]),
    forwardRef(() => AgentModule),
  ],
  controllers: [AgentCompactionController],
  providers: [AgentCompactionService],
  exports: [AgentCompactionService],
})
export class CompactionModule {}
