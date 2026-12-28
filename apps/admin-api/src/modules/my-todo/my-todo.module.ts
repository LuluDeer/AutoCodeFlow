import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { UserNotificationModule } from "../user-notification/user-notification.module";
import { MyTodoReminder } from "./entities/my-todo-reminder.entity";
import { MyTodoController } from "./my-todo.controller";
import { MyTodoService } from "./my-todo.service";

/**
 * 「我的待办」聚合中心模块（W4-2）。
 *
 * 依赖面：
 * - `forFeature` 只注册本模块账本表；其余数据源走 `DataSource` 参数化只读 SQL，
 *   不改其它模块任何文件；
 * - `UserNotificationModule` 单向提供 `UserNotificationService`，临期提醒落站内
 *   通知；`LeaderGateModule` 为 @Global，门禁服务直接注入，无需在此 import。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([MyTodoReminder]), UserNotificationModule],
  controllers: [MyTodoController],
  providers: [MyTodoService],
  exports: [MyTodoService],
})
export class MyTodoModule {}
