import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { User } from "../users/entities/user.entity";
import { OncallModule } from "../oncall/oncall.module";
import { ShiftSwap } from "./entities/shift-swap.entity";
import { ShiftSwapService } from "./shift-swap.service";
import { ShiftSwapController } from "./shift-swap.controller";

/**
 * W7-5 换班申请与审批模块。
 *
 * 依赖面：
 *  - `forFeature` 注册本模块实体 `ShiftSwap` + 只读的 `User`（目标用户存在性 /
 *    启用校验）；
 *  - `OncallModule` 只借用已导出的 `OncallService.getSchedule()` 校验值班表
 *    存在性（oncall 不反向依赖本模块，无环）；值班覆盖行在审批事务内通过
 *    `manager.getRepository(OncallOverride)` 直接插入，不新增对 oncall 服务的写依赖；
 *  - `AuditService` 由 @Global 的 AuditModule 提供，以 @Optional() 注入，缺席时
 *    降级为不发审计、不阻断主链。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([ShiftSwap, User]), OncallModule],
  controllers: [ShiftSwapController],
  providers: [ShiftSwapService],
  exports: [ShiftSwapService],
})
export class ShiftSwapModule {}
