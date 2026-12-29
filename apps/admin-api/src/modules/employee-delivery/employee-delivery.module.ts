import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { EmployeeDelegation } from "../employee-delegation/entities/employee-delegation.entity";
import { GroupChatModule } from "../group-chat/group-chat.module";
import { EmployeeDeliveryController } from "./employee-delivery.controller";
import { EMPLOYEE_DELIVERY_AUTO_REPLY_PORT } from "./employee-delivery.port";
import { EmployeeDeliveryService } from "./employee-delivery.service";
import { EmployeeDeliveryReply } from "./entities/employee-delivery-reply.entity";

/**
 * Wave 63 · 交付回推模块（交付卡片回推来源会话）。
 *
 * 依赖边界（无环）：
 *  - `TypeOrmModule.forFeature([EmployeeDeliveryReply, EmployeeDelegation, EmployeeGrant])`
 *    ——只读委派单与授权表，不 import EmployeeDelegationModule（避免与群聊/委派成环）；
 *  - `GroupChatModule` 提供 `GroupChatService.postSystemNotice`（群来源的 system/notice 消息）；
 *  - 导出 `EMPLOYEE_DELIVERY_AUTO_REPLY_PORT`（useExisting 别名）供 EmployeeDelegationService
 *    经 ModuleRef（strict:false）惰性触发自动回推，无静态依赖边。
 *  - AuditService 由全局 AuditModule 以 @Optional() 注入（fail-open）。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      EmployeeDeliveryReply,
      EmployeeDelegation,
      EmployeeGrant,
    ]),
    GroupChatModule,
  ],
  controllers: [EmployeeDeliveryController],
  providers: [
    EmployeeDeliveryService,
    {
      provide: EMPLOYEE_DELIVERY_AUTO_REPLY_PORT,
      useExisting: EmployeeDeliveryService,
    },
  ],
  exports: [EmployeeDeliveryService, EMPLOYEE_DELIVERY_AUTO_REPLY_PORT],
})
export class EmployeeDeliveryModule {}
