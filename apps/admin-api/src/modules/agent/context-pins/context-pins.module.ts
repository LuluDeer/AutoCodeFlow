import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AuditModule } from "../../audit/audit.module";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentStep } from "../entities/agent-step.entity";
import { ContextPinsController } from "./context-pins.controller";
import { ContextPinsService } from "./context-pins.service";

/**
 * 上下文预算置顶、分层 token 拆解与多窗口智能装箱独立子模块（零迁移、零循环依赖）。
 *
 * 装配说明：
 *  - 仅依赖 `TypeOrmModule.forFeature([AgentSession, AgentStep])` 与 `AuditModule`，
 *    不 import `AgentModule`，避免循环依赖；
 *  - 由主装配方将 `ContextPinsModule` 加入 `app.module.ts` 的 `imports`。
 */
@Module({
  imports: [TypeOrmModule.forFeature([AgentSession, AgentStep]), AuditModule],
  controllers: [ContextPinsController],
  providers: [ContextPinsService],
  exports: [ContextPinsService],
})
export class ContextPinsModule {}
