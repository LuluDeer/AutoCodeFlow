import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { OncallModule } from "../oncall/oncall.module";
import { IncidentPostmortemsController } from "./incident-postmortems.controller";
import { IncidentPostmortemsService } from "./incident-postmortem.service";
import { IncidentPostmortem } from "./entities/incident-postmortem.entity";

/**
 * W16-11 事故复盘模板与行动项模块。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块单表；
 *  - 导入 `OncallModule` 以解析「当前值班人员」写权限（单向依赖，不成环）；
 *  - 审计走 `@Optional() AuditService`（AuditModule 为 @Global）。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([IncidentPostmortem]), OncallModule],
  controllers: [IncidentPostmortemsController],
  providers: [IncidentPostmortemsService],
  exports: [IncidentPostmortemsService],
})
export class IncidentPostmortemsModule {}
