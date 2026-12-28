import { Module } from "@nestjs/common";

import { CompliancePostureController } from "./compliance-posture.controller";
import { CompliancePostureService } from "./compliance-posture.service";

/**
 * INNOV-18：企业治理合规态势一键体检与审计就绪报告模块（零迁移、纯只读聚合）。
 *
 * 依赖面：仅注入全局 `DataSource` 执行参数化只读 SQL，不依赖业务模块、无循环依赖。
 */
@Module({
  controllers: [CompliancePostureController],
  providers: [CompliancePostureService],
  exports: [CompliancePostureService],
})
export class CompliancePostureModule {}
