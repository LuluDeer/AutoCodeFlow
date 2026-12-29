import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { FindOptionsWhere, Repository } from "typeorm";

import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../common/utils/cron-guard.util";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  PersonalAutomation,
  type PersonalAutomationTriggerConfig,
} from "./entities/personal-automation.entity";
import {
  PersonalAutomationSchedule,
  type PersonalAutomationScheduleRunStatus,
} from "./entities/personal-automation-schedule.entity";
import { PersonalAutomationsService } from "./personal-automations.service";
import { PersonalAutomationEmployeeSessionService } from "./personal-automation-employee-session.service";
import { PersonalAutomationScheduleError } from "./personal-automation-schedule.errors";
import {
  computeNextCronRun,
  isValidCron5Field,
} from "./personal-automation-schedule.cron";
import {
  PersonalAutomationScheduleListDto,
  PersonalAutomationScheduleViewDto,
  RunPersonalAutomationScheduleResultDto,
} from "./dto/personal-automation-schedule.dto";

/** 单轮 cron 认领上限（防积压一轮打爆规则执行面）。 */
const DUE_CLAIM_LIMIT = 50;

/** 计划 lastError 的失败原因截断长度。 */
const ERROR_MESSAGE_MAX = 500;

/** 认领行附带原定到期时刻（CTE `dueAt`），供员工会话回流的漏送期限判定。 */
type ClaimedSchedule = PersonalAutomationSchedule & { dueAt?: Date };

/**
 * Wave 10 (R47)：个人自动化 `triggerType='schedule'` 真调度服务。
 *
 * ## 同步时机（低耦合轮询，零改动规则写路径）
 *
 * 不改动 `PersonalAutomationsService` 的 create / update / toggle / remove：
 * 每分钟 `@Cron` 先 `syncAll()` 直接比对 `personal_automations` 表与计划表
 * （按 `triggerType='schedule'` 扫描），按 `automationId` 唯一 upsert / 删除，
 * 再执行 `runDue(now)`。好处是规则写路径完全不变、即使进程重启或漏掉事件，
 * 下一拍也会自愈收敛；代价是计划生效有 ≤ 1 分钟延迟（与 cron 本身分钟粒度一致）。
 *
 * ## 到期认领（多副本安全）
 *
 * `runDue(now)` 先 `syncAll(now)` 收敛计划，再在**单条 SQL** 里用
 * `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED) RETURNING s.*`
 * 原子认领 `enabled=true AND "nextRunAt" <= now` 的行。由于每条计划的 cron
 * 不同，SQL 先以 `"nextRunAt" = now()` 占位推进（保证该行本周期内不再被认领），
 * 返回行后立即用 `computeNextCronRun(cron, now)` 写精确下次落点；并发副本因
 * SKIP LOCKED 不会拿到同一行。TypeORM `Repository.query` 对
 * `UPDATE ... RETURNING` 返回 `[rows, rowCount]` 元组，取 `result[0]`。
 *
 * 认领后逐个调用 `PersonalAutomationsService.dispatchEvent(ownerUserId,
 * "schedule", { source: "cron", automationId, cron })`，写
 * `lastRunAt / lastStatus / lastError`；单条失败不影响其他，返回执行条数。
 *
 * 手动 `POST /personal-automation-schedules/:id/run` 走同一执行路径，但以
 * 单条条件 UPDATE + `FOR UPDATE SKIP LOCKED` 认领，避免与 cron 轮次撞车。
 *
 * ## 归属口径
 *
 * 计划列表与手动运行按 `ownerUserId = String(user.id)` 隔离；计划不存在与
 * 非本人一律 404（不泄露存在性）。
 */
@Injectable()
export class PersonalAutomationScheduleService {
  private readonly logger = new Logger(PersonalAutomationScheduleService.name);

  constructor(
    @InjectRepository(PersonalAutomationSchedule)
    private readonly schedules: Repository<PersonalAutomationSchedule>,
    @InjectRepository(PersonalAutomation)
    private readonly automations: Repository<PersonalAutomation>,
    private readonly personalAutomations: PersonalAutomationsService,
    // LeaderGateModule 为 @Global()；standalone 装配缺席时按 Leader 行为跑（幂等认领）。
    @Optional()
    private readonly leaderGate?: LeaderGateService | null,
    // 员工会话定时回流协作者（同模块 provider；缺席时绑定会话的规则按 failed 摘要落账）。
    @Optional()
    private readonly employeeSessions?: PersonalAutomationEmployeeSessionService | null,
  ) {}

  /* ─────────────────────────── 读面 ─────────────────────────── */

  /** 分页列出当前用户的调度计划（创建时间倒序）。 */
  async list(
    user: AuthUser,
    query: { page?: number; pageSize?: number } = {},
  ): Promise<PersonalAutomationScheduleListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const where: FindOptionsWhere<PersonalAutomationSchedule> = {
      ownerUserId: String(user.id),
    };
    const [rows, total] = await this.schedules.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      items: rows.map((row) => this.toView(row)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /* ─────────────────────────── 同步 ─────────────────────────── */

  /**
   * 单条规则同步：schedule 且 enabled 时校验 5 字段 cron 并 upsert 计划；
   * 非 schedule / 禁用时删除计划（清理残留）。
   *
   * 已有计划且 cron 未变、未过期时保持不变（避免每分钟无谓刷新 nextRunAt）。
   */
  async syncForAutomation(
    automation: PersonalAutomation,
    now: Date = new Date(),
  ): Promise<PersonalAutomationSchedule | null> {
    if (automation.triggerType !== "schedule" || !automation.enabled) {
      await this.schedules.delete({ automationId: automation.id });
      return null;
    }
    const cron = (
      automation.triggerConfig as PersonalAutomationTriggerConfig | null
    )?.cron;
    if (!isValidCron5Field(cron)) {
      throw new PersonalAutomationScheduleError(
        "PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON",
      );
    }
    const validCron = cron as string;

    const existing = await this.schedules.findOne({
      where: { automationId: automation.id },
    });
    if (existing) {
      const cronChanged = existing.cron !== validCron;
      const expired = existing.nextRunAt.getTime() <= now.getTime();
      if (
        !cronChanged &&
        !expired &&
        existing.ownerUserId === automation.ownerUserId &&
        existing.enabled
      ) {
        return existing;
      }
      const from = cronChanged
        ? now
        : new Date(existing.nextRunAt.getTime() - 60_000);
      const nextRunAt = computeNextCronRun(validCron, from);
      if (!nextRunAt) {
        throw new PersonalAutomationScheduleError(
          "PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON",
        );
      }
      // adr-026-exempt: syncAll 由单 Leader 每分钟串行执行，按 uniqueness 收敛计划，无跨状态机竞争；cron/nextRunAt 为管理配置非终态。
      await this.schedules.update(
        { id: existing.id },
        {
          ownerUserId: automation.ownerUserId,
          cron: validCron,
          enabled: true,
          nextRunAt,
          updatedAt: now,
        },
      );
      return this.schedules.findOne({ where: { id: existing.id } });
    }

    const nextRunAt = computeNextCronRun(validCron, now);
    if (!nextRunAt) {
      throw new PersonalAutomationScheduleError(
        "PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON",
      );
    }
    // 唯一索引按 automationId 幂等：并发两拍同时同步不产生重复计划。
    await this.schedules.upsert(
      this.schedules.create({
        automationId: automation.id,
        ownerUserId: automation.ownerUserId,
        cron: validCron,
        enabled: true,
        nextRunAt,
        lastRunAt: null,
        lastStatus: null,
        lastError: null,
      }),
      ["automationId"],
    );
    return this.schedules.findOne({ where: { automationId: automation.id } });
  }

  /**
   * 按规则 id 即时物化 / 清理计划（规则写路径 best-effort 调用）。
   *
   * 为什么需要：`syncAll` 只在每分钟 cron 拍上收敛，规则创建/启停后页面要等
   * ≤ 1 分钟才看得到计划，用户体验上等于「保存了但没生效」。规则写成功后按 id
   * 立即同步一次，失败由调用方吞掉（下一拍 cron 自愈），不改变原端点成功语义。
   */
  async syncByAutomationId(
    automationId: string,
    now: Date = new Date(),
  ): Promise<void> {
    const rule = await this.automations.findOne({
      where: { id: automationId },
    });
    if (!rule) {
      await this.schedules.delete({ automationId });
      return;
    }
    await this.syncForAutomation(rule, now);
  }

  /** 全量比对 `personal_automations` 与计划表，清理孤儿并补齐缺失 / 变更。 */
  async syncAll(now: Date = new Date()): Promise<void> {
    const rules = await this.automations.find({
      where: { triggerType: "schedule" },
    });
    const expected = new Map<string, PersonalAutomation>();
    for (const rule of rules) {
      if (rule.enabled && isValidCron5Field(rule.triggerConfig?.cron)) {
        expected.set(rule.id, rule);
      }
    }

    const existing = await this.schedules.find();
    const syncedIds = new Set<string>();
    for (const row of existing) {
      const rule = expected.get(row.automationId);
      if (!rule) {
        await this.schedules.delete({ id: row.id });
        continue;
      }
      syncedIds.add(rule.id);
      const cron = rule.triggerConfig.cron as string;
      const cronChanged = row.cron !== cron;
      const stale =
        cronChanged ||
        !row.enabled ||
        row.ownerUserId !== rule.ownerUserId ||
        row.nextRunAt.getTime() <= now.getTime();
      if (!stale) continue;
      const from = cronChanged
        ? now
        : new Date(row.nextRunAt.getTime() - 60_000);
      const nextRunAt = computeNextCronRun(cron, from);
      if (!nextRunAt) continue;
      // adr-026-exempt: syncAll 由单 Leader 每分钟串行执行，此处收敛启用的计划配置，无终态竞争。
      await this.schedules.update(
        { id: row.id },
        {
          ownerUserId: rule.ownerUserId,
          cron,
          enabled: true,
          nextRunAt,
          updatedAt: now,
        },
      );
    }

    for (const rule of expected.values()) {
      if (syncedIds.has(rule.id)) continue;
      const nextRunAt = computeNextCronRun(
        rule.triggerConfig.cron as string,
        now,
      );
      if (!nextRunAt) continue;
      await this.schedules.upsert(
        this.schedules.create({
          automationId: rule.id,
          ownerUserId: rule.ownerUserId,
          cron: rule.triggerConfig.cron as string,
          enabled: true,
          nextRunAt,
          lastRunAt: null,
          lastStatus: null,
          lastError: null,
        }),
        ["automationId"],
      );
    }
  }

  /* ─────────────────────────── 调度（cron） ─────────────────────────── */

  /** 每分钟一拍：Leader 门禁 + guardedCron 异常闸。 */
  @Cron("* * * * *")
  async scheduledTick(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) {
      this.logger.debug(
        "personal automation schedule tick skipped: not the cron leader",
      );
      return;
    }
    await guardedCron("personal-automation-schedule.tick", this.logger, () =>
      this.runDue(new Date()),
    );
  }

  /**
   * 同步计划 + 认领并执行到期计划（抽离便于单测；返回本轮执行条数）。
   * 单条执行异常只记 `failed` 摘要并 warn，不影响其余计划。
   */
  async runDue(now: Date = new Date()): Promise<number> {
    await this.syncAll(now);
    const claimed = await this.claimDueSchedules(now);
    let executed = 0;
    for (const row of claimed) {
      const dueAt = row.dueAt instanceof Date ? row.dueAt : now;
      await this.execute(row, "cron", dueAt, now);
      executed += 1;
    }
    return executed;
  }

  /**
   * 原子认领到期计划：单条 UPDATE 子查询 + `FOR UPDATE SKIP LOCKED`，
   * 先用 `now()` 占位推进 `nextRunAt` 保证该行本周期不再被认领；返回行后
   * 立即按各自 cron 写精确下次落点。
   *
   * TypeORM `Repository.query` 对 UPDATE ... RETURNING 返回 `[rows, rowCount]`
   * 元组（pg 驱动 QueryResult 形态），取首元素才得到真实行数组。
   */
  private async claimDueSchedules(now: Date): Promise<ClaimedSchedule[]> {
    const result = await this.schedules.query(
      `WITH "due" AS (
          SELECT "id", "nextRunAt" AS "dueAt"
            FROM "personal_automation_schedules"
           WHERE "enabled" = true AND "nextRunAt" <= $1::timestamptz
           ORDER BY "nextRunAt" ASC
           LIMIT $2
           FOR UPDATE SKIP LOCKED
        )
        UPDATE "personal_automation_schedules" AS s
           SET "nextRunAt" = $1::timestamptz,
               "updatedAt" = now()
          FROM "due"
         WHERE s."id" = "due"."id"
        RETURNING s.*, "due"."dueAt" AS "dueAt"`,
      [now, DUE_CLAIM_LIMIT],
    );
    const rows = this.rowsOf(result) as ClaimedSchedule[];
    for (const row of rows) {
      // 真 PG 的 RETURNING 带原到期时刻；内存替身没带时按「现在到期」处理。
      const rawDueAt = row.dueAt;
      row.dueAt =
        rawDueAt instanceof Date
          ? rawDueAt
          : rawDueAt
            ? new Date(rawDueAt)
            : now;
      const next = computeNextCronRun(row.cron, now);
      if (next) {
        // adr-026-exempt: nextRunAt 已由上面 FOR UPDATE SKIP LOCKED 条件认领占位，此处回写精确下次落点。
        await this.schedules.update(
          { id: row.id },
          { nextRunAt: next, updatedAt: now },
        );
        row.nextRunAt = next;
      }
    }
    return rows;
  }

  /** 兼容 pg QueryResult 元组 `[rows, rowCount]` 与裸行数组两种返回形态。 */
  private rowsOf(result: unknown): PersonalAutomationSchedule[] {
    if (Array.isArray(result) && Array.isArray(result[0])) {
      return (result[0] as PersonalAutomationSchedule[]) ?? [];
    }
    return (result as PersonalAutomationSchedule[] | null) ?? [];
  }

  /* ─────────────────────────── 手动立即运行 ─────────────────────────── */

  /** 立即运行一次：本人隔离 404，原子认领单条并推进 nextRunAt。 */
  async runNow(
    user: AuthUser,
    id: string,
  ): Promise<RunPersonalAutomationScheduleResultDto> {
    const row = await this.loadOwned(String(user.id), id);
    if (!row.enabled) {
      throw new PersonalAutomationScheduleError(
        "PERSONAL_AUTOMATION_SCHEDULE_INVALID_STATE",
      );
    }
    const now = new Date();
    const nextRunAt = computeNextCronRun(row.cron, now);
    if (!nextRunAt) {
      throw new PersonalAutomationScheduleError(
        "PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON",
      );
    }
    // 乐观条件 UPDATE + RETURNING：手动运行**不要求计划已到期**（否则 */5 计划
    // 只有在 1 分钟窗口内才允许手动触发），但用加载时读到的行版本 `xmin` 做
    // 版本校验——并发手动点击或与 cron 轮次撞车时，只有一方能拿到该行，另一方
    // 409 让前端刷新后重试。用系统列 xmin 而不是 updatedAt：PG timestamptz 是
    // 微秒精度，node-postgres 解析成 JS Date 只有毫秒，等值比较会恒不命中。
    const result = await this.schedules.query(
      `UPDATE "personal_automation_schedules" AS s
          SET "nextRunAt" = $2,
              "updatedAt" = now()
        WHERE s."id" = $1
          AND s."enabled" = true
          AND s.xmin::text = $3
        RETURNING s.*`,
      [row.id, nextRunAt, row.rowVersion],
    );
    const claimed = this.rowsOf(result)[0];
    if (!claimed) {
      throw new PersonalAutomationScheduleError(
        "PERSONAL_AUTOMATION_SCHEDULE_INVALID_STATE",
      );
    }
    const outcome = await this.execute(claimed, "manual");
    return {
      schedule: this.toView(outcome.row),
      status: outcome.status,
      lastError: outcome.error,
      matched: outcome.matched,
    };
  }

  /* ─────────────────────────── 内部 ─────────────────────────── */

  private async execute(
    schedule: PersonalAutomationSchedule,
    trigger: "cron" | "manual",
    dueAt: Date = new Date(),
    tickNow: Date = new Date(),
  ): Promise<{
    row: PersonalAutomationSchedule;
    status: PersonalAutomationScheduleRunStatus;
    error: string | null;
    matched: number;
  }> {
    const finishedAt = new Date();
    let status: PersonalAutomationScheduleRunStatus = "ok";
    let errorMessage: string | null = null;
    let matched = 0;
    try {
      const rule = await this.automations.findOne({
        where: { id: schedule.automationId },
      });
      if (rule && rule.employeeSessionId) {
        // Wave 59：员工会话定时 —— 到期回流原会话，不新建会话、不走动作分发。
        if (!this.employeeSessions) {
          status = "failed";
          errorMessage = "failed: 员工会话投递服务不可用，未回流投递";
        } else {
          const outcome = await this.employeeSessions.deliverDue({
            automation: rule,
            schedule,
            trigger,
            dueAt,
            now: tickNow,
          });
          status = outcome.status;
          errorMessage = outcome.error;
          matched = outcome.matched;
        }
      } else {
        const result = await this.personalAutomations.dispatchEvent(
          schedule.ownerUserId,
          "schedule",
          {
            source: trigger === "manual" ? "manual" : "cron",
            automationId: schedule.automationId,
            cron: schedule.cron,
          },
        );
        matched = result?.matched ?? 0;
      }
    } catch (err: unknown) {
      status = "failed";
      errorMessage = this.errorText(err);
      this.logger.warn(
        `personal automation schedule ${schedule.id} (${trigger}) failed: ${errorMessage}`,
      );
    }
    const trimmed = errorMessage
      ? errorMessage.slice(0, ERROR_MESSAGE_MAX)
      : null;
    // adr-026-exempt: 运行摘要只读一次执行结果，single-owner 写 lastRunAt/lastStatus，不参与状态迁移竞争。
    await this.schedules.update(
      { id: schedule.id },
      {
        lastRunAt: finishedAt,
        lastStatus: status,
        lastError: trimmed,
        updatedAt: finishedAt,
      },
    );
    return {
      row: {
        ...schedule,
        lastRunAt: finishedAt,
        lastStatus: status,
        lastError: trimmed,
        updatedAt: finishedAt,
      },
      status,
      error: trimmed,
      matched,
    };
  }

  /**
   * 按 id + 归属取计划；不存在 / 非本人一律 404。
   *
   * 同时读出 PG 系统列 `xmin` 作为行版本，供 `runNow` 的乐观认领使用。
   * `Repository.query` 对 SELECT 直接返回行数组；仍走 `rowsOf` 兼容两种形态。
   */
  private async loadOwned(
    ownerUserId: string,
    id: string,
  ): Promise<PersonalAutomationSchedule & { rowVersion: string }> {
    const result = await this.schedules.query(
      `SELECT s.*, s.xmin::text AS "rowVersion"
         FROM "personal_automation_schedules" AS s
        WHERE s."id" = $1 AND s."ownerUserId" = $2`,
      [id, ownerUserId],
    );
    const row = this.rowsOf(result)[0] as
      (PersonalAutomationSchedule & { rowVersion: string }) | undefined;
    if (!row) {
      throw new PersonalAutomationScheduleError(
        "PERSONAL_AUTOMATION_SCHEDULE_NOT_FOUND",
      );
    }
    return row;
  }

  private errorText(err: unknown): string {
    return err instanceof Error ? err.message || err.name : String(err);
  }

  private toView(
    row: PersonalAutomationSchedule,
  ): PersonalAutomationScheduleViewDto {
    return {
      id: row.id,
      automationId: row.automationId,
      ownerUserId: row.ownerUserId,
      cron: row.cron,
      enabled: row.enabled,
      nextRunAt: row.nextRunAt,
      lastRunAt: row.lastRunAt ?? null,
      lastStatus: row.lastStatus ?? null,
      lastError: row.lastError ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
