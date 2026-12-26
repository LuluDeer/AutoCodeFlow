import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { Cron } from "@nestjs/schedule";
import { getQueueToken } from "@nestjs/bullmq";
import type { Queue } from "bullmq";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { DataSource, In, Repository } from "typeorm";

import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../common/utils/cron-guard.util";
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
  DUTY_NOTIFICATION_KIND,
  DUTY_SKILL_ACTOR,
  DUTY_SKILL_SESSION_KIND,
  DUTY_TICK_CRON,
  DUTY_TERMINAL_RUN_STATUSES,
  DUTY_WORK_ITEM_SOURCE,
  type DutyActionConfig,
  type DutyRunStatus,
  type DutyTriggerSource,
} from "./employee-duty.constants";
import { EmployeeDutyCharter } from "./entities/employee-duty-charter.entity";
import { EmployeeDutyRun } from "./entities/employee-duty-run.entity";
import { EmployeeDutyError } from "./employee-duty.errors";
import { recordMissedDutyRuns } from "./employee-duty-missed.util";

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
      const matches = await this.scanMatches(charter, now);
      if (matches.length === 0) {
        await this.finishRun(
          runId,
          "succeeded",
          0,
          "范围内无待办或告警",
          0,
          null,
        );
        const run = await this.runRepo.findOne({ where: { id: runId } });
        return { run: run!, claimed: true };
      }

      const actionSummary = await this.executeAction(
        charter,
        matches.length,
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

  /** 是否到期：从未运行过，或距上次运行已超过一个巡检周期。 */
  private isDue(charter: EmployeeDutyCharter, now: Date): boolean {
    if (!charter.lastRunAt) return true;
    const elapsed = now.getTime() - new Date(charter.lastRunAt).getTime();
    return elapsed >= charter.intervalMinutes * 60_000;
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

  // ── 条件扫描与动作执行 ──────────────────────────────────────────────────────

  /** 扫描归属数字员工范围内的未关闭工作项，按关键词 / 范围引用过滤（真实 SQL）。 */
  private async scanMatches(
    charter: EmployeeDutyCharter,
    _now: Date,
  ): Promise<Array<{ id: string; objectName: string | null }>> {
    const conditions = charter.triggerConditions ?? {};
    const keywords = (conditions.keywords ?? []).filter(
      (k) => typeof k === "string" && k.trim(),
    );
    const params: unknown[] = [charter.employeeId];
    let sql = `
      SELECT wi.id, bo.name AS "objectName"
        FROM work_item wi
        LEFT JOIN business_object bo ON bo.id = wi.business_object_id
       WHERE wi.employee_id = $1
         AND wi.state IN (${OPEN_WORK_ITEM_STATES.map((_, i) => `$${i + 2}`).join(", ")})
    `;
    OPEN_WORK_ITEM_STATES.forEach((s) => params.push(s));

    if (charter.scopeRef && charter.scopeType !== "global_readonly") {
      params.push(charter.scopeRef);
      sql += ` AND (bo.external_ref = $${params.length} OR bo.name ILIKE $${params.length})`;
    }
    if (keywords.length > 0) {
      params.push(keywords);
      sql += ` AND bo.name ILIKE ANY($${params.length})`;
    }
    sql += ` ORDER BY wi.updated_at DESC`;

    const rows = (await this.dataSource.query(sql, params)) as Array<{
      id: string;
      objectName: string | null;
    }>;
    return rows;
  }

  /** 按动作策略执行；返回结果摘要与本轮单位消耗。 */
  private async executeAction(
    charter: EmployeeDutyCharter,
    matchedCount: number,
    runId: string,
    triggerSource: DutyTriggerSource,
    now: Date,
  ): Promise<{ summary: string; unitUsage: number }> {
    const config = charter.actionConfig ?? ({} as DutyActionConfig);
    if (!DUTY_ACTION_TYPES.includes(config.actionType)) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_ACTION_UNSUPPORTED", {
        actionType: config.actionType,
      });
    }

    switch (config.actionType) {
      case "notify":
        return this.executeNotify(charter, matchedCount, runId, config, now);
      case "create_work_item":
        return this.executeCreateWorkItem(
          charter,
          matchedCount,
          runId,
          config,
          now,
        );
      case "run_skill":
        return this.executeRunSkill(
          charter,
          matchedCount,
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
  ): Promise<{ summary: string; unitUsage: number }> {
    const recipient = await this.resolveRecipient(charter, config);
    const title =
      config.template?.title ?? `值守职责「${charter.name}」巡检命中`;
    const summary =
      config.template?.summary ?? `职责范围内命中 ${matchedCount} 条待办或告警`;

    if (!recipient) {
      return { summary: "无可用接收人，通知未投递", unitUsage: 0 };
    }
    if (!this.notifications) {
      return { summary: "通知服务未装配，通知未投递", unitUsage: 0 };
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

  /** 工作项动作：按幂等键为归属员工建一条内部工作项（命中既有行则去重返回）。 */
  private async executeCreateWorkItem(
    charter: EmployeeDutyCharter,
    matchedCount: number,
    runId: string,
    config: DutyActionConfig,
    _now: Date,
  ): Promise<{ summary: string; unitUsage: number }> {
    if (!this.workItems) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_ACTION_UNSUPPORTED", {
        actionType: "create_work_item",
        reason: "工作项服务未装配",
      });
    }
    const bucket = Math.floor(Date.now() / (charter.intervalMinutes * 60_000));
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
    return {
      summary: result.deduped
        ? `工作项已存在（幂等命中 ${result.row.id}）`
        : `已创建工作项 ${result.row.id}`,
      unitUsage: matchedCount,
    };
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
  ): Promise<{ summary: string; unitUsage: number }> {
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
