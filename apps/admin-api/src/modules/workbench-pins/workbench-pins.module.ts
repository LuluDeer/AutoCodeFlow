import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { Task } from "../task/entities/task.entity";
import { TaskTemplate } from "../task-template/entities/task-template.entity";
import { WorkbenchPin } from "./entities/workbench-pin.entity";
import { WorkbenchPinsService } from "./workbench-pins.service";
import { WorkbenchPinsController } from "./workbench-pins.controller";

/**
 * 个人工作台置顶快捷入口独立模块（W5-6）。
 *
 * 依赖面：
 *  - `forFeature` 注册本模块实体及目标只读实体（Task / TaskTemplate）；
 *    目标存在性与可见性直接走 repository 查询，不 import 大模块，避免模块环；
 *  - 不注入跨模块 service；无审计旁路（见切片报告：本切片未发审计 action）。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([WorkbenchPin, Task, TaskTemplate])],
  controllers: [WorkbenchPinsController],
  providers: [WorkbenchPinsService],
  exports: [WorkbenchPinsService],
})
export class WorkbenchPinsModule {}
