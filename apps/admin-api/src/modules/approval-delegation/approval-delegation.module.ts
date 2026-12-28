import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { UserNotificationModule } from "../user-notification/user-notification.module";
import { User } from "../users/entities/user.entity";
import { ApprovalDelegation } from "./entities/approval-delegation.entity";
import { ApprovalDelegationController } from "./approval-delegation.controller";
import { ApprovalDelegationService } from "./approval-delegation.service";

/**
 * 审批外出委托独立模块（W6-1）。
 *
 * 依赖面：
 *  - `forFeature` 注册本模块实体与 `User`（只读：校验委托双方账号存在且启用、
 *    解析用户名用于展示）；不 import 巨型 `UsersModule`，避免模块环；
 *  - `UserNotificationModule` 提供按用户寻址的站内通知面（@Global，显式 import
 *    便于裁剪装配时自证依赖）；
 *  - `AuditService` 与 `LeaderGateService` 均以 `@Optional()` 注入：前者缺席时
 *    审计降级为仅日志，后者来自 @Global `LeaderGateModule`，单测直装时为 null。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([ApprovalDelegation, User]),
    UserNotificationModule,
  ],
  controllers: [ApprovalDelegationController],
  providers: [ApprovalDelegationService],
  exports: [ApprovalDelegationService],
})
export class ApprovalDelegationModule {}
