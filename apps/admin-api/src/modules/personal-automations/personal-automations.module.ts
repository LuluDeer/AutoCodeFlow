import { Module } from "@nestjs/common";
import { DomainEventModule } from "../../common/services/domain-event.module";
import { TypeOrmModule } from "@nestjs/typeorm";

import { PersonalAutomation } from "./entities/personal-automation.entity";
import { PersonalAutomationRun } from "./entities/personal-automation-run.entity";
import { PersonalAutomationSchedule } from "./entities/personal-automation-schedule.entity";
import { PersonalAutomationsService } from "./personal-automations.service";
import { PersonalAutomationCooldownStore } from "./personal-automation-cooldown.store";
import { PersonalAutomationsController } from "./personal-automations.controller";
import { PersonalAutomationEventsListener } from "./personal-automation-events.listener";
import { PersonalAutomationScheduleService } from "./personal-automation-schedule.service";
import { PersonalAutomationEmployeeSessionService } from "./personal-automation-employee-session.service";
import { PersonalAutomationScheduleController } from "./personal-automation-schedule.controller";
import { PersonalAutomationActionRunnerService } from "./personal-automation-action-runner.service";
import { PersonalAutomationWebhookController } from "./personal-automation-webhook.controller";
import { AgentSession } from "../agent/entities/agent-session.entity";
import { BuiltinAppOperation } from "./builtin-apps/entities/builtin-app-operation.entity";
import { BuiltinAppBindingService } from "./builtin-apps/builtin-app-binding.service";
import { BuiltinAppBindingController } from "./builtin-apps/builtin-app-binding.controller";

/**
 * W7-10：个人自动化规则独立模块（Wave 42 AUTO-1 扩展动作与入站 Webhook）。
 *
 * 依赖面：
 *  - `forFeature` 注册本模块三个实体（PersonalAutomation /
 *    PersonalAutomationRun / PersonalAutomationSchedule）；
 *  - 站内通知走 `@Optional()` 注入 UserNotificationService（UserNotificationModule
 *    为 @Global）；审计走 `@Optional()` AuditService（AuditModule 为 @Global）；
 *    两者缺席时服务降级（通知记 failed run、审计跳过）不抛错；
 *  - PersonalAutomationCooldownStore 提供跨副本 Redis 原子窗（惰性建连、fail-open），
 *    ConfigService 由 @Global 的 ConfigModule 提供；
 *  - cron 调度服务每分钟自动同步 schedule 规则并认领到期计划，LeaderGate
 *    为 @Global 且按 `@Optional()` 注入；
 *  - Wave 42：`PersonalAutomationActionRunnerService` 持有 `ModuleRef`，仅在执行
 *    `run_employee` / `run_task` 时以 `{ strict: false }` 惰性解析
 *    EmployeeGrantService / EmployeeDeskService / TaskService，**不 import** 大模块，
 *    无环；`PersonalAutomationWebhookController` 提供公开机器面入站 Webhook；
 *  - 不反向依赖其他业务模块，无环。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      PersonalAutomation,
      PersonalAutomationRun,
      PersonalAutomationSchedule,
      // Wave 59：员工会话定时回流只读会话归属/状态（实体注册，不 import AgentModule）。
      AgentSession,
      // Wave 60：内置 App 绑定控制的幂等操作账本（迁移 1790000000458）。
      BuiltinAppOperation,
    ]),
    DomainEventModule,
  ],
  controllers: [
    PersonalAutomationsController,
    PersonalAutomationScheduleController,
    PersonalAutomationWebhookController,
    BuiltinAppBindingController,
  ],
  providers: [
    PersonalAutomationCooldownStore,
    PersonalAutomationActionRunnerService,
    PersonalAutomationsService,
    PersonalAutomationEventsListener,
    PersonalAutomationScheduleService,
    PersonalAutomationEmployeeSessionService,
    BuiltinAppBindingService,
  ],
  exports: [
    PersonalAutomationCooldownStore,
    PersonalAutomationsService,
    PersonalAutomationScheduleService,
    PersonalAutomationEmployeeSessionService,
  ],
})
export class PersonalAutomationsModule {}
