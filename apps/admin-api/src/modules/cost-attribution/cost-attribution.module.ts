import { Module } from "@nestjs/common";

import { CostAttributionController } from "./cost-attribution.controller";
import { CostAttributionService } from "./cost-attribution.service";
import { CostAttributionSnapshotService } from "./cost-attribution-snapshot.service";

/**
 * W16-10 / W41 Slice D：企业级成本分摊模块（项目等分 / 部门维度 / Agent 步骤对账 /
 * 点时单价 / 月度冻结快照）。
 *
 * 依赖全局 `DataSource`、全局 `LeaderGateService` 与全局导出的 `AuditService`（`@Optional()`）。
 */
@Module({
  controllers: [CostAttributionController],
  providers: [CostAttributionService, CostAttributionSnapshotService],
  exports: [CostAttributionService, CostAttributionSnapshotService],
})
export class CostAttributionModule {}
