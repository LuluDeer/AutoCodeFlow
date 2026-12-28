import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentApproval } from "../entities/agent-approval.entity";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentStep } from "../entities/agent-step.entity";
import { AgentToolCall } from "../entities/agent-tool-call.entity";
import { SessionProfilerController } from "./session-profiler.controller";
import { SessionProfilerService } from "./session-profiler.service";

/**
 * 会话执行火焰图与工具瓶颈剖析器独立子模块（零迁移、零循环依赖）。
 *
 * 装配说明：
 *  - 仅依赖 `TypeOrmModule.forFeature([AgentSession, AgentStep, AgentToolCall, AgentApproval])`
 *    与全局 `DataSource`（用于参数化 fail-open 查询 `ai_usage_ledger`），不 import `AgentModule` 或 `AiModule`；
 *  - 由主装配方将 `SessionProfilerModule` 加入 `app.module.ts` 的 `imports`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      AgentSession,
      AgentStep,
      AgentToolCall,
      AgentApproval,
    ]),
  ],
  controllers: [SessionProfilerController],
  providers: [SessionProfilerService],
  exports: [SessionProfilerService],
})
export class SessionProfilerModule {}
