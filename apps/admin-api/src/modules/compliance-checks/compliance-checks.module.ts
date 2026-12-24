import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ComplianceCheckTemplate } from "./entities/compliance-check-template.entity";
import { ComplianceCheckRun } from "./entities/compliance-check-run.entity";
import { ComplianceCheckResult } from "./entities/compliance-check-result.entity";
import { ComplianceChecksService } from "./compliance-checks.service";
import { ComplianceChecksController } from "./compliance-checks.controller";

/**
 * W7-9 合规巡检独立模块。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块三张表（模板 / 运行 / 结果）；
 *  - `DataSource` 由 TypeOrmModule 全局提供（发起巡检与填写结果使用事务）；
 *  - 审计走 `@Optional()` AuditService（AuditModule 为 @Global）。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      ComplianceCheckTemplate,
      ComplianceCheckRun,
      ComplianceCheckResult,
    ]),
  ],
  controllers: [ComplianceChecksController],
  providers: [ComplianceChecksService],
  exports: [ComplianceChecksService],
})
export class ComplianceChecksModule {}
