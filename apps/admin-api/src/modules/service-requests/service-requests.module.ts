import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { NotificationModule } from "../notification/notification.module";
import { User } from "../users/entities/user.entity";
import { ServiceRequestTemplate } from "./entities/service-request-template.entity";
import { ServiceRequest } from "./entities/service-request.entity";
import { ServiceRequestEvent } from "./entities/service-request-event.entity";
import { ServiceRequestsService } from "./service-requests.service";
import { ServiceRequestsController } from "./service-requests.controller";

/**
 * W7-8：服务台申请单独立模块。
 *
 * 依赖面：
 *  - `forFeature` 注册本模块三张实体（模板 / 申请 / 时间线事件）外加 User
 *    （仅用于 SLA 升级时解析启用 ADMIN 收件箱）；
 *  - 审计走 @Optional() AuditService（AuditModule 为 @Global），fail-open；
 *  - W16-9：审计 / 通知 / 用户仓储全部 @Optional()，审计与 UserNotificationModule
 *    为 @Global，显式 import NotificationModule 以注入 NotificationService，无环。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块，并把错误码分片
 * `SERVICE_REQUEST_CODES` 并入 `error-codes.ts` 合并点。
 */
@Module({
  imports: [
    NotificationModule,
    TypeOrmModule.forFeature([
      ServiceRequestTemplate,
      ServiceRequest,
      ServiceRequestEvent,
      User,
    ]),
  ],
  controllers: [ServiceRequestsController],
  providers: [ServiceRequestsService],
  exports: [ServiceRequestsService],
})
export class ServiceRequestsModule {}
