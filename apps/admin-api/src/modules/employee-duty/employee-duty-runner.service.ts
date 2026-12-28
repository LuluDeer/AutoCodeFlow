// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1270 > 900、@Injectable EmployeeDutyRunnerService 构造器 10 个位置参数 > 8）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ModuleRef } from "@nestjs/core";
import { Cron } from "@nestjs/schedule";
import { getQueueToken } from "@nestjs/bullmq";
import axios from "axios";
import type { Queue } from "bullmq";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { DataSource, In, Repository } from "typeorm";

import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../common/utils/cron-guard.util";
import {
  assertAndPinHttpUrl,
  pinnedAxiosConfig,
  type PinnedHttpTarget,
} from "../../common/utils/safe-http.util";
import { AuditService } from "../audit/audit.service";
import { UserNotificationService } from "../user-notification/user-notification.service";
import { OncallService } from "../oncall/oncall.service";
import { Employee } from "../employee/entities/employee.entity";
import { WorkItemService } from "../employee/objects/work-item.service";
import { AgentSessionService } from "../agent/runtime/agent-session.service";
import {
  AGENT_QUEUE_NAME,
  type AgentJobData,
} from "../agent/runtime/agent.processor";
import {
  DUTY_ACTION_TYPES,
  DUTY_DEFAULT_MAX_WORK_ITEMS_PER_ROUND,
  DUTY_DEFAULT_NOOP_STEPDOWN_THRESHOLD,
  DUTY_INTERVAL_MAX,
  DUTY_NOTIFICATION_KIND,
  DUTY_PRECHECK_DEFAULT_TIMEOUT_MS,
  DUTY_PRECHECK_MAX_TIMEOUT_MS,
  DUTY_PRECHECK_MIN_TIMEOUT_MS,
  DUTY_QUIET_REPLY_MARKER,
  DUTY_SKILL_ACTOR,
  DUTY_SKILL_SESSION_KIND,
  DUTY_STEPDOWN_NOTIFICATION_KIND,
  DUTY_TICK_CRON,
  DUTY_TERMINAL_RUN_STATUSES,
  DUTY_WORK_ITEM_SOURCE,
  type DutyActionConfig,
  type DutyEffectivenessKpiStatus,
  type DutyEffectivenessSnapshot,
  type DutyPrecheckConfig,
  type DutyRunStatus,
  type DutyTriggerSource,
} from "./employee-duty.constants";
import { EmployeeDutyCharter } from "./entities/employee-duty-charter.entity";
import { EmployeeDutyRun } from "./entities/employee-duty-run.entity";
import { EmployeeDutyError } from "./employee-duty.errors";
import { recordMissedDutyRuns } from "./employee-duty-missed.util";
import {
  DUTY_SEMANTIC_DEDUP_DEFAULT_LOOKBACK_HOURS,
  findSemanticDuplicateWorkItem,
  type OpenDutyWorkItem,
} from "./duty-work-item-dedup.util";

/** 错误原因落库长度上限（不回显密钥 / 超长堆栈）。 */
const DUTY_ERROR_SUMMARY_MAX = 500;

/** 技能入参 / 上下文落库长度上限（agent 上下文同样有 16 KiB 截断）。 */
const DUTY_SKILL_PARAMS_MAX = 8_192;

/** 工作项未关闭状态（与 work_item 状态机终态对齐）。 */
const OPEN_WORK_ITEM_STATES = [
  "created",
  "assigned",
  "running",
  "blocked",
  "escalated",
] as const;

const OPEN_WORK_ITEM_STATE_SET: ReadonlySet<string> = new Set(
  OPEN_WORK_ITEM_STATES,
);

/** 语义去重查询既有未关闭工作项的硬上限（单次最多拉取 2 页 × 100 = 200 条）。 */
const DUTY_SEMANTIC_DEDUP_MAX_OPEN_ITEMS = 200;
const DUTY_SEMANTIC_DEDUP_PAGE_SIZE = 100;

/** HTTP 健康检查预检响应体最大字节数（防恶意大响应）。 */
const PRECHECK_HTTP_MAX_BYTES = 64 * 1024;

interface PrecheckGateResult {
  outcome: "bypass" | "skip_healthy" | "proceed_alert";
  kind?: DutyPrecheckConfig["kind"];
  reason?: string;
}

interface DutyActionOutcome {
  summary: string;
  unitUsage: number;
  actionable: boolean;
}

interface MatchedDutyItem {
  id: string;
  objectName: string | null;
}

/** 巡检执行结果（控制器读面出参）。未启用短路时 `run` 为 null（未落账本）。 */
export interface DutyRunOutcome {
  run: EmployeeDutyRun | null;
  claimed: boolean;
}

/**
 * W4-7：值守职责巡检执行器。
 *
 * 职责：按 charter 周期认领巡检账本 → 冷却 / 预算门控 → 真实扫描范围内待办 →
 * 按动作策略投递通知或建工作项 → 回写账本终态。
 *
 * 并发与幂等：
 * - 账本行先于业务动作认领，`dedupeKey` 唯一索引仲裁并发；撞键即让位，不重复
 *   投递通知 / 建单；
 * - 终态回写走条件 UPDATE（`id AND status='running'`），不整行回写；
 * - 定时节拍经 Leader 门禁 + `guardedCron` 异常闸，多副本只跑一轮。
 *
 * 外部依赖（通知 / 值班解析 / 工作项服务）全部 `@Optional()`：裁剪装配缺席时
 * 降级为只落账本，不阻断主链。
 */
@Injectable()
export class EmployeeDutyRunnerService {
  private readonly logger = new Logger(EmployeeDutyRunnerService.name);

  constructor(
    @InjectRepository(EmployeeDutyCharter)
    private readonly charterRepo: Repository<EmployeeDutyCharter>,
    @InjectRepository(EmployeeDutyRun)
    private readonly runRepo: Repository<EmployeeDutyRun>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly workItems?: WorkItemService | null,
    @Optional()
    private readonly notifications?: UserNotificationService | null,
    @Optional()
    private readonly oncall?: OncallService | null,
    @Optional()
    private readonly leaderGate?: LeaderGateService | null,
    @Optional()
    private readonly moduleRef?: ModuleRef,
    @Optional()
    private readonly audit?: AuditService | null,
    @Optional()
    private readonly config?: ConfigService | null,
  ) {}

  // ── 跨模块执行载体惰性解析（同 approval-center 先例，避免与 agent 巨型模块成环） ──

  /** 惰性解析会话服务；容器未装配（裁剪 / 单测直装）时返回 null。 */
  private resolveSessionService(): AgentSessionService | null {
    return this.moduleRef?.get(AgentSessionService, { strict: false }) ?? null;
  }

  /** 惰性解析 agent-jobs 队列；未装配时返回 null。 */
  private resolveAgentQueue(): Queue<AgentJobData> | null {
    return (
      this.moduleRef?.get<Queue<AgentJobData>>(
        getQueueToken(AGENT_QUEUE_NAME),
        {
          strict: false,
        },
      ) ?? null
    );
  }

  /** 定时巡检节拍：Leader 门禁 + 异常闸；轮次内不抛未处理 rejection。 */
  @Cron(DUTY_TICK_CRON)
  async tick(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) return;
    await guardedCron("employeeDuty.tick", this.logger, () =>
      this.scanDueCharters(),
    );
  }

  /** 扫描到期且启用的 charter，逐本执行（单本失败不拖累其余）。 */
  async scanDueCharters(now: Date = new Date()): Promise<void> {
    const charters = await this.charterRepo.find({ where: { enabled: true } });
    // ── 防御性双保险：归档员工绝不跑值守 ─────────────────────────────────────
    // charter.enabled 只是一面旗，真正的停机在 EmployeeService.archive →
    // EmployeeOffboardingService.onArchive 里关掉。这里再按**员工生命周期状态**
    // 过滤一次，是为了挡住两条漏网路径：
    //   ① 停机事务失败 / offboarding 未装配 → charter 仍是 enabled=true；
    //   ② 归档与扫描并发 → 本轮扫描可能拿到「关旗之前」的 charter 快照。
    // 语义等价于 inner join employee ON employee.id = charter.employeeId
    // AND employee.status = 'published'；实现上拆成一次 IN 查询（省一次多表
    // 扫描，也让假仓储单测能直接喂行），对内存做集合判定。
    const eligible = await this.loadDutyEligibleEmployeeIds(charters);
    for (const charter of charters) {
      if (eligible && !eligible.has(charter.employeeId)) continue;
      if (!this.isDue(charter, now)) continue;
      try {
        await this.runCharter(charter.id, "cron", undefined, now);
      } catch (err: unknown) {
        this.logger.warn(
          `duty charter ${charter.id} run failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  /**
   * 本次扫描里「还值得跑」的员工集合（employee.status = 'published'）。
   *
   * 返回 `null` 表示这次元数据查询本身失败：此时**回退成只看 charter.enabled**
   * （与改动前完全同行为）并 warn。取舍理由：把一整轮值守因为一次员工状态查询
   * 失败全部停掉，代价比漏挡一个已归档员工更大；而「归档即关章程」的主链仍在，
   * 漏挡只是双保险失效一层。
   */
  private async loadDutyEligibleEmployeeIds(
    charters: EmployeeDutyCharter[],
  ): Promise<Set<string> | null> {
    const employeeIds = [...new Set(charters.map((c) => c.employeeId))];
    if (employeeIds.length === 0) return new Set();
    try {
      const rows = await this.dataSource.getRepository(Employee).find({
        where: { id: In(employeeIds), status: "published" },
        select: { id: true },
      });
      return new Set(rows.map((row) => row.id));
    } catch (err: unknown) {
      this.logger.warn(
        "duty scan employee-status filter unavailable, falling back to " +
          `charter.enabled only: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * 手动 / 定时触发一次巡检。返回账本行与是否本轮认领成功。
   *
   * 未启用 charter 直接短路（不落账本、不执行业务动作）；冷却 / 预算跳过与
   * 执行失败均落账本终态行。
   */
  async runCharter(
    charterId: string,
    triggerSource: DutyTriggerSource,
    actor?: { id: number; username: string } | null,
    now: Date = new Date(),
  ): Promise<DutyRunOutcome> {
    const charter = await this.charterRepo.findOne({
      where: { id: charterId },
    });
    if (!charter) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_CHARTER_NOT_FOUND", {
        charterId,
      });
    }
    if (!charter.enabled) {
      return { run: null, claimed: false };
    }

    // ── 漏跑账本补记（C-1：在 reserveCooldown 推进 lastRunAt 前补记跳过周期，fail-open） ──
    if (triggerSource === "cron" && charter.lastRunAt) {
      try {
        await recordMissedDutyRuns({
          charter,
          now,
          dataSource: this.dataSource,
          notifications: this.notifications,
          logger: this.logger,
        });
      } catch (err: unknown) {
        this.logger.warn(
          `duty charter ${charter.id} missed-run backfill failed (fail-open): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    // ── 冷却门控（原子认领 lastRunAt，避免先 SELECT 再 INSERT 的并发竞态） ──
    const reserved = await this.reserveCooldown(charter, now);
    if (!reserved) {
      const run = await this.recordSkip(
        charter,
        "skipped_cooldown",
        triggerSource,
        now,
        `距上次运行不足 ${charter.cooldownMinutes} 分钟冷却窗口`,
      );
      return { run, claimed: true };
    }

    // ── 每小时次数 / 预算配额门控 ──────────────────────────────────────────────
    const hourBucket = this.bucketKey(charter.id, "hour", 60, now);
    const hourly = await this.countTerminalRuns(charter.id, now);
    if (hourly.count >= charter.maxRunsPerHour) {
      const run = await this.recordSkip(
        charter,
        "skipped_budget",
        triggerSource,
        now,
        `本小时运行次数已达上限 ${charter.maxRunsPerHour}`,
        hourBucket,
      );
      return { run, claimed: true };
    }
    if (
      charter.budgetQuotaLimit != null &&
      hourly.unitUsage >= charter.budgetQuotaLimit
    ) {
      const run = await this.recordSkip(
        charter,
        "skipped_budget",
        triggerSource,
        now,
        `本小时配额单位消耗已达上限 ${charter.budgetQuotaLimit}`,
        hourBucket,
      );
      return { run, claimed: true };
    }

    // ── 幂等认领账本行 ─────────────────────────────────────────────────────────
    const dedupeKey = this.buildDedupeKey(charter, triggerSource, now);
    const claimed = await this.claimRun(charter, triggerSource, dedupeKey, now);
    if (!claimed.row) {
      return { run: claimed.existing!, claimed: false };
    }
    const runId = claimed.row.id;

    try {
      // ── 零 token 预检门控（配置了 precheckConfig 时先做零成本判定） ─────────
      const precheck = await this.evaluatePrecheckGate(charter);
      if (precheck.outcome === "skip_healthy") {
        const baseSummary =
          precheck.reason ?? "零 token 预检通过，跳过本次唤醒";
        const summary = charter.quietReplyEnabled
          ? `${DUTY_QUIET_REPLY_MARKER}: ${baseSummary}`
          : baseSummary;
        await this.finishRun(runId, "succeeded", 0, summary, 0, null);
        await this.recordRunTelemetry(charter, false, runId);
        const run = await this.runRepo.findOne({ where: { id: runId } });
        return { run: run!, claimed: true };
      }

      let matches = await this.scanMatches(charter, now);
      if (
        matches.length === 0 &&
        precheck.outcome === "proceed_alert" &&
        precheck.kind === "http_health"
      ) {
        matches = [
          {
            id: `precheck:${runId}`,
            objectName: precheck.reason ?? "http_health_unhealthy",
          },
        ];
      }

      if (matches.length === 0) {
        const summary = charter.quietReplyEnabled
          ? `${DUTY_QUIET_REPLY_MARKER}: 范围内无待办或告警`
          : "范围内无待办或告警";
        await this.finishRun(runId, "succeeded", 0, summary, 0, null);
        await this.recordRunTelemetry(charter, false, runId);
        const run = await this.runRepo.findOne({ where: { id: runId } });
        return { run: run!, claimed: true };
      }

      const actionSummary = await this.executeAction(
        charter,
        matches,
        runId,
        triggerSource,
        now,
      );
      await this.finishRun(
        runId,
        "succeeded",
        matches.length,
        actionSummary.summary,
        actionSummary.unitUsage,
        null,
      );
      await this.recordRunTelemetry(charter, actionSummary.actionable, runId);
      const run = await this.runRepo.findOne({ where: { id: runId } });
      return { run: run!, claimed: true };
    } catch (err: unknown) {
      const message = this.sanitizeError(err);
      await this.finishRun(runId, "failed", 0, null, 0, message);
      const run = await this.runRepo.findOne({ where: { id: runId } });
      return { run: run!, claimed: true };
    }
  }

  // ── 门控谓词 ────────────────────────────────────────────────────────────────

  /** 解析单轮工作项上限（兼容旧内存夹具缺省字段）。 */
  private resolveMaxWorkItemsPerRound(charter: EmployeeDutyCharter): number {
    return typeof charter.maxWorkItemsPerRound === "number" &&
      Number.isFinite(charter.maxWorkItemsPerRound) &&
      charter.maxWorkItemsPerRound >= 0
      ? Math.floor(charter.maxWorkItemsPerRound)
      : DUTY_DEFAULT_MAX_WORK_ITEMS_PER_ROUND;
  }

  /** 解析连续无发现降级阈值（0 = 关闭自动降级）。 */
  private resolveStepdownThreshold(charter: EmployeeDutyCharter): number {
    return typeof charter.noopStepdownThreshold === "number" &&
      Number.isFinite(charter.noopStepdownThreshold) &&
      charter.noopStepdownThreshold >= 0
      ? Math.floor(charter.noopStepdownThreshold)
      : DUTY_DEFAULT_NOOP_STEPDOWN_THRESHOLD;
  }

  /** 是否处于连续无发现降级退避态。 */
  private isStepdownActive(charter: EmployeeDutyCharter): boolean {
    const threshold = this.resolveStepdownThreshold(charter);
    const noopRuns = charter.consecutiveNoopRuns ?? 0;
    return threshold > 0 && noopRuns >= threshold;
  }

  /** 生效巡检间隔：处于降级退避态时自动倍增间隔（上限 1440 分钟）。 */
  private effectiveIntervalMinutes(charter: EmployeeDutyCharter): number {
    if (!this.isStepdownActive(charter)) return charter.intervalMinutes;
    return Math.min(DUTY_INTERVAL_MAX, charter.intervalMinutes * 2);
  }

  /** 是否到期：从未运行过，或距上次运行已超过一个（含退避后的）巡检周期。 */
  private isDue(charter: EmployeeDutyCharter, now: Date): boolean {
    if (!charter.lastRunAt) return true;
    const elapsed = now.getTime() - new Date(charter.lastRunAt).getTime();
    return elapsed >= this.effectiveIntervalMinutes(charter) * 60_000;
  }

  /**
   * 原子认领冷却窗口：单行条件 UPDATE，只有 `lastRunAt` 已落在冷却期之外的
   * charter 能被推进到新的 `lastRunAt`；并发请求由行序列化保证仅一个命中。
   * 避免「先 SELECT lastRunAt 判冷却 → 再 INSERT 账本」的竞态窗口。
   */
  private async reserveCooldown(
    charter: EmployeeDutyCharter,
    now: Date,
  ): Promise<boolean> {
    const cutoff = new Date(
      now.getTime() - charter.cooldownMinutes * 60_000,
    ).toISOString();
    const result = (await this.dataSource.query(
      `UPDATE "employee_duty_charters"
          SET "lastRunAt" = $2
        WHERE "id" = $1
          AND "enabled" = true
          AND ("lastRunAt" IS NULL OR "lastRunAt" < $3)
       RETURNING "id"`,
      [charter.id, now.toISOString(), cutoff],
    )) as Array<{ id: string }> | [Array<{ id: string }>, number];
    // TypeORM postgres：写语句 query() 返回 [rows, affected] 元组。
    const rows = Array.isArray(result[0]) ? result[0] : result;
    return rows.length > 0;
  }

  /** 失败原因截断落库：去换行、压到长度上限，不回显密钥 / 长堆栈。 */
  private sanitizeError(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err);
    const flat = raw.replace(/\s+/g, " ").trim();
    return flat.length > DUTY_ERROR_SUMMARY_MAX
      ? `${flat.slice(0, DUTY_ERROR_SUMMARY_MAX)}…`
      : flat;
  }

  /** 上一小时窗口内的终态账本计数与单位消耗。 */
  private async countTerminalRuns(
    charterId: string,
    now: Date,
  ): Promise<{ count: number; unitUsage: number }> {
    const since = new Date(now.getTime() - 3_600_000);
    const rows = (await this.dataSource.query(
      `SELECT "status", "unitUsage"
         FROM "employee_duty_runs"
        WHERE "charterId" = $1 AND "finishedAt" >= $2`,
      [charterId, since.toISOString()],
    )) as Array<{ status: string; unitUsage: number }>;
    const terminal = rows.filter((r) =>
      DUTY_TERMINAL_RUN_STATUSES.includes(r.status as DutyRunStatus),
    );
    return {
      count: terminal.length,
      unitUsage: terminal.reduce((acc, r) => acc + Number(r.unitUsage ?? 0), 0),
    };
  }

  // ── 账本认领 / 终态回写 ──────────────────────────────────────────────────────

  /** 构造幂等键：cron 按周期桶；手动触发带随机 nonce。 */
  private buildDedupeKey(
    charter: EmployeeDutyCharter,
    source: DutyTriggerSource,
    now: Date,
  ): string {
    if (source === "manual") {
      return `${charter.id}:manual:${randomUUID()}`;
    }
    const bucket = Math.floor(
      now.getTime() / (charter.intervalMinutes * 60_000),
    );
    return `${charter.id}:run:${bucket}`;
  }

  private bucketKey(
    charterId: string,
    kind: string,
    minutes: number,
    now: Date,
  ): string {
    const bucket = Math.floor(now.getTime() / (minutes * 60_000));
    return `${charterId}:${kind}:${bucket}`;
  }

  /** 原子认领：`ON CONFLICT DO NOTHING`；撞键返回既有账本行（不重复执行业务动作）。 */
  private async claimRun(
    charter: EmployeeDutyCharter,
    source: DutyTriggerSource,
    dedupeKey: string,
    now: Date,
  ): Promise<{
    row: EmployeeDutyRun | null;
    existing: EmployeeDutyRun | null;
  }> {
    const inserted = (await this.dataSource.query(
      `INSERT INTO "employee_duty_runs"
         ("charterId", "status", "triggerSource", "dedupeKey", "matchedCount",
          "summary", "unitUsage", "error", "startedAt", "finishedAt")
       VALUES ($1, 'running', $2, $3, 0, NULL, 0, NULL, $4, NULL)
       ON CONFLICT ("dedupeKey") DO NOTHING
       RETURNING *`,
      [charter.id, source, dedupeKey, now.toISOString()],
    )) as EmployeeDutyRun[];
    if (inserted.length > 0) {
      return { row: inserted[0], existing: null };
    }
    const existing = await this.runRepo.findOne({ where: { dedupeKey } });
    return { row: null, existing: existing ?? null };
  }

  /** 冷却 / 预算跳过：落一条终态账本行（键冲突即让位）。 */
  private async recordSkip(
    charter: EmployeeDutyCharter,
    status: Extract<DutyRunStatus, "skipped_cooldown" | "skipped_budget">,
    source: DutyTriggerSource,
    now: Date,
    summary: string,
    dedupeKey?: string,
  ): Promise<EmployeeDutyRun> {
    const key =
      dedupeKey ??
      (source === "manual"
        ? `${charter.id}:skip:${randomUUID()}`
        : this.bucketKey(charter.id, status, charter.cooldownMinutes, now));
    const inserted = (await this.dataSource.query(
      `INSERT INTO "employee_duty_runs"
         ("charterId", "status", "triggerSource", "dedupeKey", "matchedCount",
          "summary", "unitUsage", "error", "startedAt", "finishedAt")
       VALUES ($1, $2, $3, $4, 0, $5, 0, NULL, $6, $6)
       ON CONFLICT ("dedupeKey") DO NOTHING
       RETURNING *`,
      [charter.id, status, source, key, summary, now.toISOString()],
    )) as EmployeeDutyRun[];
    if (inserted.length > 0) return inserted[0];
    const existing = await this.runRepo.findOne({ where: { dedupeKey: key } });
    return existing!;
  }

  /** 条件回写终态：仅 `running` 行可被推进（ADR-026）。 */
  private async finishRun(
    runId: string,
    status: DutyRunStatus,
    matchedCount: number,
    summary: string | null,
    unitUsage: number,
    error: string | null,
  ): Promise<void> {
    await this.runRepo.update(
      { id: runId, status: "running" },
      {
        status,
        matchedCount,
        summary,
        unitUsage,
        error,
        finishedAt: new Date(),
      },
    );
  }

  // ── 零 token 预检门控 & 连续无发现遥测 ──────────────────────────────────────

  /**
   * 零 token 预检门控：在扫描/唤醒 LLM 或发通知之前做零成本判定。
   * - `http_health`：经 SSRF 校验与 DNS pin 探测健康端点，2xx 放行跳过，非 2xx/网络失败触发告警巡检；
   * - `backlog_threshold`：统计范围内未关闭待办总数，`<= maxBacklog` 时跳过，`> maxBacklog` 放行巡检。
   */
  private async evaluatePrecheckGate(
    charter: EmployeeDutyCharter,
  ): Promise<PrecheckGateResult> {
    const precheck = charter.precheckConfig;
    if (!precheck) {
      return { outcome: "bypass" };
    }

    if (precheck.kind === "http_health") {
      const rawUrl =
        typeof precheck.url === "string" ? precheck.url.trim() : "";
      if (!rawUrl) {
        throw new EmployeeDutyError("EMPLOYEE_DUTY_PRECHECK_URL_REQUIRED", {
          charterId: charter.id,
        });
      }
      const allowPrivateNetwork =
        this.config?.get<boolean>("eventWebhook.allowPrivateNetwork") === true;
      // SSRF 校验与 DNS pin 失败一律 fail-closed（直接抛错记 failed，不静默放行）
      const pinned = await assertAndPinHttpUrl(rawUrl, {
        allowPrivateNetwork,
      });
      const timeoutMs = this.clampPrecheckTimeout(precheck.timeoutMs);

      try {
        const res = await this.probeHttpHealth(rawUrl, timeoutMs, pinned);
        if (res.status >= 200 && res.status < 300) {
          return {
            outcome: "skip_healthy",
            kind: "http_health",
            reason: `零 token 预检通过（http_health HTTP ${res.status}）`,
          };
        }
        return {
          outcome: "proceed_alert",
          kind: "http_health",
          reason: `http_health 异常（HTTP ${res.status}）`,
        };
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : String(err);
        return {
          outcome: "proceed_alert",
          kind: "http_health",
          reason: `http_health 探测失败（${this.sanitizeError(detail)}）`,
        };
      }
    }

    if (precheck.kind === "backlog_threshold") {
      const threshold =
        typeof precheck.maxBacklog === "number" &&
        Number.isFinite(precheck.maxBacklog) &&
        precheck.maxBacklog >= 0
          ? Math.floor(precheck.maxBacklog)
          : 0;
      const openCount = await this.countOpenBacklog(charter);
      if (openCount <= threshold) {
        return {
          outcome: "skip_healthy",
          kind: "backlog_threshold",
          reason: `零 token 预检通过（backlog_threshold：积压 ${openCount} <= 阈值 ${threshold}）`,
        };
      }
      return {
        outcome: "proceed_alert",
        kind: "backlog_threshold",
        reason: `backlog_threshold 超限（积压 ${openCount} > 阈值 ${threshold}）`,
      };
    }

    throw new EmployeeDutyError("EMPLOYEE_DUTY_INVALID_PRECHECK_CONFIG", {
      charterId: charter.id,
      kind: (precheck as { kind?: unknown }).kind,
    });
  }

  /** 执行经 DNS pin 保护的 HTTP GET 探测（独立方法便于单测覆写）。 */
  protected async probeHttpHealth(
    url: string,
    timeoutMs: number,
    pinned: PinnedHttpTarget,
  ): Promise<{ status: number }> {
    const pinCfg = pinnedAxiosConfig(pinned);
    const res = await axios.get(url, {
      timeout: timeoutMs,
      maxRedirects: 0,
      maxContentLength: PRECHECK_HTTP_MAX_BYTES,
      maxBodyLength: PRECHECK_HTTP_MAX_BYTES,
      validateStatus: () => true,
      ...pinCfg,
    });
    return { status: res.status };
  }

  private clampPrecheckTimeout(raw: unknown): number {
    if (typeof raw !== "number" || !Number.isFinite(raw)) {
      return DUTY_PRECHECK_DEFAULT_TIMEOUT_MS;
    }
    return Math.min(
      DUTY_PRECHECK_MAX_TIMEOUT_MS,
      Math.max(DUTY_PRECHECK_MIN_TIMEOUT_MS, Math.floor(raw)),
    );
  }

  /**
   * 回写连续无发现计数与缓存效能快照，达到降级阈值时记录结构化告警日志并提醒（fail-open）。
   */
  private async recordRunTelemetry(
    charter: EmployeeDutyCharter,
    actionable: boolean,
    runId: string,
  ): Promise<void> {
    const prevNoop = Math.max(0, charter.consecutiveNoopRuns ?? 0);
    const nextNoop = actionable ? 0 : prevNoop + 1;
    const threshold = this.resolveStepdownThreshold(charter);

    const prevEff = charter.lastEffectiveness;
    const patrolRounds = (prevEff?.patrolRounds ?? 0) + 1;
    const actionableCount =
      (prevEff?.actionableCount ?? 0) + (actionable ? 1 : 0);
    const noopCount = (prevEff?.noopCount ?? 0) + (actionable ? 0 : 1);
    const actionableRate =
      Math.round((actionableCount / patrolRounds) * 10_000) / 10_000;
    const stepdownActive = threshold > 0 && nextNoop >= threshold;
    const kpiStatus: DutyEffectivenessKpiStatus = stepdownActive
      ? "stepdown_recommended"
      : patrolRounds >= 5 && actionableRate < 0.1
        ? "noisy"
        : "healthy";

    const snapshot: DutyEffectivenessSnapshot = {
      patrolRounds,
      actionableCount,
      noopCount,
      actionableRate,
      kpiStatus,
    };

    charter.consecutiveNoopRuns = nextNoop;
    charter.lastEffectiveness = snapshot;

    if (typeof this.charterRepo.update === "function") {
      try {
        await this.charterRepo.update(
          { id: charter.id },
          {
            consecutiveNoopRuns: nextNoop,
            lastEffectiveness: snapshot,
          },
        );
      } catch (err: unknown) {
        this.logger.warn(
          `duty charter ${charter.id} telemetry persist failed (fail-open): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    // 首次跨越降级阈值时打结构化遥测日志 + 审计 + 温和提醒（不重复刷屏）
    if (threshold > 0 && prevNoop < threshold && nextNoop >= threshold) {
      const backedOffInterval = this.effectiveIntervalMinutes(charter);
      this.logger.warn(
        JSON.stringify({
          event: "employee_duty.auto_stepdown_triggered",
          charterId: charter.id,
          charterName: charter.name,
          runId,
          consecutiveNoopRuns: nextNoop,
          noopStepdownThreshold: threshold,
          baseIntervalMinutes: charter.intervalMinutes,
          backedOffIntervalMinutes: backedOffInterval,
          actionableRate,
        }),
      );
      await this.writeRunnerAudit(
        "employee_duty.charter.stepdown_flagged",
        charter.id,
        {
          runId,
          consecutiveNoopRuns: nextNoop,
          noopStepdownThreshold: threshold,
          backedOffIntervalMinutes: backedOffInterval,
        },
      );
      if (this.notifications && charter.createdBy) {
        try {
          await this.notifications.create({
            userId: charter.createdBy,
            kind: DUTY_STEPDOWN_NOTIFICATION_KIND,
            severity: "info",
            summary: `值守职责「${charter.name}」已连续 ${nextNoop} 轮无发现，已自动退避巡检间隔至 ${backedOffInterval} 分钟并建议配置零 token 预检或降频`,
            payload: {
              charterId: charter.id,
              charterName: charter.name,
              consecutiveNoopRuns: nextNoop,
              noopStepdownThreshold: threshold,
              backedOffIntervalMinutes: backedOffInterval,
              runId,
            },
          });
        } catch (err: unknown) {
          this.logger.warn(
            `duty stepdown notification failed (fail-open): ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
    }
  }

  private async writeRunnerAudit(
    action: string,
    charterId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: null,
        username: DUTY_SKILL_ACTOR,
        action,
        resource: "employee_duty_charter",
        resourceId: charterId,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `duty runner audit failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  // ── 条件扫描与动作执行 ──────────────────────────────────────────────────────

  private buildOpenWorkItemFilter(charter: EmployeeDutyCharter): {
    whereSql: string;
    params: unknown[];
  } {
    const conditions = charter.triggerConditions ?? {};
    const keywords = (conditions.keywords ?? []).filter(
      (k) => typeof k === "string" && k.trim(),
    );
    const params: unknown[] = [charter.employeeId];
    let whereSql = `
       WHERE wi.employee_id = $1
         AND wi.state IN (${OPEN_WORK_ITEM_STATES.map((_, i) => `$${i + 2}`).join(", ")})
    `;
    OPEN_WORK_ITEM_STATES.forEach((s) => params.push(s));

    if (charter.scopeRef && charter.scopeType !== "global_readonly") {
      params.push(charter.scopeRef);
      whereSql += ` AND (bo.external_ref = $${params.length} OR bo.name ILIKE $${params.length})`;
    }
    if (keywords.length > 0) {
      params.push(keywords);
      whereSql += ` AND bo.name ILIKE ANY($${params.length})`;
    }
    return { whereSql, params };
  }

  /** 零 token 统计归属数字员工范围内的未关闭工作项数（供 backlog_threshold 预检使用）。 */
  private async countOpenBacklog(
    charter: EmployeeDutyCharter,
  ): Promise<number> {
    const { whereSql, params } = this.buildOpenWorkItemFilter(charter);
    const sql = `
      SELECT COUNT(*)::int AS "count"
        FROM work_item wi
        LEFT JOIN business_object bo ON bo.id = wi.business_object_id
      ${whereSql}
    `;
    const rows = (await this.dataSource.query(sql, params)) as Array<{
      count?: number | string;
    }>;
    const raw = Number(rows[0]?.count ?? 0);
    return Number.isFinite(raw) ? raw : 0;
  }

  /** 扫描归属数字员工范围内的未关闭工作项，按关键词 / 范围引用过滤（真实 SQL）。 */
  private async scanMatches(
    charter: EmployeeDutyCharter,
    _now: Date,
  ): Promise<MatchedDutyItem[]> {
    const { whereSql, params } = this.buildOpenWorkItemFilter(charter);
    const sql = `
      SELECT wi.id, bo.name AS "objectName"
        FROM work_item wi
        LEFT JOIN business_object bo ON bo.id = wi.business_object_id
      ${whereSql}
       ORDER BY wi.updated_at DESC
    `;

    const rows = (await this.dataSource.query(
      sql,
      params,
    )) as MatchedDutyItem[];
    return rows;
  }

  /** 按动作策略执行；返回结果摘要、本轮单位消耗与是否产生有效产出。 */
  private async executeAction(
    charter: EmployeeDutyCharter,
    matches: MatchedDutyItem[],
    runId: string,
    triggerSource: DutyTriggerSource,
    now: Date,
  ): Promise<DutyActionOutcome> {
    const config = charter.actionConfig ?? ({} as DutyActionConfig);
    if (!DUTY_ACTION_TYPES.includes(config.actionType)) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_ACTION_UNSUPPORTED", {
        actionType: config.actionType,
      });
    }

    switch (config.actionType) {
      case "notify":
        return this.executeNotify(charter, matches.length, runId, config, now);
      case "create_work_item":
        return this.executeCreateWorkItem(charter, matches, runId, config, now);
      case "run_skill":
        return this.executeRunSkill(
          charter,
          matches.length,
          runId,
          triggerSource,
          config,
        );
    }
  }

  /** 通知动作：解析接收人（目标指定 → 值班人 → charter 创建人），落站内通知。 */
  private async executeNotify(
    charter: EmployeeDutyCharter,
    matchedCount: number,
    runId: string,
    config: DutyActionConfig,
    _now: Date,
  ): Promise<DutyActionOutcome> {
    const recipient = await this.resolveRecipient(charter, config);
    const title =
      config.template?.title ?? `值守职责「${charter.name}」巡检命中`;
    const summary =
      config.template?.summary ?? `职责范围内命中 ${matchedCount} 条待办或告警`;

    if (!recipient) {
      return {
        summary: "无可用接收人，通知未投递",
        unitUsage: 0,
        actionable: false,
      };
    }
    if (!this.notifications) {
      return {
        summary: "通知服务未装配，通知未投递",
        unitUsage: 0,
        actionable: false,
      };
    }
    await this.notifications.create({
      userId: recipient,
      kind: DUTY_NOTIFICATION_KIND,
      severity: "warning",
      summary: `${title}：${summary}`,
      payload: {
        charterId: charter.id,
        charterName: charter.name,
        scopeType: charter.scopeType,
        scopeRef: charter.scopeRef,
        matchedCount,
        runId,
      },
    });
    return {
      summary: `已向用户 ${recipient} 投递通知`,
      unitUsage: matchedCount,
      actionable: true,
    };
  }

  /** 解析通知接收人：显式目标 → 指定值班表当前值班人 → 首个启用值班表值班人 → 创建人。 */
  private async resolveRecipient(
    charter: EmployeeDutyCharter,
    config: DutyActionConfig,
  ): Promise<number | null> {
    const target = config.target;
    if (target?.userId != null) return target.userId;
    if (this.oncall) {
      try {
        const current = await (target?.oncallScheduleId
          ? this.oncall.getCurrent(target.oncallScheduleId)
          : this.oncall.getCurrent());
        const list = Array.isArray(current) ? current : [];
        const first = list.find((r) => r.userId != null);
        if (first?.userId != null) return first.userId;
      } catch {
        // 值班解析失败回落创建人，不抛断主链。
      }
    }
    return charter.createdBy;
  }

  /**
   * 工作项动作：受 `maxWorkItemsPerRound` 单轮创建上限硬门控约束。
   * - `maxWorkItemsPerRound === 0`：只读巡检模式，跳过建单并打结构化遥测/审计日志；
   * - `params.perMatch === true` 或提供 `params.workItems` 批量条目：逐条建单但严格截断到
   *   `maxWorkItemsPerRound`，超出部分优雅跳过并记录结构化审计日志，防止单轮刷爆看板；
   * - 默认聚合模式：同周期按幂等键建 1 条内部工作项（命中数超上限时同步记录收敛遥测）。
   */
  private async executeCreateWorkItem(
    charter: EmployeeDutyCharter,
    matches: MatchedDutyItem[],
    runId: string,
    config: DutyActionConfig,
    _now: Date,
  ): Promise<DutyActionOutcome> {
    if (!this.workItems) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_ACTION_UNSUPPORTED", {
        actionType: "create_work_item",
        reason: "工作项服务未装配",
      });
    }

    const maxWorkItems = this.resolveMaxWorkItemsPerRound(charter);
    const matchedCount = matches.length;

    if (maxWorkItems === 0) {
      const telemetry = {
        event: "employee_duty.work_item_ceiling",
        charterId: charter.id,
        charterName: charter.name,
        runId,
        maxWorkItemsPerRound: 0,
        requestedCount: matchedCount,
        createdCount: 0,
        skippedCount: matchedCount,
        readOnly: true,
      };
      this.logger.log(JSON.stringify(telemetry));
      await this.writeRunnerAudit(
        "employee_duty.charter.work_item_capped",
        charter.id,
        telemetry,
      );
      return {
        summary: `只读巡检模式（maxWorkItemsPerRound=0），跳过 ${matchedCount} 条工作项创建`,
        unitUsage: 0,
        actionable: false,
      };
    }

    const bucket = Math.floor(Date.now() / (charter.intervalMinutes * 60_000));
    const params =
      config.params && typeof config.params === "object" ? config.params : {};
    const explicitItems = Array.isArray(params.workItems)
      ? params.workItems
      : null;
    const isPerMatchMode = params.perMatch === true || explicitItems !== null;

    if (isPerMatchMode) {
      const targets: Array<{
        key: string;
        label: string | null;
        extra?: unknown;
      }> = explicitItems
        ? explicitItems.map((item, idx) => ({
            key: `item-${idx}`,
            label:
              typeof item === "string"
                ? item
                : typeof (item as { title?: unknown })?.title === "string"
                  ? String((item as { title?: unknown }).title)
                  : null,
            extra: item,
          }))
        : matches.map((m) => ({
            key: m.id,
            label: m.objectName,
          }));

      const allowed = targets.slice(0, maxWorkItems);
      const skippedCount = Math.max(0, targets.length - allowed.length);
      const createdIds: string[] = [];
      const dedupedIds: string[] = [];
      const useSemanticDedup =
        explicitItems !== null || params.semanticDedup === true;
      const existingOpenItems: OpenDutyWorkItem[] = useSemanticDedup
        ? await this.loadExistingOpenWorkItemsForDedup(charter.employeeId, _now)
        : [];

      for (const target of allowed) {
        if (useSemanticDedup && target.label) {
          const semanticDedup = findSemanticDuplicateWorkItem(
            target.label,
            existingOpenItems,
            { now: _now },
          );
          if (semanticDedup.isDuplicate && semanticDedup.matchedItemId) {
            this.logger.log(
              JSON.stringify({
                event: "employee_duty.work_item_semantic_dedup",
                charterId: charter.id,
                runId,
                matchedItemId: semanticDedup.matchedItemId,
                similarity: semanticDedup.similarity,
                note: semanticDedup.suggestedRecurrenceNote,
              }),
            );
            dedupedIds.push(semanticDedup.matchedItemId);
            continue;
          }
        }
        const dedupeKey = `duty-${charter.id}-${bucket}-${target.key}`;
        const result = await this.workItems.create({
          employeeId: charter.employeeId,
          objectType: "internal",
          externalRef: `duty:${charter.id}:${bucket}:${target.key}`,
          dedupeKey,
          source: DUTY_WORK_ITEM_SOURCE,
          priority: 0,
          acceptanceCriteria: {
            charterId: charter.id,
            charterName: charter.name,
            scopeType: charter.scopeType,
            scopeRef: charter.scopeRef,
            matchedCount,
            matchId: target.key,
            matchLabel: target.label,
            runId,
            template: config.template ?? {},
            ...(target.extra !== undefined ? { item: target.extra } : {}),
          },
        });
        if (result.deduped) {
          dedupedIds.push(result.row.id);
        } else {
          createdIds.push(result.row.id);
        }
        if (useSemanticDedup && target.label && result.row?.id) {
          existingOpenItems.push({
            id: result.row.id,
            title: target.label,
            state: "created",
            createdAt: _now,
            updatedAt: _now,
          });
        }
      }

      if (skippedCount > 0) {
        const telemetry = {
          event: "employee_duty.work_item_ceiling_exceeded",
          charterId: charter.id,
          charterName: charter.name,
          runId,
          maxWorkItemsPerRound: maxWorkItems,
          requestedCount: targets.length,
          createdCount: createdIds.length,
          dedupedCount: dedupedIds.length,
          skippedCount,
        };
        this.logger.warn(JSON.stringify(telemetry));
        await this.writeRunnerAudit(
          "employee_duty.charter.work_item_capped",
          charter.id,
          telemetry,
        );
      }

      const parts: string[] = [];
      if (createdIds.length > 0) {
        parts.push(
          `已创建 ${createdIds.length} 条工作项 (${createdIds.join(", ")})`,
        );
      }
      if (dedupedIds.length > 0) {
        parts.push(`幂等命中 ${dedupedIds.length} 条`);
      }
      if (skippedCount > 0) {
        parts.push(`因单轮上限 ${maxWorkItems} 跳过 ${skippedCount} 条`);
      }
      return {
        summary: parts.join("；") || "未创建工作项",
        unitUsage: createdIds.length + dedupedIds.length,
        actionable: createdIds.length > 0 || dedupedIds.length > 0,
      };
    }

    if (
      params.semanticDedup === true &&
      typeof config.template?.title === "string" &&
      config.template.title.trim()
    ) {
      const existingOpenItems = await this.loadExistingOpenWorkItemsForDedup(
        charter.employeeId,
        _now,
      );
      const semanticDedup = findSemanticDuplicateWorkItem(
        config.template.title,
        existingOpenItems,
        { now: _now },
      );
      if (semanticDedup.isDuplicate && semanticDedup.matchedItemId) {
        this.logger.log(
          JSON.stringify({
            event: "employee_duty.work_item_semantic_dedup",
            charterId: charter.id,
            runId,
            matchedItemId: semanticDedup.matchedItemId,
            similarity: semanticDedup.similarity,
            note: semanticDedup.suggestedRecurrenceNote,
          }),
        );
        return {
          summary: `语义去重命中既有工作项 ${semanticDedup.matchedItemId}`,
          unitUsage: matchedCount,
          actionable: true,
        };
      }
    }

    const dedupeKey = `duty-${charter.id}-${bucket}`;
    const result = await this.workItems.create({
      employeeId: charter.employeeId,
      objectType: "internal",
      externalRef: `duty:${charter.id}:${bucket}`,
      dedupeKey,
      source: DUTY_WORK_ITEM_SOURCE,
      priority: 0,
      acceptanceCriteria: {
        charterId: charter.id,
        charterName: charter.name,
        scopeType: charter.scopeType,
        scopeRef: charter.scopeRef,
        matchedCount,
        runId,
        template: config.template ?? {},
      },
    });

    if (matchedCount > maxWorkItems) {
      const telemetry = {
        event: "employee_duty.work_item_ceiling_consolidated",
        charterId: charter.id,
        charterName: charter.name,
        runId,
        maxWorkItemsPerRound: maxWorkItems,
        matchedCount,
        createdCount: result.deduped ? 0 : 1,
        excessMatches: matchedCount - maxWorkItems,
      };
      this.logger.log(JSON.stringify(telemetry));
      await this.writeRunnerAudit(
        "employee_duty.charter.work_item_capped",
        charter.id,
        telemetry,
      );
    }

    return {
      summary: result.deduped
        ? `工作项已存在（幂等命中 ${result.row.id}）`
        : `已创建工作项 ${result.row.id}`,
      unitUsage: matchedCount,
      actionable: true,
    };
  }

  /**
   * 从 `this.workItems` 拉取归属数字员工近期（受 lookback 与 LIMIT 200 约束）的既有未关闭工作项，
   * 作为语义去重候选池；裁剪单测替身未实现 `list()` 或查询异常时优雅回退为空数组。
   */
  private async loadExistingOpenWorkItemsForDedup(
    employeeId: string,
    now: Date,
    lookbackHours: number = DUTY_SEMANTIC_DEDUP_DEFAULT_LOOKBACK_HOURS,
  ): Promise<OpenDutyWorkItem[]> {
    const listFn = (
      this.workItems as { list?: WorkItemService["list"] } | null | undefined
    )?.list;
    if (typeof listFn !== "function") {
      return [];
    }

    const cutoffMs = now.getTime() - Math.max(0, lookbackHours) * 3_600_000;
    const maxPages = Math.ceil(
      DUTY_SEMANTIC_DEDUP_MAX_OPEN_ITEMS / DUTY_SEMANTIC_DEDUP_PAGE_SIZE,
    );
    const pool: OpenDutyWorkItem[] = [];

    try {
      for (let page = 1; page <= maxPages; page += 1) {
        const res = await this.workItems!.list({
          employeeId,
          page,
          pageSize: DUTY_SEMANTIC_DEDUP_PAGE_SIZE,
        });
        const rows = Array.isArray(res?.data) ? res.data : [];
        if (rows.length === 0) break;

        let hitCutoff = false;
        for (const row of rows) {
          if (!row || typeof row.id !== "string" || !row.id.trim()) continue;

          const ts = this.toWorkItemTimestampMs(row.updatedAt ?? row.createdAt);
          if (ts !== null && ts < cutoffMs) {
            hitCutoff = true;
            continue;
          }

          if (
            typeof row.state === "string" &&
            !OPEN_WORK_ITEM_STATE_SET.has(row.state.trim().toLowerCase())
          ) {
            continue;
          }

          const title = this.extractOpenWorkItemTitle(row);
          if (!title) continue;

          pool.push({
            id: row.id,
            title,
            state: row.state,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          });
          if (pool.length >= DUTY_SEMANTIC_DEDUP_MAX_OPEN_ITEMS) {
            return pool;
          }
        }

        if (rows.length < DUTY_SEMANTIC_DEDUP_PAGE_SIZE || hitCutoff) {
          break;
        }
      }
    } catch (err: unknown) {
      this.logger.warn(
        `duty semantic dedup open work-item lookup failed (fail-open to empty): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }

    return pool;
  }

  private toWorkItemTimestampMs(
    value: Date | string | number | null | undefined,
  ): number | null {
    if (value instanceof Date) {
      return Number.isFinite(value.getTime()) ? value.getTime() : null;
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string" && value.trim()) {
      const parsed = Date.parse(value);
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  }

  private extractOpenWorkItemTitle(item: {
    acceptanceCriteria?: Record<string, unknown> | null;
    businessObjectName?: string | null;
    title?: string | null;
  }): string {
    const ac =
      item.acceptanceCriteria && typeof item.acceptanceCriteria === "object"
        ? item.acceptanceCriteria
        : null;

    const matchLabel =
      typeof ac?.matchLabel === "string" ? ac.matchLabel.trim() : "";
    if (matchLabel) return matchLabel;

    const acItem = ac?.item;
    if (typeof acItem === "string" && acItem.trim()) {
      return acItem.trim();
    }
    if (
      acItem &&
      typeof acItem === "object" &&
      typeof (acItem as { title?: unknown }).title === "string" &&
      String((acItem as { title?: unknown }).title).trim()
    ) {
      return String((acItem as { title?: unknown }).title).trim();
    }

    const template =
      ac?.template && typeof ac.template === "object"
        ? (ac.template as Record<string, unknown>)
        : null;
    const templateTitle =
      typeof template?.title === "string" ? template.title.trim() : "";
    if (templateTitle) return templateTitle;

    const acTitle = typeof ac?.title === "string" ? ac.title.trim() : "";
    if (acTitle) return acTitle;

    if (typeof item.title === "string" && item.title.trim()) {
      return item.title.trim();
    }

    if (
      typeof item.businessObjectName === "string" &&
      item.businessObjectName.trim()
    ) {
      return item.businessObjectName.trim();
    }

    return "";
  }

  /**
   * run_skill：校验技能目标 → 创建绑定该技能的值守会话（`agent_sessions` 真实落库）
   * → 入 agent-jobs 队列作为异步执行载体。
   *
   * 语义：本同步链路只负责「真实落一条会话行 + 投递一个队列 job」，不在本轮等待
   * Agent 执行结果。技能不存在 / 已停用 / 载体未装配 / 入队异常一律抛错，由上层
   * 记 `failed`，绝不假报成功。
   */
  private async executeRunSkill(
    charter: EmployeeDutyCharter,
    matchedCount: number,
    runId: string,
    triggerSource: DutyTriggerSource,
    config: DutyActionConfig,
  ): Promise<DutyActionOutcome> {
    const skillKey =
      (config.target?.skillKey ?? "").trim() ||
      (charter.scopeType === "skill" ? (charter.scopeRef?.trim() ?? "") : "");
    if (!skillKey) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_SKILL_TARGET_MISSING", {
        charterId: charter.id,
      });
    }

    const sessions = this.resolveSessionService();
    const queue = this.resolveAgentQueue();
    if (!sessions || !queue) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_ACTION_UNSUPPORTED", {
        actionType: "run_skill",
        reason: "技能执行载体未装配",
      });
    }

    const skillRows = (await this.dataSource.query(
      `SELECT "key", "label", "enabled" FROM "capabilities" WHERE "key" = $1`,
      [skillKey],
    )) as Array<{ key: string; label: string; enabled: boolean }>;
    const skill = skillRows[0];
    if (!skill || !skill.enabled) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_SKILL_NOT_FOUND", {
        skillKey,
      });
    }

    const params =
      config.params && typeof config.params === "object" ? config.params : {};
    const instruction =
      config.template?.summary?.trim() ||
      `值守职责「${charter.name}」触发技能 ${skillKey}`;
    const maxWorkItemsPerRound = this.resolveMaxWorkItemsPerRound(charter);

    const session = await sessions.create({
      kind: DUTY_SKILL_SESSION_KIND,
      triggerSource: `${triggerSource}:employee_duty`,
      createdBy: DUTY_SKILL_ACTOR,
      title: `${charter.name} · 技能 ${skillKey}`,
      context: {
        charterId: charter.id,
        charterName: charter.name,
        runId,
        employeeId: charter.employeeId,
        skillKey,
        skillLabel: skill.label,
        matchedCount,
        instruction,
        maxWorkItemsPerRound,
        readOnlyPatrol: maxWorkItemsPerRound === 0,
        quietReplyEnabled: charter.quietReplyEnabled === true,
        ...(charter.quietReplyEnabled === true
          ? { quietReplyMarker: DUTY_QUIET_REPLY_MARKER }
          : {}),
        params: this.truncateParams(params),
      },
      // 保守空作用域：值守会话只能触碰本职责上下文绑定的资源。
      scope: {},
    });

    await queue.add(
      "run",
      { sessionId: session.id, reason: `duty:${charter.id}:${skillKey}` },
      { jobId: session.id, attempts: 1 },
    );

    return {
      summary: `已触发技能会话 ${session.id}`,
      unitUsage: 1,
      actionable: true,
    };
  }

  /** 技能入参超限：不落大段 JSON 进会话上下文，仅留截断标记。 */
  private truncateParams(
    params: Record<string, unknown>,
  ): Record<string, unknown> {
    let text: string;
    try {
      text = JSON.stringify(params);
    } catch {
      return { _unserializable: true };
    }
    if (text.length <= DUTY_SKILL_PARAMS_MAX) return params;
    return { _truncated: true, originalLength: text.length };
  }
}
