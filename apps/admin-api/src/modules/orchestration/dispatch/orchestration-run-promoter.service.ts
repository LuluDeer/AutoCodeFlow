import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { DataSource } from "typeorm";

import { ErrorCode } from "../../../common/errors/error-codes";
import { LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../../common/utils/cron-guard.util";
import { SystemConfigService } from "../../config/config.service";
import {
  formatSkipSummary,
  observeSkipped,
} from "../sweep/skipped-observe.util";
import { NodeRuntimeService } from "./node-runtime.service";
import {
  CONVERGE_STALLED_PROMOTION_SQL,
  ORCH_PROMOTER_BLOCK_DEFAULT_SLA_MS,
  SELECT_PROMOTION_CANDIDATES_SQL,
  affectedRowsOf,
  derivePromotionVerdict,
  type PromotionCandidateRow,
} from "./orchestration-promoter-guard.util";

/**
 * P0 · `created → queued` 的仓内推进器（cron 维护面）。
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
 *   · dispatch 的候选 SQL（`orchestration-dispatch.util.ts:112-113`）是
 *     `WHERE n."state" = 'queued' AND r."state" IN ('created','running')`
 *     —— **run 停在 'created' 完全不影响派发**。
 *
 * 所以真正卡住「一次 run 起不来」的不是 run，而是**根 node_run 停在 'created'**：
 * `startRun` 在同一个事务里插 run + 根 node_run，而 `node_run` 的 `created → queued`
 * 在仓内只有两条路：HTTP `/claim`，以及本服务。本片补的就是后者。
 *
 * ## 两条 pass（Wave 36 的关键修正）
 *
 * **pass 1 · 先判「派得出去」再 claim。**Wave 35 用一条裸 UPDATE 把节点写成 queued，
 * 这里改成 `NodeRuntimeService.claim`，并在此之前用 dispatch 的同两个函数
 * （`deriveDispatchWorkItemId` / `deriveDispatchEmployeeId`，import，不复制）判一遍：
 * 判不过的节点**根本不 claim**，只记一条可数的 skipped。理由是 claim 之后没有回头路：
 *
 *   · claim 的唯一写入谓词是 `state = 'created'`（`node-runtime.service.ts:340-343`），
 *     `queued` 一律 409；
 *   · `start` 要求「holder 是本节点且未过期」的租约（`node-runtime.service.ts:470-477`），
 *     TTL 300s 过后必然 `ORCH_LEASE_REQUIRED`；dispatch 把它归成
 *     `skipped: lease_required` 且**零写入**（`orchestration-dispatch.service.ts:76,390-401`）。
 *
 * 于是「claim 了却派不出去」的节点会永久停在 queued：dispatch 每拍扫到、每拍失败、
 * 状态一格不动。**这也是 Wave 35 那版裸 UPDATE 的既有缺陷**：它写 queued 却从不为
 * 节点取租约，所以每一个被它推出去的节点都注定 start 失败（`ORCH_LEASE_REQUIRED`）。
 *
 * **pass 2 · 半状态收敛。**仍然漏过去的行（claim 成功但 dispatch 起不来、或租约过期）
 * 由 `CONVERGE_STALLED_PROMOTION_SQL` 条件写成 `blocked` + `sla_at`，reason 落
 * `result.promoter`。判据是「queued 且没有活租约」——那种节点**本来就已经派不出去**
 * （见 guard util 的头注），因此收敛不夺走任何成功机会，只把死等变成带期限的可见状态。
 *
 * ## 安全性（逐条对应任务书的硬约束）
 *
 * - **条件写**：两条写入都以状态列为唯一写入谓词（claim 内部 `= 'created'`，
 *   收敛 `= 'queued'`），并发者先动 ⇒ affected=0 ⇒ **静默继续**。
 * - **完全幂等**：写后状态离开谓词，同一行被扫多次只成功一次。
 * - **有界批**：两条 pass 共用同一个夹紧后的 limit（1..200，默认 50），一拍绝不全表扫。
 * - **多副本**：先过 `LeaderGateService.isLeader`（与 `sweep/` 既有 cron 同款），
 *   非 leader 直接 return，零查询。
 * - **异常闸**：整拍由 `guardedCron` 包住（`scripts/check-cron-guard.mjs` 的判据词）。
 * - **kill-switch**：`SystemConfigService` 读 `orchestration.promoter.enabled`，
 *   缺 key / 读失败 / 服务缺席一律当关闭（今天的行为一字不变），取值由 lead 定。
 * - **不写 trace span**：写 span 要进 `orchestration_trace_span`（第二张表），与
 *   「不得在同一事务里锁多表」冲突；本片按日志形态留证据。
 */

/** kill-switch 的配置键（`system_configs.key`）。 */
export const ORCH_PROMOTER_ENABLED_CONFIG_KEY =
  "orchestration.promoter.enabled";

/**
 * 开关缺省值：**false（关闭）**。
 *
 * Wave 36 的判断：两道护栏（先判再 claim / 半状态收敛）已在单测层面证明「派不出去的
 * 节点不会被 claim」，但两条新 SQL 尚未在真实 PG 上跑过（本片最高验证级别=单测）。
 * 缺省开口径的代价是「一条没跑过的语句变成每个环境都在跑的语句」；而打开只需要一条
 * `system_configs` 行或一次常量翻转，本文件刻意不替部署方决定。
 * 复核口径：真实 PG 上两条语句各有一次绿测之后，把它改成 true。
 */
export const ORCH_PROMOTER_ENABLED_DEFAULT = false;

/** 单拍默认批上限（对齐 dispatch 的 50 默认）。 */
export const ORCH_PROMOTER_LIMIT_DEFAULT = 50;

/** 单拍硬上限（对齐 dispatch 的 200 硬上限）。 */
export const ORCH_PROMOTER_LIMIT_MAX = 200;

/** 服务名式的 cron 标签，出现在 `guardedCron` 的告警文案里。 */
export const ORCH_PROMOTER_CRON_NAME = "orchestration.runPromotion";

/** 单拍结果（测试与调用方共用；字段只记录事实，不含推断）。 */
export interface RunPromoterResult {
  /** 本拍开关是否生效（false ⇒ 零查询、零写入）。 */
  enabled: boolean;
  /** 本拍实际生效的批上限（已夹紧，两条 pass 共用）。 */
  limit: number;
  /** 本拍 claim 成功、真正被推成 queued 的行数（affected=0 ⇒ 0，正常且静默）。 */
  promoted: number;
  /** 被推的 node_run id（有界，至多 limit 条）。 */
  promotedNodeRunIds: string[];
  /** 判不过「派得出去」、因此**一行都没写**的候选数。 */
  skipped: number;
  /** 与 dispatch 同口径的一行摘要（`observeSkipped`/`formatSkipSummary`）。 */
  skippedSummary: string;
  /** claim 落败（并发者先推进）：正常竞态，静默，不算失败。 */
  raced: number;
  /** claim 抛出的非竞态错误（不重试；下一拍自然重来）。 */
  failed: number;
  /** 本拍收敛成 blocked + sla_at 的半状态行数（affected=0 ⇒ 0，静默）。 */
  converged: number;
  /** 被收敛的 node_run id（有界，至多 limit 条）。 */
  convergedNodeRunIds: string[];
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

/** claim 落败（`ORCH_NODE_NOT_RUNNABLE`）= 并发者已先把这一行推进了，属正常竞态。 */
function isClaimRace(err: unknown): boolean {
  const obj = err as { errorCode?: unknown; code?: unknown } | null;
  const code =
    typeof obj?.errorCode === "string"
      ? obj.errorCode
      : typeof obj?.code === "string"
        ? obj.code
        : "";
  return code === ErrorCode.ORCH_NODE_NOT_RUNNABLE;
}

/** 空结果（关闭 / 装配缺席两条早退路径共用，字段恒定，调用方不必判空）。 */
function emptyResult(enabled: boolean, limit: number): RunPromoterResult {
  return {
    enabled,
    limit,
    promoted: 0,
    promotedNodeRunIds: [],
    skipped: 0,
    skippedSummary: "skipped=0",
    raced: 0,
    failed: 0,
    converged: 0,
    convergedNodeRunIds: [],
  };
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
    // claim 的唯一入口（同时落 queued 与租约）：@Optional，缺席即本拍不推进。
    // 刻意**不**在缺席时回落到裸 UPDATE —— 那条路写得出 queued 却取不到租约，
    // 正是本片要消灭的半状态来源。
    @Optional()
    private readonly runtime: NodeRuntimeService | null = null,
  ) {}

  /**
   * 每 30s 一拍：leader 门禁 → `guardedCron` 异常闸 → 判据 + claim → 半状态收敛。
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
   * 顺序刻意如此：
   *   ① **开关先于任何查询** —— 关闭时零 SQL，而不是「查完再判断」；
   *   ② 装配缺席（runtime=null）也在查询之前短路，避免「推进器在跑但推不动」的静默；
   *   ③ 先 claim 后收敛 —— 否则本拍刚 claim 出来的节点会在同一拍被收敛掉。
   */
  async promoteOnce(
    options: RunPromoterOptions = {},
  ): Promise<RunPromoterResult> {
    const enabled = options.enabled ?? (await this.isEnabled());
    const limit = resolveOrchestrationPromoterLimit(options.limit);
    const result = emptyResult(enabled, limit);
    if (!enabled) return result;

    if (!this.runtime) {
      // 装配缺失（module 里没注入 NodeRuntimeService）：不推、不收敛、不猜。
      // 打一条 warn 而不是静默 —— 「enabled 但一直不动」必须能被日志解释。
      this.logger.warn(
        `${ORCH_PROMOTER_CRON_NAME}: NodeRuntimeService 缺席，本拍不推进（装配缺失，不是数据问题）`,
      );
      return result;
    }

    const candidates = rowsOf<PromotionCandidateRow>(
      await this.dataSource.query(SELECT_PROMOTION_CANDIDATES_SQL, [limit]),
    );
    const skips: { nodeRunId: string; reason: string }[] = [];

    for (const row of candidates) {
      const nodeRunId = String(row?.nodeRunId ?? "");
      if (!nodeRunId) continue;
      // ① 先判「派得出去」：判不过的**一行都不写**（零 claim、零状态改写）。
      const verdict = derivePromotionVerdict(row);
      if (verdict.ticket === null) {
        skips.push({ nodeRunId, reason: verdict.reason });
        continue;
      }
      // ② 判过了才 claim：queued 与租约在 claim 内部一起落，不会留下「queued 无租约」。
      try {
        await this.runtime.claim(nodeRunId);
        result.promotedNodeRunIds.push(nodeRunId);
      } catch (err) {
        if (isClaimRace(err)) {
          // 并发者先推：正常竞态，静默（下一拍它自然不在候选里）。
          result.raced += 1;
          continue;
        }
        result.failed += 1;
        this.logger.warn(
          `Orchestration run promotion claim failed for ${nodeRunId}: ` +
            (err instanceof Error ? err.message : String(err)),
        );
      }
    }
    result.promoted = result.promotedNodeRunIds.length;

    // ③ 半状态收敛（同一个 limit，独立一次条件写）：根与非根一视同仁 ——
    // 非根才是 `work_item_missing` 结构性成立的那一类，见 CONVERGE_STALLED_PROMOTION_SQL 头注。
    result.convergedNodeRunIds = await this.convergeStalledOnce(limit);
    result.converged = result.convergedNodeRunIds.length;

    const observation = observeSkipped(skips);
    result.skipped = observation.total;
    result.skippedSummary = formatSkipSummary(observation);

    // affected=0 是**正常**结局（并发者先推 / 候选已被别处推进）：
    // 静默继续，不重试、不报错、不打 warn。只有真的有事实变化才各记一行。
    if (observation.total > 0) {
      this.logger.warn(
        `Orchestration run promotion skipped (limit=${limit}): ${result.skippedSummary} | ` +
          `promoted=${result.promoted} converged=${result.converged}`,
      );
    }
    if (result.promoted > 0 || result.converged > 0) {
      this.logger.log(
        `Orchestration run promotion: promoted ${result.promoted} root node_run(s) to queued, ` +
          `converged ${result.converged} stalled node_run(s) to blocked ` +
          `(limit=${limit}, raced=${result.raced}, failed=${result.failed})` +
          (result.promotedNodeRunIds.length > 0
            ? `: ${result.promotedNodeRunIds.join(",")}`
            : ""),
      );
    }
    return result;
  }

  /**
   * pass 2：把「queued 且没有活租约」的节点收敛成 `blocked` + `sla_at`
   * （**不限根**：pass 1 只 claim 根，但 queued 可以由 `POST /claim`、run 级 resume、
   * `recover` 在非根上产生，而那些出口都不再能被重入 ⇒ 只有本 pass 能收)。
   *
   * 调用方负责过闸（kill-switch / leader）；本方法只做一次条件写并返回被收敛的 id。
   * `affected=0` 是**正常**结局（重复扫 / 已被别处推进 / 并发者先写了）⇒ 返回空数组、不打日志。
   * 判据与安全论证（时间窗、吸收态、残余竞态）见 `CONVERGE_STALLED_PROMOTION_SQL` 的头注。
   */
  async convergeStalledOnce(limit: number): Promise<string[]> {
    // 这条语句是 UPDATE ... RETURNING，`query()` 给的是 [rows, affected] 元组，
    // 必须经 affectedRowsOf 归一（见 util 头注里的实测形状）。
    const converged = affectedRowsOf<{ nodeRunId: string }>(
      await this.dataSource.query(CONVERGE_STALLED_PROMOTION_SQL, [
        limit,
        ORCH_PROMOTER_BLOCK_DEFAULT_SLA_MS,
      ]),
    ).map((row) => String(row?.nodeRunId ?? ""));
    return converged.filter((id) => id !== "");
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
