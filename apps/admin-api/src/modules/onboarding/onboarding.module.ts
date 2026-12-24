import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { User } from "../users/entities/user.entity";
import { UserNotificationModule } from "../user-notification/user-notification.module";
import { OnboardingController } from "./onboarding.controller";
import { OnboardingService } from "./onboarding.service";
import { OnboardingTemplate } from "./entities/onboarding-template.entity";
import { OnboardingRun } from "./entities/onboarding-run.entity";

/**
 * W6-3 入职清单独立模块。
 *
 * 依赖面：
 *  - 本模块注册自己的两张表；`User` 仅以只读实体注册（校验员工 / 主管账号
 *    存在且启用），不 import `UsersModule`，避免模块环；
 *  - `UserNotificationModule` 供创建实例后给员工 / 主管投递站内通知
 *    （service 内 `@Optional` 注入，缺席时降级为不投递）；
 *  - `AuditService` 由 `@Global()` 的 `AuditModule` 提供，`@Optional` 注入。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([OnboardingTemplate, OnboardingRun, User]),
    UserNotificationModule,
  ],
  controllers: [OnboardingController],
  providers: [OnboardingService],
  exports: [OnboardingService],
})
export class OnboardingModule {}
