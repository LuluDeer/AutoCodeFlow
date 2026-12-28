import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ModelPresetVersion } from "./entities/model-preset-version.entity";
import { ModelPreset } from "./entities/model-preset.entity";
import { ModelPresetsController } from "./model-presets.controller";
import { ModelPresetsService } from "./model-presets.service";

/**
 * 受治理虚拟模型预设与模型 RBAC 模块。
 *
 * 依赖面：
 *  - `forFeature` 仅注册 `ModelPreset` 与 `ModelPresetVersion`；
 *  - 真实 `project_members` / `scim_groups` / `users` 查询通过 `@InjectDataSource()` 参数化 SQL
 *    执行，避免跨模块循环依赖；
 *  - 审计留痕消费全局 `AuditService`（`@Optional()` 容错装配）。
 */
@Module({
  imports: [TypeOrmModule.forFeature([ModelPreset, ModelPresetVersion])],
  controllers: [ModelPresetsController],
  providers: [ModelPresetsService],
  exports: [ModelPresetsService],
})
export class ModelPresetsModule {}
