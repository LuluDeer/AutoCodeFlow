import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { ProjectsModule } from "../../project/projects.module";
import { Task } from "../entities/task.entity";
import { TaskExecution } from "../entities/task-execution.entity";
import { TaskModule } from "../task.module";
import { ExecutionDiffController } from "./execution-diff.controller";
import { ExecutionDiffService } from "./execution-diff.service";

/**
 * FEAT-EXECUTION-DIFF：任务执行对比分析独立模块（零迁移、纯只读）。
 *
 * 装配说明（交由主控在 `app.module.ts` 集中接线）：
 * - 消费 `TaskModule` 导出的 `TaskService`（复用分区 DB + S3 日志读取）与
 *   `ProjectsModule` 导出的 `ProjectAccessService`（项目成员读权限校验），无循环依赖；
 * - ⚠️ 必须在 `AppModule.imports` 中置于 `TaskModule` **之前**，以确保静态路由
 *   `GET /api/tasks/executions/compare` 优先于 `TaskController` 的参数路由
 *   `GET /api/tasks/executions/:execId` 注册。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Task, TaskExecution]),
    TaskModule,
    ProjectsModule,
  ],
  controllers: [ExecutionDiffController],
  providers: [ExecutionDiffService],
  exports: [ExecutionDiffService],
})
export class ExecutionDiffModule {}
