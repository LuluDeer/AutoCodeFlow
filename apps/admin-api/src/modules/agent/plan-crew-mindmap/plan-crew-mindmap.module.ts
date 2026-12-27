import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentPlanCard } from "../../agent-plan/entities/agent-plan-card.entity";
import { AuditModule } from "../../audit/audit.module";
import { AgentModule } from "../agent.module";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentStep } from "../entities/agent-step.entity";
import { AgentMindMapEdge } from "../mind-map/entities/agent-mind-map-edge.entity";
import { AgentMindMapNode } from "../mind-map/entities/agent-mind-map-node.entity";
import { AgentMindMapModule } from "../mind-map/mind-map.module";
import { AgentTeamTaskModule } from "../team-task/team-task.module";
import { PlanCrewMindMapController } from "./plan-crew-mindmap.controller";
import { PlanCrewMindMapService } from "./plan-crew-mindmap.service";

/**
 * Plan-to-Crew 受控协作派发桥接、探索图实时注脚与行内编辑分支独立模块（零 DB 迁移）。
 *
 * 装配说明：
 *  - 单向依赖 `AgentModule`、`AgentTeamTaskModule`、`AgentMindMapModule`、`AuditModule`
 *    与既有实体仓储（无任何循环依赖）；
 *  - 由主控集成方将 `PlanCrewMindMapModule` 加入 `app.module.ts` 的 imports 列表。
 */
@Module({
  imports: [
    AgentModule,
    AgentTeamTaskModule,
    AgentMindMapModule,
    AuditModule,
    TypeOrmModule.forFeature([
      AgentPlanCard,
      AgentSession,
      AgentStep,
      AgentMindMapNode,
      AgentMindMapEdge,
    ]),
  ],
  controllers: [PlanCrewMindMapController],
  providers: [PlanCrewMindMapService],
  exports: [PlanCrewMindMapService],
})
export class PlanCrewMindMapModule {}
