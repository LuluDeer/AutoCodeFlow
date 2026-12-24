import { Global, Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { NotificationPrefsModule } from "../notification-prefs/notification-prefs.module";
import { UserNotificationController } from "./user-notification.controller";
import { UserNotification } from "./entities/user-notification.entity";
import { UserNotificationService } from "./user-notification.service";

/**
 * 站内通知收件箱模块（R359 切片 A）。
 *
 * `UserNotificationService` 导出供 `EmployeeModule` 在 approve/reject 之后
 * best-effort 写通知；本模块自身不 import EmployeeModule，无循环依赖。
 *
 * R360 起标记 @Global()：AppModule 已注册本模块，`MemoryPromotionService`
 * 以末尾 `@Optional()` 直接注入即可；standalone 记忆 e2e 未导入本模块时
 * 注入为 null 并跳过通知，无需为其 forRoot 追加 UserNotification 实体。
 */
@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([UserNotification]),
    NotificationPrefsModule,
  ],
  controllers: [UserNotificationController],
  providers: [UserNotificationService],
  exports: [UserNotificationService],
})
export class UserNotificationModule {}
