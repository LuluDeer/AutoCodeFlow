import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ServiceRequestTemplate } from "./entities/service-request-template.entity";
import { ServiceRequest } from "./entities/service-request.entity";
import { ServiceRequestEvent } from "./entities/service-request-event.entity";
import { ServiceRequestsService } from "./service-requests.service";
import { ServiceRequestsController } from "./service-requests.controller";

/**
 * W7-8：服务台申请单独立模块。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块三张实体（模板 / 申请 / 时间线事件）；
 *  - 审计走 @Optional() AuditService（AuditModule 为 @Global），fail-open；
 *  - 不依赖其它业务模块，无环。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块，并把错误码分片
 * `SERVICE_REQUEST_CODES` 并入 `error-codes.ts` 合并点。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      ServiceRequestTemplate,
      ServiceRequest,
      ServiceRequestEvent,
    ]),
  ],
  controllers: [ServiceRequestsController],
  providers: [ServiceRequestsService],
  exports: [ServiceRequestsService],
})
export class ServiceRequestsModule {}
