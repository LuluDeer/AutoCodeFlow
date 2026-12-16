import { createHash, randomUUID } from "node:crypto";

import type { TraceSpanKind } from "./entities/orchestration-trace-span.entity";
import { recordRuntime } from "../metrics/runtime-metrics-entry";

/**
 * 编排层 trace 的统一写面（ADR-052 词表）。
 *
 * 设计约束：
 * - span_id 由 (kind, runId, nodeRunId, seq) 决定，重复调用拿到同一个键；
 *   携带 runId 前 8 位便于人工反查，摘要保证不超过 varchar(64)。
 * - 落库用 `ON CONFLICT ("trace_id","span_id") DO NOTHING`，与调用方的幂等
 *   判定无关：即使两个进程同时写，也只有一个行，且不会抛 23505 打断业务。
 * - payload 只记键名与结构化枚举/计数，绝不写入快照正文、rationale 或凭据。
 * - 调用方必须把本函数放进自己的事务；事务回滚时 span 一并回滚。
 */

/** 本 util 负责的五种编排层 span；node.start/checkpoint.write/node.end 各有既有写者。 */
export type OrchestrationSpanKind = Extract<
  TraceSpanKind,
  "graph.start" | "fork" | "decision" | "join" | "graph.end"
>;

export interface SqlExecutor {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

export interface TraceSpanWriteInput {
  traceId: string;
  spanId: string;
  kind: OrchestrationSpanKind;
  runId: string | null;
  nodeRunId?: string | null;
  parentSpanId?: string | null;
  agentRunId?: string | null;
  sessionId?: string | null;
  workItemId?: string | null;
  employeeId?: string | null;
  cloneId?: string | null;
  principalId?: number | null;
  brainVersion?: string | null;
  managerEmployeeId?: string | null;
  humanOwnerUserId?: number | null;
  correlationId?: string | null;
  payload: Record<string, unknown>;
  startedAt?: Date;
  endedAt?: Date;
}

const INSERT_SPAN_SQL = `
  INSERT INTO "orchestration_trace_span"
    ("id","trace_id","span_id","parent_span_id","run_id","node_run_id",
     "agent_run_id","session_id","work_item_id","employee_id","clone_id",
     "principal_id","brain_version","manager_employee_id","human_owner_user_id",
     "kind","payload","correlation_id","started_at","ended_at")
  VALUES ($1::uuid,$2,$3,$4,$5::uuid,$6::uuid,$7::uuid,$8::uuid,$9::uuid,
          $10::uuid,$11::uuid,$12,$13,$14::uuid,$15,$16,$17::jsonb,$18::uuid,
          $19::timestamptz,$20::timestamptz)
  ON CONFLICT ("trace_id","span_id") DO NOTHING
`;

const NODE_RUN_STATES_SQL = `
  SELECT "state" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid
`;

/** 与编排层终态同口径（含 fail-closed 升级态），用于判定 run 是否已收束。 */
const NODE_TERMINAL_STATES = [
  "succeeded",
  "failed",
  "cancelled",
  "taken_over",
  "blocked",
  "escalated",
];

/** span_id 限长 64：前缀 + runId 短码 + 摘要，稳定且跨 run 不串。 */
export function traceSpanId(
  kind: OrchestrationSpanKind,
  runId: string,
  nodeRunId: string | null | undefined,
  seq: number,
): string {
  const key = `${runId}:${nodeRunId ?? "-"}:${seq}`;
  const digest = createHash("sha256").update(key).digest("hex").slice(0, 24);
  return `${kind}:${String(runId).slice(0, 8)}:${digest}`;
}

/**
 * 递归收集对象/数组的键名，不返回任何值；用于 result/contextSnapshot 的脱敏投影。
 * 深度上限防止异常自引用或超深结构把 payload 撑爆。
 */
export function keyNames(value: unknown, depth = 0): string[] {
  if (depth > 8) return [];
  const keys = new Set<string>();
  const visit = (current: unknown, level: number): void => {
    if (level > 8) return;
    if (Array.isArray(current)) {
      for (const item of current) visit(item, level + 1);
      return;
    }
    if (typeof current !== "object" || current === null) return;
    for (const [key, child] of Object.entries(current)) {
      keys.add(key);
      visit(child, level + 1);
    }
  };
  visit(value, depth);
  return [...keys].sort();
}

/**
 * 唯一写入口。所有可选外键缺省为 null；`ON CONFLICT DO NOTHING` 使重复调用
 * 成为零新增的 no-op，同时保留首次写入的 started_at/payload。
 */
export async function writeTraceSpan(
  manager: SqlExecutor,
  input: TraceSpanWriteInput,
): Promise<void> {
  await manager.query(INSERT_SPAN_SQL, [
    randomUUID(),
    input.traceId,
    input.spanId,
    input.parentSpanId ?? null,
    input.runId,
    input.nodeRunId ?? null,
    input.agentRunId ?? null,
    input.sessionId ?? null,
    input.workItemId ?? null,
    input.employeeId ?? null,
    input.cloneId ?? null,
    input.principalId ?? null,
    input.brainVersion ?? null,
    input.managerEmployeeId ?? null,
    input.humanOwnerUserId ?? null,
    input.kind,
    JSON.stringify(input.payload),
    input.correlationId ?? null,
    input.startedAt ?? new Date(),
    input.endedAt ?? input.startedAt ?? new Date(),
  ]);
}

/**
 * run 收束判定 + graph.end 幂等补写。必须放在调用方事务内：
 * - 没有任何 node_run ⇒ 不是已收束的 run，零写入；
 * - 仍有非终态 node_run ⇒ 零写入；
 * - 全部终态 ⇒ 写 graph.end；span_id 稳定，重复调用被 ON CONFLICT 吞掉。
 */
export async function writeGraphEndIfComplete(
  manager: SqlExecutor,
  input: {
    traceId: string;
    runId: string;
    payload?: Record<string, unknown>;
    startedAt?: Date;
  },
): Promise<boolean> {
  const queried = await manager.query(NODE_RUN_STATES_SQL, [input.runId]);
  const rows = Array.isArray(queried)
    ? (queried as Array<{ state: string }>)
    : [];
  if (rows.length === 0) return false;
  if (!rows.every((row) => NODE_TERMINAL_STATES.includes(row.state))) {
    return false;
  }
  // span_id 只由 run 决定（不含「谁最后完成」），两个节点并发收尾时仍只有一行。
  const terminalStates = [...new Set(rows.map((row) => row.state))].sort();
  await writeTraceSpan(manager, {
    traceId: input.traceId,
    spanId: traceSpanId("graph.end", input.runId, null, 1),
    kind: "graph.end",
    runId: input.runId,
    nodeRunId: null,
    payload: input.payload ?? {
      nodeRunCount: rows.length,
      terminalStates,
    },
    startedAt: input.startedAt,
  });
  // S3-1（编排域可观测）：run 收束终态计数。终态归一：全 succeeded → succeeded；
  // 含 cancelled → cancelled；其余（failed/blocked/escalated/taken_over 等）→ failed。
  // 幂等口径说明：本判定对已收束 run 重复调用仍返回 true（span 靠 ON CONFLICT 去重），
  // standalone finalizeRun 重复补写可能让计数略偏高；主收尾路径均为唯一赢方写点。
  const runStatus = terminalStates.every((state) => state === "succeeded")
    ? "succeeded"
    : terminalStates.includes("cancelled")
      ? "cancelled"
      : "failed";
  recordRuntime("autoflow_orchestration_run_terminal_total", {
    status: runStatus,
  });
  return true;
}
