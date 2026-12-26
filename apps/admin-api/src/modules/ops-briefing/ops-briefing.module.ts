import { Module } from "@nestjs/common";

import { OpsBriefingController } from "./ops-briefing.controller";
import { OpsBriefingService } from "./ops-briefing.service";

/**
 * FEAT-OPS-BRIEFING：企业自动化运维运行简报读面模块。
 *
 * 零迁移、纯只读聚合模块：直接复用全局 TypeORM `DataSource`（显式 `@InjectDataSource()`），
 * 不 import 任何其他业务模块，杜绝循环依赖。主控接线时只需在 `app.module.ts` 的 `imports`
 * 中加入 `OpsBriefingModule`。
 */
@Module({
  controllers: [OpsBriefingController],
  providers: [OpsBriefingService],
  exports: [OpsBriefingService],
})
export class OpsBriefingModule {}
