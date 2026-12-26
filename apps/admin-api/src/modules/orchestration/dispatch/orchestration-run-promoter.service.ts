import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { DataSource } from "typeorm";

import { LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../../common/utils/cron-guard.util";
import { SystemConfigService } from "../../config/config.service";

/**
 * P0-3 · `created → queued` 的仓内推进器（cron 维护面）。
 *
 * ## 缺陷现场（先纠正一个容易写错的对象）
 *
 * 任务书原话是「把 run 条件写成 queued」。**这在当前 schema 上不可实现**，两处
 * 硬事实：
 *
 *   · `orchestration_run.state` 的 CHECK（迁移 1790000000244:31-32，全仓唯一声明、
 *     无后续 ALTER）是
 *     `('created','running','paused','blocked','succeeded','failed','cancelled')`
 *     —— **没有 'queued'**。写 run→queued 直接被 PG 以 23514 拒绝（`chk_orch_run_state`）。
 *   · dispatch 的候选 SQL（`orchestration-dispatch.util.ts:95-96`）是
 *     `WHERE n."state" = 'queued' AND r."state" IN ('created','running')`
 *     —— **run 停在 'created' 完全不影响派发**。
 *
 * 所以真正卡住「一次 run 起不来」的不是 run，而是**根 node_run 停在 'created'**：
 * `orchestration.service.ts:420-443` 的 `startRun` 在同一个事务里插
 * `run(state='created')` + `根 node_run(state='created')`，而 `node_run` 的
 * `created → queued` 在仓内**只有 HTTP `/claim`**
 * （`orchestration-node-run.controller.ts:73`「仅 created→queued」）。
 * 于是「一次 run 真正起步」确实完全依赖仓外调度器 —— 这正是本切片要补的那一拍。
 *
 * 本服务因此把**根 node_run** 条件写成 `queued`，写完 dispatch 既有查询立刻能
 * 捞到它（`n.state='queued'` 成立），零迁移、零改动既有文件。
 *
 * ## 根的定义（与 `startRun` 逐字同口径）
 *
 * `orchestration.service.ts:399-411` 认定根 = run 所属图里**入度为 0** 的节点，
 * 多根时按 `created_at ASC, node_key ASC` 恒取第一个 —— 且 `startRun` 只插这**一个**
 * 根 node_run。故候选用 `DISTINCT ON (r.id) ... ORDER BY r.id, nd.created_at, nd.node_key`
 * 复刻同一次平手裁决，绝不把多根图里第二个根也推出去（那会与 startRun 的单根语义分叉）。
 *
 * ## 安全性（逐条对应任务书的硬约束）
 *
 * - **单语句、无显式事务**：整拍只有**一条** `UPDATE ... FROM`。被锁的只有
 *   `orchestration_node_run` 的那几行；`run/graph/node/edge` 只在该语句内持
 *   AccessShareLock 且随语句结束释放。**不会在一个事务里跨表持锁**。
 * - **条件写**：`AND t."state" = 'created'` 是唯一写入谓词。并发者先推 ⇒ 本语句
 *   affected=0 ⇒ **静默继续**（不重试、不报错、不写日志噪音），下一拍自然不再命中。
 * - **完全幂等**：写后状态离开 'created'，候选谓词 `n.state='created'` 与写入谓词
 *   同时失效，同一 run 被推多次只成功一次。
 * - **有界批**：`LIMIT $1` 夹在 1..200（默认 50），一拍绝不全表扫结果集。
 *   候选扫描面走既有 `idx_orch_run_state ("state","created_at")`。
 * - **多副本**：先过 `LeaderGateService.isLeader`（与 `sweep/` 既有 cron 同款），
 *   非 leader 直接 return，零查询。
 * - **异常闸**：整拍由 `guardedCron` 包住（`scripts/check-cron-guard.mjs` 的判据词），
 *   与 `sweep/` 既有 cron 同款，DB 抖动只 warn 不把整实例拖进 exit(1)。
 * - **kill-switch 默认关闭**：`SystemConfigService` 读
 *   `orchestration.promoter.enabled`，**缺 key / 读失败 / 服务缺席一律当关闭** ⇒
 *   今天的行为一字不变，取值由 lead 决定上线时再打开。
 *
 * ## 刻意不做的事
 *
 * - 不改 run 的 state（schema 不允许，见上）。
 * - 不写 trace span：写 span 要进 `orchestration_trace_span`（第二张表），会与
 *   「不得在同一事务里锁多表」冲突。本切片按任务书「附一次 trace/日志」取**日志**形态。
 * - 不派生 agent_run / 租约 / 预算预留 —— 那些是 claim/start 的职责，这里只推进状态。
 */

/** kill-switch 的配置键（`system_configs.key`）。 */
export const ORCH_PROMOTER_ENABLED_CONFIG_KEY =
  "orchestration.promoter.enabled";

/**
 * 开关缺省值：**false（关闭）**。
 *
 * 今天仓内没有推进器，默认关闭 ⇒ 部署本文件后行为与今天逐字相同；由 lead 决定
 * 上线时改成 true（或写一条 system_configs 行）。
 */
export const ORCH_PROMOTER_ENABLED_DEFAULT = false;

/** 单拍默认推进行数（对齐 dispatch 的 50 默认）。 */
export const ORCH_PROMOTER_LIMIT_DEFAULT = 50;

/** 单拍硬上限（对齐 dispatch 的 200 硬上限）。 */
export const ORCH_PROMOTER_LIMIT_MAX = 200;

/** 服务名式的 cron 标签，出现在 `guardedCron` 的告警文案里。 */
export const ORCH_PROMOTER_CRON_NAME = "orchestration.runPromotion";

/**
 * 单拍推进语句：候选（run created + 图 active + 根 node_run created）→ 条件写 queued。
 *
 * 三段式，**一条语句**：
 *   1. `roots`：每 run 取唯一根（入度 0，平手按 node.created_at, node.node_key）；
 *   2. `batch`：按 run 老化排序取前 `$1` 条 —— 有界批，且饥饿面朝最老的 run；
 *   3. `UPDATE`：唯一写入谓词 `t."state" = 'created'`，affected=0 即静默。
 */
export const PROMOTE_ROOT_NODE_RUNS_SQL = `
  WITH roots AS (
    SELECT DISTINCT ON (r."id")
           r."id" AS "runId",
           r."created_at" AS "runCreatedAt",
           n."id" AS "nodeRunId"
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
  ),
  batch AS (
    SELECT "runId", "nodeRunId"
      FROM roots
     ORDER BY "runCreatedAt" ASC, "runId" ASC
     LIMIT $1::int
  )
  UPDATE "orchestration_node_run" t
     SET "state" = 'queued'
    FROM batch b
   WHERE t."id" = b."nodeRunId"
     AND t."state" = 'created'
  RETURNING t."id" AS "nodeRunId", t."run_id" AS "runId"
`;

/** 单拍结果（测试与调用方共用；字段只记录事实，不含推断）。 */
export interface RunPromoterResult {
  /** 本拍开关是否生效（false ⇒ 零查询、零写入）。 */
  enabled: boolean;
  /** 本拍实际生效的批上限（已夹紧）。 */
  limit: number;
  /** 本拍真正被推成 queued 的行数（affected=0 ⇒ 0，正常且静默）。 */
  promoted: number;
  /** 被推的 node_run id（有界，至多 limit 条）。 */
  promotedNodeRunIds: string[];
}

/** 测试/调用方注入面（生产全部从 SystemConfigService + 常量取）。 */
export interface RunPromoterOptions {
  /** 覆盖 kill-switch（仅测试用）。 */
  enabled?: boolean;
  /** 覆盖批上限（仅测试用，仍受 ORCH_PROMOTER_LIMIT_MAX 夹紧）。 */
  limit?: number;
}

/** 把 `system_configs.value`（text）解析成布尔；无法判定返回 null 交由调用方回落。 */
export function parsePromoterFlag(value: unknown): boolean | null {
  if (value === true || value === false) return value;
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "") return null;
  if (["true", "1", "on", "yes"].includes(normalized)) return true;
  if (["false", "0", "off", "no"].includes(normalized)) return false;
  return null;
}

/**
 * 解析批上限：override > 默认；非法值回落默认，任何来源都不允许超过硬上限。
 * 与 `resolveOrchestrationDispatchLimit` 同一条纪律（夹紧而非报错）。
 */
export function resolveOrchestrationPromoterLimit(override?: number): number {
  if (override === undefined || override === null) {
    return ORCH_PROMOTER_LIMIT_DEFAULT;
  }
  const parsed = Number(override);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    return ORCH_PROMOTER_LIMIT_DEFAULT;
  }
  return Math.min(parsed, ORCH_PROMOTER_LIMIT_MAX);
}

function rowsOf<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

@Injectable()
export class OrchestrationRunPromoterService {
  private readonly logger = new Logger(OrchestrationRunPromoterService.name);

  constructor(
    private readonly dataSource: DataSource,
    // 多副本门禁：@Optional（单测手工 new / 装配不全时缺席 ⇒ 不门禁，先例同 sweep）。
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
    // kill-switch 读面：@Optional。缺席即退化为「默认关闭」，不得因此抛错。
    @Optional()
    private readonly systemConfig: SystemConfigService | null = null,
  ) {}

  /**
   * 每 30s 一拍：leader 门禁 → `guardedCron` 异常闸 → 单条条件写。
   *
   * 门禁写在**方法体**里（不是包在 lambda 里）：`scripts/check-cron-leader-gate.mjs`
   * 的判据是「`@Cron` 方法体内出现 leaderGate|isLeader 词边界」，与 `sweep/` 同款。
   */
  @Cron("*/30 * * * * *")
  async handleRunPromotionTick(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) return;
    await guardedCron(ORCH_PROMOTER_CRON_NAME, this.logger, () =>
      this.promoteOnce(),
    );
  }

  /**
   * 推一拍（测试直接调这个，与 cron 同一实现）。
   *
   * 顺序刻意如此：**开关先于任何查询** —— 关闭时必须零 SQL，而不是「查完再判断」。
   */
  async promoteOnce(
    options: RunPromoterOptions = {},
  ): Promise<RunPromoterResult> {
    const enabled = options.enabled ?? (await this.isEnabled());
    const limit = resolveOrchestrationPromoterLimit(options.limit);
    if (!enabled) {
      return { enabled: false, limit, promoted: 0, promotedNodeRunIds: [] };
    }
    const updated = rowsOf<{ nodeRunId: string; runId: string }>(
      await this.dataSource.query(PROMOTE_ROOT_NODE_RUNS_SQL, [limit]),
    );
    const promotedNodeRunIds = updated
      .map((row) => String(row.nodeRunId ?? ""))
      .filter((id) => id !== "");
    // affected=0 是**正常**结局（并发者先推 / 候选已被别处推进）：
    // 静默继续，不重试、不报错、不打 warn。只有真的推进了才记一行日志。
    if (promotedNodeRunIds.length > 0) {
      this.logger.log(
        `Orchestration run promotion: promoted ${promotedNodeRunIds.length} root node_run(s) to queued ` +
          `(limit=${limit}): ${promotedNodeRunIds.join(",")}`,
      );
    }
    return {
      enabled: true,
      limit,
      promoted: promotedNodeRunIds.length,
      promotedNodeRunIds,
    };
  }

  /**
   * kill-switch 读面：缺 key / 值无法解析 / 读失败 / 服务缺席**一律当关闭**。
   *
   * `SystemConfigService.findOne` 在 key 不存在时抛 `AppError(CONFIG_ITEM_NOT_FOUND)`
   * （`config.service.ts:342-346`），故这里 catch 后回落默认值 —— 这是「默认值让
   * 今天的行为一字不变」的实现点，不能改成上抛。
   */
  async isEnabled(): Promise<boolean> {
    if (!this.systemConfig) return ORCH_PROMOTER_ENABLED_DEFAULT;
    try {
      const row = await this.systemConfig.findOne(
        ORCH_PROMOTER_ENABLED_CONFIG_KEY,
      );
      const parsed = parsePromoterFlag(row?.value);
      return parsed ?? ORCH_PROMOTER_ENABLED_DEFAULT;
    } catch {
      return ORCH_PROMOTER_ENABLED_DEFAULT;
    }
  }
}
