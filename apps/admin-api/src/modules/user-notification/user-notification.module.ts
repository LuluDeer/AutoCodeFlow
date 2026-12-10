import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { UserNotificationController } from "./user-notification.controller";
import { UserNotification } from "./entities/user-notification.entity";
import { UserNotificationService } from "./user-notification.service";

/**
 * 站内通知收件箱模块（R359 切片 A）。
 *
 * `UserNotificationService` 导出供 `EmployeeModule` 在 approve/reject 之后
 * best-effort 写通知；本模块自身不 import EmployeeModule，无循环依赖。
 */
@Module({
  imports: [TypeOrmModule.forFeature([UserNotification])],
  controllers: [UserNotificationController],
  providers: [UserNotificationService],
  exports: [UserNotificationService],
})
export class UserNotificationModule {}
