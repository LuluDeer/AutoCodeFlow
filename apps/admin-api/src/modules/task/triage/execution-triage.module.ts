import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ProjectsModule } from "../../project/projects.module";
import { ExecutionLogLine } from "../entities/execution-log-line.entity";
import { TaskExecution } from "../entities/task-execution.entity";
import { Task } from "../entities/task.entity";
import { ExecutionTriageController } from "./execution-triage.controller";
import { ExecutionTriageService } from "./execution-triage.service";

/**
 * W49-4：自动化任务智能异常归因与一键排障联动模块（零迁移、零循环依赖）。
 *
 * - 仅通过 `TypeOrmModule.forFeature` 声明既有表（`Task` / `TaskExecution` / `ExecutionLogLine`），
 *   不新增任何数据库表或迁移；
 * - 导入 `ProjectsModule` 以注入 `ProjectAccessService`（单向无环）；
 * - `KbRetrievalService` 与 `AgentSessionService` 通过 `@Optional()` + `ModuleRef` 惰性解析，
 *   避免与 `AgentModule`（反向 import `TaskModule`）形成循环依赖，同时支持未装配时的优雅降级。
 *
 * 由主控在 `app.module.ts`（或 `task.module.ts`）统一接线。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Task, TaskExecution, ExecutionLogLine]),
    ProjectsModule,
  ],
  controllers: [ExecutionTriageController],
  providers: [ExecutionTriageService],
  exports: [ExecutionTriageService],
})
export class ExecutionTriageModule {}
