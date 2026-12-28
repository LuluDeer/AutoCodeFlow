import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ComplianceCheckTemplate } from "./entities/compliance-check-template.entity";
import { ComplianceCheckRun } from "./entities/compliance-check-run.entity";
import { ComplianceCheckResult } from "./entities/compliance-check-result.entity";
import { ComplianceCheckWaiver } from "./entities/compliance-check-waiver.entity";
import { ComplianceChecksService } from "./compliance-checks.service";
import { ComplianceChecksController } from "./compliance-checks.controller";
import { ComplianceWaiverService } from "./compliance-waiver.service";
import { ComplianceWaiverController } from "./compliance-waiver.controller";

/**
 * W7-9 合规巡检独立模块（W15-3 追加风险接受）。
 *
 * 依赖面：
 *  - `forFeature` 注册本模块四张表（模板 / 运行 / 结果 / 风险接受）；
 *  - `DataSource` 由 TypeOrmModule 全局提供（发起巡检、填写结果与证据写入使用事务）；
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
      ComplianceCheckWaiver,
    ]),
  ],
  controllers: [ComplianceChecksController, ComplianceWaiverController],
  providers: [ComplianceChecksService, ComplianceWaiverService],
  exports: [ComplianceChecksService, ComplianceWaiverService],
})
export class ComplianceChecksModule {}
