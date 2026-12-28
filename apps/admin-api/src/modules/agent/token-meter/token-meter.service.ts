/**
 * W19 Token Meter — 会话上下文压力读面服务。
 *
 * 读 session（`AgentSessionService.requireById`：找不到 → AGENT_SESSION_NOT_FOUND）
 * + `AgentSessionService.listSteps(sessionId)`（seq 升序全量 steps），交给纯函数
 * `measureSessionTokens` 计量，再补上 `usedRatio`。
 *
 * contextWindow 的口径：`AgentBudgetService.resolveContextWindow().maxTokens`
 * 读的就是 `agent.context.maxTokens`（env `AGENT_CONTEXT_MAX_TOKENS`，默认
 * `DEFAULT_CONTEXT_WINDOW.maxTokens = 24_000`）。不在这里另读 env，保持
 * 「配置单一事实源 = AgentBudgetService」。
 *
 * 权限：调用方可传 viewer；`assertAgentSessionAccess(viewer, session)` 与
 * agent-session-ownership 同口径（非本人与不存在同形 AGENT_SESSION_NOT_FOUND）。
 * 不传 viewer（undefined）是内部可信调用，不做归属拦截。
 */
import { Injectable } from "@nestjs/common";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AgentBudgetService } from "../runtime/agent-budget.service";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import { AgentSessionService } from "../runtime/agent-session.service";
import {
  measureSessionTokens,
  resolveContextWindow,
  type TokenMeasurement,
} from "./token-meter";

/** `GET /agent/sessions/:id/context-pressure` 的响应体。 */
export interface ContextPressureView extends TokenMeasurement {
  /**
   * `projectedTokens / contextWindow`（下一次请求的占用比例，可 > 1：已越窗）。
   * 用 projected 而不是 pressure：压缩/新步之后两者不等，前者才是「下一轮」。
   */
  usedRatio: number;
  /** `pressureTokens / contextWindow`（最近一次 provider 实测的 prompt 占比）。 */
  pressureRatio: number;
  /** `max(0, contextWindow - projectedTokens)`。 */
  remainingTokens: number;
}

@Injectable()
export class AgentTokenMeterService {
  constructor(
    private readonly sessions: AgentSessionService,
    private readonly budget: AgentBudgetService,
  ) {}

  /**
   * 取一个会话的上下文压力投影。
   *
   * 失败语义：session 不存在（或 viewer 无权、同形）→ `AGENT_SESSION_NOT_FOUND`
   * （由 `requireById` / `assertAgentSessionAccess` 抛，不新增错误码）。
   */
  async getContextPressure(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<ContextPressureView> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionAccess(viewer, session);

    const steps = await this.sessions.listSteps(sessionId);
    const contextWindow = this.resolveContextWindow();
    const measurement = measureSessionTokens({
      session,
      steps,
      contextWindow,
    });

    return {
      ...measurement,
      usedRatio:
        contextWindow > 0 ? measurement.projectedTokens / contextWindow : 0,
      pressureRatio:
        contextWindow > 0 ? measurement.pressureTokens / contextWindow : 0,
      remainingTokens: Math.max(0, contextWindow - measurement.projectedTokens),
    };
  }

  private resolveContextWindow(): number {
    try {
      const fromConfig = this.budget.resolveContextWindow().maxTokens;
      if (
        typeof fromConfig === "number" &&
        Number.isFinite(fromConfig) &&
        fromConfig > 0
      ) {
        return Math.floor(fromConfig);
      }
    } catch {
      // 配置服务缺席/抛错 → 回落 DEFAULT_CONTEXT_WINDOW（与纯函数同口径）。
    }
    return resolveContextWindow(undefined);
  }
}
