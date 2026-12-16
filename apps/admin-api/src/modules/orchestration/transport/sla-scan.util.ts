/**
 * P4-D · 节点 SLA 超时扫描（纯 SQL + 纯函数：无 IO、无 Nest 依赖，可独立单测）。
 *
 * ## 它治的是哪一格
 *
 * `orchestration_node.sla_ms` 是**图节点**上的「这一格应在多久内收口」声明；
 * `orchestration_node_run.sla_at` 是**实例**上的到期时刻。DDL 已经把
 * 「blocked / escalated 必须带 sla_at」写成硬约束
 * （`chk_orch_node_run_sla`，迁移 1790000000244）——也就是说 `sla_at` 从设计上
 * 就是「升级到人」的凭据，不是装饰列。
 *
 * 但 `NodeRuntimeService.start` 原来**不写**它，也没有任何东西读它 ⇒ 审批挂起
 * （`await_approval` 只推进 checkpoint_seq、节点保持 running）与会话卡住这两种
 * 情形下，节点会**永远 running**，没有人被通知。本文件补的是「读」的那一侧。
 *
 * ## 超时只做一件事：`running → escalated`
 *
 * 不自动放行、不自动重试、不改预算、不释放租约。SLA 违约的语义是
 * **「这条路上没有人推进，请人来接手」**，后续收口由人 cancel / takeover 决定
 * ——自动重试只会把同一条卡住的路径再跑一遍，自动放行则等于用超时给失败背书。
 *
 * `sla_at` **保留原值**（它是违约事实，且 escalated 状态本身就要求它非空）；
 * 违约时刻另记 `result.slaBreachedAt` 与 span payload。
 *
 * ## 取舍：为什么 span 的 `kind` 是 `intervention` 而不是 `node.sla_breached`
 *
 * 本切片原计划写 `kind='node.sla_breached'`，但 `orchestration_trace_span.kind`
 * 是**闭集 CHECK**（`chk_trace_kind`，迁移 1790000000246 只允许十类），写集外值
 * 会被 PG 以 23514 拒绝。已确认的取舍是**不为此新增迁移**（改 DDL 超出本切片边界，
 * 且必须同时改两处才自洽），改为：
 *   · `kind` 复用闭集内语义最贴的 `intervention`（升级给人处理 = 一次干预）；
 *   · 事件身份由**确定性 `span_id`**（`node.sla_breached:<node_run_id>`）与
 *     `payload.event` 共同承担 —— 前者给唯一索引做幂等去重，后者给读侧识别，
 *     两者都是稳定事实，不依赖 kind 词表。
 *
 * ⚠️ 将来若要一个**独立**的 `node.sla_breached` kind，需要**同一条迁移**同时做
 * 两件事：① 在 `chk_trace_kind` 的 IN 列表里加值；② 同步
 * `entities/orchestration-trace-span.entity.ts` 的 `TRACE_SPAN_KINDS`（Swagger 的
 * span 枚举与 `TraceSpanKind` 类型都由它派生，会跟着走）。
 * 只改一处不会在编译期报错，也没有守卫核对 CHECK 的取值列表 ⇒ 漂移要等到**运行时**
 * 撞 23514 才暴露。届时只需把下方 `SLA_BREACH_SPAN_KIND` 换成新值，
 * `span_id` / `payload` 契约不变（读侧无需改动）。
 */

import type { TraceSpanKind } from "../entities/orchestration-trace-span.entity";

/**
 * 违约事件的稳定名。同时用于 span_id 前缀与 span payload 的 `event` 字段。
 *
 * ⚠️ **不是** `orchestration_trace_span.kind` 的字面值（取舍与将来扩词表的做法
 * 见文件头「为什么 span 的 kind 是 intervention」）：kind 闭集在迁移
 * 1790000000246 的 `chk_trace_kind` 里。违约事件的身份由
 * `span_id = node.sla_breached:<node_run_id>` 前缀 + `payload.event` 承担，
 * 两者都唯一可查，且都不依赖 kind 词表。
 */
export const SLA_BREACH_EVENT = "node.sla_breached";

/** 违约 span 的 kind（闭集内的 `intervention`；见上面对词表的说明）。 */
export const SLA_BREACH_SPAN_KIND: TraceSpanKind = "intervention";

/** `orchestration_node_run.result` 里记录违约时刻的键。 */
export const SLA_BREACH_RESULT_KEY = "slaBreachedAt";

/**
 * 违约 span 的确定性 id（幂等判据）。
 *
 * 与 `node.start:<id>:<attempt>` / `node.end:<id>:<attempt>` 同一口径：由事实
 * 主键推导，而不是随机 uuid，这样并发两轮 sweep 撞的是同一个
 * `(trace_id, span_id)`，靠唯一索引天然只留一条。
 * 长度 = 17 + 1 + 36 = 54 ≤ varchar(64)。
 */
export function slaBreachSpanId(nodeRunId: string): string {
  return `${SLA_BREACH_EVENT}:${nodeRunId}`;
}

/** 单轮扫描行：节点实例 + 所属 run 的 trace_id（一次查询带全判定所需列）。 */
export interface SlaBreachedNodeRow {
  nodeRunId: string;
  runId: string;
  attempt: number | string;
  slaAt: Date | string | null;
  traceId: string | null;
}

export interface SlaBreachSweepResult {
  /** 本轮扫到的「running 且已过 sla_at」节点数。 */
  scanned: number;
  /** 本轮真正升级成功的节点（含新写/命中既有 span 两种）。 */
  escalated: Array<{ nodeRunId: string; spanId: string }>;
  /**
   * 命中 0 行 ⇒ **让位**：并发另一轮已经把它升级了，或节点已不在 running。
   * 这是幂等的正常路径，不是错误。
   */
  skipped: number;
  /** 单节点失败（一个节点的 DB 错误不该让整轮停摆）。 */
  failed: Array<{ nodeRunId: string; reason: string }>;
}

/**
 * 候选集合：`state = 'running' AND sla_at IS NOT NULL AND sla_at < now`。
 *
 * 时刻用**入参**（`$1`）而不是 SQL `now()`：cron 一拍内的判定基准只该有一个
 * （扫描基准与 payload 里的 breachedAt 必须同源），也是 e2e 能确定性复现的前提。
 * 有界扫描（`LIMIT $2`，上限由 `resolveNodeReconcileLimit` 收口）。
 */
export const SELECT_SLA_BREACHED_NODES_SQL = `
  SELECT n."id" AS "nodeRunId",
         n."run_id" AS "runId",
         n."attempt" AS "attempt",
         n."sla_at" AS "slaAt",
         r."trace_id" AS "traceId"
    FROM "orchestration_node_run" n
    LEFT JOIN "orchestration_run" r ON r."id" = n."run_id"
   WHERE n."state" = 'running'
     AND n."sla_at" IS NOT NULL
     AND n."sla_at" < $1::timestamptz
   ORDER BY n."sla_at", n."id"
   LIMIT $2::int
`;

/**
 * 违约条件写：`state = 'running'` 是**赢家判据**。
 *
 * 并发两轮 sweep 撞同一行时只有一条 affected=1，另一条 0 行 ⇒ 什么都不做
 * （不写 span、不动租约/预算）。`sla_at` 不在 SET 里 ⇒ 原值保留。
 * `result` 用 `||` 合并而不是覆盖：节点可能已有别的结果事实。
 */
export const ESCALATE_SLA_BREACH_SQL = `
  UPDATE "orchestration_node_run"
     SET "state" = 'escalated',
         "result" = COALESCE("result", '{}'::jsonb)
                    || jsonb_build_object('${SLA_BREACH_RESULT_KEY}', $2::text)
   WHERE "id" = $1::uuid
     AND "state" = 'running'
     AND "sla_at" IS NOT NULL
  RETURNING "id", "sla_at" AS "slaAt", "attempt"
`;

/**
 * 违约 span 落库。`ON CONFLICT (trace_id, span_id) DO NOTHING` 是幂等的第二道
 * 闸：条件写已经挡掉了并发输家，这里再挡「同一节点被两轮扫描各自读到」。
 */
export const INSERT_SLA_BREACH_SPAN_SQL = `
  INSERT INTO "orchestration_trace_span"
    ("trace_id","span_id","run_id","node_run_id","kind","payload",
     "started_at","ended_at")
  VALUES ($1,$2,$3::uuid,$4::uuid,$5,$6::jsonb,$7::timestamptz,$7::timestamptz)
  ON CONFLICT ("trace_id","span_id") DO NOTHING
`;

/**
 * span payload（**只写脱敏结构化事实**：时刻、attempt、主键；无输入快照正文、
 * 无凭据、无会话内容）。
 */
export function slaBreachPayload(
  row: SlaBreachedNodeRow,
  breachedAt: Date,
): Record<string, unknown> {
  return {
    event: SLA_BREACH_EVENT,
    nodeRunId: String(row.nodeRunId),
    attempt: Number(row.attempt),
    slaAt:
      row.slaAt instanceof Date ? row.slaAt.toISOString() : (row.slaAt ?? null),
    breachedAt: breachedAt.toISOString(),
  };
}
