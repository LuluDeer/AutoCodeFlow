import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentCheckpointService } from "./checkpoint/agent-checkpoint.service";
import { OrchestrationBrainDecisionAdapter } from "./adapters/orchestration-brain-decision.adapter";
import { CheckpointController } from "./checkpoint/checkpoint.controller";
import { NodeRuntimeService } from "./dispatch/node-runtime.service";
import { OrchestrationDispatchService } from "./dispatch/orchestration-dispatch.service";
import { OrchestrationInterventionService } from "./intervention/orchestration-intervention.service";
import { OrchestrationJoinController } from "./join/orchestration-join.controller";
import { OrchestrationJoinService } from "./join/orchestration-join.service";
import { ORCH_BRAIN_DECISION_PORT } from "./join/dto/join.dto";
import { EmployeeModule } from "../employee/employee.module";
import { AgentCheckpoint } from "./entities/agent-checkpoint.entity";
import { AgentRun } from "./entities/agent-run.entity";
import { EmployeeNode } from "./entities/employee-node.entity";
import { MergeDecision } from "./entities/merge-decision.entity";
import { OrchestrationEdge } from "./entities/orchestration-edge.entity";
import { OrchestrationGraph } from "./entities/orchestration-graph.entity";
import { OrchestrationIntervention } from "./entities/orchestration-intervention.entity";
import { OrchestrationNode } from "./entities/orchestration-node.entity";
import { OrchestrationNodeRun } from "./entities/orchestration-node-run.entity";
import { OrchestrationRun } from "./entities/orchestration-run.entity";
import { OrchestrationTraceSpan } from "./entities/orchestration-trace-span.entity";
import { OrchestrationGraphController } from "./orchestration-graph.controller";
import { OrchestrationInterventionController } from "./orchestration-intervention.controller";
import { OrchestrationNodeRunController } from "./orchestration-node-run.controller";
import { OrchestrationRunController } from "./orchestration-run.controller";
import { OrchestrationService } from "./orchestration.service";
import { OrchestrationBudgetReclaimSweepService } from "./sweep/orchestration-budget-reclaim-sweep.service";
import { OrchestrationDispatchController } from "./sweep/orchestration-dispatch.controller";
import { OrchestrationSweepController } from "./sweep/orchestration-sweep.controller";

/**
 * P4-A · 显式编排图/边/运行/检查点/trace 独立模块。
 *
 * 由 `app.module.ts` 直接追加 import（与 session-archive / employee-budget /
 * employee-lease 同款：不动既有模块，避免并行写冲突）。11 张表全部注册到
 * forFeature；实体刻意不挂 @Index / @Unique，索引与约束只在迁移 243–246 的
 * DDL 声明（check-index-drift 校验）。两个 controller 分文件落盘以符合
 * route-authz-matrix 的「一个 controller 文件一个 @Controller 类」约束。
 */
@Module({
  imports: [
    EmployeeModule,
    TypeOrmModule.forFeature([
      OrchestrationGraph,
      OrchestrationNode,
      OrchestrationEdge,
      OrchestrationRun,
      OrchestrationNodeRun,
      EmployeeNode,
      AgentRun,
      AgentCheckpoint,
      MergeDecision,
      OrchestrationIntervention,
      OrchestrationTraceSpan,
    ]),
  ],
  controllers: [
    OrchestrationGraphController,
    OrchestrationRunController,
    CheckpointController,
    OrchestrationNodeRunController,
    OrchestrationJoinController,
    OrchestrationInterventionController,
    OrchestrationSweepController,
    OrchestrationDispatchController,
  ],
  providers: [
    OrchestrationService,
    AgentCheckpointService,
    NodeRuntimeService,
    OrchestrationDispatchService,
    OrchestrationJoinService,
    OrchestrationInterventionService,
    OrchestrationBrainDecisionAdapter,
    OrchestrationBudgetReclaimSweepService,
    {
      provide: ORCH_BRAIN_DECISION_PORT,
      useExisting: OrchestrationBrainDecisionAdapter,
    },
  ],
  exports: [
    OrchestrationService,
    AgentCheckpointService,
    NodeRuntimeService,
    OrchestrationJoinService,
    OrchestrationInterventionService,
  ],
})
export class OrchestrationModule {}
