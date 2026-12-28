import { Module } from "@nestjs/common";

import { ChangeImpactController } from "./change-impact.controller";
import { ChangeImpactService } from "./change-impact.service";

/**
 * 统一变更爆炸半径模拟器模块（零迁移、纯只读 DataSource 查询）。
 */
@Module({
  controllers: [ChangeImpactController],
  providers: [ChangeImpactService],
  exports: [ChangeImpactService],
})
export class ChangeImpactModule {}
