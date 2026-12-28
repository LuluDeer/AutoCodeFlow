import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ApprovalAutoPolicyController } from "./approval-auto-policy.controller";
import { ApprovalAutoPolicyService } from "./approval-auto-policy.service";
import { ApprovalAutoPolicyRule } from "./entities/approval-auto-policy-rule.entity";

/**
 * 条件式审批自动放行策略引擎与历史回放模拟模块。
 *
 * 依赖边界：
 *  - 仅注册 `TypeOrmModule.forFeature([ApprovalAutoPolicyRule])`；
 *  - 全局 `AuditService` 与 `DataSource` 均以 `@Optional()` 注入，零循环依赖。
 */
@Module({
  imports: [TypeOrmModule.forFeature([ApprovalAutoPolicyRule])],
  controllers: [ApprovalAutoPolicyController],
  providers: [ApprovalAutoPolicyService],
  exports: [ApprovalAutoPolicyService],
})
export class ApprovalAutoPolicyModule {}
