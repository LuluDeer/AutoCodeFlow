import { forwardRef, Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentApproval } from "../agent/entities/agent-approval.entity";
import { AgentSession } from "../agent/entities/agent-session.entity";
import { ApplicationModule } from "../application/application.module";

import { ApprovalCenterController } from "./approval-center.controller";
import { ApprovalCenterService } from "./approval-center.service";
import { ApprovalEscalationService } from "./approval-escalation.service";
import { ApprovalPolicySnapshotController } from "./approval-policy-snapshot.controller";
import { ApprovalPolicySnapshotService } from "./approval-policy-snapshot.service";
import { ApprovalEscalationEvent } from "./entities/approval-escalation-event.entity";
import { ApprovalPolicySnapshot } from "./entities/approval-policy-snapshot.entity";
import { ApprovalSlaRule } from "./entities/approval-sla-rule.entity";
import { AgentApprovalDecision } from "./entities/agent-approval-decision.entity";

/**
 * R40-W2 统一审批中心模块。
 *
 * 刻意**不 imports** `AgentModule` / `EmployeeModule`：跨底层审批 service、会话
 * service、通知服务一律经 `ModuleRef.get(..., { strict:false })` 惰性解析（见
 * `approval-center.service.ts` 头注），避免与 agent / employee 巨型模块成环。
 * 跨实体只读走 `DataSource` 参数化 SQL；本模块只注册自己三张表。
 *
 * 集成时由 lead 在 `app.module.ts` 的 `imports` 接入本模块（与 employee-goal 同先例）。
 */
@Module({
  imports: [
    // 第 4 源 app_deployment：复用 ApplicationModule 已导出的 AppDeploymentService
    // （保留其第二人规则与 CAS 状态机）；forwardRef 防止将来跨模块成环。
    forwardRef(() => ApplicationModule),
    TypeOrmModule.forFeature([
      ApprovalSlaRule,
      ApprovalEscalationEvent,
      ApprovalPolicySnapshot,
      // W11-2 审批策略指纹快照只读归属核对：直接注册 agent 两张仓储，
      // 不 imports AgentModule（保持无环，仅实体级依赖）。
      AgentApproval,
      AgentSession,
      // W16-4 会签逐人决策轨迹（本模块自有实体）
      AgentApprovalDecision,
    ]),
  ],
  controllers: [ApprovalCenterController, ApprovalPolicySnapshotController],
  providers: [
    ApprovalCenterService,
    ApprovalEscalationService,
    ApprovalPolicySnapshotService,
  ],
  exports: [ApprovalCenterService, ApprovalPolicySnapshotService],
})
export class ApprovalCenterModule {}
