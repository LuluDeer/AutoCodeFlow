import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { SchedulerModule } from "../scheduler/scheduler.module";
import { NotificationDeferredItem } from "./entities/notification-deferred-item.entity";
import { NotificationUserPrefs } from "./entities/notification-user-prefs.entity";
import { NotificationPrefsController } from "./notification-prefs.controller";
import { NotificationPrefsService } from "./notification-prefs.service";

/**
 * 个人通知偏好（DND / 摘要）模块（W3-6）。
 *
 * 依赖面刻意很窄，避免模块环：
 * - 只 `forFeature` 本模块两张表；**不 import** `UserNotificationModule`——
 *   `UserNotificationModule` 单向 import 本模块做发送前过滤；本模块反向取
 *   `UserNotificationService` 经 `ModuleRef` 惰性解析（同 `EmployeeDigestModule`
 *   解析 `NotificationService` 先例）；
 * - `SchedulerModule` 复用 Leader 门禁状态（不重复 `ScheduleModule.forRoot()`）；
 * - 本服务导出供 `UserNotificationService` 查询 DND / 记录缓冲。
 *
 * 由 lead 集成时在 `app.module.ts` 接线 `imports: [NotificationPrefsModule]`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([NotificationUserPrefs, NotificationDeferredItem]),
    SchedulerModule,
  ],
  controllers: [NotificationPrefsController],
  providers: [NotificationPrefsService],
  exports: [NotificationPrefsService],
})
export class NotificationPrefsModule {}
