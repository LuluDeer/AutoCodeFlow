import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { RunPreset } from "./entities/run-preset.entity";
import { RunPresetSchedule } from "./entities/run-preset-schedule.entity";
import { RunPresetsController } from "./run-presets.controller";
import { RunPresetScheduleController } from "./run-preset-schedule.controller";
import { RunPresetsService } from "./run-presets.service";
import { RunPresetScheduleService } from "./run-preset-schedule.service";
import { SopModule } from "../sop/sop.module";
import { TaskTemplateModule } from "../task-template/task-template.module";
import { ExecutorModule } from "../executor/executor.module";

/**
 * W4-3：运行预设独立模块。
 *
 * 依赖方向单向：本模块 import `SopModule`（取其导出的 `SopService` 做指派）、
 * `TaskTemplateModule`（取其导出的 `TaskTemplateService` 做模板实例化）、
 * `ExecutorModule`（按地址解析执行器）。被依赖模块均不反向 import 本模块，无循环。
 *
 * 审计走 `@Optional()` 注入：`AuditModule` 为 `@Global()`，裁剪装配未挂时
 * service 内审计为 null。由 lead 集成时在 `app.module.ts` 接线 `imports: [RunPresetsModule]`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([RunPreset, RunPresetSchedule]),
    SopModule,
    TaskTemplateModule,
    ExecutorModule,
  ],
  // 静态路由控制器（GET /run-presets/schedules）必须注册在参数路由（GET /run-presets/:id）之前
  controllers: [RunPresetScheduleController, RunPresetsController],
  providers: [RunPresetsService, RunPresetScheduleService],
  exports: [RunPresetsService],
})
export class RunPresetsModule {}
