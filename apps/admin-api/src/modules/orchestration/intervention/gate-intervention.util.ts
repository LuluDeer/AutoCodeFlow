/**
 * P4 收口 · 闸门节点（`human_approval` / `wait_event`）与**通用人工干预**的语义对齐。
 *
 * ## 它治的是哪一格
 *
 * P4-D 让两类闸门在「等审批单 / 等事件键」期间保持 `running`，事实落在两处：
 *   · 等待登记 ⇒ `agent_checkpoint`（`kind='await_approval'`，`cursor.approvalKey`
 *     是幂等锚点，`cursor.slaAt` / `employee_decision.sla_at` 是期限）；
 *   · 审批单   ⇒ `employee_decision`（`subject_type='orchestration_node_run'`、
 *     `subject_id='<node_run_id>:a<attempt>'`、建单时 `status='proposed'`）。
 * 收口入口是 `node-gate-support.util.ts` 的 `finalizeGateNode()`（人工 allow/deny、
 * 事件到达、自愈对账都走它）。
 *
 * 但**通用干预路径**（pause / resume / cancel）只知道 `orchestration_node_run` 的
 * 状态机，不知道这两份等待事实，于是留下三个格子：
 *
 *   · cancel 闸门 ⇒ 节点 `cancelled`，而那张 `proposed` 审批单**永远挂着**：它既
 *     不在待处置队列里被处理（节点已死），也没有任何终态，只会在「待裁决」列表里
 *     无限堆积；
 *   · pause 闸门 ⇒ 节点 `blocked`、租约释放，等待事实本身没被删（这点本来就对），
 *     但 pause 把 `node_run.sla_at` 改写成 `now()+30min`，而审批单里的 `sla_at`
 *     还是原期限 —— 暂停窗口一旦吃掉原期限，`decide()` 会永远 409
 *     `approval_expired`（单据看着还在，却再也判不掉）；
 *   · resume 闸门 ⇒ 原 `RESUME_NODE_SQL` 把 `sla_at` 直接置 NULL。闸门节点重新
 *     派发时 `registerGateCheckpoint()` 因为「最新检查点已是同一 `approvalKey`」
 *     走幂等早退，**不会**回填期限；于是节点回到 running 却没有 `sla_at`，
 *     `sweepSlaBreaches` 的候选集认的是「`sla_at` 非空」，这条闸门从此**再也不会
 *     超时升级**，可以无限期挂着。
 *
 * ## 三个动作的判定（本文件的正文）
 *
 * | 动作 | 节点 | 审批单（`proposed`） | 等待检查点 | 期限 |
 * |---|---|---|---|---|
 * | cancel | `cancelled` | → `superseded`（收口成终态） | 保留（历史事实） | 不变 |
 * | pause  | `blocked`   | 保留 `proposed` | 保留 | 节点按 pause 约定改写 |
 * | resume | `queued`    | 保留 `proposed` | 保留 | 节点 + 单据**一起续期** |
 *
 * ### cancel 为什么落 `superseded` 而不是新造 `cancelled`
 *
 * `chk_employee_decision_status` 是闭集 `('proposed','decided','applied','superseded')`，
 * 本批**零迁移**，所以不新增词表值。四个既有取值里只有 `superseded` 的语义是
 * 「这张裁决不再需要处置」，且它**不是**「有人判了」——`chosen` / `decided_by` 一律
 * 留空，绝不伪造一条人工裁决（把 cancel 记成 `decided: deny` 会让审计分不清
 * 「人拒绝了」与「节点被取消了」）。已 `decided`/`applied` 的单据**不动**：那是
 * 真实裁决历史，节点被取消不改变「当时是谁批的」。
 *
 * ### 事件登记为什么可以直接「失效」而不用改写检查点
 *
 * `agent_checkpoint` 在本仓库是只追加的事实表（全仓没有一条 UPDATE），pause/resume
 * 也**不删**它：等待登记是「这个节点曾经在等什么」的历史。收口后的「不再接受事件」
 * 由**状态机**担任权威判据，而不是在检查点上打补丁：
 *   · `deliverEvent()` 先判 `node.state === 'running'`，不是 running 一律 409
 *     `ORCH_INTERVENTION_ALREADY_RESOLVED`（只有「同键且已 succeeded」才是幂等重放）；
 *   · `decide()` 先判 `node.state === 'running' && ticket.status === 'proposed'`，
 *     其余按 `settleAlreadyDecided()` 处理（同向幂等、反向/未处置 409）。
 * 所以 cancel 之后迟到的事件、迟到的审批、以及同一 (node_run, attempt) 的第二张
 * 处置，都拿不到写终态的机会；本文件不为这件事复制第二套判据（那正是要避免的
 * 「闸门逻辑第二份」）。续期一侧同理：检查点保持原样，**活的期限**写在
 * `orchestration_node_run.sla_at`（`sweepSlaBreaches` 的唯一输入）与
 * `employee_decision.sla_at`（`decide()` 的过期判据）两列上。
 *
 * ## 复用面（不复制）
 *
 * 闸门身份与期限推导一律复用 `transport/node-gate-support.util.ts`：
 * `GATE_SUBJECT_TYPE` / `GATE_AWAIT_CHECKPOINT_KIND` / `gateSubjectId()` /
 * `isGateNodeType()` / `resolveGateDeadline()` / `GateNodeType`。本文件只补
 * 「干预视角」的两件新事：**读**等待事实、**续期/收口**它们 —— 这是 transport
 * 永远不会做也不需要做的事（它从不暂停自己），不是终态写的第二份。
 */
import { withStaleResultCleared } from "./stale-result.util";
import { isObject, rowsOf } from "../join/orchestration-shared.util";
import {
  GATE_AWAIT_CHECKPOINT_KIND,
  GATE_SUBJECT_TYPE,
  GATE_NODE_TYPES,
  gateSubjectId,
  isGateNodeType,
  resolveGateDeadline,
  type GateNodeType,
} from "../transport/node-gate-support.util";
import { SLA_MS } from "./intervention-sql.util";

/** 只发 SQL 的最小面（与 `InterventionSupport` 同一口径：不绑实体仓储）。 */
interface SqlRunner {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/** 审批单收口后可读的终态：既有闭集里唯一表示「不再需要处置」的取值。 */
export const GATE_TICKET_SUPERSEDED = "superseded";

/**
 * SQL 里用的闸门类型字面量（来源是 transport 的 `GATE_NODE_TYPES`，不另抄一份）。
 *
 * 为什么候选集要按 `node_type` 收窄：`employee_decision` 上的这些单据**只由**两类
 * 闸门创建。把「所有被取消的节点」都拿去匹配，既会在无关节点上白跑一条 UPDATE，
 * 也会让只建了最小 `employee_decision` 骨架的测试 schema 直接报列不存在。收窄后
 * 语义也更准：只有闸门节点才可能有待处置审批单。
 */
const GATE_TYPE_SQL_LIST = GATE_NODE_TYPES.map((type) => `'${type}'`).join(",");

/** 闸门节点的类型与期限配置（干预视角的只读锚点；非闸门返回 null）。 */
export const SELECT_GATE_NODE_SQL = `
  SELECT node."node_type" AS "nodeType",
         node."config" AS "config",
         node."sla_ms" AS "slaMs"
    FROM "orchestration_node_run" n
    JOIN "orchestration_node" node ON node."id" = n."node_id"
   WHERE n."id" = $1::uuid
`;

/**
 * 当前的等待事实快照（pause 的审计证据：暂停**保留了**什么）。
 *
 * 一次查询同时给「等待检查点 seq」与「待处置审批单张数」，避免两处取数在并发
 * 处置下读到不同快照（与 `SELECT_NODE_RUN_SQL` 带上 `sla_at` 同一理由）。
 * 检查点 seq 为 NULL = 该节点根本没有等待登记（未派发到闸门 / 已收口）。
 */
export const SELECT_GATE_WAIT_FACTS_SQL = `
  SELECT (
           SELECT "seq" FROM "agent_checkpoint"
            WHERE "node_run_id" = $1::uuid AND "attempt" = $2::int AND "kind" = $3
            ORDER BY "seq" DESC LIMIT 1
         ) AS "checkpointSeq",
         (
           SELECT count(*)::int FROM "employee_decision"
            WHERE "subject_type" = $4 AND "subject_id" = $5 AND "status" = 'proposed'
         ) AS "pendingTickets"
`;

/**
 * resume：闸门节点回 `queued` 的同时**续上**新的期限（非闸门仍走
 * `RESUME_NODE_SQL` 的 `sla_at = NULL`）。
 *
 * 为什么不在同一条 SQL 里统一写死非空 `sla_at`：非闸门节点的期限由下一次
 * `NodeRuntimeService.start` 按 `orchestration_node.sla_ms` 重算，人干预没有
 * 权威给它编一个数；闸门节点的期限**本来就由等待登记决定**，落在这里才对齐。
 */
export const RESUME_BLOCKED_GATE_NODE_SQL = `
  UPDATE "orchestration_node_run"
     SET ${withStaleResultCleared(`"state" = 'queued', "sla_at" = $2::timestamptz, "finished_at" = NULL`)}
   WHERE "id" = $1::uuid AND "state" = 'blocked'
  RETURNING "id", "sla_at" AS "slaAt"
`;

/** 升级处置的 resume：与上条同口径，但起点是 `escalated`。 */
export const RESUME_ESCALATED_GATE_NODE_SQL = `
  UPDATE "orchestration_node_run"
     SET ${withStaleResultCleared(`"state" = 'queued', "sla_at" = $2::timestamptz, "finished_at" = NULL`)}
   WHERE "id" = $1::uuid AND "state" = 'escalated'
  RETURNING "id", "sla_at" AS "slaAt"
`;

/**
 * 待处置审批单续期：只续**仍 `proposed`** 的那一张。
 *
 * 条件写是刻意的：已 `decided`/`applied` 的单据是裁决历史（改它的期限等于改写
 * 当时的事实），已 `superseded` 的更不该复活。0 行 = 这张闸门没有待处置单据
 * （例如事件型闸门）或并发处置已赢，调用方按「无须续期」处理。
 */
export const RENEW_GATE_TICKET_SQL = `
  UPDATE "employee_decision"
     SET "sla_at" = $2::timestamptz
   WHERE "subject_type" = $1 AND "subject_id" = $3 AND "status" = 'proposed'
  RETURNING "id", "sla_at" AS "slaAt"
`;

/**
 * cancel：把待处置审批单收口成 `superseded`（显式终态，带原因）。
 *
 * `chosen` / `decided_by` 不写：没有发生过裁决。`decided_at` 写 `now()`：这张单
 * 「不再需要处置」的时刻就是现在，读面据此算「挂了多久」。`needs_human` 保留
 * 原值：红档是建单时的事实，收口不该抹掉它。
 *
 * `subject_id` 由调用方用 `gateSubjectId()` 算好后传数组 —— 单据的身份口径只
 * 存在于 `node-gate-support.util.ts` 一处，SQL 里不重复拼 `'<id>:a<attempt>'`。
 */
export const SUPERSEDE_GATE_TICKETS_SQL = `
  UPDATE "employee_decision"
     SET "status" = '${GATE_TICKET_SUPERSEDED}',
         "rationale" = $3,
         "decided_at" = now()
   WHERE "subject_type" = $1
     AND "subject_id" = ANY($2::text[])
     AND "status" = 'proposed'
  RETURNING "id"
`;

/**
 * 单据身份的 `attempt` 从节点行本身取（调用方只需给「哪些节点被取消了」）。
 *
 * 为什么不让调用方把 attempt 一起传进来：`SELECT_CHILD_TREE_SQL`（fork 子树）
 * 刻意不带 attempt 列，调用方为了拼一个 id 去补一列，会让「取消」与「收口单据」
 * 两条判据多一个可以漂移的字段。这里一次取回、一处算 `gateSubjectId()`。
 */
export const SELECT_NODE_RUN_ATTEMPTS_SQL = `
  SELECT n."id", n."attempt"
    FROM "orchestration_node_run" n
    JOIN "orchestration_node" node ON node."id" = n."node_id"
   WHERE n."id" = ANY($1::uuid[])
     AND node."node_type" IN (${GATE_TYPE_SQL_LIST})
`;

/**
 * 该 run 下**已取消**节点的 `(id, attempt)`：整 run 回收的幂等分支用它算单据身份。
 *
 * 谓词要求 `state='cancelled'`：只碰真正已取消的节点，同 run 里仍在跑的闸门
 * （例如 run 已终态、节点还活着）不会被误收口。
 */
export const SELECT_RUN_CANCELLED_NODE_RUNS_SQL = `
  SELECT n."id", n."attempt"
    FROM "orchestration_node_run" n
    JOIN "orchestration_node" node ON node."id" = n."node_id"
   WHERE n."run_id" = $1::uuid
     AND n."state" = 'cancelled'
     AND node."node_type" IN (${GATE_TYPE_SQL_LIST})
`;

export interface GateNodeRef {
  gate: GateNodeType;
  config: Record<string, unknown>;
  slaMs: number | null;
}

export interface GateWaitFacts {
  /** 最新 `await_approval` 检查点的 seq；NULL = 没有等待登记。 */
  checkpointSeq: number | null;
  /** 该 (node_run, attempt) 上仍 `proposed` 的审批单张数。 */
  pendingTickets: number;
}

/** 续期所用期限的来源（写进干预 span，生产上能回答「这个期限哪来的」）。 */
export type GateDeadlineSource = "config" | "node_sla_ms" | "pause_default";

export interface GateDeadline {
  at: Date;
  source: GateDeadlineSource;
}

/**
 * 只读加载节点类型与期限配置。
 *
 * 没有对应 `orchestration_node` 行（自由挂载的 node_run）⇒ null：调用方按普通
 * 节点处理，绝不对「不知道是不是闸门」的节点写闸门事实。
 */
export async function loadGateNodeRef(
  runner: SqlRunner,
  nodeRunId: string,
): Promise<GateNodeRef | null> {
  const row = rowsOf<{
    nodeType: unknown;
    config: unknown;
    slaMs: unknown;
  }>(await runner.query(SELECT_GATE_NODE_SQL, [nodeRunId]))[0];
  if (!row || !isGateNodeType(row.nodeType)) return null;
  const ms = typeof row.slaMs === "number" ? row.slaMs : Number(row.slaMs);
  return {
    gate: row.nodeType.trim().toLowerCase() as GateNodeType,
    config: isObject(row.config) ? row.config : {},
    slaMs: Number.isFinite(ms) ? ms : null,
  };
}

/** 只读加载等待事实快照（pause 的审计证据；cancel 也可用它记录收口前状态）。 */
export async function loadGateWaitFacts(
  runner: SqlRunner,
  input: { nodeRunId: string; attempt: number },
): Promise<GateWaitFacts> {
  const row = rowsOf<{ checkpointSeq: unknown; pendingTickets: unknown }>(
    await runner.query(SELECT_GATE_WAIT_FACTS_SQL, [
      input.nodeRunId,
      input.attempt,
      GATE_AWAIT_CHECKPOINT_KIND,
      GATE_SUBJECT_TYPE,
      gateSubjectId(input.nodeRunId, input.attempt),
    ]),
  )[0];
  const seq = Number(row?.checkpointSeq);
  return {
    checkpointSeq: Number.isInteger(seq) && seq > 0 ? seq : null,
    pendingTickets: Number(row?.pendingTickets ?? 0) || 0,
  };
}

/**
 * resume 应当生效的新期限。
 *
 * 顺序与「最初登记时」同源：节点配置（`slaMs`/`timeoutMs`/`approvalSlaMs`，走
 * `resolveGateDeadline`）→ `orchestration_node.sla_ms`（`NodeRuntimeService.start`
 * 的同款锚点）→ pause 约定的 `SLA_MS`。
 *
 * 最后一档是**兜底**而不是首选：前两档都取不到说明这个闸门本来就没有配置期限
 * （只有外部预置 `sla_at` 才派发得起来）。此时宁可给一个显式期限（来源写进
 * span 的 `source=pause_default`）也不能留 NULL —— NULL 等于「永不升级」，
 * 一个没人能收口的节点比一个会超时的节点危险得多。
 */
export function gateResumeDeadline(
  ref: Pick<GateNodeRef, "config" | "slaMs">,
  anchor: Date = new Date(),
): GateDeadline {
  const fromConfig = resolveGateDeadline(null, ref.config, anchor);
  if (fromConfig) return { at: fromConfig, source: "config" };
  const ms = ref.slaMs;
  if (typeof ms === "number" && Number.isFinite(ms) && ms > 0) {
    return { at: new Date(anchor.getTime() + ms), source: "node_sla_ms" };
  }
  return { at: new Date(anchor.getTime() + SLA_MS), source: "pause_default" };
}

/** 从哪个状态回 queued 决定用哪条条件写（两条都要求「恰好是这个状态」）。 */
export function gateResumeSql(from: "blocked" | "escalated"): string {
  return from === "escalated"
    ? RESUME_ESCALATED_GATE_NODE_SQL
    : RESUME_BLOCKED_GATE_NODE_SQL;
}

/**
 * 续期待处置审批单：返回被续期的单 id（空 = 没有待处置单据，属正常路径）。
 *
 * 只改 `sla_at`，不动 `status`/`chosen`/`needs_human`：resume 的作用是「把这
 * 张单重新变成可以被处置的」，不是替谁裁决。
 */
export async function renewGateTicket(
  manager: SqlRunner,
  input: { nodeRunId: string; attempt: number; deadline: Date },
): Promise<string[]> {
  const rows = rowsOf<{ id: string }>(
    await manager.query(RENEW_GATE_TICKET_SQL, [
      GATE_SUBJECT_TYPE,
      input.deadline.toISOString(),
      gateSubjectId(input.nodeRunId, input.attempt),
    ]),
  );
  return rows.map((row) => String(row.id));
}

/** 收口原因（写进 `employee_decision.rationale`）：说清「谁、按什么理由作废」。 */
export function gateCancelRationale(
  reason: string,
  actorUserId: number,
): string {
  const why = reason.trim().slice(0, 500);
  return (
    "人工取消该节点（cancel，操作人 user:" +
    String(actorUserId) +
    "）：" +
    why +
    "。审批单随之作废，未产生任何裁决（chosen/decided_by 留空）"
  );
}

/**
 * 按「被取消的节点实例」收口待处置审批单（节点级 cancel / 升级处置 cancel 共用）。
 *
 * 幂等：谓词 `status='proposed'` 只认未处置的单，重复调用返回空数组 —— 这正是
 * 「重复点取消」不会产生第二次副作用的原因，也让历史遗留的挂单在下一次同节点
 * 干预时自愈。
 */
export async function supersedeGateTickets(
  manager: SqlRunner,
  input: { nodeRunIds: string[]; rationale: string },
): Promise<string[]> {
  if (input.nodeRunIds.length === 0) return [];
  const rows = rowsOf<{ id: string; attempt: number | string }>(
    await manager.query(SELECT_NODE_RUN_ATTEMPTS_SQL, [input.nodeRunIds]),
  );
  return supersedeSubjects(manager, {
    nodes: rows,
    rationale: input.rationale,
  });
}

/**
 * 整 run 回收的同一件事：先取该 run 下已取消的 `(id, attempt)`，再走上面那条 SQL。
 *
 * 为什么要多一次 SELECT：`cancelRun` 的**幂等分支**（run 已是终态、只补审计行）
 * 手上没有「本次被取消的 id」，而它恰恰最需要收口历史遗留的挂单。多一条只读
 * 查询换「身份口径只有一份」，值。
 */
export async function supersedeRunGateTickets(
  manager: SqlRunner,
  input: { runId: string; rationale: string },
): Promise<string[]> {
  const nodes = rowsOf<{ id: string; attempt: number | string }>(
    await manager.query(SELECT_RUN_CANCELLED_NODE_RUNS_SQL, [input.runId]),
  );
  return supersedeSubjects(manager, { nodes, rationale: input.rationale });
}

/** 两条入口共用的最后一跳：节点行 → 单据身份 → 一次性条件写。 */
async function supersedeSubjects(
  manager: SqlRunner,
  input: {
    nodes: Array<{ id: string; attempt: number | string }>;
    rationale: string;
  },
): Promise<string[]> {
  const subjectIds = input.nodes
    .map((node) => gateSubjectId(node.id, Number(node.attempt)))
    .filter((subjectId, index, all) => all.indexOf(subjectId) === index);
  if (subjectIds.length === 0) return [];
  const rows = rowsOf<{ id: string }>(
    await manager.query(SUPERSEDE_GATE_TICKETS_SQL, [
      GATE_SUBJECT_TYPE,
      subjectIds,
      input.rationale,
    ]),
  );
  return rows.map((row) => String(row.id));
}

/**
 * pause 的 span extra：**只记录观察到的等待事实**，不产生任何写入。
 *
 * 暂停的语义是「人先把它按住」，不是「把等待作废」；因此这里既没有
 * `employee_decision` 也没有 `agent_checkpoint` 的写。把观测值记进审计，
 * 值班人才能在事后回答「暂停时它到底还在等什么」。
 */
export function gatePauseFacts(
  ref: GateNodeRef | null,
  wait: GateWaitFacts | null,
): Record<string, unknown> {
  if (!ref) return {};
  return {
    gate: ref.gate,
    gateWaitPreserved: true,
    gateWaitCheckpointSeq: wait?.checkpointSeq ?? null,
    gatePendingTickets: wait?.pendingTickets ?? 0,
  };
}

/** resume 的 span extra：续期到哪个时刻、来自哪一档、续了几张单。 */
export function gateResumeFacts(
  ref: GateNodeRef | null,
  renewed: { deadline: GateDeadline; ticketIds: string[] } | null,
): Record<string, unknown> {
  if (!ref) return {};
  if (!renewed) {
    return { gate: ref.gate, gateRenewed: false };
  }
  return {
    gate: ref.gate,
    gateRenewed: true,
    gateRenewedUntil: renewed.deadline.at.toISOString(),
    gateDeadlineSource: renewed.deadline.source,
    gateRenewedTicketIds: renewed.ticketIds,
  };
}

/** cancel 的 span extra：收口了哪几张审批单（空数组 = 本来就没有待处置单据）。 */
export function gateCancelFacts(
  supersededTicketIds: string[],
): Record<string, unknown> {
  return {
    gateTicketsSuperseded: supersededTicketIds,
    gateTicketTerminalStatus:
      supersededTicketIds.length > 0 ? GATE_TICKET_SUPERSEDED : null,
  };
}
