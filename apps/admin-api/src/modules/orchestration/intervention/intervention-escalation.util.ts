/**
 * P4-E · 节点 SLA 升级（`escalated`）之后的人工处置闭环 —— 纯判据 + SQL 事实源。
 *
 * ## 它治的是哪一格
 *
 * 上一批（P4-D）已经能让节点停在 `escalated`：`NodeRuntimeService.start` 写
 * `sla_at`，reconciler 扫 `running` 且过期 ⇒ 条件写 `escalated` + 一条
 * `payload.event='node.sla_breached'` 的 span，**不释租约、不结算预算、不自动重试**。
 * 但那时**没有人能收口**：escalated 节点上点 cancel/takeover 会因为「调用方不知道
 * 旧 holder 的 fencing token」而永远 409，点在 resume 上又因为 `RESUME_NODE_SQL`
 * 只认 `blocked` 而 409。升级件的出口因此是断的 —— 本文件补的就是这一段。
 *
 * ## 为什么不动动作词表（`chk_orch_intervention_action` 闭集）
 *
 * 迁移 1790000000245 的 CHECK 只允许 pause/resume/retry/reassign/takeover/cancel，
 * 本批**零迁移**，所以处置不新增动作名，而是把既有六个动作按语义映射：
 *
 * | 处置 | 动作（既有词） | after_state  | 语义 |
 * |---|---|---|---|
 * | 接手 | `takeover`   | `taken_over` | 人成为新的执行主体，引擎内不再派发这个节点 |
 * | 强制收口 | `cancel`   | `cancelled`  | 释放租约 + 预算 release + 下游不派发 |
 * | 恢复 | `resume`     | `queued`     | 判定安全后重新排队，从最近检查点继续 |
 *
 * 明确**不做**的两件事：
 *   · 没有「一键把 escalated 改成 succeeded」——升级的语义是「没有人推进」，把它
 *     直接记成成功等于用超时给失败背书；
 *   · 也没有「超时自动重试 / 自动放行」的旁路：处置必须有人、有理由、有审计行。
 *
 * ## 租约凭什么能被强制释放（本切片最需要写下来的取舍）
 *
 * 通用 cancel/takeover 要求「节点仍有 active 租约时调用方给出匹配 token」（否则
 * 409 FENCED）。升级场景里这条要求**不可能被满足**：SLA 违约的事实就是「holder
 * 沉默」，而不知道 token 的人（值班的 owner / manager / ADMIN）永远拿不到它。
 * 于是处置路径改成和「整 run 回收（cancelRun）」同一个已论证过的口径：
 * **用租约行自己的 token 释放**，既没有绕过租约表，也没有信任调用方编的 token。
 * 释放后旧 holder 的下一次写入（续租/checkpoint）会因「无 active 租约行」被 409
 * 拒绝，所以它并不会因为一次人工处置而多写一次。
 *
 * 反过来，**调用方主动给 token** 时仍然强校验（`expectedFencingToken` 与 active
 * 租约不匹配 ⇒ 409 且零写入）：值班人拿着别人的旧 token 来「接班」必须被拒。
 */

import { withStaleResultCleared } from "./stale-result.util";
import type { NotificationPayload } from "../../notification/channels/base.channel";

/** 升级态的字面值（DDL `chk_orch_node_run_state` 既有取值，本批不新增状态）。 */
export const ESCALATED_STATE = "escalated";

/** 处置动作：必须是既有六动作的子集（词表闭集见文件头）。 */
export type EscalationDispositionAction = "takeover" | "cancel" | "resume";

/**
 * 动作 → 目标状态。三个值都已在 `chk_orch_node_run_state` 的闭集里，
 * 且每一种都有既有条件写 SQL 支撑（cancel/takeover 复用通用 SQL，resume 需要
 * 一条只认 `escalated` 的 SQL —— 见 `RESUME_ESCALATED_NODE_SQL`）。
 */
export const ESCALATION_DISPOSITION_AFTER_STATE = {
  takeover: "taken_over",
  cancel: "cancelled",
  resume: "queued",
} as const satisfies Record<EscalationDispositionAction, string>;

/**
 * 展示与校验的固定顺序（`availableActions` 按此顺序下发，前端按钮顺序不随数据抖动）。
 * 顺序即推荐顺序：先「人接手」再「强制收口」，最后才是「放回去继续跑」。
 */
export const ESCALATION_DISPOSITION_ACTIONS: readonly EscalationDispositionAction[] =
  ["takeover", "cancel", "resume"];

export function isEscalationDispositionAction(
  value: unknown,
): value is EscalationDispositionAction {
  return (
    typeof value === "string" &&
    (ESCALATION_DISPOSITION_ACTIONS as readonly string[]).includes(value)
  );
}

/**
 * 处置事件的稳定名（写进 intervention span 的 `payload.event`）。
 *
 * span 的 `kind` 仍是闭集里的 `intervention`（`chk_trace_kind` 只允许十类，
 * 与 SLA 违约 span 同款取舍）：事件身份由 span_id 前缀 + payload.event 承担。
 */
export const ESCALATION_DISPOSED_EVENT = "node.escalation_disposed";

/** `orchestration_node_run.result` 里记录违约时刻的键（由 reconciler 写入）。 */
export const SLA_BREACHED_AT_KEY = "slaBreachedAt";

/**
 * 恢复（resume）前的安全判据 —— 三条全过才放回派发队列。
 *
 * 为什么不「既然人工点了就放行」：`queued` 是**可被 dispatch 认领**的状态
 * （候选集合 `state='queued' AND run.state IN ('created','running')`），放回去等于
 * 让这条路径重新花钱。所以只放行「外部阻塞已解除」的节点，而不是「人希望它消失」。
 */
export const RESUME_REQUIRED_RUN_STATES: readonly string[] = [
  "created",
  "running",
];

/**
 * 待处置视图的列表行：一次查询带全判据与展示列。
 *
 * 刻意**不**在 SQL 里把 `result->>'slaBreachedAt'` 转 timestamptz：`result` 是
 * 共享 jsonb（完成回写也会合并键），一旦那个键被写成非时刻文本，PG 会以 22007
 * 让整个待处置列表 500。时长在 TS 侧用 `escalatedForMsOf` 解析（解析失败 ⇒ null），
 * 属于「展示事实可以缺失，但列表不能挂」的取舍。
 *
 * `$1` = runId 过滤（null = 不过滤）、`$2` = LIMIT、`$3` = OFFSET。排序按
 * `sla_at` 升序（违约最久的最紧急），再按 id 稳定排序。
 */
export const SELECT_PENDING_ESCALATIONS_SQL = `
  SELECT n."id" AS "nodeRunId",
         n."run_id" AS "runId",
         n."node_id" AS "nodeId",
         n."state" AS "state",
         n."attempt" AS "attempt",
         n."sla_at" AS "slaAt",
         n."result" AS "result",
         n."assigned_employee_id" AS "assignedEmployeeId",
         n."owner_user_id" AS "ownerUserId",
         n."dedupe_key" AS "dedupeKey",
         r."state" AS "runState",
         r."trace_id" AS "traceId",
         nd."node_key" AS "nodeKey",
         nd."node_type" AS "nodeType"
    FROM "orchestration_node_run" n
    JOIN "orchestration_run" r ON r."id" = n."run_id"
    LEFT JOIN "orchestration_node" nd ON nd."id" = n."node_id"
   WHERE n."state" = 'escalated'
     AND ($1::uuid IS NULL OR n."run_id" = $1::uuid)
   ORDER BY n."sla_at" ASC NULLS LAST, n."id" ASC
   LIMIT $2::int OFFSET $3::int
`;

/**
 * 待处置视图的 **keyset** 分支（DATA-02 / S2-4）。
 *
 * 与 `SELECT_PENDING_ESCALATIONS_SQL` 同谓词、同排序（`sla_at ASC NULLS LAST, id ASC`），
 * 差别只在分页谓词：OFFSET 换成元组游标 `(sla_at, id) > (游标行)`，深翻页不再随
 * OFFSET 线性退化。
 *
 * 参数：`$1` = runId 过滤（null = 不过滤）、`$2` = 游标行主键（null = keyset 起点）、
 * `$3` = LIMIT。游标行的精确 `sla_at` 由子查询按主键从库里取回（DB 值比 DB 值，
 * 微秒精度不经过 JS）；游标行被并发删除时子查询无行 ⇒ 比较得 NULL ⇒ WHERE 为假 ⇒
 * 本页为空（安全地提前结束，不错行不重复，口径同 audit / task 域 keyset 实现）。
 *
 * `sla_at` 在 `escalated` 态按 DDL 恒非空（`chk_orch_node_run_sla`），故元组首列
 * 不会落入 NULL 侧；`NULLS LAST` 排序仍与 OFFSET 分支逐字一致。
 */
export const SELECT_PENDING_ESCALATIONS_KEYSET_SQL = `
  SELECT n."id" AS "nodeRunId",
         n."run_id" AS "runId",
         n."node_id" AS "nodeId",
         n."state" AS "state",
         n."attempt" AS "attempt",
         n."sla_at" AS "slaAt",
         n."result" AS "result",
         n."assigned_employee_id" AS "assignedEmployeeId",
         n."owner_user_id" AS "ownerUserId",
         n."dedupe_key" AS "dedupeKey",
         r."state" AS "runState",
         r."trace_id" AS "traceId",
         nd."node_key" AS "nodeKey",
         nd."node_type" AS "nodeType"
    FROM "orchestration_node_run" n
    JOIN "orchestration_run" r ON r."id" = n."run_id"
    LEFT JOIN "orchestration_node" nd ON nd."id" = n."node_id"
   WHERE n."state" = 'escalated'
     AND ($1::uuid IS NULL OR n."run_id" = $1::uuid)
     AND ($2::uuid IS NULL OR (n."sla_at", n."id") > (
            SELECT c."sla_at", c."id"
              FROM "orchestration_node_run" c
             WHERE c."id" = $2::uuid
          ))
   ORDER BY n."sla_at" ASC NULLS LAST, n."id" ASC
   LIMIT $3::int
`;

/** 计数与列表同谓词（同一份 WHERE，避免「计数说有 3 条、列表只给 2 条」）。 */
export const COUNT_PENDING_ESCALATIONS_SQL = `
  SELECT count(*)::int AS "total"
    FROM "orchestration_node_run" n
   WHERE n."state" = 'escalated'
     AND ($1::uuid IS NULL OR n."run_id" = $1::uuid)
`;

/**
 * 恢复升级节点：只认 `escalated`（`RESUME_NODE_SQL` 只认 `blocked`，两态不能共用
 * 一条 SQL —— 否则「恢复」会变成「重置任意节点」的万能口子）。
 *
 * `sla_at` 清空是必须的：重新派发后 `start` 会按节点 `sla_ms` 重新写它；留着旧的
 * 违期时刻会让下一拍扫描在节点刚 `running` 的瞬间又把它升级一次。
 */
export const RESUME_ESCALATED_NODE_SQL = `
  UPDATE "orchestration_node_run"
     SET ${withStaleResultCleared(`"state" = 'queued', "sla_at" = NULL, "finished_at" = NULL`)}
   WHERE "id" = $1::uuid AND "state" = 'escalated'
   RETURNING "id"
`;

/** 待处置视图的一行（服务层/HTTP 层共用；字段名与 `SELECT_PENDING_ESCALATIONS_SQL` 对齐）。 */
export interface EscalationPendingRow {
  nodeRunId: string;
  runId: string;
  nodeId: string;
  state: string;
  attempt: number | string;
  slaAt: string | Date | null;
  result: Record<string, unknown> | null;
  assignedEmployeeId: string | null;
  ownerUserId: number | null;
  dedupeKey: string;
  runState: string;
  traceId: string | null;
  nodeKey: string | null;
  nodeType: string | null;
}

/** 待处置视图的下发行（HTTP DTO 的字段子集；`escalatedForMs` 由 TS 计算）。 */
export interface EscalationPendingItem {
  nodeRunId: string;
  runId: string;
  nodeId: string;
  state: string;
  attempt: number;
  dedupeKey: string;
  nodeKey: string | null;
  nodeType: string | null;
  runState: string;
  traceId: string | null;
  assignedEmployeeId: string | null;
  ownerUserId: number | null;
  /** 违约时刻（reconciler 写在 result 里的原值，未解析成功则为 null）。 */
  slaAt: string | null;
  /** 升级发生的时刻（`result.slaBreachedAt`，解析失败为 null）。 */
  breachedAt: string | null;
  /** 已升级时长（毫秒；两个时刻都无法解析时为 null）。 */
  escalatedForMs: number | null;
  /** 允许的处置动作（词表子集，顺序固定）。 */
  availableActions: EscalationDispositionAction[];
}

/** 时刻归一化：Date / 合法时刻串 → ISO；其余（含非法文本）→ null，绝不抛。 */
export function isoTimestampOrNull(value: unknown): string | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value !== "string") return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

/** `result.slaBreachedAt` → ISO 串（不是合法时刻就返回 null，绝不抛）。 */
export function breachedAtOf(result: unknown): string | null {
  if (result === null || typeof result !== "object" || Array.isArray(result)) {
    return null;
  }
  return isoTimestampOrNull(
    (result as Record<string, unknown>)[SLA_BREACHED_AT_KEY],
  );
}

/**
 * 已升级时长：优先用违约时刻（`result.slaBreachedAt`），退回 SLA 到期时刻
 * （`sla_at`）。两者都解析不出来就返回 null —— 「不知道多久」比编一个 0 诚实。
 */
export function escalatedForMsOf(
  result: unknown,
  slaAt: unknown,
  now: Date,
): number | null {
  const reference = breachedAtOf(result) ?? isoTimestampOrNull(slaAt);
  if (reference === null) return null;
  const ms = now.getTime() - new Date(reference).getTime();
  return Number.isFinite(ms) ? Math.max(0, Math.trunc(ms)) : null;
}

/** SQL 行 → 下发项（纯映射，可单测：不依赖 DataSource）。 */
export function toEscalationPendingItem(
  row: EscalationPendingRow,
  now: Date,
): EscalationPendingItem {
  return {
    nodeRunId: String(row.nodeRunId),
    runId: String(row.runId),
    nodeId: String(row.nodeId),
    state: String(row.state),
    attempt: Number(row.attempt),
    dedupeKey: String(row.dedupeKey),
    nodeKey: row.nodeKey ?? null,
    nodeType: row.nodeType ?? null,
    runState: String(row.runState),
    traceId: row.traceId ?? null,
    assignedEmployeeId: row.assignedEmployeeId ?? null,
    ownerUserId: row.ownerUserId ?? null,
    slaAt: isoTimestampOrNull(row.slaAt),
    breachedAt: breachedAtOf(row.result),
    escalatedForMs: escalatedForMsOf(row.result, row.slaAt, now),
    availableActions: [...ESCALATION_DISPOSITION_ACTIONS],
  };
}

/**
 * 「升级待处置」通知的载荷 —— **复用既有 notification 模块的唯一装配点**。
 *
 * 不复用一份新的通知总线（那会变成第二套渠道配置、第二份静默规则、第二个限流），
 * 而是返回既有 `NotificationPayload`（`channels/base.channel.ts` 的定义），由调用方
 * 交给 `NotificationService.notify(...)` / `sendAll(payload)` 即可：
 *
 * ```ts
 * await this.notifier.notify(
 *   "orchestration escalation",             // taskName
 *   payload.content,                        // message
 *   AlertLevel.WARNING,                     // level
 *   undefined,                              // taskId（编排不是 task，不参与静默匹配）
 * );
 * ```
 *
 * 为什么本切片**不**直接在 service 里注入 `NotificationService`：本切片不允许改
 * `orchestration.module.ts`（并行切片在改 transport），跨模块注入需要那次注册变更。
 * 因此这里只交付**唯一的装配点**，往 transport / 定时任务里接线是一行改动，由 lead
 * 统一做；在此之前，「被看见」由 `GET /orchestration/escalations/pending`（列表 +
 * 计数 + sla_at + 已升级时长）与每条处置的 intervention span 承担。
 *
 * 载荷只含结构化事实（主键、时长、条数），不带输入快照正文与凭据。
 */
export function escalationPendingNotification(input: {
  pendingCount: number;
  oldest: {
    nodeRunId: string;
    runId: string;
    nodeKey: string | null;
    slaAt: string | null;
    breachedAt: string | null;
    escalatedForMs: number | null;
  } | null;
}): NotificationPayload {
  const { pendingCount, oldest } = input;
  const minutes =
    oldest?.escalatedForMs === null || oldest?.escalatedForMs === undefined
      ? null
      : Math.trunc(oldest.escalatedForMs / 60_000);
  const detail =
    oldest === null
      ? "oldest=unknown"
      : [
          `nodeRunId=${oldest.nodeRunId}`,
          `runId=${oldest.runId}`,
          `nodeKey=${oldest.nodeKey ?? "unknown"}`,
          `slaAt=${oldest.slaAt ?? "unknown"}`,
          `breachedAt=${oldest.breachedAt ?? "unknown"}`,
          `escalatedForMinutes=${minutes ?? "unknown"}`,
        ].join(" ");
  return {
    title: `[WARNING] orchestration escalation pending: ${pendingCount}`,
    content:
      `${pendingCount} orchestration node(s) are waiting for human disposition ` +
      `(takeover / cancel / resume). ${detail}`,
    level: "warning",
    vars: {
      pendingCount,
      oldestNodeRunId: oldest?.nodeRunId ?? null,
      oldestRunId: oldest?.runId ?? null,
      oldestNodeKey: oldest?.nodeKey ?? null,
      oldestSlaAt: oldest?.slaAt ?? null,
      oldestBreachedAt: oldest?.breachedAt ?? null,
      oldestEscalatedForMinutes: minutes,
    },
  };
}
