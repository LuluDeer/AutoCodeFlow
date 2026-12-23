import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AuditModule } from "../audit/audit.module";
import { CapabilityModule } from "../capability/capability.module";
import { Capability } from "../capability/entities/capability.entity";
import { User } from "../users/entities/user.entity";
import {
  CapabilitySocialController,
  MyCapabilityFavoriteController,
} from "./capability-social.controller";
import { CapabilitySocialService } from "./capability-social.service";
import { CapabilityFavorite } from "./entities/capability-favorite.entity";
import { CapabilityReview } from "./entities/capability-review.entity";

/**
 * R38 / P1-1：技能市场的评价 + 收藏模块。
 *
 * ## 依赖为什么是这四个
 *
 * - `TypeOrmModule.forFeature([CapabilityReview, CapabilityFavorite, Capability, User])`：
 *   两张关系表的读写 + 能力表的**只读**投影（/me 列表一次 IN 查询）+ users 的显示名
 *   （评价列表要回 `userName`，不把 userId 下发给读面）。
 * - `CapabilityModule`：只要它导出的 `CapabilityService.findVisibleByKey`——目录
 *   可见性是评价/收藏的前置（看不见的能力连"给它评分"都不该知道它存在）。
 * - `AuditModule`：评价 upsert 落证。service 里是 `@Optional()`，内存单测缺席不崩。
 *
 * 注册（app.module.ts）由集成方接线，本模块不自报。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      CapabilityReview,
      CapabilityFavorite,
      Capability,
      User,
    ]),
    CapabilityModule,
    AuditModule,
  ],
  controllers: [CapabilitySocialController, MyCapabilityFavoriteController],
  providers: [CapabilitySocialService],
  exports: [CapabilitySocialService],
})
export class CapabilitySocialModule {}
