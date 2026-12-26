import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentSession } from "../entities/agent-session.entity";
import { SideQuestionController } from "./side-question.controller";
import { SideQuestionService } from "./side-question.service";

/**
 * 临时旁路追问（`/btw`）只读咨询独立子模块。
 *
 * 装配说明：
 *  - 仅通过 `TypeOrmModule.forFeature([AgentSession])` 注册只读参照实体，
 *    并通过全局 `DataSource` / `EntityManager` 只读查询 `agent_steps` 与 `agent_tool_calls`，
 *    不 import `AgentModule` 或 `AiModule`，零循环依赖；
 *  - 上游模型服务 `AiService` 在 `SideQuestionService` 内通过 `@Optional()` 与
 *    `ModuleRef.get(AiService, { strict: false })` 惰性解析，缺失或未配置时自动降级为
 *    确定性脱敏上下文摘录；
 *  - 由集成方在 `app.module.ts` 的 `imports` 中注册 `SideQuestionModule`。
 */
@Module({
  imports: [TypeOrmModule.forFeature([AgentSession])],
  controllers: [SideQuestionController],
  providers: [SideQuestionService],
  exports: [SideQuestionService],
})
export class SideQuestionModule {}
