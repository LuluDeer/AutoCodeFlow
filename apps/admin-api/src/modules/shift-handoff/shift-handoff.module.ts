import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { User } from "../users/entities/user.entity";
import { OncallModule } from "../oncall/oncall.module";
import { ShiftHandoff } from "./entities/shift-handoff.entity";
import { ShiftHandoffService } from "./shift-handoff.service";
import { ShiftHandoffController } from "./shift-handoff.controller";

/**
 * W6-2 班次交接模块。
 *
 * 依赖面：
 *  - `forFeature` 注册本模块实体 + 只读的 `User`（接班人存在性 / 启用校验）；
 *  - `OncallModule` 只借用已导出的 `OncallService.getCurrent()` 解析当前值班人，
 *    不新增对 oncall 表的直接依赖（表结构变化只影响 oncall 模块自身）；
 *  - `AuditService` 由 @Global 的 AuditModule 提供，以 @Optional() 注入，缺席时
 *    降级为不发审计、不阻断主链。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([ShiftHandoff, User]), OncallModule],
  controllers: [ShiftHandoffController],
  providers: [ShiftHandoffService],
  exports: [ShiftHandoffService],
})
export class ShiftHandoffModule {}
