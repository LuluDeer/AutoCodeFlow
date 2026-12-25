import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { MemoryEpisodeListener } from "./episode.listener";
import { MemoryEpisodeService } from "./episode.service";
import { Memory } from "./entities/memory.entity";
import { MemoryController } from "./memory.controller";
import { MemoryPromotionController } from "./memory-promotion.controller";
import { MemoryPromotionService } from "./memory-promotion.service";
import { MemoryService } from "./memory.service";
import { RememberFactService } from "./remember-fact.service";

/**
 * 私人记忆 + 团队记忆升格模块（Phase 1 切片 5 / R355 切片 A）。
 *
 * 独立模块：**不**修改 `app.module.ts`，由 lead 集成时接线（`imports: [MemoryModule]`）。
 * 本模块自带 `TypeOrmModule.forFeature([Memory])`，stand-alone `Test` 只要给
 * `TypeOrmModule.forRoot({ entities: [Memory] })` 即可装配（见
 * `test/memory-private-real-pg.e2e-spec.ts`）。
 *
 * 升格服务只注入 DataSource（原始 SQL 读写 `memory_promotion_request`），
 * **不注册新实体的 repository**：既有三套 standalone memory e2e 只登记
 * `Memory` 实体，注册新实体会直接触发 EntityMetadataNotFound。也不 import
 * EmployeeModule：员工/projects/grant 全部以 SQL 直查，避免重模块耦合。
 *
 * 不依赖 EmployeeModule：employee 存在性用 DataSource 查询，避免与 employee 模块
 * 产生编译期与运行时耦合。审计走 `@Optional()` 注入：`AuditModule` 标记 `@Global()`
 * 且由 `AppModule` 单次 import；standalone 单测/既有三套 memory e2e 未装
 * `AuditModule` 时两个 service 的 audit 均为 null，装配零变化。
 */
@Module({
  imports: [TypeOrmModule.forFeature([Memory])],
  controllers: [MemoryController, MemoryPromotionController],
  providers: [
    MemoryService,
    MemoryPromotionService,
    MemoryEpisodeService,
    MemoryEpisodeListener,
    RememberFactService,
  ],
  exports: [
    MemoryService,
    MemoryPromotionService,
    MemoryEpisodeService,
    // C05：运行期受控写入口（`remember` 工具经 ModuleRef 解析后委派到这里）。
    RememberFactService,
  ],
})
export class MemoryModule {}
