import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { Capability } from "../capability/entities/capability.entity";
import { CapabilityInstallation } from "../capability-installation/entities/capability-installation.entity";
import { CapabilityFavorite } from "../capability-social/entities/capability-favorite.entity";
import { CapabilityReview } from "../capability-social/entities/capability-review.entity";
import { ProjectMember } from "../project/entities/project-member.entity";
import { SchedulerModule } from "../scheduler/scheduler.module";
import { UserNotificationModule } from "../user-notification/user-notification.module";
import { SkillRecommendDelivery } from "./entities/skill-recommend-delivery.entity";
import { SkillRecommendController } from "./skill-recommend.controller";
import { SkillRecommendService } from "./skill-recommend.service";

/**
 * 团队技能推荐 + 升级主动提醒模块（W3-6）。
 *
 * 依赖面：
 * - `forFeature` 注册本模块投递表 + 只读复用的能力 / 安装 / 社交 / 项目成员实体，
 *   不改动那些模块的任何文件；
 * - `UserNotificationModule` 单向提供 `UserNotificationService`，升级提醒落站内
 *   通知；`UserNotificationModule → NotificationPrefsModule` 已构成单向依赖，
 *   本模块不反向接入，无环；
 * - `SchedulerModule` 复用 Leader 门禁状态。
 *
 * 由 lead 集成时在 `app.module.ts` 接线 `imports: [SkillRecommendModule]`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      SkillRecommendDelivery,
      Capability,
      CapabilityInstallation,
      CapabilityFavorite,
      CapabilityReview,
      ProjectMember,
    ]),
    UserNotificationModule,
    SchedulerModule,
  ],
  controllers: [SkillRecommendController],
  providers: [SkillRecommendService],
  exports: [SkillRecommendService],
})
export class SkillRecommendModule {}
