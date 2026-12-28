import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ApprovalEscalationController } from "./approval-escalation.controller";
import { ApprovalEscalationEngineService } from "./approval-escalation.service";
import { ApprovalEscalationRule } from "./entities/approval-escalation-rule.entity";

/**
 * 审批 SLA 分级升级与自动催办引擎模块。
 *
 * 依赖边界：
 *  - `TypeOrmModule.forFeature([ApprovalEscalationRule])` 仅注册自身规则表；
 *  - `agent_approvals` 待审批读取通过 `@InjectDataSource()` 参数化 SQL fail-open 执行，
 *    避免与 `AgentModule` / `ApprovalCenterModule` 产生循环依赖；
 *  - 审计留痕消费全局 `@Global()` 的 `AuditService`（`@Optional()` 容错装配）。
 */
@Module({
  imports: [TypeOrmModule.forFeature([ApprovalEscalationRule])],
  controllers: [ApprovalEscalationController],
  providers: [ApprovalEscalationEngineService],
  exports: [ApprovalEscalationEngineService],
})
export class ApprovalEscalationModule {}
