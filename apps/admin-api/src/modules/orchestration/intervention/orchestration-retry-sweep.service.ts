/**
 * P1-1 · 自动 attempt 的到点重跑（退避的执行面）。
 *
 * ## 为什么需要这一层
 *
 * `orchestration-intervention.service` 的 retry 是**人工**动作：人点一下立即把
 * 失败节点置回 `created`。自动路径过去根本不存在 —— 失败即终态，`max_attempts`
 * 没人读，于是「网络抖一下就得人来点」；而一旦有人给自动路径加上「立刻重跑」，
 * 抖动会被放大成连续重撞（没有退避 = 第 2 次 attempt 与第 1 次在同一秒发起）。
 *
 * ## 复用了哪些既有机制（不新造队列）
 *
 *   · **定时扫描**：与 `OrchestrationBudgetReclaimSweepService` /
 *     `OrchestrationDispatchService` 同款 `@Cron` + LeaderGate + `guardedCron`
 *     （cron 顶层异常闸的既有范式，`scripts/check-cron-guard.mjs` 认这个判据词）；
 *   · **延迟**：不引入延时队列，也不用新加「下次尝试时刻」列（DDL 冻结在 246）。
 *     到期时刻 = 既有行的 `finished_at` + 纯函数算出的退避，每拍重算一次；
 *   · **状态迁移**：直接复用 `UPDATE_RETRY_SQL`（`failed → created` 的条件写，
 *     人工 retry 走的是同一条），不新造迁移，也不碰 dispatch/transport。
 *
 * 置回 `created` 之后不需要本服务再做什么：`created` 是既有 claim 端点
 * （`NodeRuntimeService.claim`）承认的唯一入口，租约与预算由 claim / start 校验，
 * 因此这里刻意不取租约、不预留预算 —— 一次 cron 不该替执行面签字。
 *
 * ## 判据全部来自纯函数
 *
 * 是否该重跑、退避多长、是否进死信，一律由 `retry-attempt.util.ts` 决定（人工
 * 路径用同一份口径）。本文件只做三件事：取事实、按判据过滤、条件写。
 */

import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { DataSource } from "typeorm";

import { LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../../common/utils/cron-guard.util";
import { rowsOf } from "../join/orchestration-shared.util";
import {
  SELECT_AUTO_RETRY_CANDIDATES_SQL,
  SELECT_RETRY_DEAD_LETTERS_SQL,
  UPDATE_RETRY_SQL,
} from "./intervention-sql.util";
import {
  autoRetryDueAtMs,
  describeRetryCounters,
  resolveRetryPlan,
} from "./retry-attempt.util";

/** 单拍扫描上限：与 dispatch / budget-reclaim 同量级，不允许无界扫描。 */
export const RETRY_SWEEP_LIMIT_DEFAULT = 50;
export const RETRY_SWEEP_LIMIT_MAX = 200;

export interface RetrySweepOptions {
  /** 测试/内部调用可覆盖本拍上限；仍受硬上限约束。 */
  limit?: number;
}

export interface RetryPromotedItem {
  nodeRunId: string;
  /** 本次重跑前的执行序号。 */
  fromAttempt: number;
  /** 本次重跑后的执行序号（= 纯函数给出的 `nextAttempt`）。 */
  toAttempt: number;
  /** 到期时刻（ISO 字符串），便于核对「为什么这一拍轮到它」。 */
  dueAt: string;
  /** 本次重跑采用的退避（毫秒）。 */
  delayMs: number;
}

export interface RetryDeadLetterItem {
  nodeRunId: string;
  attempt: number;
  maxAttempts: number;
  /** 自动 attempt 计数（= attempt − 人工重跑次数），死信就是它到顶了。 */
  autoAttempts: number;
}

export interface RetrySweepSkippedItem {
  nodeRunId: string;
  reason: string;
}

export interface RetrySweepResult {
  /** 本拍取回的候选行数（≤ limit）。 */
  scanned: number;
  /** 本拍真正置回 `created` 的节点。 */
  promoted: RetryPromotedItem[];
  /** 自动额度已耗尽、因此**不再自动重跑**的节点（死信可查询面的一拍快照）。 */
  deadLettered: RetryDeadLetterItem[];
  /** 未动写的候选（退避未到 / 缺 finished_at / 条件写落败）。 */
  skipped: RetrySweepSkippedItem[];
}

/** 候选行：SQL 已把 `attempt` + 人工重跑计数 + `max_attempts` 一起带出。 */
interface AutoRetryCandidateRow {
  nodeRunId: string;
  runId: string;
  nodeId: string;
  attempt: string | number;
  finishedAt: string | Date | null;
  maxAttempts: string | number;
  humanRetries: string | number | null;
}

function clampLimit(override?: number): number {
  const raw = override === undefined ? RETRY_SWEEP_LIMIT_DEFAULT : override;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return RETRY_SWEEP_LIMIT_DEFAULT;
  }
  return Math.min(RETRY_SWEEP_LIMIT_MAX, Math.trunc(parsed));
}

@Injectable()
export class OrchestrationRetrySweepService {
  private readonly logger = new Logger(OrchestrationRetrySweepService.name);

  constructor(
    private readonly dataSource: DataSource,
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
  ) {}

  /**
   * 定时入口（每分钟）：与 dispatch cron 同拍，但**不抢**它的活。
   *
   * 本服务只把「退避已到期」的失败行置回 `created`；`queued` 的消费仍归
   * dispatch，`created` 的 claim 仍归执行面 —— 三者互不越界。
   */
  @Cron("0 * * * * *")
  async handleAutoRetryCron(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) return;
    await guardedCron("orchestration.retrySweep", this.logger, () =>
      this.sweepDueAutoRetries(),
    );
  }

  /** 语义直白的别名（手动触发面与测试共用同一个实现）。 */
  sweepAutoRetries(
    now: Date = new Date(),
    overrides: RetrySweepOptions = {},
  ): Promise<RetrySweepResult> {
    return this.sweepDueAutoRetries(now, overrides);
  }

  /**
   * 扫一拍：逐候选按纯函数判据决定「重跑 / 死信 / 等下一拍」。
   *
   * 单条候选失败不吞掉整拍：与 dispatch 同口径，异常只记进 `skipped`
   * （`write_failed`），下一拍照常重算 —— 本服务全部写入都是条件写，重拍安全。
   */
  async sweepDueAutoRetries(
    now: Date = new Date(),
    overrides: RetrySweepOptions = {},
  ): Promise<RetrySweepResult> {
    const limit = clampLimit(overrides.limit);
    const result: RetrySweepResult = {
      scanned: 0,
      promoted: [],
      deadLettered: [],
      skipped: [],
    };
    const nowMs = now.getTime();

    const rows = rowsOf<AutoRetryCandidateRow>(
      await this.dataSource.query(SELECT_AUTO_RETRY_CANDIDATES_SQL, [limit]),
    );
    result.scanned = rows.length;

    for (const row of rows) {
      const nodeRunId = String(row.nodeRunId);
      const attempt = Number(row.attempt);
      const maxAttempts = Number(row.maxAttempts);
      const humanRetries = Number(row.humanRetries ?? 0);

      // 判据与人工 retry 完全同源：同一份纯函数，自动路径只是 retriedByHuman=false。
      const plan = resolveRetryPlan({
        attempt,
        maxAttempts,
        retriedByHuman: false,
        humanRetries,
        seed: nodeRunId,
      });

      if (!plan.allowed) {
        // 死信：自动路径到此为止。**不写状态、不删行** —— 行留在 failed 等人处置，
        // 判据由 listDeadLetters() / SELECT_RETRY_DEAD_LETTERS_SQL 可查询。
        const counters = describeRetryCounters({
          attempt,
          maxAttempts,
          humanRetries,
        });
        result.deadLettered.push({
          nodeRunId,
          attempt: counters.attempt,
          maxAttempts: counters.humanRetryAllowance,
          autoAttempts: counters.autoAttempts,
        });
        continue;
      }

      const dueAtMs = autoRetryDueAtMs({
        finishedAt: row.finishedAt,
        delayMs: plan.delayMs,
      });
      if (dueAtMs === null) {
        result.skipped.push({ nodeRunId, reason: "finished_at_missing" });
        continue;
      }
      if (dueAtMs > nowMs) {
        result.skipped.push({ nodeRunId, reason: "backoff_pending" });
        continue;
      }

      try {
        const written = rowsOf<{ id: string }>(
          await this.dataSource.query(UPDATE_RETRY_SQL, [nodeRunId, attempt]),
        );
        if (written.length === 0) {
          // 同一行刚被人点了 retry、或另一实例本拍已推进：条件写落败即退出。
          result.skipped.push({ nodeRunId, reason: "raced" });
          continue;
        }
        result.promoted.push({
          nodeRunId,
          fromAttempt: attempt,
          toAttempt: plan.nextAttempt,
          dueAt: new Date(dueAtMs).toISOString(),
          delayMs: plan.delayMs,
        });
      } catch (err) {
        result.skipped.push({ nodeRunId, reason: "write_failed" });
        this.logger.warn(
          `Auto retry promote failed for ${nodeRunId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    if (result.promoted.length > 0 || result.deadLettered.length > 0) {
      this.logger.log(
        `Orchestration auto retry sweep at ${now.toISOString()}: promoted=${
          result.promoted.length
        } deadLettered=${result.deadLettered.length} skipped=${result.skipped.length}`,
      );
    }
    return result;
  }

  /**
   * 死信查询面（「可查询」的那一半）：`failed` 且自动额度已耗尽的节点。
   *
   * 返回原始事实（attempt / maxAttempts / humanRetries），不返回判据结论 ——
   * 调用方用 `isDeadLettered` 复核时得到的就是同一口径。
   */
  async listDeadLetters(limit: number = RETRY_SWEEP_LIMIT_DEFAULT): Promise<
    Array<{
      nodeRunId: string;
      attempt: number;
      maxAttempts: number;
      humanRetries: number;
      finishedAt: string | null;
    }>
  > {
    const rows = rowsOf<AutoRetryCandidateRow>(
      await this.dataSource.query(SELECT_RETRY_DEAD_LETTERS_SQL, [
        clampLimit(limit),
      ]),
    );
    return rows.map((row) => ({
      nodeRunId: String(row.nodeRunId),
      attempt: Number(row.attempt),
      maxAttempts: Number(row.maxAttempts),
      humanRetries: Number(row.humanRetries ?? 0),
      finishedAt:
        row.finishedAt === null || row.finishedAt === undefined
          ? null
          : new Date(row.finishedAt).toISOString(),
    }));
  }
}
