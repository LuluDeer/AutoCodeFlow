import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, In, Repository, type FindOptionsWhere } from "typeorm";

import { AppError } from "../../../../common/errors/app-error";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { LeaderGateService } from "../../../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../../../common/utils/cron-guard.util";
import {
  clampPage,
  clampPageSize,
} from "../../../../common/utils/pagination-bounds.util";
import { isUniqueViolation } from "../../../../common/utils/pg-unique-violation.util";
import { AuditService } from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import { KbSource } from "../entities/kb-source.entity";
import { KbIngestService } from "../kb-ingest.service";
import {
  KbSourceSchedule,
  KB_SOURCE_SCHEDULE_INTERVAL_MAX,
  KB_SOURCE_SCHEDULE_INTERVAL_MIN,
  type KbSourceScheduleRunStatus,
} from "./entities/kb-source-schedule.entity";
import { KbSourceScheduleRun } from "./entities/kb-source-schedule-run.entity";
import { KbIngestScheduleError } from "./kb-ingest-schedule.errors";
import { CreateKbIngestScheduleDto } from "./dto/create-kb-ingest-schedule.dto";
import { UpdateKbIngestScheduleDto } from "./dto/update-kb-ingest-schedule.dto";
import {
  KbIngestScheduleListDto,
  KbIngestScheduleRunListDto,
  KbIngestScheduleRunViewDto,
  KbIngestScheduleViewDto,
  RunKbIngestScheduleResultDto,
} from "./dto/kb-ingest-schedule-view.dto";

const MINUTE_MS = 60_000;

/** 单轮 cron 认领上限（防积压一轮打爆抓取面）。 */
const DUE_CLAIM_LIMIT = 50;

/** 运行记录 / 计划 lastError 的失败原因截断长度（与来源行同口径）。 */
const ERROR_MESSAGE_MAX = 500;

/** 定时触发标记（只进日志 / 审计 detail，不落库）。 */
type RunTrigger = "manual" | "cron";

/**
 * 知识库采集定时同步服务（W7-2）。
 *
 * ## 归属口径
 * - 读面：ADMIN 看全量；非 ADMIN 只看自己创建的计划（`createdByUserId` 谓词
 *   进 SQL WHERE）。计划不存在与不可见同形 404（不泄露存在性）。
 * - 写面：创建 / 更新 / 删除 / 立即运行 / 运行记录均只允许创建者或 ADMIN；
 *   创建计划时还校验来源存在且归属当前用户（或 ADMIN），来源已存在计划 409。
 *
 * ## 到期认领（多副本安全）
 * 每分钟 `@Cron` 经 Leader 门禁 + `guardedCron` 执行：一条条件 UPDATE 子查询
 * （`FOR UPDATE SKIP LOCKED`）原子认领 `enabled = true AND "nextRunAt" <= now()`
 * 的计划，并在同一条语句里把 `nextRunAt` 推进为 `now + intervalMinutes`；
 * 并发副本不会拿到同一行。认领后逐个执行：调用 `KbIngestService.resyncById`
 * 以来源创建者身份重抓，成功 / 失败都写一条 `kb_source_schedule_runs` 并更新
 * 计划 `lastRunAt / lastStatus / lastError`；单个计划失败不影响其余计划。
 *
 * ## 失败语义
 * 手动立即运行不把抓取失败抛成 500：捕获后落一条 `status=failed` 的运行记录
 * 与计划摘要，返回 `{ run }`（HTTP 200）。cron 轮次内单个计划异常只 warn。
 */
@Injectable()
export class KbIngestScheduleService {
  private readonly logger = new Logger(KbIngestScheduleService.name);

  constructor(
    @InjectRepository(KbSourceSchedule)
    private readonly schedules: Repository<KbSourceSchedule>,
    @InjectRepository(KbSourceScheduleRun)
    private readonly runs: Repository<KbSourceScheduleRun>,
    @InjectRepository(KbSource)
    private readonly sources: Repository<KbSource>,
    private readonly ingest: KbIngestService,
    private readonly dataSource: DataSource,
    // 审计旁路：standalone 单测 / 裁剪装配没有 AuditModule 时为 null；失败不阻断业务写。
    @Optional()
    private readonly audit: AuditService | null = null,
    // LeaderGateModule 为 @Global()；standalone 装配缺席时按 Leader 行为跑（幂等认领）。
    @Optional()
    private readonly leaderGate?: LeaderGateService | null,
  ) {}

  /* ─────────────────────────── 读面 ─────────────────────────── */

  /** 分页列出可见计划（非 ADMIN 只看自己创建的；时间倒序）。 */
  async list(
    user: AuthUser,
    query: { page?: number; pageSize?: number } = {},
  ): Promise<KbIngestScheduleListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const where: FindOptionsWhere<KbSourceSchedule> = {};
    if (user.role !== UserRole.ADMIN) {
      where.createdByUserId = String(user.id);
    }

    const [rows, total] = await this.schedules.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    const sources = await this.loadSources(rows.map((row) => row.sourceId));
    return {
      items: rows.map((row) =>
        this.toView(row, sources.get(row.sourceId) ?? null),
      ),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /** 分页列出某计划的运行记录（时间倒序）；计划不可见 404。 */
  async listRuns(
    user: AuthUser,
    id: string,
    query: { page?: number; pageSize?: number } = {},
  ): Promise<KbIngestScheduleRunListDto> {
    const schedule = await this.loadOwned(user, id);
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const [rows, total] = await this.runs.findAndCount({
      where: { scheduleId: schedule.id },
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      items: rows.map((row) => this.toRunView(row)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /* ─────────────────────────── 写面 ─────────────────────────── */

  /** 创建计划：校验来源归属与唯一性，`nextRunAt = now + intervalMinutes`。 */
  async create(
    user: AuthUser,
    dto: CreateKbIngestScheduleDto,
  ): Promise<KbIngestScheduleViewDto> {
    const intervalMinutes = this.validateInterval(dto.intervalMinutes);
    const source = await this.sources.findOne({ where: { id: dto.sourceId } });
    if (!source) {
      throw new KbIngestScheduleError("KB_INGEST_SCHEDULE_SOURCE_NOT_FOUND", {
        id: dto.sourceId,
      });
    }
    if (
      user.role !== UserRole.ADMIN &&
      source.createdByUserId !== String(user.id)
    ) {
      throw new KbIngestScheduleError("KB_INGEST_SCHEDULE_FORBIDDEN", {
        id: dto.sourceId,
      });
    }

    const existing = await this.schedules.findOne({
      where: { sourceId: dto.sourceId },
    });
    if (existing) {
      throw new KbIngestScheduleError("KB_INGEST_SCHEDULE_DUPLICATE", {
        sourceId: dto.sourceId,
      });
    }

    const now = new Date();
    const nextRunAt = new Date(now.getTime() + intervalMinutes * MINUTE_MS);
    let saved: KbSourceSchedule;
    try {
      saved = await this.schedules.save(
        this.schedules.create({
          sourceId: dto.sourceId,
          intervalMinutes,
          enabled: dto.enabled ?? true,
          nextRunAt,
          lastRunAt: null,
          lastStatus: null,
          lastError: null,
          createdByUserId: String(user.id),
        }),
      );
    } catch (err: unknown) {
      // 并发创建同一来源的计划：唯一索引抢先，统一归因为 409。
      if (isUniqueViolation(err)) {
        throw new KbIngestScheduleError("KB_INGEST_SCHEDULE_DUPLICATE", {
          sourceId: dto.sourceId,
        });
      }
      throw err;
    }

    await this.writeAudit(user, "kb_ingest_schedule.create", saved.id, {
      sourceId: saved.sourceId,
      intervalMinutes: saved.intervalMinutes,
      enabled: saved.enabled,
      nextRunAt: saved.nextRunAt,
    });
    return this.toView(saved, source);
  }

  /** 更新间隔 / 启停 / 显式下次运行时间；重新开启且已过期时重算 nextRunAt。 */
  async update(
    user: AuthUser,
    id: string,
    dto: UpdateKbIngestScheduleDto,
  ): Promise<KbIngestScheduleViewDto> {
    const row = await this.loadOwned(user, id);
    const now = new Date();
    const patch: Partial<KbSourceSchedule> = {};
    let intervalMinutes = row.intervalMinutes;

    if (dto.intervalMinutes !== undefined) {
      intervalMinutes = this.validateInterval(dto.intervalMinutes);
      patch.intervalMinutes = intervalMinutes;
    }
    if (dto.enabled !== undefined) {
      patch.enabled = dto.enabled;
    }
    if (dto.nextRunAt !== undefined) {
      const parsed = new Date(dto.nextRunAt);
      if (Number.isNaN(parsed.getTime())) {
        throw new AppError("INVALID_VALUE_FORMAT");
      }
      patch.nextRunAt = parsed;
    } else if (
      dto.enabled === true &&
      !row.enabled &&
      row.nextRunAt.getTime() <= now.getTime()
    ) {
      // 停用期间 nextRunAt 可能早已过期；重新开启时从当前时刻起算下一个周期。
      patch.nextRunAt = new Date(now.getTime() + intervalMinutes * MINUTE_MS);
    }

    if (Object.keys(patch).length === 0) {
      return this.toView(row, await this.loadSource(row.sourceId));
    }

    patch.updatedAt = now;
    await this.schedules.update(
      { id: row.id, createdByUserId: row.createdByUserId },
      patch,
    );
    const updated = await this.schedules.findOne({ where: { id: row.id } });
    if (!updated) {
      throw new KbIngestScheduleError("KB_INGEST_SCHEDULE_NOT_FOUND", {
        id: row.id,
      });
    }
    await this.writeAudit(user, "kb_ingest_schedule.update", updated.id, {
      fields: Object.keys(dto),
      intervalMinutes: updated.intervalMinutes,
      enabled: updated.enabled,
      nextRunAt: updated.nextRunAt,
    });
    return this.toView(updated, await this.loadSource(updated.sourceId));
  }

  /** 删除计划及其运行记录（事务）；不可见 404。 */
  async remove(user: AuthUser, id: string): Promise<void> {
    const row = await this.loadOwned(user, id);
    await this.dataSource.transaction(async (manager) => {
      await manager
        .getRepository(KbSourceScheduleRun)
        .delete({ scheduleId: row.id });
      await manager.getRepository(KbSourceSchedule).delete({ id: row.id });
    });
    await this.writeAudit(user, "kb_ingest_schedule.delete", row.id, {
      sourceId: row.sourceId,
      intervalMinutes: row.intervalMinutes,
    });
  }

  /**
   * 立即运行一次：成功 / 失败都写运行记录并更新计划摘要，返回 `{ run }`。
   * 抓取失败不向上抛（页面可看到 failed 状态与 errorMessage）。
   */
  async runNow(
    user: AuthUser,
    id: string,
  ): Promise<RunKbIngestScheduleResultDto> {
    const row = await this.loadOwned(user, id);
    const run = await this.executeRun(row, "manual");
    await this.writeAudit(user, "kb_ingest_schedule.run", row.id, {
      runId: run.id,
      sourceId: row.sourceId,
      status: run.status,
      documentsUpserted: run.documentsUpserted,
      trigger: "manual",
    });
    return { run: this.toRunView(run) };
  }

  /* ─────────────────────── 到期调度（cron） ─────────────────────── */

  /** 每分钟一轮：Leader 门禁 + 异常闸；轮次内不抛未处理 rejection。 */
  @Cron("* * * * *")
  async scheduledTick(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) {
      this.logger.debug("kb ingest schedule tick skipped: not the cron leader");
      return;
    }
    await guardedCron("kb-ingest-schedule.tick", this.logger, () =>
      this.runDueSchedules(new Date()),
    );
  }

  /**
   * 扫描并执行到期的启用计划（抽离便于单测；返回本轮执行条数）。
   *
   * 认领由单条条件 UPDATE 完成（原子推进 nextRunAt），认领后的执行逐个隔离，
   * 单个计划失败不影响其他计划。
   */
  async runDueSchedules(now: Date = new Date()): Promise<number> {
    const claimed = await this.claimDueSchedules(now);
    let executed = 0;
    for (const schedule of claimed) {
      try {
        const run = await this.executeRun(schedule, "cron");
        await this.writeAudit(null, "kb_ingest_schedule.run", schedule.id, {
          runId: run.id,
          sourceId: schedule.sourceId,
          status: run.status,
          documentsUpserted: run.documentsUpserted,
          trigger: "cron",
        });
        executed += 1;
      } catch (err: unknown) {
        this.logger.warn(
          `kb ingest schedule ${schedule.id} tick failed: ${this.errorText(err)}`,
        );
      }
    }
    return executed;
  }

  /**
   * 原子认领到期计划：单条 UPDATE 子查询 + `FOR UPDATE SKIP LOCKED`，同时把
   * `nextRunAt` 推进到 `now + intervalMinutes`。并发副本不会认领同一行。
   */
  private async claimDueSchedules(now: Date): Promise<KbSourceSchedule[]> {
    // TypeORM Repository.query 对 UPDATE ... RETURNING 返回 `[rows, rowCount]`
    // 元组（pg 驱动 QueryResult 形态），不是直接的行数组。取首元素才得到真实
    // KbSourceSchedule[]；否则 runDueSchedules 会把 [rows, rowCount] 当两条
    // schedule 执行，nextRunAt 被推进却写不出任何运行记录（真 PG 实测抓出）。
    const result = await this.schedules.query(
      `UPDATE "kb_source_schedules" AS s
          SET "nextRunAt" = $1::timestamptz + (s."intervalMinutes" * interval '1 minute'),
              "updatedAt" = now()
        WHERE s."id" IN (
          SELECT "id" FROM "kb_source_schedules"
           WHERE "enabled" = true AND "nextRunAt" <= $1::timestamptz
           ORDER BY "nextRunAt" ASC
           LIMIT $2
           FOR UPDATE SKIP LOCKED
        )
        RETURNING s.*`,
      [now, DUE_CLAIM_LIMIT],
    );
    const rows =
      Array.isArray(result) && Array.isArray(result[0])
        ? (result[0] as KbSourceSchedule[])
        : (result as KbSourceSchedule[] | null);
    return rows ?? [];
  }

  /** 执行一次重同步：调用采集服务的系统入口，成功 / 失败都落运行记录。 */
  private async executeRun(
    schedule: KbSourceSchedule,
    trigger: RunTrigger,
  ): Promise<KbSourceScheduleRun> {
    const startedAt = new Date();
    let status: KbSourceScheduleRunStatus = "ok";
    let documentsUpserted = 0;
    let errorMessage: string | null = null;

    try {
      const outcome = await this.ingest.resyncById(schedule.sourceId);
      documentsUpserted =
        Number.isFinite(outcome?.documentsUpserted) &&
        outcome.documentsUpserted > 0
          ? outcome.documentsUpserted
          : 0;
    } catch (err: unknown) {
      status = "failed";
      errorMessage = this.errorText(err);
      this.logger.warn(
        `kb ingest schedule ${schedule.id} (${trigger}) run failed: ${errorMessage}`,
      );
    }

    const finishedAt = new Date();
    const trimmedError = errorMessage
      ? errorMessage.slice(0, ERROR_MESSAGE_MAX)
      : null;
    const run = await this.runs.save(
      this.runs.create({
        scheduleId: schedule.id,
        sourceId: schedule.sourceId,
        status,
        startedAt,
        finishedAt,
        documentsUpserted,
        errorMessage: trimmedError,
      }),
    );
    await this.schedules.update(
      { id: schedule.id, sourceId: schedule.sourceId },
      {
        lastRunAt: finishedAt,
        lastStatus: status,
        lastError: trimmedError,
        updatedAt: finishedAt,
      },
    );
    return run;
  }

  /* ─────────────────────────── 内部 ─────────────────────────── */

  /** 按 id + 归属取计划；不存在 / 非创建者（非 ADMIN）一律 404。 */
  private async loadOwned(
    user: AuthUser,
    id: string,
  ): Promise<KbSourceSchedule> {
    const row = await this.schedules.findOne({ where: { id } });
    if (!row) {
      throw new KbIngestScheduleError("KB_INGEST_SCHEDULE_NOT_FOUND", { id });
    }
    if (
      user.role !== UserRole.ADMIN &&
      row.createdByUserId !== String(user.id)
    ) {
      throw new KbIngestScheduleError("KB_INGEST_SCHEDULE_NOT_FOUND", { id });
    }
    return row;
  }

  private validateInterval(raw: number): number {
    if (
      !Number.isInteger(raw) ||
      raw < KB_SOURCE_SCHEDULE_INTERVAL_MIN ||
      raw > KB_SOURCE_SCHEDULE_INTERVAL_MAX
    ) {
      throw new KbIngestScheduleError("KB_INGEST_SCHEDULE_INVALID_INTERVAL", {
        min: KB_SOURCE_SCHEDULE_INTERVAL_MIN,
        max: KB_SOURCE_SCHEDULE_INTERVAL_MAX,
      });
    }
    return raw;
  }

  private async loadSource(sourceId: string): Promise<KbSource | null> {
    return this.sources.findOne({ where: { id: sourceId } });
  }

  private async loadSources(
    sourceIds: string[],
  ): Promise<Map<string, KbSource>> {
    const unique = [...new Set(sourceIds)];
    if (unique.length === 0) return new Map();
    const rows = await this.sources.find({ where: { id: In(unique) } });
    return new Map(rows.map((row) => [row.id, row]));
  }

  private errorText(err: unknown): string {
    if (err instanceof Error) return err.message || err.name;
    return String(err);
  }

  private toView(
    row: KbSourceSchedule,
    source: KbSource | null,
  ): KbIngestScheduleViewDto {
    return {
      id: row.id,
      sourceId: row.sourceId,
      sourceUrl: source?.url ?? null,
      sourceTitle: source?.title ?? null,
      intervalMinutes: row.intervalMinutes,
      enabled: row.enabled,
      nextRunAt: row.nextRunAt,
      lastRunAt: row.lastRunAt ?? null,
      lastStatus: row.lastStatus ?? null,
      lastError: row.lastError ?? null,
      createdByUserId: row.createdByUserId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toRunView(row: KbSourceScheduleRun): KbIngestScheduleRunViewDto {
    return {
      id: row.id,
      scheduleId: row.scheduleId,
      sourceId: row.sourceId,
      status: row.status,
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
      documentsUpserted: row.documentsUpserted,
      errorMessage: row.errorMessage ?? null,
      createdAt: row.createdAt,
    };
  }

  private async writeAudit(
    user: AuthUser | null,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "kb_ingest_schedule",
        resourceId,
        detail,
        ...(user
          ? { userId: user.id, username: user.username }
          : { username: "system" }),
      });
    } catch (err: unknown) {
      this.logger.warn(
        `audit ${action} failed (fail-open): ${this.errorText(err)}`,
      );
    }
  }
}
