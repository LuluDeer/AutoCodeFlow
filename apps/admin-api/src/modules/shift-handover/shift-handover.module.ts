import { Module } from "@nestjs/common";

import { ShiftHandoverController } from "./shift-handover.controller";
import { ShiftHandoverService } from "./shift-handover.service";

/**
 * INNOV-5：企业自动化运维「一键值班交接单（Shift Handover Dossier）」只读聚合模块。
 *
 * 零迁移、零写操作：直接复用全局 TypeORM `DataSource`（显式 `@InjectDataSource()`），
 * 不 import 任何其他业务模块，避免循环依赖。主控在 `app.module.ts` 的 `imports` 中注册
 * `ShiftHandoverModule` 即可启用 `POST /api/shift-handover/generate`。
 */
@Module({
  controllers: [ShiftHandoverController],
  providers: [ShiftHandoverService],
  exports: [ShiftHandoverService],
})
export class ShiftHandoverModule {}
