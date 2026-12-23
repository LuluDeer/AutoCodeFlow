/**
 * R33：AgentSessionService 的中止会话审批收口与终态复核回写。
 *
 * 从 `agent-session.service.ts` 下沉（该文件在 size-caps 棘轮基线顶格；中止
 * 会话收口新增代码前必须先腾出空间）。行为与既有实现逐字一致：
 *   · `settleApprovalsForAbortedSession` 的条件写 / 旁路纪律 / 幂等语义不变；
 *   · `tool_call_status_changed` 事件 payload 形状与既有人工拒绝路径同形，
 *     因果边显式 NULL（中止不是人工 `approval_decided`）；
 *   · `finish()` 的 SOP 交付复核终态回写（verify: 旁路）不变。
 * 所有外部依赖以端口显式传入；service 侧的公开方法/调用关系保持不变。
 */
import type { Logger } from "@nestjs/common";
import type { AgentEventInput } from "../entities/agent-event.entity";
import type {
  AgentSession,
  AgentSessionStatus,
} from "../entities/agent-session.entity";
import type { AgentToolCall } from "../entities/agent-tool-call.entity";
import type { AgentApprovalsService } from "./agent-approvals.service";
import {
  buildEventBody,
  parseVerificationVerdict,
} from "./agent-session-content";

export type AgentSessionFinishStatus = Exclude<
  AgentSessionStatus,
  "pending" | "running" | "waiting_input"
>;

/** 中止会话审批/台账收口的最小端口集。 */
export interface AbortedSessionApprovalPorts {
  approvals:
    | Partial<Pick<AgentApprovalsService, "expirePendingForSession">>
    | null
    | undefined;
  settleToolCallByApprovalId(
    approvalId: string,
    status: "denied" | "error",
    errorMessage: string,
  ): Promise<number>;
  listToolCalls(sessionId: string): Promise<AgentToolCall[]>;
  tryAppendEvent(
    sessionId: string,
    event: AgentEventInput,
  ): Promise<number | null>;
  /** 解析 `tool_call_recorded` 的 seq（因果边）；缺席/查询失败保持 null。 */
  findEventSeqByRef?: (
    sessionId: string,
    kind: "tool_call_recorded",
    match: Record<string, string>,
  ) => Promise<number | null>;
  logger: Pick<Logger, "warn" | "log">;
  redactForStorage(raw: string): string;
}

export interface AbortedApprovalSettlementResult {
  expired: number;
  settled: number;
}

/**
 * R33 P1：会话被中止后的审批/台账收口（单一事实源）。
 *
 * `finish(id, "aborted")` 命中后调用；`requestAbort` 对已中止的会话也会幂等
 * 重放一次（修复历史遗留或上次收口失败留下的幽灵单）。两步都靠条件写：
 *   ① 本会话仍 `pending` 的审批单 → `expired` + `system:session-aborted`
 *      （`AgentApprovalsService.expirePendingForSession`；与人工决定并发时
 *      由数据库行锁决出唯一赢家，不覆盖 granted/denied/consumed）；
 *   ② 真正被本次收口的审批单对应的 `awaiting_approval` 工具调用 → `denied`
 *      （`settleToolCallByApprovalId` 条件写；并补一条
 *      `tool_call_status_changed` 事件，保持事件投影与台账一致）。
 *
 * 幂等：第二次调用审批命中 0 行、台账条件写命中 0 行。
 * 旁路纪律：任何一步失败只 warn 并尽力继续，绝不抛出——会话终态已经落库，
 * 收口失败不能反向阻断 abort 广播/通知。
 */
export async function settleAbortedSessionApprovals(
  ports: AbortedSessionApprovalPorts,
  sessionId: string,
  actor = "system",
  now: Date = new Date(),
): Promise<AbortedApprovalSettlementResult> {
  if (
    !ports.approvals ||
    typeof ports.approvals.expirePendingForSession !== "function"
  ) {
    return { expired: 0, settled: 0 };
  }
  let expired = 0;
  let expiredKeys: string[] = [];
  try {
    const result = await ports.approvals.expirePendingForSession(
      sessionId,
      "system:session-aborted",
      now,
    );
    expired = Number(result?.expired ?? 0);
    expiredKeys = Array.isArray(result?.approvalKeys)
      ? result.approvalKeys.filter(
          (key): key is string => typeof key === "string",
        )
      : [];
  } catch (err: unknown) {
    ports.logger.warn(
      `aborted-session approval expiry failed (bypass): session=${sessionId} — ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
    return { expired: 0, settled: 0 };
  }

  let settled = 0;
  for (const approvalKey of expiredKeys) {
    try {
      const affected = await ports.settleToolCallByApprovalId(
        approvalKey,
        "denied",
        `会话已被 ${ports.redactForStorage(actor)} 中止（审批单 ${approvalKey} 已失效）——不得执行该调用`,
      );
      settled += affected;
      if (affected > 0) {
        await appendAbortedApprovalSettledEvent(ports, sessionId, approvalKey);
      }
    } catch (err: unknown) {
      ports.logger.warn(
        `aborted-session tool-call settle failed (bypass): session=${sessionId} approval=${approvalKey} — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  if (expired > 0) {
    ports.logger.log(
      `Agent aborted-session approvals closed: session=${sessionId} expired=${expired} settled=${settled}`,
    );
  }
  return { expired, settled };
}

/**
 * 中止收口把台账行 settle 成 `denied` 后补 `tool_call_status_changed`（旁路，
 * 永不抛出）。payload 形状与 `appendToolCallStatusChangedEvent` 逐字段同形；
 * 因果边指向该调用的 `tool_call_recorded`（事件表拥有者的解引用事实），解析
 * 不到才留 NULL——不伪造人工 `approval_decided`。
 */
async function appendAbortedApprovalSettledEvent(
  ports: AbortedSessionApprovalPorts,
  sessionId: string,
  approvalKey: string,
): Promise<void> {
  try {
    const rows = await ports.listToolCalls(sessionId);
    for (const row of rows) {
      if (row.approvalId !== approvalKey) continue;
      if (row.status !== "denied" || !row.toolCallId) continue;
      let causedBySeq: number | null = null;
      try {
        causedBySeq =
          (await ports.findEventSeqByRef?.(sessionId, "tool_call_recorded", {
            toolCallId: row.toolCallId,
          })) ?? null;
      } catch (err: unknown) {
        ports.logger.warn(
          `aborted-session causation resolve skipped (event still appended): session=${sessionId} ` +
            `toolCall=${row.toolCallId} — ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      await ports.tryAppendEvent(sessionId, {
        kind: "tool_call_status_changed",
        causedBySeq,
        payload: {
          toolCallId: row.toolCallId,
          toolName: row.toolName,
          tier: row.tier,
          status: row.status,
          durationMs: row.durationMs ?? 0,
          resultTruncated: row.resultTruncated === true,
          hasResult: (row.resultJson ?? null) !== null,
          errorMessage: row.errorMessage ? "present" : null,
          body: {
            result: buildEventBody(row.resultJson),
            error: buildEventBody(row.errorMessage),
          },
        },
      });
    }
  } catch (err: unknown) {
    ports.logger.warn(
      `agent_events append failed (bypass — abort cleanup unaffected): ` +
        `session=${sessionId} kind=tool_call_status_changed key=${approvalKey} — ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

type VerificationVerdict = "passed" | "failed" | "unclear";
type VerificationSettle = (
  assignmentId: string,
  verdict: VerificationVerdict,
) => Promise<void>;

export interface VerificationSettlePorts {
  getVerificationSettle(): VerificationSettle | null;
  logger: Pick<Logger, "warn">;
}

/**
 * 切片 D1：SOP 交付复核（triggerSource = `verify:<assignmentId>`）终态回写。
 * 只挂 `succeeded`：failed/aborted 等非正常收敛没有可解析的 VERDICT 正文，
 * 工单保持在 unverified，不伪造结论；所有失败只 warn，绝不影响会话终态。
 */
export async function settleVerificationOnFinish(
  id: string,
  session: Pick<AgentSession, "triggerSource" | "resultJson">,
  status: AgentSessionFinishStatus,
  ports: VerificationSettlePorts,
): Promise<void> {
  if (status === "succeeded" && session.triggerSource?.startsWith("verify:")) {
    const assignmentId = session.triggerSource.slice("verify:".length);
    const verdict = parseVerificationVerdict(
      (session.resultJson as Record<string, unknown> | null)?.conclusion,
    );
    const verificationSettle = ports.getVerificationSettle();
    if (verificationSettle) {
      try {
        await verificationSettle(assignmentId, verdict);
      } catch (err) {
        ports.logger.warn(
          `verification settle failed (bypass — session finish unaffected): ` +
            `session=${id} assignment=${assignmentId} verdict=${verdict} — ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else {
      ports.logger.warn(
        `verification settle port not attached; verdict unresolved: ` +
          `session=${id} assignment=${assignmentId} verdict=${verdict}`,
      );
    }
  }
}
