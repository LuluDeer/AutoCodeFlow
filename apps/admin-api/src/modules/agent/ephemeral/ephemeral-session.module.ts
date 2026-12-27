import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AuditModule } from "../../audit/audit.module";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentStep } from "../entities/agent-step.entity";
import { EphemeralSessionController } from "./ephemeral-session.controller";
import { EphemeralSessionService } from "./ephemeral-session.service";
import { EphemeralSessionStore } from "./ephemeral-session.store";

/**
 * 临时无痕（Incognito / Ephemeral）会话引擎独立子模块。
 *
 * 装配说明：
 *  - 零数据库迁移：常规无痕创建/对话/查询/擦除全部仅驻留进程内存环形存储；
 *  - 仅注册 `AgentSession` / `AgentStep` 实体元数据供显式 `promote` 事务写入，
 *    并引入 `AuditModule` 记录纯元数据审计日志（`create` / `wipe` / `promote`）；
 *  - 不 import `AgentModule` 或 `AiModule`（零循环依赖），上游 `AiService` 由
 *    `EphemeralSessionService` 通过 `@Optional()` 与 `ModuleRef.get(AiService, { strict: false })`
 *    惰性解析；
 *  - 由集成方在 `apps/admin-api/src/app.module.ts` 的 `imports` 中注册 `EphemeralSessionModule`。
 */
@Module({
  imports: [TypeOrmModule.forFeature([AgentSession, AgentStep]), AuditModule],
  controllers: [EphemeralSessionController],
  providers: [EphemeralSessionStore, EphemeralSessionService],
  exports: [EphemeralSessionStore, EphemeralSessionService],
})
export class EphemeralSessionModule {}
