import { Module } from "@nestjs/common";

import { AiModule } from "../../ai/ai.module";
import { AgentModule } from "../agent.module";
import { AgentDiagnosticsController } from "./agent-diagnostics.controller";
import { AgentLlmTraceService } from "./agent-llm-trace.service";
import { AgentReplayDryRunService } from "./agent-replay-dry-run.service";
import { AgentTraceWaterfallController } from "./agent-trace-waterfall.controller";
import { AgentTraceWaterfallService } from "./agent-trace-waterfall.service";

/**
 * W47-6（E7）+ W49-8：会话级 LLM 调用 Trace 检查器、无副作用 What-If 回放对比
 * 与端到端执行瀑布图剖析独立模块。
 *
 * 装配说明：
 *  - 消费 `AgentModule` 导出的 `AgentSessionService` 与 `AiModule` 导出的 `AiService`，无循环依赖；
 *  - 通过全局 `@InjectDataSource()` 读取 `ai_usage_ledger`、`agent_tool_calls`、`agent_approvals` 与 `model_prices`（纯只读）；
 *  - 集成时由编排者将 `AgentDiagnosticsModule` 加入 `app.module.ts` 的 `imports`。
 */
@Module({
  imports: [AgentModule, AiModule],
  controllers: [AgentDiagnosticsController, AgentTraceWaterfallController],
  providers: [
    AgentLlmTraceService,
    AgentReplayDryRunService,
    AgentTraceWaterfallService,
  ],
  exports: [
    AgentLlmTraceService,
    AgentReplayDryRunService,
    AgentTraceWaterfallService,
  ],
})
export class AgentDiagnosticsModule {}
