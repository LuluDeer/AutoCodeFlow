import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { AgentDurableApprovalsController } from "./agent-durable-approvals.controller";
import { AgentDurableApprovalsService } from "./agent-durable-approvals.service";
import { AgentDurableApproval } from "./entities/agent-durable-approval.entity";

/**
 * W45-7（F4-b）：持久化作用域审批独立模块。
 *
 * - 仅注册本切片新表 `AgentDurableApproval`，不修改 `AgentModule` 或既有审批实体；
 * - 导入 `AgentModule` 获取 `AgentSessionService`（会话属主校验）与
 *   `AgentBoundaryService`（实时策略指纹快照），无循环依赖；
 * - `AuditModule` 为 `@Global()`，直接注入 `AuditService` 留存签发/消费/撤销审计；
 * - 集成阶段由编排者将本模块加入 `app.module.ts` 的 `imports`，并通过 `ModuleRef`
 *   把 `AgentDurableApprovalsService.tryConsumeMatch` 接入工具执行闸门。
 */
@Module({
  imports: [TypeOrmModule.forFeature([AgentDurableApproval]), AgentModule],
  controllers: [AgentDurableApprovalsController],
  providers: [AgentDurableApprovalsService],
  exports: [AgentDurableApprovalsService],
})
export class AgentDurableApprovalsModule {}
