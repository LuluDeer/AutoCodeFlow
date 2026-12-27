import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentSession } from "../../agent/entities/agent-session.entity";
import { AuditModule } from "../../audit/audit.module";
import { AgentPlanCard } from "../entities/agent-plan-card.entity";
import { StepDecisionsController } from "./step-decisions.controller";
import { StepDecisionsService } from "./step-decisions.service";

/**
 * 计划卡交互式逐步骤勾选审批与实时进度追踪独立子模块（零迁移、零循环依赖）。
 *
 * 装配说明：
 *  - 仅依赖 `TypeOrmModule.forFeature([AgentPlanCard, AgentSession])` 与 `AuditModule`，
 *    不 import `AgentPlanModule` 或 `AgentModule`，避免任何模块循环依赖；
 *  - 由主控集成方将 `StepDecisionsModule` 接入 `app.module.ts` 或 `agent-plan.module.ts`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([AgentPlanCard, AgentSession]),
    AuditModule,
  ],
  controllers: [StepDecisionsController],
  providers: [StepDecisionsService],
  exports: [StepDecisionsService],
})
export class StepDecisionsModule {}
