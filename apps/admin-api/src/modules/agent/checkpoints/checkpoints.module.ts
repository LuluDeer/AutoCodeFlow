import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { AgentCheckpointController } from "./agent-checkpoint.controller";
import { AgentCheckpointService } from "./agent-checkpoint.service";
import { AgentSessionCheckpoint } from "./entities/agent-session-checkpoint.entity";

/**
 * W19 checkpoint slice 模块。
 *
 * - `TypeOrmModule.forFeature([AgentSessionCheckpoint])` 只注册本切片新表；
 * - 导入 `AgentModule` 以消费其导出的 `AgentSessionService`（单向依赖；
 *   AgentModule 不反向依赖本模块）；
 * - 审计走 `@Optional() AuditService`（AuditModule 为 @Global）；
 * - 由 lead 集成时在 `app.module.ts` 的 imports 接入本模块（本切片不改
 *   app.module.ts）。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([AgentSessionCheckpoint])],
  controllers: [AgentCheckpointController],
  providers: [AgentCheckpointService],
  exports: [AgentCheckpointService],
})
export class AgentCheckpointsModule {}
