import { Module, type OnModuleInit } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent/agent.module";
import { TaskModule } from "../task/task.module";
import { AgentSessionService } from "../agent/runtime/agent-session.service";
import { AgentCheckpointService } from "./checkpoint/agent-checkpoint.service";
import { OrchestrationBrainDecisionAdapter } from "./adapters/orchestration-brain-decision.adapter";
import { CheckpointController } from "./checkpoint/checkpoint.controller";
import { NodeRuntimeService } from "./dispatch/node-runtime.service";
import { OrchestrationDispatchService } from "./dispatch/orchestration-dispatch.service";
import { OrchestrationEdgeAdvancerService } from "./dispatch/orchestration-edge-advancer.service";
import { OrchestrationRunPromoterService } from "./dispatch/orchestration-run-promoter.service";
import { OrchestrationRetrySweepService } from "./intervention/orchestration-retry-sweep.service";
import { OrchestrationInterventionService } from "./intervention/orchestration-intervention.service";
import { OrchestrationEscalationNotifierService } from "./intervention/orchestration-escalation-notifier.service";
import { NotificationModule } from "../notification/notification.module";
// P0-3：claim 推进器的 kill-switch 读面。SystemConfigModule **不是 @Global**
// （config.module.ts 只 exports SystemConfigService），不显式 import 的话
// `@Optional() systemConfig` 恒为 null ⇒ 开关永远打不开（先例：artifacts / approval-im）。
import { SystemConfigModule } from "../config/config.module";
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
import { OrchestrationGraphToolsController } from "./graph-tools/orchestration-graph-tools.controller";
import { OrchestrationGraphToolsService } from "./graph-tools/orchestration-graph-tools.service";
import { OrchestrationGraphController } from "./orchestration-graph.controller";
import { OrchestrationInterventionController } from "./orchestration-intervention.controller";
import { OrchestrationNodeGateController } from "./orchestration-node-gate.controller";
import { OrchestrationNodeGateMachineController } from "./orchestration-node-gate-machine.controller";
import { OrchestrationNodeRunController } from "./orchestration-node-run.controller";
import { OrchestrationRunController } from "./orchestration-run.controller";
import { RunOverviewController } from "./run-overview/run-overview.controller";
import { RunOverviewService } from "./run-overview/run-overview.service";
import { OrchestrationService } from "./orchestration.service";
import { OrchestrationBudgetReclaimSweepService } from "./sweep/orchestration-budget-reclaim-sweep.service";
import { OrchestrationDispatchController } from "./sweep/orchestration-dispatch.controller";
import { OrchestrationSweepController } from "./sweep/orchestration-sweep.controller";
import { ORCH_NODE_TRANSPORT } from "./dispatch/orchestration-dispatch.port";
import {
  ORCH_BUDGET_PORT,
  ORCH_LEASE_PORT,
} from "./dispatch/employee-lease-budget.port";
import { EmployeeLeaseService } from "../employee/lease/employee-lease.service";
import { EmployeeBudgetService } from "../employee/budget/employee-budget.service";
import { AgentNodeCompletionService } from "./transport/agent-node-completion.service";
import { HumanApprovalTransportAdapter } from "./transport/human-approval-transport.adapter";
import { MergeDecisionTransportAdapter } from "./transport/merge-decision-transport.adapter";
import { OrchestrationNodeReconcilerService } from "./transport/orchestration-node-reconciler.service";
import { OrchestrationNodeTransportAdapter } from "./transport/orchestration-node-transport.adapter";
import { ScriptSopTransportAdapter } from "./transport/script-sop-transport.adapter";
import { WaitEventTransportAdapter } from "./transport/wait-event-transport.adapter";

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
    // P4-D：端口实现要 `AgentSessionService` / `AgentEventStreamService` /
    // `EmployeeThreadService`。**方向只能是这样**：编排依赖 Agent，
    // 绝不反过来（AgentModule 头注的单向依赖纪律）。
    AgentModule,
    // P4-D T2：script/sop 节点落既有 Task 执行行，需要 `TaskService`（create/trigger）。
    // 方向同样是单向：编排依赖 Task，Task 不依赖编排（TaskModule 及其依赖链
    // 都没有 import OrchestrationModule，故无环、无需 forwardRef）。
    TaskModule,
    // P4-E：升级待处置通知复用既有 notification 模块的唯一装配点
    // （渠道配置 / 逐渠道 fail-open / 出站脱敏 / 静默规则都在那里），
    // 不在编排侧另起一套总线。NotificationModule 只依赖 Task 实体与
    // AuditModule，不回指编排，故无环、无需 forwardRef。
    NotificationModule,
    SystemConfigModule,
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
    OrchestrationGraphToolsController,
    OrchestrationGraphController,
    OrchestrationRunController,
    RunOverviewController,
    CheckpointController,
    OrchestrationNodeRunController,
    OrchestrationJoinController,
    OrchestrationInterventionController,
    // P4-D 闸门：人工处置（allow/deny）/ 事件上报（JWT + ADMIN）。
    OrchestrationNodeGateController,
    // P4-E 闸门机器面：CI / 外部系统用既有 API Key 上报 wait_event 事件
    // （@Public + @WriteGuard(token)，鉴权在 GateMachineReportGuard）。
    OrchestrationNodeGateMachineController,
    OrchestrationSweepController,
    OrchestrationDispatchController,
  ],
  providers: [
    OrchestrationService,
    RunOverviewService,
    AgentCheckpointService,
    NodeRuntimeService,
    OrchestrationDispatchService,
    OrchestrationEdgeAdvancerService,
    OrchestrationGraphToolsService,
    OrchestrationJoinService,
    OrchestrationInterventionService,
    OrchestrationBrainDecisionAdapter,
    OrchestrationBudgetReclaimSweepService,
    OrchestrationRunPromoterService,
    OrchestrationRetrySweepService,
    {
      provide: ORCH_BRAIN_DECISION_PORT,
      useExisting: OrchestrationBrainDecisionAdapter,
    },
    // ARCH-01：租约 / 预算端口。实现由 employee 域既有 service 提供（两个子模块
    // 均为 @Global 并导出 service），编排侧只依赖 `ORCH_LEASE_PORT` /
    // `ORCH_BUDGET_PORT` 端口，被调方零改动。
    {
      provide: ORCH_LEASE_PORT,
      useExisting: EmployeeLeaseService,
    },
    {
      provide: ORCH_BUDGET_PORT,
      useExisting: EmployeeBudgetService,
    },
    // P4-D：agent 节点真传输（端口实现 + 完成回写 + 对账 reconciler）。
    AgentNodeCompletionService,
    OrchestrationNodeTransportAdapter,
    // P4-D T2：script/sop 的 Task 接线（由端口按节点类型分流进来）。
    ScriptSopTransportAdapter,
    // P4-D 闸门 + merge：三类「等外部事实」的节点适配器（端口按类型分流）。
    HumanApprovalTransportAdapter,
    WaitEventTransportAdapter,
    MergeDecisionTransportAdapter,
    OrchestrationNodeReconcilerService,
    // P4-E：升级（SLA sweep / checkpoint fail-closed）发生后把既有载荷发出去。
    OrchestrationEscalationNotifierService,
    {
      provide: ORCH_NODE_TRANSPORT,
      useExisting: OrchestrationNodeTransportAdapter,
    },
  ],
  exports: [
    OrchestrationService,
    AgentCheckpointService,
    NodeRuntimeService,
    OrchestrationEdgeAdvancerService,
    OrchestrationGraphToolsService,
    OrchestrationJoinService,
    OrchestrationInterventionService,
    AgentNodeCompletionService,
    OrchestrationEscalationNotifierService,
  ],
})
export class OrchestrationModule implements OnModuleInit {
  constructor(
    private readonly sessions: AgentSessionService,
    private readonly completion: AgentNodeCompletionService,
  ) {}

  /**
   * P4-D：把节点完成旁路**反向注册**给 `AgentSessionService`。
   *
   * 为什么是反向注册（与本仓 `attachVerificationSettle` / `attachApprovalWakeupProbe`
   * 同款）：AgentSessionService 不能注入编排侧类型（会成环）。钩子只在
   * `markWaiting` / `finish` 的条件写**命中之后**调用，会话侧因此不需要知道
   * 编排存在；反过来，钩子缺席（只装 AgentModule 的进程）时行为完全不变。
   */
  onModuleInit(): void {
    this.sessions.attachNodeCompletionHook(async ({ sessionId, status }) => {
      await this.completion.reconcileBySession(
        sessionId,
        `session_lifecycle:${status}`,
      );
    });
  }
}
