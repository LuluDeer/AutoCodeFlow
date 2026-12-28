import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { UsersModule } from "../users/users.module";
import { NotificationModule } from "../notification/notification.module";
import { UserNotificationModule } from "../user-notification/user-notification.module";
import { OncallController } from "./oncall.controller";
import { OncallService } from "./oncall.service";
import { OncallSchedule } from "./entities/oncall-schedule.entity";
import { OncallMember } from "./entities/oncall-member.entity";
import { OncallOverride } from "./entities/oncall-override.entity";
import { AlertRouteRule } from "./entities/alert-route-rule.entity";
import { AlertRouteLog } from "./entities/alert-route-log.entity";

/**
 * W3-5 值班表 + 告警路由模块。
 *
 * 依赖单向：本模块注册自己的五张表；`UsersModule` 供成员内部用户存在性校验；
 * `NotificationModule` / `UserNotificationModule` 供告警与升级通知投递（均 @Optional
 * 注入，缺席时降级为只落账本，不阻断路由主链）。LeaderGateService 由 @Global 的
 * LeaderGateModule 提供。
 *
 * 集成时由 lead 在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      OncallSchedule,
      OncallMember,
      OncallOverride,
      AlertRouteRule,
      AlertRouteLog,
    ]),
    UsersModule,
    NotificationModule,
    UserNotificationModule,
  ],
  controllers: [OncallController],
  providers: [OncallService],
  exports: [OncallService],
})
export class OncallModule {}
