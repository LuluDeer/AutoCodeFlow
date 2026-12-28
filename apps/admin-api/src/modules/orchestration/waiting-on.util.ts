/**
 * P1-4 · 「节点在等谁、等多久」的只读派生（纯函数，零 IO、无隐藏时钟）。
 *
 * ## 要治的病
 * `running` 是节点「在跑」也是节点「在等人」的唯一状态：agent 节点等审批、
 * human_approval / wait_event 闸门等人或外部事件、merge_decision 等分支/裁决，
 * 这些期间节点都保持 `running`；SLA 违约后节点转 `escalated`，而它**不是终态**
 * （`NODE_TERMINAL_STATES` 只收 succeeded/failed/cancelled/taken_over），
 * `writeGraphEndIfComplete` 因此不会收束 run ⇒ run 永久停在未终态，任何人都
 * 看不出「它在等谁、等多久」。
 *
 * 本文件只做读面派生，**不把 escalated 加进终态集合、不改状态机 / sweep /
 * 预算回收语义**；run 的 stored `state` 也原样保留。等久了要升级仍然走既有
 * `sweepSlaBreaches`（running → escalated）。
 *
 * ## waitingOnKind（编排侧闭集，与读面 DTO 同一份常量）
 *
 * 与会话侧 `waitingKind` 的关系（不是第三套词表）：会话读面已有
 * `waitingKind: "approval" | "auto_resume" | "other"`
 * （`agent/runtime/agent-approval-waiting.ts:55`、`agent-response.dto.ts:252`）。
 * 编排侧字段特意叫 **`waitingOnKind`**（不同名，避免同名不同值域被读错），它是
 * 会话侧读面的**精化**：approval 直接落回会话侧 approval，其余取值
 * （human_decision / slave_node / budget / sla 以及 null）由
 * `toSessionWaitingKind` 一律收敛回 other。任何一处收敛回去都能落到会话侧的
 * 三个值，不是新词表。
 * - `approval`：等审批（`await_approval` 检查点，且不是 merge 裁决 / wait_event）。
 *   覆盖 human_approval 闸门与 agent 会话的「等待审批 <key>」。
 * - `human_decision`：等人工裁决 —— `escalated`（SLA 违约/恢复校验失败/merge
 *   needs_human）、`blocked`（人工 pause / 不能自动推进，等人 resume）、以及
 *   `await_approval` 检查点里带 merge 裁决事实（`mergeDecisionId` / `policy`）的
 *   merge 等人工裁决。
 * - `slave_node`：等「从节点」（机器，不是人）—— `await_approval` 检查点带
 *   `eventKey`（wait_event 闸门在等外部/从节点上报事件）、`merge_decision` 停在
 *   `proposed`（等分支从节点收敛）、或 script/sop 的 `taskState` 为
 *   `pending`/`waiting`（执行行还没被执行器节点接手 / 在互斥队列等槽位）。
 * - `budget`：等预算 —— `result.dispatch.budget` 的推迟标记（queued 且
 *   reason=budget_reservation_pending）或预算终态 blocked（原因见
 *   `dispatch/budget-unavailable.util.ts`）。**只在 blocked/queued 上生效**：
 *   resume 之后旧 result 不清理，不能把已重新 running 的节点继续报成等预算。
 * - `sla`：running 且 `sla_at` 已过、但没有更具体等待事实 —— 节点已逾期，正等
 *   既有 SLA sweep 把它升成 `escalated`（`overdue=true`）。
 * - `null`（函数返回 null）：没在等。终态节点、created/queued 的正常排队、
 *   running 且没有等待事实且未过 SLA、taskState 仍为 running 等。
 *
 * ## overdue 的唯一口径
 * `overdue = slaAt !== null && now.getTime() > slaAt.getTime()`，与
 * `sweepSlaBreaches` 的候选谓词 `sla_at < $now` **同向同边界**：`slaAt` 缺失
 * ⇒ false；`now` 恰好等于 `slaAt` ⇒ false（还没到升级点，扫描也不会命中）；
 * 严格晚于 ⇒ true。不做任何时钟猜测。
 *
 * ## 与调用方的契约
 * - `checkpoint` 必须传「当前 attempt 的最新一条检查点」（任意 kind），不能只传
 *   最新一条 `await_approval`：审批放行后 agent 会继续写 before_tool/after_tool，
 *   旧的 await_approval 是历史而不是仍在等。本文件只在 `kind='await_approval'`
 *   且节点仍 running 时把它当作等待事实。
 * - `since` 是**本次等待的可见起点**，拿不到就是 null（不编造）：
 *   检查点等待取 `checkpoint.createdAt`；escalated 优先「等待检查点起点」，
 *   否则取 `result.slaBreachedAt`（SLA sweep 写入的违约时刻）；blocked 取 pause
 *   干预的 `createdAt`；budget 取 `deferredSince` / `blockedAt`；sla 取 `slaAt`。
 * - 输入在任务书六键（nodeState / taskState / checkpoint / intervention / slaAt /
 *   now）之外**只增可选键**：`result`（读预算事实）、`merge`（读 merge_decision
 *   事实）。不传等价于「查不到这两类事实」，不影响其余判据。
 */

import type { WaitingKind as SessionWaitingKind } from "../agent/runtime/agent-approval-waiting";
import { BUDGET_UNAVAILABLE_REASONS } from "./dispatch/budget-unavailable.util";
import { NODE_TERMINAL_STATES } from "./intervention/intervention-branch.util";

/** 读面等待类型（闭集）。新增取值必须同步 DTO 与 spec。 */
export const WAITING_ON_KINDS = [
  "approval",
  "human_decision",
  "slave_node",
  "budget",
  "sla",
] as const;
export type WaitingOnKind = (typeof WAITING_ON_KINDS)[number];

/**
 * 编排侧 waitingOnKind → 会话侧 waitingKind 的收敛映射（契约函数，当前无调用方）。
 *
 * 编排侧是会话侧读面的**精化**，不是第三个词表：会话侧 waitingKind 只有
 * approval / auto_resume / other 三值（`agent/runtime/agent-approval-waiting.ts:55`）。
 * 这里把编排侧细分收敛回去：approval → approval；其余（human_decision /
 * slave_node / budget / sla 以及 null）一律 → other。任何一处收敛回去都能落到
 * 会话侧的三个值；不允许出现无法映射回既有词表的孤立枚举。
 */
export function toSessionWaitingKind(
  kind: WaitingOnKind | null | undefined,
): SessionWaitingKind {
  return kind === "approval" ? "approval" : "other";
}

/** 时间入参可接受 Date / ISO 串 / 毫秒时间戳；解析失败一律 null。 */
export type WaitingTime = Date | string | number | null | undefined;

export interface WaitingCheckpointFact {
  /** `agent_checkpoint.kind`（只认 await_approval 为等待事实）。 */
  kind?: string | null;
  /** 检查点 cursor（区分审批 / 裁决 / 外部事件）。 */
  cursor?: unknown;
  payload?: unknown;
  seq?: number | string | null;
  createdAt?: WaitingTime;
}

export interface WaitingInterventionFact {
  /** `orchestration_intervention.action`。 */
  action?: string | null;
  afterState?: string | null;
  createdAt?: WaitingTime;
}

export interface WaitingMergeFact {
  /** `merge_decision.status`：proposed = 等分支/裁决。 */
  status?: string | null;
  createdAt?: WaitingTime;
}

export interface DeriveWaitingOnInput {
  /** `orchestration_node_run.state`。未知/缺失 ⇒ 不声称在等（null）。 */
  nodeState?: string | null;
  /** `task_executions.status`（script/sop 节点；pending/waiting ⇒ 等执行器节点）。 */
  taskState?: string | null;
  checkpoint?: WaitingCheckpointFact | null;
  intervention?: WaitingInterventionFact | null;
  slaAt?: WaitingTime;
  now?: WaitingTime;
  /** 可选：`orchestration_node_run.result`（预算等待事实）。 */
  result?: unknown;
  /** 可选：该节点的 `merge_decision` 事实。 */
  merge?: WaitingMergeFact | null;
}

export interface WaitingOn {
  waitingOnKind: WaitingOnKind;
  /** 本次等待的可见起点；未知 ⇒ null。 */
  since: Date | null;
  /** 节点的 SLA 截止时刻（原样读 `sla_at`）；缺失 ⇒ null。 */
  slaAt: Date | null;
  /** 严格晚于 slaAt（与 sweep 的 `sla_at < now` 同边界）。 */
  overdue: boolean;
}

/** 读面默认时区无关：没有传 now 时取一次系统时刻（仅兜底，测试恒传 now）。 */
function toDate(value: WaitingTime): Date | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : null;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  return null;
}

function normalizedText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== ""
    ? value.trim().toLowerCase()
    : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const TERMINAL_NODE_STATES: ReadonlySet<string> = new Set(NODE_TERMINAL_STATES);

/** 已识别的节点状态：未知状态不派生等待（宁缺毋滥）。 */
const KNOWN_NODE_STATES: ReadonlySet<string> = new Set([
  "created",
  "queued",
  "running",
  "blocked",
  "escalated",
  "succeeded",
  "failed",
  "cancelled",
  "taken_over",
]);

/** 预算事实（`result.dispatch.budget`，由 dispatch/budget-unavailable.util 写入）。 */
export interface BudgetWaitFact {
  /** 稳定 reason code；没有 ⇒ null。 */
  reason: string | null;
  /** 第一次被判成暂时态的时刻。 */
  deferredSince: Date | null;
  /** 终态 blocked 落库时刻。 */
  blockedAt: Date | null;
}

/**
 * 读 `result.dispatch.budget`；任何非法形状退化成 null（历史 result / 标量等）。
 * 只在对应节点状态上被消费（见 deriveWaitingOn），本函数不判断状态。
 */
export function readBudgetWaitFact(result: unknown): BudgetWaitFact | null {
  if (!isRecord(result)) return null;
  const dispatch = result.dispatch;
  if (!isRecord(dispatch)) return null;
  const budget = dispatch.budget;
  if (!isRecord(budget)) return null;
  const reason =
    typeof budget.reason === "string" && budget.reason.trim() !== ""
      ? budget.reason.trim()
      : null;
  const deferredSince = toDate(budget.deferredSince as WaitingTime);
  const blockedAt = toDate(budget.blockedAt as WaitingTime);
  if (!reason && !deferredSince && !blockedAt) return null;
  return { reason, deferredSince, blockedAt };
}

/** SLA sweep 写入的违约时刻（`result.slaBreachedAt`）。 */
function slaBreachedAtOf(result: unknown): Date | null {
  if (!isRecord(result)) return null;
  return toDate(result.slaBreachedAt as WaitingTime);
}

/**
 * 把「当前 attempt 最新检查点」归成等待类型。
 * 只认 await_approval；cursor 形状来自三处写者：
 * - merge-decision-transport.adapter：`{mergeDecisionId, policy, outcome, ...}`
 * - wait-event-transport.adapter：`{approvalKey, slaAt, eventKey}`
 * - human-approval-transport.adapter / agent-node-completion：`{approvalKey, ...}`
 */
function classifyAwaitCheckpoint(
  checkpoint: WaitingCheckpointFact | null | undefined,
): WaitingOnKind | null {
  if (!checkpoint) return null;
  if (normalizedText(checkpoint.kind) !== "await_approval") return null;
  const cursor = isRecord(checkpoint.cursor) ? checkpoint.cursor : null;
  if (!cursor) return "approval";
  const mergeId = cursor.mergeDecisionId;
  if (
    (typeof mergeId === "string" && mergeId.trim() !== "") ||
    (typeof mergeId === "number" && Number.isFinite(mergeId)) ||
    normalizedText(cursor.policy) !== null
  ) {
    return "human_decision";
  }
  if (
    normalizedText(cursor.gate) === "wait_event" ||
    normalizedText(cursor.eventKey) !== null
  ) {
    return "slave_node";
  }
  return "approval";
}

function checkpointSince(
  checkpoint: WaitingCheckpointFact | null | undefined,
): Date | null {
  return checkpoint ? toDate(checkpoint.createdAt) : null;
}

function pauseSince(
  intervention: WaitingInterventionFact | null | undefined,
): Date | null {
  if (!intervention) return null;
  if (normalizedText(intervention.action) !== "pause") return null;
  return toDate(intervention.createdAt);
}

/**
 * 节点等待判定（纯函数）。
 *
 * 返回 null 表示「不在等」；否则 waitingOnKind 恒非 null，overdue 按上面唯一口径。
 * 判定顺序（先具体后泛化，避免把更具体的事实说丢）：
 *   0. 节点状态未知或终态 ⇒ null（终态节点上的旧检查点/旧预算标记是历史）。
 *   1. 预算（blocked / queued 的 `result.dispatch.budget`）⇒ budget。
 *   2. escalated ⇒ human_decision（**不改状态机的终态判定**，只在读面说明）。
 *   3. blocked（非预算）⇒ human_decision（人工暂停 / 等人 resume）。
 *   4. running：
 *      a. 最新检查点 kind=await_approval ⇒ approval / human_decision / slave_node；
 *      b. merge_decision.status=proposed ⇒ slave_node；
 *      c. taskState pending/waiting ⇒ slave_node；
 *      d. slaAt 已过（now > slaAt）⇒ sla；
 *      e. 其余 ⇒ null。
 */
export function deriveWaitingOn(input: DeriveWaitingOnInput): WaitingOn | null {
  const state = normalizedText(input.nodeState);
  if (!state || !KNOWN_NODE_STATES.has(state)) return null;
  if (TERMINAL_NODE_STATES.has(state)) return null;

  const now = toDate(input.now) ?? new Date();
  const slaAt = toDate(input.slaAt);
  const overdue = slaAt !== null && now.getTime() > slaAt.getTime();
  const checkpoint = input.checkpoint ?? null;
  const intervention = input.intervention ?? null;
  const result = input.result;

  // 1) 预算等待：只在 blocked / queued 上认（见文件头「旧 result 不清理」）。
  const budget = readBudgetWaitFact(result);
  if (budget) {
    if (state === "blocked") {
      // blocked 只认预算**终态**标记：暂停一个曾经推迟过预算的 running 节点时，
      // 旧的 pending 标记还留在 result 里，不能把人工 pause 误报成等预算。
      const terminalBudget =
        budget.blockedAt !== null ||
        budget.reason === BUDGET_UNAVAILABLE_REASONS.exhausted ||
        budget.reason === BUDGET_UNAVAILABLE_REASONS.allocationMissing ||
        budget.reason === BUDGET_UNAVAILABLE_REASONS.reservationTimeout;
      if (terminalBudget) {
        return {
          waitingOnKind: "budget",
          since: budget.blockedAt ?? budget.deferredSince,
          slaAt,
          overdue,
        };
      }
    }
    if (
      state === "queued" &&
      budget.reason === BUDGET_UNAVAILABLE_REASONS.reservationPending
    ) {
      return {
        waitingOnKind: "budget",
        since: budget.deferredSince,
        slaAt,
        overdue,
      };
    }
  }

  // 2) escalated：SLA 违约 / 恢复校验失败 / merge needs_human 后等人工处置。
  if (state === "escalated") {
    const cpKind = normalizedText(checkpoint?.kind);
    const since =
      (cpKind === "await_approval" ? checkpointSince(checkpoint) : null) ??
      slaBreachedAtOf(result) ??
      checkpointSince(checkpoint) ??
      toDate(intervention?.createdAt);
    return { waitingOnKind: "human_decision", since, slaAt, overdue };
  }

  // 3) blocked（非预算）：人工 pause 或不能自动推进，等人 resume/裁决。
  if (state === "blocked") {
    const since = pauseSince(intervention);
    return { waitingOnKind: "human_decision", since, slaAt, overdue };
  }

  // 4) running：按具体事实分派。
  if (state === "running") {
    const kind = classifyAwaitCheckpoint(checkpoint);
    if (kind) {
      return {
        waitingOnKind: kind,
        since: checkpointSince(checkpoint),
        slaAt,
        overdue,
      };
    }

    const merge = input.merge ?? null;
    if (normalizedText(merge?.status) === "proposed") {
      return {
        waitingOnKind: "slave_node",
        since: toDate(merge?.createdAt),
        slaAt,
        overdue,
      };
    }

    const task = normalizedText(input.taskState);
    if (task === "pending" || task === "waiting") {
      return { waitingOnKind: "slave_node", since: null, slaAt, overdue };
    }

    if (overdue) {
      return { waitingOnKind: "sla", since: slaAt, slaAt, overdue };
    }
    return null;
  }

  // created / queued（无预算推迟）都是正常排队，不声称在等人。
  return null;
}

/** 单个等待节点的读面投影（run 详情的 waitingNodes[] 元素）。 */
export const WAITING_NODE_FIELDS = [
  "nodeRunId",
  "nodeId",
  "waitingOnKind",
  "since",
  "slaAt",
  "overdue",
] as const;

export interface WaitingNodeSource extends DeriveWaitingOnInput {
  nodeRunId: string;
  nodeId: string;
}

export interface WaitingNode extends WaitingOn {
  nodeRunId: string;
  nodeId: string;
}

/**
 * 批量派生 waitingNodes：只保留 waitingOnKind 非 null 的节点（顺序沿用入参）。
 * `now` 显式传入时对全部节点共用同一基准；缺省时才退回各输入自带的 now。
 */
export function deriveWaitingNodes(
  nodes: readonly WaitingNodeSource[],
  now?: WaitingTime,
): WaitingNode[] {
  const fallbackNow = toDate(now) ?? new Date();
  const waiting: WaitingNode[] = [];
  for (const node of nodes) {
    const derived = deriveWaitingOn({
      nodeState: node.nodeState,
      taskState: node.taskState,
      checkpoint: node.checkpoint,
      intervention: node.intervention,
      slaAt: node.slaAt,
      now: toDate(node.now) ?? fallbackNow,
      result: node.result,
      merge: node.merge,
    });
    if (!derived) continue;
    waiting.push({
      nodeRunId: node.nodeRunId,
      nodeId: node.nodeId,
      ...derived,
    });
  }
  return waiting;
}

/** run 级等待摘要（主等待节点 + 等待节点数）。 */
export interface RunWaitingOn extends WaitingNode {
  waitingNodeCount: number;
}

/** 同 overdue / since 时用于稳定排序的固定类型次序（只影响并列）。 */
const WAITING_ON_KIND_ORDER: Record<WaitingOnKind, number> = {
  human_decision: 0,
  approval: 1,
  budget: 2,
  slave_node: 3,
  sla: 4,
};

/**
 * 选「最能解释 run 为什么还没收束」的那个等待节点：
 *   ① overdue=true 优先（已违约，最该被看到）；
 *   ② since 较早优先（等得更久）；since 为 null 排在已知之后；
 *   ③ waitingOnKind 固定次序；④ nodeRunId / nodeId 字典序保证输出确定。
 */
export function selectRunWaitingOn(
  waitingNodes: readonly WaitingNode[],
): RunWaitingOn | null {
  if (waitingNodes.length === 0) return null;
  const sorted = [...waitingNodes].sort((a, b) => {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    const as = a.since ? a.since.getTime() : null;
    const bs = b.since ? b.since.getTime() : null;
    if (as !== bs) {
      if (as === null) return 1;
      if (bs === null) return -1;
      return as - bs;
    }
    const ak = WAITING_ON_KIND_ORDER[a.waitingOnKind];
    const bk = WAITING_ON_KIND_ORDER[b.waitingOnKind];
    if (ak !== bk) return ak - bk;
    if (a.nodeRunId !== b.nodeRunId) {
      return a.nodeRunId < b.nodeRunId ? -1 : 1;
    }
    if (a.nodeId === b.nodeId) return 0;
    return a.nodeId < b.nodeId ? -1 : 1;
  });
  return { ...sorted[0], waitingNodeCount: waitingNodes.length };
}
