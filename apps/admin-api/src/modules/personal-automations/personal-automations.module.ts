import { Module } from "@nestjs/common";
import { DomainEventModule } from "../../common/services/domain-event.module";
import { TypeOrmModule } from "@nestjs/typeorm";

import { PersonalAutomation } from "./entities/personal-automation.entity";
import { PersonalAutomationRun } from "./entities/personal-automation-run.entity";
import { PersonalAutomationsService } from "./personal-automations.service";
import { PersonalAutomationsController } from "./personal-automations.controller";
import { PersonalAutomationEventsListener } from "./personal-automation-events.listener";

/**
 * W7-10：个人自动化规则独立模块。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块两个实体（PersonalAutomation /
 *    PersonalAutomationRun）；
 *  - 站内通知走 `@Optional()` 注入 UserNotificationService（UserNotificationModule
 *    为 @Global）；审计走 `@Optional()` AuditService（AuditModule 为 @Global）；
 *    两者缺席时服务降级（通知记 failed run、审计跳过）不抛错；
 *  - 不反向依赖其他业务模块，无环。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([PersonalAutomation, PersonalAutomationRun]),
    DomainEventModule,
  ],
  controllers: [PersonalAutomationsController],
  providers: [PersonalAutomationsService, PersonalAutomationEventsListener],
  exports: [PersonalAutomationsService],
})
export class PersonalAutomationsModule {}
