import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { AskUserController } from "./ask-user.controller";
import { AskUserService } from "./ask-user.service";
import { AskUserToolHandler } from "./ask-user.tool-handler";
import {
  EmployeeInputSchemaAdminController,
  EmployeeInputSchemaController,
} from "./employee-input-schema.controller";
import { EmployeeInputSchemaService } from "./employee-input-schema.service";
import { AgentAskUserPrompt } from "./entities/agent-ask-user-prompt.entity";

/**
 * W47-5（UX-F5）：数字员工结构化启动参数 Schema + 会话内交互提问（`ask_user`）独立模块。
 *
 * - 导入 `AgentModule` 消费 `AgentSessionService`（会话归属校验）与 `AgentEventStreamService`
 *   （回答冻结后自动唤醒/恢复等待中的会话），单向依赖无环；
 * - 注册新表实体 `AgentAskUserPrompt`，不修改 `employee-version.entity.ts`（通过 `@InjectDataSource()`
 *   读写迁移 `1790000000406` 新增的 `employee_version.input_schema` 可空列）；
 * - 导出 `AskUserService`、`EmployeeInputSchemaService` 与 `AskUserToolHandler`，供 `ToolBinderService`
 *   经 `ModuleRef` 惰性解析。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([AgentAskUserPrompt])],
  controllers: [
    AskUserController,
    EmployeeInputSchemaController,
    EmployeeInputSchemaAdminController,
  ],
  providers: [AskUserService, EmployeeInputSchemaService, AskUserToolHandler],
  exports: [AskUserService, EmployeeInputSchemaService, AskUserToolHandler],
})
export class AskUserModule {}
