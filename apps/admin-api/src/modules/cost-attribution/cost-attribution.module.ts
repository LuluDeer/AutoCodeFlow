import { Module } from "@nestjs/common";

import { NotificationModule } from "../notification/notification.module";
import { BudgetForecastService } from "./budget-forecast.service";
import { CostAttributionController } from "./cost-attribution.controller";
import { CostAttributionService } from "./cost-attribution.service";
import { CostAttributionSnapshotService } from "./cost-attribution-snapshot.service";

/**
 * W16-10 / W41 Slice D / W46-3：企业级成本分摊与预算燃尽预测模块
 * （项目等分 / 部门维度 / Agent 步骤对账 / 点时单价 / 月度冻结快照 /
 * 预算燃尽率预测、多级去重软阈值预警与突增异常检测）。
 *
 * 依赖全局 `DataSource`、全局 `LeaderGateService`、全局导出的 `AuditService`（`@Optional()`）
 * 以及 `NotificationModule`（用于预算预警触达，fail-open）。
 */
@Module({
  imports: [NotificationModule],
  controllers: [CostAttributionController],
  providers: [
    CostAttributionService,
    CostAttributionSnapshotService,
    BudgetForecastService,
  ],
  exports: [
    CostAttributionService,
    CostAttributionSnapshotService,
    BudgetForecastService,
  ],
})
export class CostAttributionModule {}
