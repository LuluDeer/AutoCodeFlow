import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ClosureOperation } from "./closure/closure-operation.entity";
import { ClosureOperationService } from "./closure/closure-operation.service";
import { ClosureOperationsController } from "./closure/closure-operations.controller";
import { DataRetentionController } from "./data-retention.controller";
import { DataRetentionService } from "./data-retention.service";
import { LegalHold } from "./entities/legal-hold.entity";
import { RetentionPolicy } from "./entities/retention-policy.entity";

/**
 * W16-1：可配置数据保留期 + 法律保留模块。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块两张表（retention_policies / legal_holds）；
 *  - sweep 对受管业务表的只读与分批删除走 `DataSource` 参数化 SQL
 *    （见 `data-retention.sweep-sql.ts`），不 import 业务模块避免成环；
 *  - 审计走 `@Optional() AuditService`（AuditModule 为 @Global）。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([RetentionPolicy, LegalHold, ClosureOperation]),
  ],
  controllers: [DataRetentionController, ClosureOperationsController],
  providers: [DataRetentionService, ClosureOperationService],
  exports: [DataRetentionService, ClosureOperationService],
})
export class DataRetentionModule {}
