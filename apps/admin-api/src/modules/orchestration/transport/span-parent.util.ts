/**
 * P1-5 · 跨节点因果：`node.start` 的 parentSpanId 口径（纯函数，无 IO）。
 *
 * 事实核对（本切片的判断依据，勿凭印象改）：
 * - 生产代码里写 `kind="node.start"` 的**唯一**一处是
 *   `dispatch/node-runtime.service.ts` 的 start 事务，那里 `parentSpanId: null`：
 *   于是每个节点的 trace 都从 node.start 断头，同 run 内的 DAG 形状丢失。
 * - `transport/node-gate-support.util.ts` 与 `transport/agent-node-completion.service.ts`
 *   写的是 `checkpoint.write`/`node.end`，它们**引用** node.start 作 parent，
 *   本身不产生 node.start。
 *
 * 口径选择：`node.start.parentSpanId` 指**上游节点的 node.end**，不指 graph.start。
 * - graph.start 已用 `node_run_id` 锚定根节点（`orchestration.service.ts` 的
 *   `traceSpanId("graph.start", runId, rootNodeRunId, 1)`）；若所有 node.start 都挂
 *   graph.start，同 run 内节点全成并列兄弟，读侧再也分不出谁触发了谁。
 * - node.end 是「上游产出输入」的事实点，挂它才回答得了「这次 start 是谁的产出触发的」。
 * - 根节点（`orchestration_edge` 无入边）回落 graph.start；两者都没有 ⇒ null。
 *
 * 多前驱：主因取**稳定排序第一条**，其余前驱一并放进 `extras` 由调用方记。
 * - `orchestration_node_run` **没有 created_at 列**（DDL 时间面只有 started_at /
 *   finished_at / sla_at），所以排序键只用不可变字段 `(nodeId, nodeRunId, attempt)`：
 *   同一输入恒同输出，重放不会出现两种因果。时间戳一律不参与排序。
 */
export type NodeStartParentSource =
  "upstream_node_end" | "graph_start" | "none";

/** 调用方从 `orchestration_edge` ⟕ `orchestration_node_run` 取回的一条上游事实。 */
export interface UpstreamNodeRunFact {
  nodeRunId: string;
  nodeId: string;
  /** 该上游行自己的 attempt（缺省/非法按 1 归一，与 node.end 的 id 口径一致）。 */
  attempt?: number | string | null;
  /** 上游 node.end span id；缺省时按 `nodeEndSpanId(nodeRunId, attempt)` 派生。 */
  endSpanId?: string | null;
}

export interface ResolveNodeStartParentInput {
  nodeRunId: string;
  attempt: number | string;
  /** 允许混入 null/脏行：调用方从 SQL 拼出来的数组不必先过滤。 */
  upstreamNodeRuns?: readonly (UpstreamNodeRunFact | null | undefined)[] | null;
  graphStartSpanId?: string | null;
}

/** 落到 span payload 的因果附言：只放 id 与计数，不放正文。 */
export interface NodeStartParentExtras {
  readonly causalSource: NodeStartParentSource;
  readonly primaryUpstreamNodeRunId: string | null;
  /** 稳定序（主因在前），供读侧按同一顺序复算。 */
  readonly upstreamNodeRunIds: readonly string[];
  /** 与 `upstreamNodeRunIds` 一一对应。 */
  readonly upstreamSpanIds: readonly string[];
  readonly upstreamCount: number;
  /** `nodeRunId` 等于本节点而被剔除的条数（自引用会造环）。 */
  readonly droppedSelf: number;
  /** `nodeRunId`/`nodeId` 空白或非字符串而被剔除的条数。 */
  readonly droppedInvalid: number;
  readonly orderKey: "nodeId,nodeRunId,attempt";
}

export interface ResolveNodeStartParentResult {
  readonly parentSpanId: string | null;
  readonly extras: NodeStartParentExtras;
}

/** attempt 归一：正整数原样，其余（含 "2"/2.0/undefined）一律 1。 */
export function normalizeAttempt(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    return 1;
  }
  return parsed;
}

/** `node.start` span 的确定性 id 口径。 */
export function nodeStartSpanId(nodeRunId: string, attempt: unknown): string {
  return "node.start:" + nodeRunId + ":" + String(normalizeAttempt(attempt));
}

/** `node.end` span 的确定性 id 口径（与 `gateNodeEndSpanId` 同源）。 */
export function nodeEndSpanId(nodeRunId: string, attempt: unknown): string {
  return "node.end:" + nodeRunId + ":" + String(normalizeAttempt(attempt));
}

/** 稳定字符串序：不用 localeCompare（受 locale 影响，跨环境可能给出不同顺序）。 */
function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

interface NormalizedUpstream {
  nodeRunId: string;
  nodeId: string;
  attempt: number;
  spanId: string;
}

/**
 * 解析 `node.start.parentSpanId`：同一输入恒同输出（无随机、无时钟、无 locale）。
 *
 * 输入里的上游顺序、重复行、脏行都不影响结果：先剔除自引用/脏行，再按
 * `(nodeId, nodeRunId, attempt)` 稳定排序，同 nodeRunId 只留 attempt 最小的一条。
 */
export function resolveNodeStartParent(
  input: ResolveNodeStartParentInput,
): ResolveNodeStartParentResult {
  const selfNodeRunId = textOf(input.nodeRunId);
  const facts = Array.isArray(input.upstreamNodeRuns)
    ? input.upstreamNodeRuns
    : [];
  let droppedSelf = 0;
  let droppedInvalid = 0;
  const byNodeRunId = new Map<string, NormalizedUpstream>();

  for (const fact of facts) {
    if (!fact || typeof fact !== "object") {
      droppedInvalid += 1;
      continue;
    }
    const nodeRunId = textOf(fact.nodeRunId);
    const nodeId = textOf(fact?.nodeId);
    if (!nodeRunId || !nodeId) {
      droppedInvalid += 1;
      continue;
    }
    if (nodeRunId === selfNodeRunId) {
      droppedSelf += 1;
      continue;
    }
    const attempt = normalizeAttempt(fact.attempt);
    const spanId = textOf(fact.endSpanId) || nodeEndSpanId(nodeRunId, attempt);
    const prev = byNodeRunId.get(nodeRunId);
    // 同一 nodeRunId 的多行（join 扇出）：只留 attempt 最小的一条，其余不参与。
    if (prev && prev.attempt <= attempt) continue;
    byNodeRunId.set(nodeRunId, { nodeRunId, nodeId, attempt, spanId });
  }

  const ordered = [...byNodeRunId.values()].sort(
    (a, b) =>
      compareText(a.nodeId, b.nodeId) ||
      compareText(a.nodeRunId, b.nodeRunId) ||
      a.attempt - b.attempt,
  );

  if (ordered.length === 0) {
    const graphStartSpanId = textOf(input.graphStartSpanId);
    return {
      parentSpanId: graphStartSpanId || null,
      extras: {
        causalSource: graphStartSpanId ? "graph_start" : "none",
        primaryUpstreamNodeRunId: null,
        upstreamNodeRunIds: [],
        upstreamSpanIds: [],
        upstreamCount: 0,
        droppedSelf,
        droppedInvalid,
        orderKey: "nodeId,nodeRunId,attempt",
      },
    };
  }

  const primary = ordered[0];
  return {
    parentSpanId: primary.spanId,
    extras: {
      causalSource: "upstream_node_end",
      primaryUpstreamNodeRunId: primary.nodeRunId,
      upstreamNodeRunIds: ordered.map((item) => item.nodeRunId),
      upstreamSpanIds: ordered.map((item) => item.spanId),
      upstreamCount: ordered.length,
      droppedSelf,
      droppedInvalid,
      orderKey: "nodeId,nodeRunId,attempt",
    },
  };
}
