import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ApprovalCenterModule } from "../approval-center/approval-center.module";
import { ImIdentityModule } from "../im-identity/im-identity.module";
import { UsersModule } from "../users/users.module";
import { NotificationModule } from "../notification/notification.module";
import { SystemConfigModule } from "../config/config.module";
import { ApprovalImCard } from "./entities/approval-im-card.entity";
import { ApprovalImCallbackRecord } from "./entities/approval-im-callback-record.entity";
import { ApprovalImCardService } from "./approval-im.service";
import { ImCardSender } from "./approval-im.card-sender";
import { ApprovalImController } from "./approval-im.controller";

/**
 * W3-5 IM 审批交互卡片模块。
 *
 * 依赖单向：本模块注册自己的两张表；`ApprovalCenterModule` 复用统一审批决策
 * （四眼 / 权限 / CAS 校验收口在审批中心）；`ImIdentityModule` 解析外部 IM 身份
 * → 内部用户；`UsersModule` 装载内部用户主体；`NotificationModule` 复用渠道配置
 * 读取；`SystemConfigModule` 提供回调密钥的 DB secret 兜底。
 *
 * 集成时由 lead 在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([ApprovalImCard, ApprovalImCallbackRecord]),
    ApprovalCenterModule,
    ImIdentityModule,
    UsersModule,
    NotificationModule,
    SystemConfigModule,
  ],
  controllers: [ApprovalImController],
  providers: [ApprovalImCardService, ImCardSender],
  exports: [ApprovalImCardService],
})
export class ApprovalImModule {}
