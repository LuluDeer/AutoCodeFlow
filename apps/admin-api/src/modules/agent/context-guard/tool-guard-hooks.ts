/**
 * W5-5：工具护栏宿主钩子（薄助手类，纯函数链 + 有界内存计数，无 Nest DI 依赖）。
 *
 * 只经结构化端口 `ToolLedgerPort` 读写台账，不 import 任何 service 运行时类，
 * 保持 `context-guard` 可独立单测。宿主把 `AgentSessionService` 按结构传入即可。
 *
 * 职责：
 * - 工具调用墙钟超时的 race 包装（逻辑超时，不取消底层 Promise，见 tool-timeout.ts）；
 * - 超时 / 异常终局的**幂等认领**：同一 `toolCallId` 在 `agent_tool_calls` 终态只有一行；
 * - 同参重复成功 advisory 提醒（只提醒、不阻断）。
 */

import {
  raceToolCall,
  timeoutErrorMessage,
  timeoutResultText,
  type ToolTimeoutOutcome,
} from "./tool-timeout";
import {
  RepeatAdvisoryTracker,
  isEligibleAdvisoryResult,
  advisoryReminder,
} from "./repeat-advisory";
import { readContextGuardConfig } from "./config";

/** 工具分级（与 AgentToolDefinition.tier 对齐；不引入 service 类型）。 */
export type ToolTier = "read" | "write" | "dangerous";

/** 台账状态枚举（与 agent_tool_calls 既有状态集对齐，不引入 service 类型）。 */
export type LedgerStatus =
  | "ok"
  | "denied"
  | "awaiting_approval"
  | "in_flight"
  | "timeout"
  | "error"
  | "circuit_open";

/** 台账端口：宿主 service 按结构实现，这里只取所需方法。 */
export interface ToolLedgerPort {
  findToolCall(
    sessionId: string,
    toolCallId: string,
  ): Promise<{ status: LedgerStatus } | null>;
  recordToolCall(input: {
    sessionId: string;
    stepId: string | null;
    toolCallId: string;
    toolName: string;
    tier: ToolTier;
    args: Record<string, unknown> | null;
    status: LedgerStatus;
    errorMessage: string | null;
  }): Promise<unknown>;
  updateToolCallByToolCallId(
    sessionId: string,
    toolCallId: string,
    patch: {
      toolName: string;
      tier: ToolTier;
      status: LedgerStatus;
      errorMessage: string;
      expectedStatus: LedgerStatus;
    },
  ): Promise<boolean>;
}

/** 仍在途、可被超时终态覆盖的状态（终态行保留不动）。 */
const NON_TERMINAL_STATUSES = new Set(["in_flight", "awaiting_approval"]);

/** 超时终局台账行状态（复用既有 `timeout` 枚举，不新增状态）。 */
const TIMEOUT_STATUS = "timeout";

export interface ToolCallLike {
  function?: { name?: string; arguments?: unknown } | null;
}

/** 台账认领所需的调用引用（id + 函数身份）。 */
export interface LedgerCallRef extends ToolCallLike {
  id: string;
}

export class ToolGuardHooks {
  private readonly tracker = new RepeatAdvisoryTracker();

  constructor(private readonly ledger: ToolLedgerPort) {}

  /** 套墙钟上界；总闸关闭或上界 ≤0 时不设超时。语义见 `raceToolCall`。 */
  raceExecute<T>(
    run: () => Promise<T>,
    toolName: string,
  ): ReturnType<typeof raceToolCall<T>> {
    const cfg = readContextGuardConfig();
    return raceToolCall(run, cfg.enabled ? cfg.toolTimeoutMs : 0, toolName);
  }

  /**
   * 超时终局幂等认领：
   * - 台账无此 toolCallId 行 ⇒ 插入一行 timeout；
   * - 已有在途行（in_flight / awaiting_approval）⇒ 按 expectedStatus 条件覆盖为 timeout；
   * - 已是终态 ⇒ 保留原行，绝不新增第二行。
   *
   * 底层 Promise 超时放弃后仍可能迟到完成；届时执行器自身按 `(sessionId,
   * toolCallId)` 就地回填，不会再插第二行，账实一致。
   */
  /** 一次工具调用的收口结果：超时 / 正常取值 / 异常终局。 */
  async runGuarded<T>(
    session: { id: string },
    call: LedgerCallRef,
    stepId: string | null,
    tier: ToolTier,
    execute: () => Promise<T>,
  ): Promise<
    | { kind: "timeout"; content: string }
    | { kind: "value"; value: T }
    | { kind: "error"; message: string }
  > {
    const name = call.function?.name ?? "unknown";
    let outcome: ToolTimeoutOutcome<T>;
    try {
      outcome = await this.raceExecute(execute, name);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      await this.recordError(
        session,
        call,
        stepId,
        tier,
        `unexpected: ${message}`,
      );
      return { kind: "error", message };
    }
    if (outcome.outcome === "timeout") {
      const content = await this.recordTimeout(
        session,
        call,
        stepId,
        tier,
        outcome.timeoutMs,
      );
      return { kind: "timeout", content };
    }
    return { kind: "value", value: outcome.value };
  }

  /**
   * 超时终局幂等认领；返回回灌给模型的说明性 tool 结果正文。
   * 台账口径见类注释：在途行条件覆盖，终态不动，不新增第二行。
   */
  async recordTimeout(
    session: { id: string },
    call: LedgerCallRef,
    stepId: string | null,
    tier: ToolTier,
    timeoutMs: number,
  ): Promise<string> {
    const toolName = call.function?.name ?? "unknown";
    const existing = await this.ledger.findToolCall(session.id, call.id);
    const errorMessage = timeoutErrorMessage(timeoutMs);
    if (!existing) {
      await this.ledger.recordToolCall({
        sessionId: session.id,
        stepId,
        toolCallId: call.id,
        toolName,
        tier,
        args: null,
        status: TIMEOUT_STATUS,
        errorMessage,
      });
    } else if (NON_TERMINAL_STATUSES.has(existing.status)) {
      await this.ledger.updateToolCallByToolCallId(session.id, call.id, {
        toolName,
        tier,
        status: TIMEOUT_STATUS,
        errorMessage,
        expectedStatus: existing.status,
      });
    }
    return timeoutResultText(toolName, timeoutMs);
  }

  /** 异常终局落证（幂等口径同 recordTimeout：在途行条件覆盖，终态不动）。 */
  async recordError(
    session: { id: string },
    call: LedgerCallRef,
    stepId: string | null,
    tier: ToolTier,
    errorMessage: string,
  ): Promise<void> {
    const toolName = call.function?.name ?? "unknown";
    const existing = await this.ledger.findToolCall(session.id, call.id);
    const message = errorMessage.slice(0, 500);
    if (!existing) {
      await this.ledger.recordToolCall({
        sessionId: session.id,
        stepId,
        toolCallId: call.id,
        toolName,
        tier,
        args: null,
        status: "error",
        errorMessage: message,
      });
      return;
    }
    if (NON_TERMINAL_STATUSES.has(existing.status)) {
      await this.ledger.updateToolCallByToolCallId(session.id, call.id, {
        toolName,
        tier,
        status: "error",
        errorMessage: message,
        expectedStatus: existing.status,
      });
    }
  }

  /**
   * 同参重复成功 advisory：达阈值整数倍追加一条 user 提醒；只提醒不阻断。
   * 失败 / 待审批 / 超时结果不计入；总闸或阈值关闭时原样返回消息数组。
   */
  advisory<M extends { role: string; content: unknown }>(
    sessionId: string,
    call: ToolCallLike,
    result: { content: string; needsApproval?: boolean },
    messages: M[],
  ): M[] {
    const cfg = readContextGuardConfig();
    if (!cfg.enabled || cfg.repeatAdvisoryThreshold <= 0) return messages;
    const content = result.content ?? "";
    if (!isEligibleAdvisoryResult(content, result.needsApproval))
      return messages;
    const record = this.tracker.record(
      sessionId,
      call.function?.name ?? "unknown",
      call.function?.arguments,
      cfg.repeatAdvisoryThreshold,
    );
    return record.advise
      ? [
          ...messages,
          { role: "user", content: advisoryReminder(record.count) } as M,
        ]
      : messages;
  }
}
