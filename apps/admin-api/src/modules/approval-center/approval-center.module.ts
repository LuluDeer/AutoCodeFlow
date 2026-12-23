import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ApprovalCenterController } from "./approval-center.controller";
import { ApprovalCenterService } from "./approval-center.service";
import { ApprovalEscalationService } from "./approval-escalation.service";
import { ApprovalEscalationEvent } from "./entities/approval-escalation-event.entity";
import { ApprovalSlaRule } from "./entities/approval-sla-rule.entity";

/**
 * R40-W2 统一审批中心模块。
 *
 * 刻意**不 imports** `AgentModule` / `EmployeeModule`：跨底层审批 service、会话
 * service、通知服务一律经 `ModuleRef.get(..., { strict:false })` 惰性解析（见
 * `approval-center.service.ts` 头注），避免与 agent / employee 巨型模块成环。
 * 跨实体只读走 `DataSource` 参数化 SQL；本模块只注册自己的两张表。
 *
 * 集成时由 lead 在 `app.module.ts` 的 `imports` 接入本模块（与 employee-goal 同先例）。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([ApprovalSlaRule, ApprovalEscalationEvent]),
  ],
  controllers: [ApprovalCenterController],
  providers: [ApprovalCenterService, ApprovalEscalationService],
  exports: [ApprovalCenterService],
})
export class ApprovalCenterModule {}
