// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 985 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { randomUUID } from "node:crypto";

import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import {
  type RequestUser,
  isApiKeyUser,
} from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import { DEFAULT_PROJECT_ID } from "../project/project.entity";
import { isValidTimeZone } from "../task/maintenance-window.util";
import { TaskStatus, TaskTriggerType } from "../task/entities/task.entity";
import { UserRole } from "../users/entities/user.entity";
import type {
  ActiveWindowEvaluationDto,
  ConflictPreviewResponseDto,
  DeleteMaintenanceWindowResponseDto,
  ImpactHorizonSummaryDto,
  MaintenanceCalendarResponseDto,
  MaintenanceWindowListResponseDto,
  MaintenanceWindowResponseDto,
  WindowImpactResponseDto,
} from "./dto/maintenance-window-response.dto";
import {
  type CandidateMaintenanceWindowDto,
  type ConflictPreviewRequestDto,
  type CreateMaintenanceWindowDto,
  type ListMaintenanceWindowsQueryDto,
  MAX_CALENDAR_RANGE_DAYS,
  MAX_WINDOW_DURATION_MINUTES,
  type MaintenanceCalendarQueryDto,
  type UpdateMaintenanceWindowDto,
  type WindowImpactRequestDto,
} from "./dto/maintenance-window-write.dto";
import {
  MaintenanceWindow,
  MaintenanceWindowMode,
  MaintenanceWindowScheduleType,
} from "./entities/maintenance-window.entity";
import {
  type MaintenanceWindowSpec,
  type ScheduledTaskSpec,
  analyzeScheduleCollisions,
  evaluateWindowsAt,
  normalizeTags,
  parseMaintenanceCron,
  parseSimpleArrayTags,
} from "./maintenance-window-schedule.util";
import { MaintenanceWindowErrors } from "./maintenance-windows.errors";

const MS_PER_DAY = 86_400_000;
const DEFAULT_CALENDAR_DAYS = 7;
const MAX_SCANNED_TASKS = 5_000;
const MAX_CALENDAR_RANGE_MS = MAX_CALENDAR_RANGE_DAYS * MS_PER_DAY;
const DRAFT_WINDOW_ID = "draft";

interface ActorContext {
  id: number;
  username: string;
  isAdmin: boolean;
}

interface RawScheduledTaskRow {
  id: string;
  name: string;
  projectId: string | null;
  triggerType: string;
  cronExpression: string | null;
  fixedRate: number | string | null;
  timezone: string | null;
  lastTriggerTime: Date | string | null;
  executorTags: string | string[] | null;
  executorAffinityTags: string | string[] | null;
}

interface ValidatedScheduleFields {
  scheduleType: MaintenanceWindowScheduleType;
  timezone: string;
  startsAt: Date | null;
  endsAt: Date | null;
  cronExpr: string | null;
  durationMinutes: number | null;
}

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, "\\$&");
}

function toIso(value: Date | string): string {
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function toNullableDate(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function parseIsoOrThrow(raw: string, fieldName: string): Date {
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) {
    throw MaintenanceWindowErrors.invalidSchedule(
      `${fieldName} 必须是合法的 ISO 8601 时间戳`,
    );
  }
  return d;
}

function resolveActor(
  user: RequestUser | null | undefined,
): ActorContext | null {
  if (!user) return null;
  if (isApiKeyUser(user)) {
    return {
      id: user.userId,
      username: user.keyPrefix,
      isAdmin: false,
    };
  }
  return {
    id: user.id,
    username: user.username,
    isAdmin: user.role === UserRole.ADMIN,
  };
}

function assertAdminActor(user: RequestUser | null | undefined): ActorContext {
  if (!user || isApiKeyUser(user) || user.role !== UserRole.ADMIN) {
    throw MaintenanceWindowErrors.adminOnly();
  }
  return {
    id: user.id,
    username: user.username,
    isAdmin: true,
  };
}

function validateAndNormalizeSchedule(input: {
  scheduleType?: MaintenanceWindowScheduleType;
  timezone?: string | null;
  startsAt?: string | Date | null;
  endsAt?: string | Date | null;
  cronExpr?: string | null;
  durationMinutes?: number | null;
}): ValidatedScheduleFields {
  const tz = (input.timezone ?? "UTC").trim() || "UTC";
  if (!isValidTimeZone(tz)) {
    throw MaintenanceWindowErrors.invalidSchedule(
      `timezone "${tz}" 不是合法的 IANA 时区名`,
    );
  }

  const hasStartsAt =
    input.startsAt !== undefined &&
    input.startsAt !== null &&
    String(input.startsAt).trim() !== "";
  const hasEndsAt =
    input.endsAt !== undefined &&
    input.endsAt !== null &&
    String(input.endsAt).trim() !== "";
  const hasCron =
    input.cronExpr !== undefined &&
    input.cronExpr !== null &&
    input.cronExpr.trim() !== "";
  const hasDuration =
    input.durationMinutes !== undefined && input.durationMinutes !== null;

  let scheduleType = input.scheduleType;
  if (!scheduleType) {
    const hasOneTime = hasStartsAt || hasEndsAt;
    const hasRecurring = hasCron || hasDuration;
    if (hasOneTime && hasRecurring) {
      throw MaintenanceWindowErrors.invalidSchedule(
        "不能同时混用一次性区间（startsAt/endsAt）与周期性配置（cronExpr/durationMinutes），请显式指定 scheduleType",
      );
    }
    if (hasRecurring) {
      scheduleType = MaintenanceWindowScheduleType.RECURRING;
    } else if (hasOneTime) {
      scheduleType = MaintenanceWindowScheduleType.ONE_TIME;
    } else {
      throw MaintenanceWindowErrors.invalidSchedule(
        "必须提供一次性时间区间（startsAt + endsAt）或周期性排程（cronExpr + durationMinutes）",
      );
    }
  }

  if (scheduleType === MaintenanceWindowScheduleType.ONE_TIME) {
    if (!hasStartsAt || !hasEndsAt) {
      throw MaintenanceWindowErrors.invalidSchedule(
        "one_time 维护窗口必须同时提供 startsAt 与 endsAt",
      );
    }
    const startsAt =
      input.startsAt instanceof Date
        ? input.startsAt
        : parseIsoOrThrow(String(input.startsAt), "startsAt");
    const endsAt =
      input.endsAt instanceof Date
        ? input.endsAt
        : parseIsoOrThrow(String(input.endsAt), "endsAt");
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw MaintenanceWindowErrors.invalidSchedule(
        "endsAt 必须严格晚于 startsAt",
      );
    }
    return {
      scheduleType,
      timezone: tz,
      startsAt,
      endsAt,
      cronExpr: null,
      durationMinutes: null,
    };
  }

  // recurring
  if (!hasCron) {
    throw MaintenanceWindowErrors.invalidSchedule(
      "recurring 维护窗口必须提供合法的 5 字段 cronExpr",
    );
  }
  const parsedCron = parseMaintenanceCron(input.cronExpr);
  if (!parsedCron) {
    throw MaintenanceWindowErrors.invalidSchedule(
      "cronExpr 必须是合法的 5 字段 Cron 表达式（分 时 日 月 周）",
    );
  }
  const duration = Number(input.durationMinutes);
  if (
    !hasDuration ||
    !Number.isInteger(duration) ||
    duration < 1 ||
    duration > MAX_WINDOW_DURATION_MINUTES
  ) {
    throw MaintenanceWindowErrors.invalidSchedule(
      `durationMinutes 必须是 1..${MAX_WINDOW_DURATION_MINUTES} 的整数`,
    );
  }

  return {
    scheduleType: MaintenanceWindowScheduleType.RECURRING,
    timezone: tz,
    startsAt: null,
    endsAt: null,
    cronExpr: parsedCron.canonical,
    durationMinutes: duration,
  };
}

function resolveCalendarRange(
  startRaw: string | undefined,
  endRaw: string | undefined,
  now: Date,
): { rangeStart: Date; rangeEnd: Date; rangeDays: number } {
  const rangeStart = startRaw ? new Date(startRaw) : new Date(now.getTime());
  if (Number.isNaN(rangeStart.getTime())) {
    throw MaintenanceWindowErrors.invalidRange(
      "start 必须是合法的 ISO 8601 时间",
    );
  }
  const rangeEnd = endRaw
    ? new Date(endRaw)
    : new Date(rangeStart.getTime() + DEFAULT_CALENDAR_DAYS * MS_PER_DAY);
  if (Number.isNaN(rangeEnd.getTime())) {
    throw MaintenanceWindowErrors.invalidRange(
      "end 必须是合法的 ISO 8601 时间",
    );
  }
  const spanMs = rangeEnd.getTime() - rangeStart.getTime();
  if (spanMs <= 0) {
    throw MaintenanceWindowErrors.invalidRange("end 必须严格晚于 start");
  }
  if (spanMs > MAX_CALENDAR_RANGE_MS) {
    throw MaintenanceWindowErrors.invalidRange(
      `查询时间跨度不能超过 ${MAX_CALENDAR_RANGE_DAYS} 天`,
    );
  }
  const rangeDays = Math.round((spanMs / MS_PER_DAY) * 100) / 100;
  return { rangeStart, rangeEnd, rangeDays };
}

function toWindowSpec(row: MaintenanceWindow): MaintenanceWindowSpec {
  return {
    id: row.id,
    name: row.name,
    mode: row.mode,
    scheduleType: row.scheduleType,
    enabled: Boolean(row.enabled),
    timezone: row.timezone || "UTC",
    startsAt: toNullableDate(row.startsAt),
    endsAt: toNullableDate(row.endsAt),
    cronExpr: row.cronExpr ?? null,
    durationMinutes:
      row.durationMinutes !== null && row.durationMinutes !== undefined
        ? Number(row.durationMinutes)
        : null,
    projectId: row.projectId ?? null,
    taskTags: Array.isArray(row.taskTags) ? normalizeTags(row.taskTags) : [],
    allowEmergencyOverride: Boolean(row.allowEmergencyOverride),
  };
}

function toResponseDto(row: MaintenanceWindow): MaintenanceWindowResponseDto {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    mode: row.mode,
    scheduleType: row.scheduleType,
    enabled: Boolean(row.enabled),
    timezone: row.timezone || "UTC",
    startsAt: row.startsAt ? toIso(row.startsAt) : null,
    endsAt: row.endsAt ? toIso(row.endsAt) : null,
    cronExpr: row.cronExpr ?? null,
    durationMinutes:
      row.durationMinutes !== null && row.durationMinutes !== undefined
        ? Number(row.durationMinutes)
        : null,
    projectId: row.projectId ?? null,
    taskTags: Array.isArray(row.taskTags) ? normalizeTags(row.taskTags) : [],
    allowEmergencyOverride: Boolean(row.allowEmergencyOverride),
    createdBy: row.createdBy ?? null,
    updatedBy: row.updatedBy ?? null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

/**
 * 企业级维护窗口与发布冻结日历核心服务。
 *
 * 提供四组能力：
 *  1. 维护窗口 CRUD（ADMIN 写面、乐观并发防覆写、完整审计留痕）；
 *  2. 实时激活策略评估 `evaluateWindowForTask(projectId, tags, at)`（可供调度器/编排器/HTTP 统一调用）；
 *  3. 冻结日历与定时任务冲突推演（最多 31 天，支持草稿窗口预演与既有窗口叠加）；
 *  4. 单窗口未来 7 / 30 天干跑影响评估。
 */
@Injectable()
export class MaintenanceWindowsService {
  private readonly logger = new Logger(MaintenanceWindowsService.name);

  constructor(
    @InjectRepository(MaintenanceWindow)
    private readonly repo: Repository<MaintenanceWindow>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /* ────────────────────────────── CRUD ────────────────────────────── */

  async list(
    query: ListMaintenanceWindowsQueryDto,
    user?: RequestUser | null,
  ): Promise<MaintenanceWindowListResponseDto> {
    const actor = resolveActor(user);
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(200, Math.max(1, query.pageSize ?? 50));
    const includeGlobal = query.includeGlobal ?? true;

    const qb = this.repo.createQueryBuilder("mw");

    if (actor && !actor.isAdmin) {
      const memberProjectIds = await this.queryUserMemberProjectIds(actor.id);
      if (memberProjectIds.length > 0) {
        qb.andWhere(
          `(mw.project_id IS NULL OR mw.project_id = ANY(:memberProjectIds::uuid[]))`,
          { memberProjectIds },
        );
      } else {
        qb.andWhere(`mw.project_id IS NULL`);
      }
    }

    if (query.projectId) {
      if (includeGlobal) {
        qb.andWhere(`(mw.project_id = :projectId OR mw.project_id IS NULL)`, {
          projectId: query.projectId,
        });
      } else {
        qb.andWhere(`mw.project_id = :projectId`, {
          projectId: query.projectId,
        });
      }
    }

    if (query.mode) {
      qb.andWhere(`mw.mode = :mode`, { mode: query.mode });
    }
    if (query.scheduleType) {
      qb.andWhere(`mw.schedule_type = :scheduleType`, {
        scheduleType: query.scheduleType,
      });
    }
    if (query.enabled !== undefined) {
      qb.andWhere(`mw.enabled = :enabled`, { enabled: query.enabled });
    }
    if (query.search?.trim()) {
      const pattern = `%${escapeLikePattern(query.search.trim())}%`;
      qb.andWhere(
        `(mw.name ILIKE :pattern ESCAPE '\\' OR COALESCE(mw.description, '') ILIKE :pattern ESCAPE '\\')`,
        { pattern },
      );
    }

    qb.orderBy("mw.enabled", "DESC")
      .addOrderBy("mw.created_at", "DESC")
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [rows, total] = await qb.getManyAndCount();
    return {
      items: rows.map(toResponseDto),
      total,
      page,
      pageSize,
    };
  }

  async getById(
    id: string,
    user?: RequestUser | null,
  ): Promise<MaintenanceWindowResponseDto> {
    const row = await this.loadVisibleWindow(id, user);
    return toResponseDto(row);
  }

  async create(
    dto: CreateMaintenanceWindowDto,
    user: RequestUser | null | undefined,
  ): Promise<MaintenanceWindowResponseDto> {
    const actor = assertAdminActor(user);
    const name = dto.name.trim();
    if (!name) {
      throw MaintenanceWindowErrors.invalidSchedule("name 不能为空");
    }

    const schedule = validateAndNormalizeSchedule({
      scheduleType: dto.scheduleType,
      timezone: dto.timezone,
      startsAt: dto.startsAt,
      endsAt: dto.endsAt,
      cronExpr: dto.cronExpr,
      durationMinutes: dto.durationMinutes,
    });

    const projectId = dto.projectId ?? null;
    if (projectId !== null) {
      await this.assertProjectExists(projectId);
    }

    const now = new Date();
    const row = this.repo.create({
      id: randomUUID(),
      name,
      description: dto.description?.trim() ? dto.description.trim() : null,
      mode: dto.mode ?? MaintenanceWindowMode.FREEZE_BLOCK,
      scheduleType: schedule.scheduleType,
      enabled: dto.enabled ?? true,
      timezone: schedule.timezone,
      startsAt: schedule.startsAt,
      endsAt: schedule.endsAt,
      cronExpr: schedule.cronExpr,
      durationMinutes: schedule.durationMinutes,
      projectId,
      taskTags: normalizeTags(dto.taskTags),
      allowEmergencyOverride: dto.allowEmergencyOverride ?? false,
      createdBy: actor.id,
      updatedBy: actor.id,
      createdAt: now,
      updatedAt: now,
    });

    await this.repo.insert(row);

    await this.safeAudit(actor, "maintenance_window.create", row.id, {
      name: row.name,
      mode: row.mode,
      scheduleType: row.scheduleType,
      enabled: row.enabled,
      projectId: row.projectId,
      taskTags: row.taskTags,
    });

    return toResponseDto(row);
  }

  async update(
    id: string,
    dto: UpdateMaintenanceWindowDto,
    user: RequestUser | null | undefined,
  ): Promise<MaintenanceWindowResponseDto> {
    const actor = assertAdminActor(user);
    const existing = await this.repo.findOne({ where: { id } });
    if (!existing) {
      throw MaintenanceWindowErrors.notFound();
    }

    const nextName = dto.name !== undefined ? dto.name.trim() : existing.name;
    if (!nextName) {
      throw MaintenanceWindowErrors.invalidSchedule("name 不能为空");
    }

    const nextDescription =
      dto.description !== undefined
        ? dto.description?.trim() || null
        : existing.description;

    const nextScheduleType = dto.scheduleType ?? existing.scheduleType;
    const nextSchedule = validateAndNormalizeSchedule({
      scheduleType: nextScheduleType,
      timezone: dto.timezone !== undefined ? dto.timezone : existing.timezone,
      startsAt: dto.startsAt !== undefined ? dto.startsAt : existing.startsAt,
      endsAt: dto.endsAt !== undefined ? dto.endsAt : existing.endsAt,
      cronExpr: dto.cronExpr !== undefined ? dto.cronExpr : existing.cronExpr,
      durationMinutes:
        dto.durationMinutes !== undefined
          ? dto.durationMinutes
          : existing.durationMinutes,
    });

    const nextProjectId =
      dto.projectId !== undefined ? dto.projectId : existing.projectId;
    if (nextProjectId !== null && nextProjectId !== existing.projectId) {
      await this.assertProjectExists(nextProjectId);
    }

    const nextMode = dto.mode ?? existing.mode;
    const nextEnabled =
      dto.enabled !== undefined ? dto.enabled : existing.enabled;
    const nextTags =
      dto.taskTags !== undefined
        ? normalizeTags(dto.taskTags)
        : normalizeTags(existing.taskTags);
    const nextAllowOverride =
      dto.allowEmergencyOverride !== undefined
        ? dto.allowEmergencyOverride
        : existing.allowEmergencyOverride;
    const now = new Date();

    // ADR-026：按 (id, enabled, updated_at) 条件乐观更新，防止并发写静默覆写状态
    const result = await this.repo
      .createQueryBuilder()
      .update(MaintenanceWindow)
      .set({
        name: nextName,
        description: nextDescription,
        mode: nextMode,
        scheduleType: nextSchedule.scheduleType,
        enabled: nextEnabled,
        timezone: nextSchedule.timezone,
        startsAt: nextSchedule.startsAt,
        endsAt: nextSchedule.endsAt,
        cronExpr: nextSchedule.cronExpr,
        durationMinutes: nextSchedule.durationMinutes,
        projectId: nextProjectId,
        taskTags: nextTags,
        allowEmergencyOverride: nextAllowOverride,
        updatedBy: actor.id,
        updatedAt: now,
      })
      .where(
        "id = :id AND enabled = :prevEnabled AND updated_at = :prevUpdatedAt",
        {
          id: existing.id,
          prevEnabled: existing.enabled,
          prevUpdatedAt: existing.updatedAt,
        },
      )
      .execute();

    if (!result.affected || result.affected === 0) {
      throw MaintenanceWindowErrors.conflictUpdate();
    }

    const updated = await this.repo.findOne({ where: { id: existing.id } });
    if (!updated) {
      throw MaintenanceWindowErrors.notFound();
    }

    await this.safeAudit(actor, "maintenance_window.update", updated.id, {
      name: updated.name,
      mode: updated.mode,
      scheduleType: updated.scheduleType,
      enabled: updated.enabled,
      projectId: updated.projectId,
      taskTags: updated.taskTags,
    });

    return toResponseDto(updated);
  }

  async remove(
    id: string,
    user: RequestUser | null | undefined,
  ): Promise<DeleteMaintenanceWindowResponseDto> {
    const actor = assertAdminActor(user);
    const existing = await this.repo.findOne({ where: { id } });
    if (!existing) {
      throw MaintenanceWindowErrors.notFound();
    }

    const del = await this.repo.delete({ id: existing.id });
    if (!del.affected || del.affected === 0) {
      throw MaintenanceWindowErrors.notFound();
    }

    await this.safeAudit(actor, "maintenance_window.delete", existing.id, {
      name: existing.name,
      mode: existing.mode,
      projectId: existing.projectId,
    });

    return { deleted: true, id: existing.id };
  }

  /* ────────────────── Active Window Evaluation API ────────────────── */

  /**
   * 判定指定任务/编排在 `at` 时刻是否处于启用维护窗口内，并返回最终生效策略。
   * - 内部服务调用（省略 `actor`）：查询全量匹配的启用窗口；
   * - HTTP 调用（传入 `actor`）：非管理员仅能观测全局窗口与本人成员项目窗口。
   */
  async evaluateWindowForTask(
    projectId?: string | null,
    tags?: readonly string[] | null,
    at: Date = new Date(),
    actor?: RequestUser | null,
  ): Promise<ActiveWindowEvaluationDto> {
    const targetProjectId = projectId ?? null;
    const normalizedTags = normalizeTags(tags);
    const resolvedActor = resolveActor(actor);

    const qb = this.repo.createQueryBuilder("mw").where("mw.enabled = true");

    if (targetProjectId === null) {
      qb.andWhere("mw.project_id IS NULL");
    } else if (resolvedActor && !resolvedActor.isAdmin) {
      const memberIds = await this.queryUserMemberProjectIds(resolvedActor.id);
      if (memberIds.includes(targetProjectId)) {
        qb.andWhere("(mw.project_id IS NULL OR mw.project_id = :projectId)", {
          projectId: targetProjectId,
        });
      } else {
        // 非成员项目：仅评估全局窗口，避免通过探测接口枚举他人项目维护窗口名称
        qb.andWhere("mw.project_id IS NULL");
      }
    } else {
      qb.andWhere("(mw.project_id IS NULL OR mw.project_id = :projectId)", {
        projectId: targetProjectId,
      });
    }

    // 对 one_time 窗口做 DB 侧时间剪枝，recurring 窗口全量交由内存精确评估
    qb.andWhere(
      `(mw.schedule_type = 'recurring' OR (mw.starts_at <= :at AND mw.ends_at > :at))`,
      { at },
    );

    const rows = await qb.getMany();
    return evaluateWindowsAt(
      rows.map(toWindowSpec),
      targetProjectId,
      normalizedTags,
      at,
    );
  }

  /* ───────────── Freeze Calendar & Conflict Preview APIs ───────────── */

  async getCalendar(
    query: MaintenanceCalendarQueryDto,
    user?: RequestUser | null,
    now: Date = new Date(),
  ): Promise<MaintenanceCalendarResponseDto> {
    const actor = resolveActor(user);
    const { rangeStart, rangeEnd, rangeDays } = resolveCalendarRange(
      query.start,
      query.end,
      now,
    );
    const projectId = query.projectId ?? null;
    const includeDisabled = query.includeDisabled === true;

    const [windows, taskScan] = await Promise.all([
      this.queryWindowsForRange({
        actor,
        projectId,
        includeDisabled,
        rangeStart,
        rangeEnd,
      }),
      this.queryActiveScheduledTasks({ actor, projectId }),
    ]);

    const analysis = analyzeScheduleCollisions({
      windows: windows.map(toWindowSpec),
      tasks: taskScan.tasks,
      rangeStartMs: rangeStart.getTime(),
      rangeEndMs: rangeEnd.getTime(),
      includeDisabledInTimeline: includeDisabled,
      truncatedTasks: taskScan.truncated,
    });

    return {
      rangeStart: rangeStart.toISOString(),
      rangeEnd: rangeEnd.toISOString(),
      rangeDays,
      projectId,
      summary: analysis.summary,
      windows: analysis.windows,
      collidingTasks: analysis.collidingTasks,
      dailyBuckets: analysis.dailyBuckets,
    };
  }

  async previewConflicts(
    dto: ConflictPreviewRequestDto,
    user?: RequestUser | null,
    now: Date = new Date(),
  ): Promise<ConflictPreviewResponseDto> {
    const actor = resolveActor(user);
    const { rangeStart, rangeEnd, rangeDays } = resolveCalendarRange(
      dto.start,
      dto.end,
      now,
    );

    const effectiveProjectId =
      dto.projectId ?? dto.candidateWindow?.projectId ?? null;

    const specs: MaintenanceWindowSpec[] = [];
    let previewSource: "existing" | "candidate" | "combined" = "existing";

    if (dto.candidateWindow) {
      specs.push(this.buildCandidateWindowSpec(dto.candidateWindow));
      previewSource = dto.includeExistingWindows ? "combined" : "candidate";
    }

    if (!dto.candidateWindow || dto.includeExistingWindows) {
      const existing = await this.queryWindowsForRange({
        actor,
        projectId: effectiveProjectId,
        includeDisabled: false,
        rangeStart,
        rangeEnd,
        windowIds: dto.windowIds,
      });
      specs.push(...existing.map(toWindowSpec));
    }

    const taskScan = await this.queryActiveScheduledTasks({
      actor,
      projectId: effectiveProjectId,
    });

    const analysis = analyzeScheduleCollisions({
      windows: specs,
      tasks: taskScan.tasks,
      rangeStartMs: rangeStart.getTime(),
      rangeEndMs: rangeEnd.getTime(),
      includeDisabledInTimeline: false,
      truncatedTasks: taskScan.truncated,
    });

    return {
      previewSource,
      rangeStart: rangeStart.toISOString(),
      rangeEnd: rangeEnd.toISOString(),
      rangeDays,
      projectId: effectiveProjectId,
      summary: analysis.summary,
      windows: analysis.windows,
      collidingTasks: analysis.collidingTasks,
      dailyBuckets: analysis.dailyBuckets,
    };
  }

  /* ─────────────────── Dry-Run Impact Preview API ─────────────────── */

  async estimateImpact(
    id: string,
    dto: WindowImpactRequestDto,
    user?: RequestUser | null,
    now: Date = new Date(),
  ): Promise<WindowImpactResponseDto> {
    const actor = resolveActor(user);
    const row = await this.loadVisibleWindow(id, user);

    const evaluatedAt = dto.from ? new Date(dto.from) : new Date(now.getTime());
    if (Number.isNaN(evaluatedAt.getTime())) {
      throw MaintenanceWindowErrors.invalidRange(
        "from 必须是合法的 ISO 8601 时间",
      );
    }

    const horizonDays = Math.min(
      MAX_CALENDAR_RANGE_DAYS,
      Math.max(1, dto.days ?? 30),
    );
    const startMs = evaluatedAt.getTime();
    const end7Ms = startMs + 7 * MS_PER_DAY;
    const end30Ms = startMs + 30 * MS_PER_DAY;
    const endHorizonMs = startMs + horizonDays * MS_PER_DAY;

    // 干跑评估强制将目标窗口视为 enabled=true，便于在启用前预估影响面
    const dryRunSpec: MaintenanceWindowSpec = {
      ...toWindowSpec(row),
      enabled: true,
    };

    const taskScan = await this.queryActiveScheduledTasks({
      actor,
      projectId: row.projectId,
    });

    const analysis7 = analyzeScheduleCollisions({
      windows: [dryRunSpec],
      tasks: taskScan.tasks,
      rangeStartMs: startMs,
      rangeEndMs: end7Ms,
      truncatedTasks: taskScan.truncated,
    });
    const analysis30 = analyzeScheduleCollisions({
      windows: [dryRunSpec],
      tasks: taskScan.tasks,
      rangeStartMs: startMs,
      rangeEndMs: end30Ms,
      truncatedTasks: taskScan.truncated,
    });
    const analysisHorizon =
      horizonDays === 30
        ? analysis30
        : horizonDays === 7
          ? analysis7
          : analyzeScheduleCollisions({
              windows: [dryRunSpec],
              tasks: taskScan.tasks,
              rangeStartMs: startMs,
              rangeEndMs: endHorizonMs,
              truncatedTasks: taskScan.truncated,
            });

    const toHorizonSummary = (
      days: number,
      endMs: number,
      res: ReturnType<typeof analyzeScheduleCollisions>,
    ): ImpactHorizonSummaryDto => ({
      days,
      rangeStart: evaluatedAt.toISOString(),
      rangeEnd: new Date(endMs).toISOString(),
      windowOccurrences: res.summary.totalOccurrences,
      affectedTaskCount: res.summary.collidingTaskCount,
      affectedExecutionCount: res.summary.totalCollidingExecutions,
      blockedExecutionCount: res.summary.blockedExecutions,
      approvalRequiredExecutionCount: res.summary.approvalRequiredExecutions,
      advisoryExecutionCount: res.summary.advisoryExecutions,
    });

    return {
      window: toResponseDto(row),
      evaluatedAt: evaluatedAt.toISOString(),
      horizonDays,
      next7Days: toHorizonSummary(7, end7Ms, analysis7),
      next30Days: toHorizonSummary(30, end30Ms, analysis30),
      affectedTasks: analysisHorizon.collidingTasks,
      upcomingOccurrences: analysisHorizon.windows,
      totalScheduledTasksScanned: taskScan.tasks.length,
      truncatedTasks: taskScan.truncated,
    };
  }

  /* ────────────────────── Private Query Helpers ────────────────────── */

  private buildCandidateWindowSpec(
    candidate: CandidateMaintenanceWindowDto,
  ): MaintenanceWindowSpec {
    const schedule = validateAndNormalizeSchedule({
      scheduleType: candidate.scheduleType,
      timezone: candidate.timezone,
      startsAt: candidate.startsAt,
      endsAt: candidate.endsAt,
      cronExpr: candidate.cronExpr,
      durationMinutes: candidate.durationMinutes,
    });
    return {
      id: DRAFT_WINDOW_ID,
      name: candidate.name?.trim() || "Draft Maintenance Window",
      mode: candidate.mode ?? MaintenanceWindowMode.FREEZE_BLOCK,
      scheduleType: schedule.scheduleType,
      enabled: true,
      timezone: schedule.timezone,
      startsAt: schedule.startsAt,
      endsAt: schedule.endsAt,
      cronExpr: schedule.cronExpr,
      durationMinutes: schedule.durationMinutes,
      projectId: candidate.projectId ?? null,
      taskTags: normalizeTags(candidate.taskTags),
      allowEmergencyOverride: candidate.allowEmergencyOverride ?? false,
    };
  }

  private async loadVisibleWindow(
    id: string,
    user?: RequestUser | null,
  ): Promise<MaintenanceWindow> {
    const row = await this.repo.findOne({ where: { id } });
    if (!row) {
      throw MaintenanceWindowErrors.notFound();
    }
    const actor = resolveActor(user);
    if (actor && !actor.isAdmin && row.projectId !== null) {
      const memberIds = await this.queryUserMemberProjectIds(actor.id);
      if (!memberIds.includes(row.projectId)) {
        throw MaintenanceWindowErrors.notFound();
      }
    }
    return row;
  }

  private async assertProjectExists(projectId: string): Promise<void> {
    const rows = (await this.dataSource.query(
      `SELECT 1 AS "ok" FROM "projects" WHERE "id" = $1 LIMIT 1`,
      [projectId],
    )) as Array<{ ok: number }>;
    if (!Array.isArray(rows) || rows.length === 0) {
      throw MaintenanceWindowErrors.projectNotFound();
    }
  }

  private async queryUserMemberProjectIds(userId: number): Promise<string[]> {
    const rows = (await this.dataSource.query(
      `SELECT "projectId" FROM "project_members" WHERE "userId" = $1`,
      [userId],
    )) as Array<{ projectId: string }>;
    if (!Array.isArray(rows)) return [];
    return rows
      .map((r) => r.projectId)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
  }

  private async queryWindowsForRange(params: {
    actor: ActorContext | null;
    projectId: string | null;
    includeDisabled: boolean;
    rangeStart: Date;
    rangeEnd: Date;
    windowIds?: string[];
  }): Promise<MaintenanceWindow[]> {
    const qb = this.repo.createQueryBuilder("mw");

    if (!params.includeDisabled) {
      qb.andWhere("mw.enabled = true");
    }

    if (params.windowIds && params.windowIds.length > 0) {
      qb.andWhere("mw.id = ANY(:windowIds::uuid[])", {
        windowIds: params.windowIds,
      });
    }

    if (params.actor && !params.actor.isAdmin) {
      const memberIds = await this.queryUserMemberProjectIds(params.actor.id);
      if (memberIds.length > 0) {
        qb.andWhere(
          "(mw.project_id IS NULL OR mw.project_id = ANY(:memberIds::uuid[]))",
          { memberIds },
        );
      } else {
        qb.andWhere("mw.project_id IS NULL");
      }
    }

    if (params.projectId) {
      qb.andWhere("(mw.project_id IS NULL OR mw.project_id = :projectId)", {
        projectId: params.projectId,
      });
    }

    qb.andWhere(
      `(mw.schedule_type = 'recurring' OR (mw.starts_at < :rangeEnd AND mw.ends_at > :rangeStart))`,
      { rangeStart: params.rangeStart, rangeEnd: params.rangeEnd },
    );

    qb.orderBy("mw.created_at", "ASC");
    return qb.getMany();
  }

  private async queryActiveScheduledTasks(params: {
    actor: ActorContext | null;
    projectId: string | null;
  }): Promise<{ tasks: ScheduledTaskSpec[]; truncated: boolean }> {
    const sqlParams: unknown[] = [
      TaskStatus.ACTIVE,
      TaskTriggerType.CRON,
      TaskTriggerType.FIXED_RATE,
    ];
    const whereClauses: string[] = [
      `t."status" = $1`,
      `t."triggerType" IN ($2, $3)`,
      `t."deletedAt" IS NULL`,
    ];

    if (params.projectId) {
      sqlParams.push(params.projectId);
      const projIdx = sqlParams.length;
      if (params.projectId === DEFAULT_PROJECT_ID) {
        whereClauses.push(
          `(t."projectId" = $${projIdx} OR t."projectId" IS NULL)`,
        );
      } else {
        whereClauses.push(`t."projectId" = $${projIdx}`);
      }
    }

    if (params.actor && !params.actor.isAdmin) {
      sqlParams.push(params.actor.id);
      const userIdIdx = sqlParams.length;
      sqlParams.push(DEFAULT_PROJECT_ID);
      const defaultProjIdx = sqlParams.length;
      whereClauses.push(
        `(t."ownerUserId" = $${userIdIdx} OR EXISTS (` +
          `SELECT 1 FROM "project_members" pm ` +
          `WHERE pm."userId" = $${userIdIdx} ` +
          `AND pm."projectId" = COALESCE(t."projectId", $${defaultProjIdx}::uuid)` +
          `))`,
      );
    }

    sqlParams.push(MAX_SCANNED_TASKS);
    const limitIdx = sqlParams.length;

    const sql =
      `SELECT ` +
      `t."id", ` +
      `t."name", ` +
      `t."projectId", ` +
      `t."triggerType", ` +
      `t."cronExpression", ` +
      `t."fixedRate", ` +
      `t."timezone", ` +
      `t."lastTriggerTime", ` +
      `t."executorTags", ` +
      `t."executorAffinityTags" ` +
      `FROM "tasks" t ` +
      `WHERE ${whereClauses.join(" AND ")} ` +
      `ORDER BY t."id" ASC ` +
      `LIMIT $${limitIdx}`;

    const rows = (await this.dataSource.query(
      sql,
      sqlParams,
    )) as RawScheduledTaskRow[];
    const list = Array.isArray(rows) ? rows : [];
    const truncated = list.length >= MAX_SCANNED_TASKS;
    if (truncated) {
      this.logger.warn(
        `Maintenance windows conflict scan reached task cap (${MAX_SCANNED_TASKS}); preview truncated`,
      );
    }

    const tasks: ScheduledTaskSpec[] = list.map((row) => ({
      id: row.id,
      name: row.name,
      projectId: row.projectId ?? DEFAULT_PROJECT_ID,
      triggerType: row.triggerType,
      cronExpression: row.cronExpression ?? null,
      fixedRate:
        row.fixedRate !== null && row.fixedRate !== undefined
          ? Number(row.fixedRate)
          : null,
      timezone: row.timezone ?? null,
      lastTriggerTime: toNullableDate(row.lastTriggerTime),
      tags: parseSimpleArrayTags(row.executorTags, row.executorAffinityTags),
    }));

    return { tasks, truncated };
  }

  private async safeAudit(
    actor: ActorContext,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor.id,
        username: actor.username,
        action,
        resource: "maintenance_window",
        resourceId,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit log failed for ${action} (${resourceId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
