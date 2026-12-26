import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AccessReviewController } from "./access-review.controller";
import { AccessReviewOverdueService } from "./access-review-overdue.service";
import { AccessReviewService } from "./access-review.service";
import { AccessReviewCampaign } from "./entities/access-review-campaign.entity";
import { AccessReviewItem } from "./entities/access-review-item.entity";

/**
 * W15-1 数字员工授权定期复核模块。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块两张表；
 *  - 启动快照对 `employee_grant ⋈ employee ⋈ users` 的只读 join 走 `DataSource`
 *    参数化 SQL（见 `ACCESS_REVIEW_SNAPSHOT_SQL`），**不 imports EmployeeModule**，
 *    避免与巨型员工模块成环；
 *  - `revoke` 对 `employee_grant` 的条件写在事务内用实体仓储（实体由全局
 *    entities glob 注册，无需本模块 forFeature）；
 *  - 审计走 `@Optional() AuditService`（AuditModule 为 @Global）。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块（与 employee-goal /
 * meeting-notes 同先例）。
 */
@Module({
  imports: [TypeOrmModule.forFeature([AccessReviewCampaign, AccessReviewItem])],
  controllers: [AccessReviewController],
  providers: [AccessReviewService, AccessReviewOverdueService],
  exports: [AccessReviewService, AccessReviewOverdueService],
})
export class AccessReviewModule {}
