import {
  deriveDispatchEmployeeId,
  deriveDispatchWorkItemId,
  normalizeJsonObject,
} from "./orchestration-dispatch.util";

/**
 * P0 · 推进器的「派得出去」判据 + 半状态收敛（纯函数 + 条件写 SQL 常量）。
 *
 * ## 为什么推进器必须先判「派得出去」
 *
 * dispatch 的两类 skipped 发生在 `runtime.start` **之前**，零状态改写
 * （`orchestration-dispatch.service.ts:178-188`）：
 *
 *   · `work_item_missing` —— 节点非根且 `input_snapshot` 没有 `workItemId`；
 *   · `employee_missing` —— `assigned_employee_id` 与 `node.config.employeeId` 都没有。
 *
 * 一旦这种节点被推进器 claim 成 `queued`，它就**再也回不去**：
 *   · `NodeRuntimeService.claim` 的唯一写入谓词是 `state = 'created'`
 *     （`node-runtime.service.ts:340-343`），`queued` 一律 409 `ORCH_NODE_NOT_RUNNABLE`；
 *   · `start` 要求「holder 是本节点且未过期」的租约（`node-runtime.service.ts:470-477`），
 *     300s TTL（同文件 :45）过后必然 `ORCH_LEASE_REQUIRED`，dispatch 把它归成
 *     `skipped: lease_required` 后**什么都不写**（`orchestration-dispatch.service.ts:76`）。
 *
 * 于是节点永久停在 `queued`：dispatch 每一拍都扫到它、每一拍都失败、状态一格不动。
 * 本文件的两个出口就是治这一格：**先判再 claim**（`derivePromotionTicket`）、
 * **判漏了的半状态收敛成 blocked + sla_at**（`CONVERGE_STALLED_PROMOTION_SQL`）。
 *
 * 判据本身**不复制**：employee/workItem 派生逐字复用 `orchestration-dispatch.util.ts`
 * 已导出的两个函数，保证「推进器认为派得出去」与「dispatch 真的会派」同一个口径。
 * 两份实现一旦分叉，这里判过的节点仍会在 dispatch 侧被跳过 —— 那正是本片要消除的风险。
 */

/******************************* 派得出去：判据 *******************************/

/** 候选行：只需派发判据要用的列（不取 trace / 预算 / 回写载荷）。 */
export interface PromotionCandidateRow {
  nodeRunId: string;
  runId: string;
  /** `node_run.assigned_employee_id`（`deriveDispatchEmployeeId` 的第一顺位）。 */
  assignedEmployeeId: string | null;
  /** `node_run.input_snapshot`（`deriveDispatchWorkItemId` 的第一顺位）。 */
  inputSnapshot: unknown;
  /** `orchestration_run.root_work_item_id`（根节点的 workItem 回退位）。 */
  rootWorkItemId: string | null;
  /** 恒 false：候选已经被 `NOT EXISTS(边)` 判成根，见候选 SQL 的注释。 */
  hasIncomingEdge: boolean;
  /** `orchestration_node.config`（`employeeId` 的第二顺位）。 */
  nodeConfig: unknown;
}

/**
 * 跳过的 reason code。
 *
 * **逐字等于** dispatch 的 `skipped.reason`（`orchestration-dispatch.service.ts:180,186`），
 * 且两者都在 `sweep/skipped-observe.util.ts` 的闭集里 —— 于是同一批节点在推进器日志与
 * dispatch 日志里是同一个词，跨拍统计能对上，不需要新计数器。
 */
export const PROMOTION_SKIP_REASONS = {
  workItemMissing: "work_item_missing",
  employeeMissing: "employee_missing",
} as const;

export type PromotionSkipReason =
  (typeof PROMOTION_SKIP_REASONS)[keyof typeof PROMOTION_SKIP_REASONS];

/** 派得出去的两家 id（与 dispatch 交给 `start` 的 dto 同源）。 */
export interface PromotionTicket {
  readonly workItemId: string;
  readonly employeeId: string;
}

/**
 * 判据结果：`ticket` 与 `reason` **恰好一者非空**（不是「可能都空」）。
 *
 * 刻意不写成 `{ ok: true | false }` 的判别式联合：本仓主 program 关着
 * `strictNullChecks`（`apps/admin-api/tsconfig.json:10`），布尔字面量判别式在那套
 * 配置下不会收窄，读起来像收窄、实际每个分支都要重复断言。
 */
export interface PromotionVerdict {
  readonly ticket: PromotionTicket | null;
  readonly reason: PromotionSkipReason | null;
}

/**
 * 判「这个节点派得出去吗」。顺序与 dispatch 逐字一致（先 workItem 后 employee）：
 * 顺序变了，「两个都缺」的节点就会在两边记成不同 reason，跨拍统计又对不上。
 */
export function derivePromotionVerdict(
  row: PromotionCandidateRow,
): PromotionVerdict {
  const workItemId = deriveDispatchWorkItemId(row);
  if (!workItemId) {
    return {
      ticket: null,
      reason: PROMOTION_SKIP_REASONS.workItemMissing,
    };
  }
  const employeeId = deriveDispatchEmployeeId(
    row,
    normalizeJsonObject(row.nodeConfig),
  );
  if (!employeeId) {
    return {
      ticket: null,
      reason: PROMOTION_SKIP_REASONS.employeeMissing,
    };
  }
  return { ticket: { workItemId, employeeId }, reason: null };
}

/****************************** 候选扫描（只读） ******************************/

/**
 * 单拍候选：`run created + 图 active + 根 node_run created`，每 run 只取一个根。
 *
 * 与 Wave 35 的写入语句相比，这里**只读**：写入交给 `NodeRuntimeService.claim`
 * （它才是唯一会同时落 `queued` 与租约的地方）。谓词与排序仍逐字复刻 `startRun`
 * 的单根语义（`orchestration.service.ts:399-411`：入度 0，平手取
 * `node.created_at ASC, node.node_key ASC`），故多根图里第二个根不会被推出去。
 *
 * `hasIncomingEdge` 写成常量 `false`：候选已经被 `NOT EXISTS(指向 nd 的边)` 判成根，
 * 再算一次 `EXISTS` 只是给同一行做第二遍同一道索引探针。
 * `$1` = 本拍批上限（调用方已夹紧到 1..200）。
 */
export const SELECT_PROMOTION_CANDIDATES_SQL = `
  WITH roots AS (
    SELECT DISTINCT ON (r."id")
           r."id" AS "runId",
           r."created_at" AS "runCreatedAt",
           r."root_work_item_id" AS "rootWorkItemId",
           n."id" AS "nodeRunId",
           n."assigned_employee_id" AS "assignedEmployeeId",
           n."input_snapshot" AS "inputSnapshot",
           nd."config" AS "nodeConfig",
           false AS "hasIncomingEdge"
      FROM "orchestration_run" r
      JOIN "orchestration_graph" g ON g."id" = r."graph_id"
      JOIN "orchestration_node_run" n ON n."run_id" = r."id"
      JOIN "orchestration_node" nd ON nd."id" = n."node_id"
     WHERE r."state" = 'created'
       AND g."status" = 'active'
       AND n."state" = 'created'
       AND NOT EXISTS (
             SELECT 1
               FROM "orchestration_edge" e
              WHERE e."to_node_id" = nd."id"
                AND e."graph_id" = r."graph_id"
           )
     ORDER BY r."id", nd."created_at" ASC, nd."node_key" ASC, n."id" ASC
  )
  SELECT "runId", "rootWorkItemId", "nodeRunId", "assignedEmployeeId",
         "inputSnapshot", "nodeConfig", "hasIncomingEdge"
    FROM roots
   ORDER BY "runCreatedAt" ASC, "runId" ASC
   LIMIT $1::int
`;

/******************************** 半状态收敛 ********************************/

/** `result` 上的承载路径：`result.promoter`（沿用既有 jsonb 列，不新增列）。 */
export const PROMOTER_RESULT_KEY = "promoter";

/** 稳定 reason code：写进 `result.promoter.reason`，供待处置视图/日志直接看。 */
export const PROMOTER_CONVERGED_REASON = "queued_without_live_lease";

/** blocked 的兜底期限：节点没配 `sla_ms` 时用 30 分钟（与 intervention 的 SLA 同口径）。 */
export const ORCH_PROMOTER_BLOCK_DEFAULT_SLA_MS = 30 * 60 * 1000;

/**
 * 把 `query()` 的两种返回形状归一成「行的数组」。
 *
 * 真实行为是量出来的（`autoflow_test` 上跑 TypeORM 0.3）：
 *
 *   · `SELECT ...`                 → `rows[]`；
 *   · `UPDATE ... RETURNING ...`   → **`[rows[], affectedCount]` 元组**，不是 `rows[]`。
 *
 * 这一格非常容易写错，且错的形态是**静默**的：把元组当行数组用，`.length` 恒为 2、
 * `row.nodeRunId` 恒 undefined ⇒ 「affected=0 静默」这条本来正确的语义会变成
 * 「永远 0 行被收敛」——推进器看着在跑，其实一条都没收敛。
 * 判据刻意收紧到「长度 2 + 首元素是数组 + 次元素是数字」：本切片两条语句的投影都是
 * 对象，不会与真实的 2 行结果混淆。
 */
export function affectedRowsOf<T>(value: unknown): T[] {
  if (!Array.isArray(value)) return [];
  if (
    value.length === 2 &&
    Array.isArray(value[0]) &&
    typeof value[1] === "number"
  ) {
    return value[0] as T[];
  }
  return value as T[];
}

/**
 * 半状态收敛：把「queued 但已经没有任何活租约」的节点条件写成 `blocked` + `sla_at`。
 *
 * ## 为什么这个谓词是安全上界（对任何节点，不只根）
 *
 * `start` 的取租约是**硬前置**（`node-runtime.service.ts:470-477`）：没有「holder 是本节点
 * 且 `expires_at > now()`」的租约 ⇒ 必然 `ORCH_LEASE_REQUIRED`，而 dispatch 对它的处理是
 * `skipped: lease_required` + **零写入**（`orchestration-dispatch.service.ts:76,390-401`）。
 * 也就是说：**一个 queued 且没有活租约的节点，本来就已经派不出去了**，收敛不会夺走任何
 * 「dispatch 还能做成」的机会，只把「查不出来的死等」变成「带期限的人可见状态」。
 *
 * 更强的一步：这个状态是**吸收态**，仓内没有任何出口能把它救回来 ——
 *   · `claim` 的唯一写入谓词是 `state='created'`（`node-runtime.service.ts:340-343`）
 *     ⇒ 已经是 queued 的行不再可抢；
 *   · `recover` 先读活租约再 `requireToken`，无活租约时 token=0 ⇒ VALIDATION_FAILED
 *     （`node-runtime.service.ts:698-708`）⇒ 进不去；
 *   · intervention retry 是 `failed → created`（`intervention-sql.util.ts:141-146`）
 *     ⇒ 不认 queued。
 * 所以不收敛的结局是**永久 queued**，不是「下一拍自愈」。收敛后果是既有 SLA 扫描在
 * `sla_at` 到期后升级成 `escalated`（`blocked` 被 `chk_orch_node_run_sla` 强制带期限，
 * 见迁移 1790000000244:67-69），进入待处置视图；`blocked` 不是终态，intervention resume
 * 能把它放回队列（并换发新租约）。
 *
 * ## 为什么范围必须覆盖非根（修正上一轮的缺口）
 *
 * 上一轮把范围收在「本 run 的根」，理由是「非根半状态留给它的所有者」。这条理由站不住，
 * 因为它把**唯一撞不上这个失败的类别**当成了过滤器：
 *   · `work_item_missing` 对**根**是结构性不可能的 —— `deriveDispatchWorkItemId` 在节点无入边时
 *     回退 `run.root_work_item_id`（`orchestration-dispatch.util.ts:176-187`）；
 *   · 对**有入边的节点**恰好相反：不回退 ⇒ 只要 `input_snapshot.workItemId` 缺席，dispatch
 *     每一拍都记 `work_item_missing` 且零写入。
 * 而非根建行面 `POST /orchestration-runs/:id/node-runs` 允许 `inputSnapshot` 缺这个键
 * （`orchestration.service.ts:544-636`，落 `state='created'`），紧接的
 * `POST /orchestration-node-runs/:id/claim` 又**不判根**（controller:69-83，uuid 形状管道之外
 * 无谓词）⇒ 两步就进死局，且此后无路可走。同理，run 级 resume 会把 run 里**所有** blocked
 * 节点置回 queued 并轮转租约（`intervention-run-resume.ts:141-155`）——非根也在内。
 *
 * ## 时间窗：为什么不会误判「正在等 dispatch 的合法 queued」
 *
 * 每一个会把节点写成 `queued` 的仓内出口，都在**同一事务内**或**租约先行**的前提下持有 300s
 * 租约（`NODE_LEASE_TTL_SECONDS` / `LEASE_TTL_SECONDS` 都是 300）：
 *   · `claim`：先取租约再返回，取租约失败还补偿回 created（node-runtime:340-370）；
 *   · `recover`：写 queued 前必须已有活租约，否则上面那条 VALIDATION_FAILED；
 *   · intervention resume / run-resume / 闸门 resume / 升级处置 resume：`rotateLease` 或
 *     `acquireDispositionLease` 先换发租约（intervention.service:399,873,1318、run-resume:155），
 *     run-resume 更是与状态写在同一个事务里；
 *   · retry 是 `failed → created`，根本不产生 queued。
 * dispatch 每 60s 一拍（`0 * * * * *`），300s = **5 拍**：合法等待期内的节点恒有活租约，
 * 判据（要求「无活租约」）碰不到它；而租约一旦过期，它又**再也不可能**被任何出口拉起。
 * 两侧都成立，所以这条判据不是时间启发式，而是「唯一能拉起它的东西已经作废」的事实判据。
 *
 * ## 已知残余竞态（诚实登记，未因放宽范围而放大）
 *
 * `claim` 的「改 queued」与「取租约」之间不是同一个事务（`node-runtime.service.ts:340-360`），
 * 外部 `/claim` 恰好在这几毫秒内命中时，本语句会把它看成「无租约」。缓解有三条：
 * ① 本服务的 claim 在**本拍收敛之前**跑完（同一 tick 串行 await），自身的窗口不可能被自家
 * 收敛看到；② 只有 leader 执行，不存在两个收敛者并发；③ 窗口宽度是一次 `acquire`（单条
 * INSERT + advisory lock，毫秒级）而收敛每 30s 一拍，量级 ~1e-4；即便命中，后果是「带 reason 的
 * blocked + 可 resume」，不是丢数据。run-resume 的「写 queued 再看租约」不是竞态：它在同一
 * 事务里轮转租约，提交前别的会话看不到那个 queued。
 * 彻底消除需要一列「promoted_at」——本片按纪律不新增列。
 *
 * ## 仍然保留的一条收窄
 *
 * **run 仍是 created/running**：paused / 终态 run 的节点由干预面持有（pause 会回收租约），
 * 在这里改状态会与 pause/resume 的语义打架；这类节点留给 run 级 resume 重新排队。
 *
 * ## 租约那一半为什么是「一次分组 pass」而不是相关子查询
 *
 * 两件事是真实 PG 上量出来的（迁移 1790000000234:42-63 的 DDL 原文）：
 *
 *   ① `resource_lease."holder_run_id"` 是 **varchar(128)**，而
 *     `orchestration_node_run."id"` 是 uuid —— 直接相等比较会被 PG 以
 *     「operator does not exist: character varying = uuid」拒掉（42883）。故显式
 *     `n."id"::text`；**把列留在裸侧**（不对 `holder_run_id` 做 cast），索引/统计口径不变。
 *   ② `resource_lease` 上**没有** `holder_run_id` 的索引（只有 `uq_resource_lease_key`
 *     与 `idx_resource_lease_expiry`）。写成每行一次的相关子查询就是 N 次顺序扫；
 *     先 `GROUP BY holder_run_id` 收成 `lease_facts` 再 JOIN，整条语句只扫一遍租约表，
 *     且一次拿到「最晚到期时刻」与「是否还有活租约」两个事实。
 *
 * 判据保持**按 holder 而非按 key**：`NodeRuntimeService.start` 用的 `ACTIVE_LEASE_SQL`
 * （`node-runtime.service.ts:65-71`）就是 `holder_run_id = $1 AND expires_at > now()`，
 * 任何 key 的活租约都算数。若这里改成按 `node:<id>` 这个 key 判，就会把「本 holder 另有
 * 一门活租约」（checkpoint 的 `agent:<id>` / `node:<node_id>` 等）误判成死节点。
 *
 * `$1` = 本拍批上限，`$2` = 兜底 SLA 毫秒。
 */
export const CONVERGE_STALLED_PROMOTION_SQL = `
  WITH lease_facts AS (
    SELECT l."holder_run_id" AS "holderId",
           max(l."expires_at") AS "leaseExpiresAt",
           bool_or(l."expires_at" > now()) AS "hasLive"
      FROM "resource_lease" l
     GROUP BY l."holder_run_id"
  ),
  stalled AS (
    SELECT n."id" AS "nodeRunId",
           n."run_id" AS "runId",
           lf."leaseExpiresAt" AS "leaseExpiresAt",
           COALESCE(NULLIF(GREATEST(nd."sla_ms", 0), 0), $2::int) AS "slaMs"
      FROM "orchestration_node_run" n
      JOIN "orchestration_run" r ON r."id" = n."run_id"
      LEFT JOIN "orchestration_node" nd ON nd."id" = n."node_id"
      LEFT JOIN lease_facts lf ON lf."holderId" = n."id"::text
     WHERE n."state" = 'queued'
       AND r."state" IN ('created','running')
       AND lf."hasLive" IS NOT TRUE
     ORDER BY r."created_at" ASC, n."id" ASC
     LIMIT $1::int
  )
  UPDATE "orchestration_node_run" t
     SET "state" = 'blocked',
         "sla_at" = now() + (s."slaMs" * interval '1 millisecond'),
         "result" = (CASE WHEN jsonb_typeof(t."result") = 'object'
                          THEN t."result"
                          ELSE '{}'::jsonb END)
                    || jsonb_build_object(
                         'promoter',
                         jsonb_build_object(
                           'reason', 'queued_without_live_lease',
                           'convergedAtMs', (extract(epoch FROM now()) * 1000)::bigint,
                           'leaseExpiresAtMs', CASE
                             WHEN s."leaseExpiresAt" IS NULL THEN NULL
                             ELSE (extract(epoch FROM s."leaseExpiresAt") * 1000)::bigint
                           END
                         )
                       )
    FROM stalled s
   WHERE t."id" = s."nodeRunId"
     AND t."state" = 'queued'
  RETURNING t."id" AS "nodeRunId", t."run_id" AS "runId", t."sla_at" AS "slaAt"
`;
