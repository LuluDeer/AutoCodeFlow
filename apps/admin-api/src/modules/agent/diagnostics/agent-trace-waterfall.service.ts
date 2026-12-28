import { Injectable } from "@nestjs/common";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AgentApprovalsService } from "../runtime/agent-approvals.service";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import { AgentSessionService } from "../runtime/agent-session.service";
import { AgentLlmTraceService } from "./agent-llm-trace.service";
import type { SessionTraceWaterfallResponseDto } from "./dto/trace-waterfall.dto";
import { buildSessionTraceWaterfall } from "./trace-waterfall.util";

/**
 * W49-8：端到端会话执行瀑布图与瓶颈剖析器服务（纯只读、零迁移）。
 *
 * 聚合口径：
 *  - 先经 `assertAgentSessionAccess` 校验会话归属（非属主与不存在同形 404）；
 *  - 并行读取 `AgentLlmTraceService`（`ai_usage_ledger` TTFT + 流式生成两段与价格账本）、
 *    `agent_steps`、`agent_tool_calls`（含 MCP）、`agent_approvals`（仅人工处置 `scope=once`）
 *    以及子代理委派会话（`parentSessionId = sessionId` 且满足 `isSubagentSession`）；
 *  - 交由纯函数 `buildSessionTraceWaterfall` 合成统一时间轴、六维耗时拆解与关键路径瓶颈 Span。
 */
@Injectable()
export class AgentTraceWaterfallService {
  constructor(
    private readonly sessions: AgentSessionService,
    private readonly llmTrace: AgentLlmTraceService,
    private readonly approvals: AgentApprovalsService,
  ) {}

  async getSessionTraceWaterfall(
    sessionId: string,
    viewer: AuthUser | null | undefined,
  ): Promise<SessionTraceWaterfallResponseDto> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionAccess(viewer, session);

    const [llmTrace, steps, toolCalls, approvals, childSessions] =
      await Promise.all([
        this.llmTrace.getSessionLlmTrace(sessionId, viewer),
        this.sessions.listSteps(sessionId),
        this.sessions.listToolCalls(sessionId),
        this.approvals.listForSession(sessionId),
        this.sessions.findChildren(sessionId),
      ]);

    return buildSessionTraceWaterfall({
      session,
      llmTrace,
      steps,
      toolCalls,
      approvals,
      childSessions,
    });
  }
}
