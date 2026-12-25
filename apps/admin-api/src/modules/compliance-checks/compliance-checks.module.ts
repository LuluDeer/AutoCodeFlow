import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ComplianceCheckTemplate } from "./entities/compliance-check-template.entity";
import { ComplianceCheckRun } from "./entities/compliance-check-run.entity";
import { ComplianceCheckResult } from "./entities/compliance-check-result.entity";
import { ComplianceCheckEvidence } from "./entities/compliance-evidence.entity";
import { ComplianceCheckWaiver } from "./entities/compliance-check-waiver.entity";
import { ComplianceChecksService } from "./compliance-checks.service";
import { ComplianceChecksController } from "./compliance-checks.controller";
import { ComplianceEvidenceService } from "./compliance-evidence.service";
import { ComplianceEvidenceController } from "./compliance-evidence.controller";
import { ComplianceWaiverService } from "./compliance-waiver.service";
import { ComplianceWaiverController } from "./compliance-waiver.controller";

/**
 * W7-9 合规巡检独立模块（W9-8 追加策略指纹与证据链，W15-3 追加风险接受）。
 *
 * 依赖面：
 *  - `forFeature` 注册本模块五张表（模板 / 运行 / 结果 / 证据链 / 风险接受）；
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
      ComplianceCheckEvidence,
      ComplianceCheckWaiver,
    ]),
  ],
  controllers: [
    ComplianceChecksController,
    ComplianceEvidenceController,
    ComplianceWaiverController,
  ],
  providers: [
    ComplianceChecksService,
    ComplianceEvidenceService,
    ComplianceWaiverService,
  ],
  exports: [
    ComplianceChecksService,
    ComplianceEvidenceService,
    ComplianceWaiverService,
  ],
})
export class ComplianceChecksModule {}
