import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { AgentSessionSharesController } from "./agent-session-shares.controller";
import { AgentSessionSharesService } from "./agent-session-shares.service";
import { AgentSessionSnapshotShare } from "./entities/agent-session-share.entity";

/**
 * FEAT-SESSION-SHARE：企业级 Agent 会话只读脱敏快照分享独立模块。
 *
 * - 通过 `TypeOrmModule.forFeature([AgentSessionSnapshotShare])` 注册本域表；
 * - 单向导入 `AgentModule` 复用 `AgentSessionService` 与 `AgentApprovalsService`
 *   （`AgentModule` 不反向依赖本模块，零循环依赖）；
 * - `AuditService` 由全局 `@Global() AuditModule` 按需注入（`@Optional()`），
 *   `AgentDeliverablesService` / `EmployeeThreadService` 经 `ModuleRef` 尽力解析。
 * - 由主控集中将本模块接入 `app.module.ts`。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([AgentSessionSnapshotShare])],
  controllers: [AgentSessionSharesController],
  providers: [AgentSessionSharesService],
  exports: [AgentSessionSharesService],
})
export class AgentSessionSharesModule {}
