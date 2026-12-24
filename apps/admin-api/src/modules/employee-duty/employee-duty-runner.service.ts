import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { DataSource, Repository } from "typeorm";

import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../common/utils/cron-guard.util";
import { UserNotificationService } from "../user-notification/user-notification.service";
import { OncallService } from "../oncall/oncall.service";
import { WorkItemService } from "../employee/objects/work-item.service";
import {
  DUTY_ACTION_TYPES,
  DUTY_NOTIFICATION_KIND,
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
  ) {}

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
    for (const charter of charters) {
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

    // ── 冷却门控 ──────────────────────────────────────────────────────────────
    if (this.inCooldown(charter, now)) {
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
        await this.touchLastRun(charter, now);
        const run = await this.runRepo.findOne({ where: { id: runId } });
        return { run: run!, claimed: true };
      }

      const actionSummary = await this.executeAction(
        charter,
        matches.length,
        runId,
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
      await this.touchLastRun(charter, now);
      const run = await this.runRepo.findOne({ where: { id: runId } });
      return { run: run!, claimed: true };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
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

  /** 是否处于冷却窗口内。 */
  private inCooldown(charter: EmployeeDutyCharter, now: Date): boolean {
    if (!charter.lastRunAt) return false;
    const elapsed = now.getTime() - new Date(charter.lastRunAt).getTime();
    return elapsed < charter.cooldownMinutes * 60_000;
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

  /** 回写最近运行时刻（CAS 谓词带 version，非单键 update）。 */
  private async touchLastRun(
    charter: EmployeeDutyCharter,
    now: Date,
  ): Promise<void> {
    await this.charterRepo.update(
      { id: charter.id, version: charter.version },
      { lastRunAt: now },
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
        throw new EmployeeDutyError("EMPLOYEE_DUTY_ACTION_UNSUPPORTED", {
          actionType: "run_skill",
        });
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
}
