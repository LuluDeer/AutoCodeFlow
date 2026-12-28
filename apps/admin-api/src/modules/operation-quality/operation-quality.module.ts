import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { OperationQualityController } from "./operation-quality.controller";
import { OperationQualitySnapshot } from "./entities/operation-quality-snapshot.entity";
import { OperationQualityService } from "./operation-quality.service";

/**
 * W9-6：客观运行质量汇总快照独立模块。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块快照表（`operation_quality_snapshots`）；
 *  - 真实执行记录通过全局 `DataSource` 参数化 SQL 读取（无需 import 其它模块）；
 *  - 审计走 `@Optional()` 注入：`AuditModule` 未挂时 fail-open，不阻断业务写。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([OperationQualitySnapshot])],
  controllers: [OperationQualityController],
  providers: [OperationQualityService],
  exports: [OperationQualityService],
})
export class OperationQualityModule {}
