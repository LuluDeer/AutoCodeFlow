import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentPlanCard } from "./entities/agent-plan-card.entity";
import { AgentSession } from "../agent/entities/agent-session.entity";
import { AgentPlanService } from "./agent-plan.service";
import { AgentPlanController } from "./agent-plan.controller";

/**
 * W4-5：Plan 计划卡模块（会话内 Plan 模式切换 + 批准授权范围绑定）。
 *
 * 依赖面刻意很窄：
 *  - `AgentSession` 仅在本模块 `forFeature` 声明只读 / 条件写用到的既有会话实体，
 *    不改动会话实体文件；
 *  - 不引入新队列、调度器；审计 provider 由全局 AuditModule 提供；
 *  - 守卫纯函数（`plan-grant-guard`）零 Nest 依赖，供工具执行器入口薄接线复用。
 */
@Module({
  imports: [TypeOrmModule.forFeature([AgentPlanCard, AgentSession])],
  controllers: [AgentPlanController],
  providers: [AgentPlanService],
  exports: [AgentPlanService],
})
export class AgentPlanModule {}
