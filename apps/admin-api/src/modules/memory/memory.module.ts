import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { Memory } from "./entities/memory.entity";
import { MemoryController } from "./memory.controller";
import { MemoryService } from "./memory.service";

/**
 * 私人记忆模块（Phase 1 切片 5）。
 *
 * 独立模块：**不**修改 `app.module.ts`，由 lead 集成时接线（`imports: [MemoryModule]`）。
 * 本模块自带 `TypeOrmModule.forFeature([Memory])`，stand-alone `Test` 只要给
 * `TypeOrmModule.forRoot({ entities: [Memory] })` 即可装配（见
 * `test/memory-private-real-pg.e2e-spec.ts`）。
 *
 * 不依赖 EmployeeModule：employee 存在性用 DataSource 查询，避免与 employee 模块
 * 产生编译期与运行时耦合。审计走 `@Optional()` 注入：`AuditModule` 标记 `@Global()`
 * 且由 `AppModule` 单次 import；standalone 单测/既有三套 memory e2e 未装
 * `AuditModule` 时 `MemoryService.audit` 为 null，装配零变化。
 */
@Module({
  imports: [TypeOrmModule.forFeature([Memory])],
  controllers: [MemoryController],
  providers: [MemoryService],
  exports: [MemoryService],
})
export class MemoryModule {}
