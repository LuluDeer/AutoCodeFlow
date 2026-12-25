import { Module } from "@nestjs/common";

import { CostAttributionController } from "./cost-attribution.controller";
import { CostAttributionService } from "./cost-attribution.service";

/**
 * W16-10：成本按项目 / 团队分摊模块（严格只读、无迁移）。
 *
 * 仅依赖全局 `DataSource` 与全局导出的 `AuditService`（`@Optional()`），
 * 不注册任何实体、不写任何表；接入时由 lead 在 `app.module.ts` 的 `imports`
 * 加入 `CostAttributionModule` 即可。
 */
@Module({
  controllers: [CostAttributionController],
  providers: [CostAttributionService],
  exports: [CostAttributionService],
})
export class CostAttributionModule {}
