// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1295 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, type FindOptionsWhere, In, Repository } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { AuditService } from "../../audit/audit.service";
import {
  isProjectRole,
  ProjectMember,
} from "../../project/entities/project-member.entity";
import { UserRole } from "../../users/entities/user.entity";
import {
  DEFAULT_BRIEF_LIST_LIMIT,
  DEFAULT_HANDOFF_WINDOW_HOURS,
  DEFAULT_SHIFT_LIST_LIMIT,
  MAX_BRIEF_LIST_LIMIT,
  MAX_HANDOFF_CHANNEL_LENGTH,
  MAX_HANDOFF_WINDOW_HOURS,
  MAX_OUTGOING_NOTE_LENGTH,
  MAX_SHIFT_LIST_LIMIT,
  MAX_SHIFT_NAME_LENGTH,
  MIN_HANDOFF_WINDOW_HOURS,
  SHIFT_HANDOFF_BRIEF_SCHEMA_VERSION,
  type CreateShiftRosterDto,
  type DeleteShiftRosterResponseDto,
  type GenerateShiftHandoffBriefDto,
  type HandoffRiskLevel,
  type ListShiftHandoffBriefsQueryDto,
  type ListShiftRostersQueryDto,
  type ShiftCoverageQueryDto,
  type ShiftCoverageResponseDto,
  type ShiftHandoffBriefDto,
  type ShiftHandoffBriefJsonDto,
  type ShiftHandoffBriefListResponseDto,
  type ShiftRosterDto,
  type ShiftRosterListResponseDto,
  type UpdateShiftRosterDto,
} from "./dto/shift-roster.dto";
import { EmployeeShiftHandoffBrief } from "./entities/employee-shift-handoff-brief.entity";
import {
  EmployeeShiftRoster,
  SHIFT_ROLE_SLOTS,
  type ShiftRoleSlot,
} from "./entities/employee-shift-roster.entity";
import {
  evaluateWeeklyCoverage,
  isValidIanaTimezone,
  scrubMultiLine,
  scrubSingleLine,
  synthesizeShiftHandoffBrief,
} from "./shift-roster.util";

export const SHIFT_ROSTER_AUDIT_RESOURCE = "shift_roster" as const;
export const SHIFT_ROSTER_CREATE_AUDIT_ACTION = "shift_roster.create" as const;
export const SHIFT_ROSTER_UPDATE_AUDIT_ACTION = "shift_roster.update" as const;
export const SHIFT_ROSTER_DELETE_AUDIT_ACTION = "shift_roster.delete" as const;
export const SHIFT_ROSTER_HANDOFF_GENERATE_AUDIT_ACTION =
  "shift_roster.handoff_generate" as const;

const MAX_RAW_TEXT_BYTES = 32_768;
const SNAPSHOT_MAX_ITEMS = 25;
const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const DEFAULT_DAYS_OF_WEEK = [1, 2, 3, 4, 5] as const;

interface ResolvedActor {
  userId: number;
  username: string;
  isAdmin: boolean;
}

interface RawEmployeeRow {
  id: string;
  name: string | null;
}

interface RawWarRoomRow {
  id: string;
  title: string | null;
  severity: string | null;
  status: string | null;
  summary: string | null;
  updatedAt: Date | string | null;
}

interface RawApprovalRow {
  id: string;
  toolName: string | null;
  sessionId: string | null;
  reason: string | null;
  createdAt: Date | string | null;
}

interface RawFailedExecutionRow {
  executionId: string;
  taskId: string;
  taskName: string | null;
  exitCode: number | string | null;
  failedAt: Date | string | null;
  errorText: string | null;
}

interface RawDutyItemRow {
  id: string;
  title: string | null;
  state: string | null;
  employeeId: string;
  priority: number | string | null;
  slaAt: Date | string | null;
  updatedAt: Date | string | null;
}

function toTimestampMs(value: Date | string | null | undefined): number {
  if (!value) return 0;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isNaN(t) ? 0 : t;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function toIsoString(value: Date | string | null | undefined): string {
  return new Date(toTimestampMs(value)).toISOString();
}

function toOptionalInt(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
}

function isUndefinedTableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown; driverError?: { code?: unknown } })
    .code;
  if (code === "42P01") return true;
  const driverCode = (err as { driverError?: { code?: unknown } }).driverError
    ?.code;
  return driverCode === "42P01";
}

@Injectable()
export class ShiftRosterService {
  private readonly logger = new Logger(ShiftRosterService.name);

  constructor(
    @InjectRepository(EmployeeShiftRoster)
    private readonly rosters: Repository<EmployeeShiftRoster>,
    @InjectRepository(EmployeeShiftHandoffBrief)
    private readonly briefs: Repository<EmployeeShiftHandoffBrief>,
    @InjectRepository(ProjectMember)
    private readonly projectMembers: Repository<ProjectMember>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  // ─── Shift Roster CRUD ────────────────────────────────────────────────────

  /**
   * Lists shift roster schedules visible to the caller.
   *  - ADMIN: sees all shifts matching filters.
   *  - Non-ADMIN: scoped to shifts created by the caller OR belonging to a
   *    project in which the caller holds a valid `project_members` role.
   */
  async listShifts(
    user: RequestUser,
    query: ListShiftRostersQueryDto = {},
  ): Promise<ShiftRosterListResponseDto> {
    const actor = this.resolveActor(user);

    const projectId =
      query.projectId !== undefined && query.projectId !== ""
        ? this.requireUuid(query.projectId, "projectId")
        : undefined;
    const employeeId =
      query.employeeId !== undefined && query.employeeId !== ""
        ? this.requireUuid(query.employeeId, "employeeId")
        : undefined;
    const roleSlot =
      query.roleSlot !== undefined && (query.roleSlot as string) !== ""
        ? this.assertValidRoleSlot(query.roleSlot)
        : undefined;
    const enabled =
      query.enabled !== undefined
        ? this.assertBoolean(query.enabled, "enabled")
        : undefined;
    const limit = this.normalizeListLimit(
      query.limit,
      DEFAULT_SHIFT_LIST_LIMIT,
      MAX_SHIFT_LIST_LIMIT,
    );

    const baseWhere: FindOptionsWhere<EmployeeShiftRoster> = {};
    if (projectId) baseWhere.projectId = projectId;
    if (employeeId) baseWhere.employeeId = employeeId;
    if (roleSlot) baseWhere.roleSlot = roleSlot;
    if (enabled !== undefined) baseWhere.enabled = enabled;

    const where = await this.applyReadVisibilityScope(
      actor,
      baseWhere,
      projectId,
    );

    const [rows, total] = await this.rosters.findAndCount({
      where,
      order: { updatedAt: "DESC", createdAt: "DESC", id: "DESC" },
      take: limit,
    });

    const employeeNames = await this.lookupEmployeeNamesFailOpen(
      rows.map((r) => r.employeeId),
    );

    return {
      items: rows.map((row) =>
        this.toShiftDto(row, employeeNames.get(row.employeeId) ?? null),
      ),
      total,
    };
  }

  /** Creates a new digital employee shift schedule (ADMIN only) and audits `shift_roster.create`. */
  async createShift(
    user: RequestUser,
    dto: CreateShiftRosterDto,
  ): Promise<ShiftRosterDto> {
    const actor = this.resolveActor(user);
    this.requireAdmin(actor);

    const name = this.requireScrubbedSingleLine(
      dto.name,
      "name",
      MAX_SHIFT_NAME_LENGTH,
    );
    const projectId = this.normalizeOptionalUuid(dto.projectId, "projectId");
    const employeeId = this.requireUuid(dto.employeeId, "employeeId");
    const roleSlot: ShiftRoleSlot =
      dto.roleSlot !== undefined
        ? this.assertValidRoleSlot(dto.roleSlot)
        : "primary_oncall";
    const timezone =
      dto.timezone !== undefined
        ? this.assertValidTimezone(dto.timezone)
        : "UTC";
    const daysOfWeek =
      dto.daysOfWeek !== undefined
        ? this.normalizeDaysOfWeek(dto.daysOfWeek)
        : [...DEFAULT_DAYS_OF_WEEK];
    const startMinute = this.assertStartMinute(dto.startMinute);
    const endMinute = this.assertEndMinute(dto.endMinute);
    const enabled =
      dto.enabled !== undefined
        ? this.assertBoolean(dto.enabled, "enabled")
        : true;
    const handoffChannel =
      dto.handoffChannel !== undefined && dto.handoffChannel !== null
        ? this.normalizeOptionalScrubbedSingleLine(
            dto.handoffChannel,
            "handoffChannel",
            MAX_HANDOFF_CHANNEL_LENGTH,
          )
        : null;

    const entity = this.rosters.create({
      name,
      projectId,
      employeeId,
      roleSlot,
      timezone,
      daysOfWeek,
      startMinute,
      endMinute,
      enabled,
      handoffChannel,
      createdBy: actor.userId,
    });

    const saved = await this.rosters.save(entity);
    const employeeNames = await this.lookupEmployeeNamesFailOpen([
      saved.employeeId,
    ]);

    await this.writeAuditFailOpen(
      SHIFT_ROSTER_CREATE_AUDIT_ACTION,
      saved.id,
      actor,
      {
        employeeId: saved.employeeId,
        projectId: saved.projectId,
        roleSlot: saved.roleSlot,
        timezone: saved.timezone,
        daysOfWeek: saved.daysOfWeek,
        startMinute: saved.startMinute,
        endMinute: saved.endMinute,
        enabled: saved.enabled,
      },
    );

    return this.toShiftDto(saved, employeeNames.get(saved.employeeId) ?? null);
  }

  /** Updates an existing shift schedule (ADMIN only) and audits `shift_roster.update`. */
  async updateShift(
    user: RequestUser,
    shiftId: string,
    dto: UpdateShiftRosterDto,
  ): Promise<ShiftRosterDto> {
    const actor = this.resolveActor(user);
    this.requireAdmin(actor);

    const id = this.requireUuid(shiftId, "id");
    const existing = await this.rosters.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "Shift roster not found",
      });
    }

    const updatedFields: string[] = [];

    if (dto.name !== undefined) {
      existing.name = this.requireScrubbedSingleLine(
        dto.name,
        "name",
        MAX_SHIFT_NAME_LENGTH,
      );
      updatedFields.push("name");
    }
    if (dto.projectId !== undefined) {
      existing.projectId = this.normalizeOptionalUuid(
        dto.projectId,
        "projectId",
      );
      updatedFields.push("projectId");
    }
    if (dto.employeeId !== undefined) {
      existing.employeeId = this.requireUuid(dto.employeeId, "employeeId");
      updatedFields.push("employeeId");
    }
    if (dto.roleSlot !== undefined) {
      existing.roleSlot = this.assertValidRoleSlot(dto.roleSlot);
      updatedFields.push("roleSlot");
    }
    if (dto.timezone !== undefined) {
      existing.timezone = this.assertValidTimezone(dto.timezone);
      updatedFields.push("timezone");
    }
    if (dto.daysOfWeek !== undefined) {
      existing.daysOfWeek = this.normalizeDaysOfWeek(dto.daysOfWeek);
      updatedFields.push("daysOfWeek");
    }
    if (dto.startMinute !== undefined) {
      existing.startMinute = this.assertStartMinute(dto.startMinute);
      updatedFields.push("startMinute");
    }
    if (dto.endMinute !== undefined) {
      existing.endMinute = this.assertEndMinute(dto.endMinute);
      updatedFields.push("endMinute");
    }
    if (dto.enabled !== undefined) {
      existing.enabled = this.assertBoolean(dto.enabled, "enabled");
      updatedFields.push("enabled");
    }
    if (dto.handoffChannel !== undefined) {
      existing.handoffChannel =
        dto.handoffChannel === null
          ? null
          : this.normalizeOptionalScrubbedSingleLine(
              dto.handoffChannel,
              "handoffChannel",
              MAX_HANDOFF_CHANNEL_LENGTH,
            );
      updatedFields.push("handoffChannel");
    }

    const saved = await this.rosters.save(existing);
    const employeeNames = await this.lookupEmployeeNamesFailOpen([
      saved.employeeId,
    ]);

    await this.writeAuditFailOpen(
      SHIFT_ROSTER_UPDATE_AUDIT_ACTION,
      saved.id,
      actor,
      {
        employeeId: saved.employeeId,
        projectId: saved.projectId,
        roleSlot: saved.roleSlot,
        enabled: saved.enabled,
        updatedFields,
      },
    );

    return this.toShiftDto(saved, employeeNames.get(saved.employeeId) ?? null);
  }

  /** Deletes an existing shift schedule (ADMIN only) and audits `shift_roster.delete`. */
  async deleteShift(
    user: RequestUser,
    shiftId: string,
  ): Promise<DeleteShiftRosterResponseDto> {
    const actor = this.resolveActor(user);
    this.requireAdmin(actor);

    const id = this.requireUuid(shiftId, "id");
    const existing = await this.rosters.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "Shift roster not found",
      });
    }

    await this.rosters.delete({ id: existing.id });

    await this.writeAuditFailOpen(
      SHIFT_ROSTER_DELETE_AUDIT_ACTION,
      existing.id,
      actor,
      {
        employeeId: existing.employeeId,
        projectId: existing.projectId,
        roleSlot: existing.roleSlot,
      },
    );

    return { deleted: true, id: existing.id };
  }

  // ─── 7×24 Coverage Gap Radar ──────────────────────────────────────────────

  /**
   * Projects all visible enabled shifts onto a 7x24 (168-slot) hourly grid in
   * `query.timezone` (DST-safe) and returns gaps, overlaps, coveragePct, and
   * per-employee weekly duty loads.
   */
  async getCoverage(
    user: RequestUser,
    query: ShiftCoverageQueryDto = {},
    now: Date = new Date(),
  ): Promise<ShiftCoverageResponseDto> {
    const actor = this.resolveActor(user);

    const projectId =
      query.projectId !== undefined && query.projectId !== ""
        ? this.requireUuid(query.projectId, "projectId")
        : null;
    const targetTimezone =
      query.timezone !== undefined && query.timezone !== ""
        ? this.assertValidTimezone(query.timezone)
        : "UTC";
    const roleSlot =
      query.roleSlot !== undefined && (query.roleSlot as string) !== ""
        ? this.assertValidRoleSlot(query.roleSlot)
        : null;
    const referenceDate =
      query.referenceDate !== undefined && query.referenceDate !== ""
        ? this.parseIsoDate(query.referenceDate, "referenceDate")
        : now;

    const baseWhere: FindOptionsWhere<EmployeeShiftRoster> = { enabled: true };
    if (projectId) baseWhere.projectId = projectId;
    if (roleSlot) baseWhere.roleSlot = roleSlot;

    const where = await this.applyReadVisibilityScope(
      actor,
      baseWhere,
      projectId ?? undefined,
    );

    const rows = await this.rosters.find({
      where,
      order: { createdAt: "ASC", id: "ASC" },
    });

    const employeeNames = await this.lookupEmployeeNamesFailOpen(
      rows.map((r) => r.employeeId),
    );

    return evaluateWeeklyCoverage(
      rows.map((row) => ({
        id: row.id,
        name: row.name,
        employeeId: row.employeeId,
        employeeName: employeeNames.get(row.employeeId) ?? null,
        roleSlot: row.roleSlot,
        timezone: row.timezone,
        daysOfWeek: Array.isArray(row.daysOfWeek) ? row.daysOfWeek : [],
        startMinute: row.startMinute,
        endMinute: row.endMinute,
        enabled: row.enabled,
      })),
      {
        targetTimezone,
        slotFilter: roleSlot,
        projectId,
        referenceDate,
        now,
      },
    );
  }

  // ─── Automated Handoff Briefings ──────────────────────────────────────────

  /**
   * Gathers fail-open live snapshots from `incident_war_rooms`,
   * `agent_approvals`, `task_executions`, and `work_item`, synthesizes a
   * deterministic secret-scrubbed Markdown + structured JSON briefing with
   * SHA-256 digest, persists when `persist !== false`, and audits
   * `shift_roster.handoff_generate`.
   */
  async generateHandoffBrief(
    user: RequestUser,
    dto: GenerateShiftHandoffBriefDto,
    now: Date = new Date(),
  ): Promise<ShiftHandoffBriefDto> {
    const actor = this.resolveActor(user);

    const incomingEmployeeId = this.requireUuid(
      dto.incomingEmployeeId,
      "incomingEmployeeId",
    );
    const outgoingEmployeeId = this.normalizeOptionalUuid(
      dto.outgoingEmployeeId,
      "outgoingEmployeeId",
    );
    const projectId = this.normalizeOptionalUuid(dto.projectId, "projectId");
    const roleSlot: ShiftRoleSlot | null =
      dto.roleSlot !== undefined && (dto.roleSlot as string) !== ""
        ? this.assertValidRoleSlot(dto.roleSlot)
        : null;
    const windowHours = this.normalizeWindowHours(dto.windowHours);
    const persist =
      dto.persist !== undefined
        ? this.assertBoolean(dto.persist, "persist")
        : true;
    const outgoingNote =
      dto.outgoingNote !== undefined && dto.outgoingNote !== null
        ? this.normalizeScrubbedMultiLine(
            dto.outgoingNote,
            "outgoingNote",
            MAX_OUTGOING_NOTE_LENGTH,
          )
        : null;

    let memberProjectIds: Set<string> | null = null;
    if (!actor.isAdmin) {
      memberProjectIds = await this.listUserProjectIds(actor.userId);
      if (projectId && !memberProjectIds.has(projectId)) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail: "Caller is not a member of the specified project",
        });
      }
    }

    const since = new Date(now.getTime() - windowHours * MS_PER_HOUR);
    const degradedSources: string[] = [];
    const targetEmployeeIds = Array.from(
      new Set(
        outgoingEmployeeId
          ? [outgoingEmployeeId, incomingEmployeeId]
          : [incomingEmployeeId],
      ),
    );

    const [
      employeeNamesRes,
      openWarRoomsRes,
      pendingApprovalsRes,
      failedTasksRes,
      recentDutyItemsRes,
    ] = await Promise.allSettled([
      this.lookupEmployeeNamesFailOpen(targetEmployeeIds),
      this.runSnapshotSource(
        "incident_war_rooms",
        () => this.queryOpenWarRooms(actor, projectId, memberProjectIds),
        [],
        degradedSources,
      ),
      this.runSnapshotSource(
        "agent_approvals",
        () => this.queryPendingApprovals(now),
        [],
        degradedSources,
      ),
      this.runSnapshotSource(
        "executions",
        () => this.queryFailedExecutions(since, now, projectId),
        [],
        degradedSources,
      ),
      this.runSnapshotSource(
        "work_item",
        () => this.queryRecentDutyItems(since, targetEmployeeIds, projectId),
        [],
        degradedSources,
      ),
    ]);

    const employeeNames =
      employeeNamesRes.status === "fulfilled"
        ? employeeNamesRes.value
        : new Map<string, string>();
    const openWarRooms =
      openWarRoomsRes.status === "fulfilled" ? openWarRoomsRes.value : [];
    const pendingApprovals =
      pendingApprovalsRes.status === "fulfilled"
        ? pendingApprovalsRes.value
        : [];
    const failedTasks =
      failedTasksRes.status === "fulfilled" ? failedTasksRes.value : [];
    const recentDutyItems =
      recentDutyItemsRes.status === "fulfilled" ? recentDutyItemsRes.value : [];

    const incomingName = employeeNames.get(incomingEmployeeId) ?? null;
    const outgoingName = outgoingEmployeeId
      ? (employeeNames.get(outgoingEmployeeId) ?? null)
      : null;

    const synthesized = synthesizeShiftHandoffBrief({
      outgoingEmployee: outgoingEmployeeId
        ? { id: outgoingEmployeeId, name: outgoingName }
        : null,
      incomingEmployee: { id: incomingEmployeeId, name: incomingName },
      windowHours,
      roleSlot,
      projectId,
      outgoingNote,
      degradedSources,
      openWarRooms,
      pendingApprovals,
      failedTasks,
      recentDutyItems,
      generatedAt: now,
    });

    let persistedId: string | null = null;
    let createdAtIso = now.toISOString();

    if (persist) {
      const entity = this.briefs.create({
        projectId,
        outgoingEmployeeId,
        incomingEmployeeId,
        windowHours,
        summaryMarkdown: synthesized.summaryMarkdown,
        briefJson: synthesized.briefJson as unknown as Record<string, unknown>,
        contentSha256: synthesized.contentSha256,
        createdBy: actor.userId,
      });
      const saved = await this.briefs.save(entity);
      persistedId = saved.id;
      createdAtIso = toIsoString(saved.createdAt ?? now);
    }

    await this.writeAuditFailOpen(
      SHIFT_ROSTER_HANDOFF_GENERATE_AUDIT_ACTION,
      persistedId ?? incomingEmployeeId,
      actor,
      {
        persisted: persist,
        projectId,
        outgoingEmployeeId,
        incomingEmployeeId,
        windowHours,
        riskLevel: synthesized.riskLevel,
        contentSha256: synthesized.contentSha256,
        openIncidentCount: synthesized.briefJson.openIncidents.length,
        pendingApprovalCount: synthesized.briefJson.pendingApprovals.length,
        failedRunCount: synthesized.briefJson.failedRuns.length,
        dutyItemCount: synthesized.briefJson.recentDutyItems.length,
        degradedSources: synthesized.briefJson.degradedSources,
      },
    );

    return {
      id: persistedId,
      persisted: persist,
      projectId,
      outgoingEmployeeId,
      outgoingEmployeeName: outgoingName,
      incomingEmployeeId,
      incomingEmployeeName: incomingName,
      windowHours,
      riskLevel: synthesized.riskLevel,
      summaryMarkdown: synthesized.summaryMarkdown,
      briefJson: synthesized.briefJson,
      contentSha256: synthesized.contentSha256,
      createdBy: actor.userId,
      createdAt: createdAtIso,
    };
  }

  /**
   * Lists recently persisted shift handoff briefings visible to the caller.
   *  - ADMIN: sees all briefs matching filters.
   *  - Non-ADMIN: scoped to briefs created by caller OR in caller's projects.
   */
  async listHandoffBriefs(
    user: RequestUser,
    query: ListShiftHandoffBriefsQueryDto = {},
  ): Promise<ShiftHandoffBriefListResponseDto> {
    const actor = this.resolveActor(user);

    const projectId =
      query.projectId !== undefined && query.projectId !== ""
        ? this.requireUuid(query.projectId, "projectId")
        : undefined;
    const incomingEmployeeId =
      query.incomingEmployeeId !== undefined && query.incomingEmployeeId !== ""
        ? this.requireUuid(query.incomingEmployeeId, "incomingEmployeeId")
        : undefined;
    const outgoingEmployeeId =
      query.outgoingEmployeeId !== undefined && query.outgoingEmployeeId !== ""
        ? this.requireUuid(query.outgoingEmployeeId, "outgoingEmployeeId")
        : undefined;
    const limit = this.normalizeListLimit(
      query.limit,
      DEFAULT_BRIEF_LIST_LIMIT,
      MAX_BRIEF_LIST_LIMIT,
    );

    const baseWhere: FindOptionsWhere<EmployeeShiftHandoffBrief> = {};
    if (projectId) baseWhere.projectId = projectId;
    if (incomingEmployeeId) baseWhere.incomingEmployeeId = incomingEmployeeId;
    if (outgoingEmployeeId) baseWhere.outgoingEmployeeId = outgoingEmployeeId;

    const where = await this.applyBriefReadVisibilityScope(
      actor,
      baseWhere,
      projectId,
    );

    const [rows, total] = await this.briefs.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      take: limit,
    });

    const empIds: string[] = [];
    for (const row of rows) {
      empIds.push(row.incomingEmployeeId);
      if (row.outgoingEmployeeId) empIds.push(row.outgoingEmployeeId);
    }
    const employeeNames = await this.lookupEmployeeNamesFailOpen(empIds);

    return {
      items: rows.map((row) => this.toBriefDto(row, employeeNames)),
      total,
    };
  }

  // ─── Fail-Open Live Snapshot Queries ──────────────────────────────────────

  private async runSnapshotSource<T>(
    sourceName: string,
    fn: () => Promise<T>,
    fallback: T,
    degradedSources: string[],
  ): Promise<T> {
    try {
      return await fn();
    } catch (err: unknown) {
      const reason = isUndefinedTableError(err)
        ? "relation_missing_42P01"
        : sanitizeSecrets(err instanceof Error ? err.message : String(err), {
            maxLength: 200,
          });
      this.logger.warn(
        `[shift-roster] handoff snapshot source "${sourceName}" degraded (fail-open): ${reason}`,
      );
      if (!degradedSources.includes(sourceName)) {
        degradedSources.push(sourceName);
      }
      return fallback;
    }
  }

  private async runRawQuery<T>(sql: string, params: unknown[]): Promise<T[]> {
    const rows = await this.dataSource.query(sql, params);
    return Array.isArray(rows) ? (rows as T[]) : [];
  }

  private async lookupEmployeeNamesFailOpen(
    ids: readonly string[],
  ): Promise<Map<string, string>> {
    const unique = Array.from(
      new Set(ids.filter((id) => typeof id === "string" && isUuidShape(id))),
    );
    const map = new Map<string, string>();
    if (unique.length === 0) return map;
    try {
      const rows = await this.runRawQuery<RawEmployeeRow>(
        `SELECT "id", "name" FROM "employee" WHERE "id" = ANY($1::uuid[])`,
        [unique],
      );
      for (const row of rows) {
        if (!row?.id || typeof row.name !== "string") continue;
        const clean = scrubSingleLine(row.name, 120);
        if (clean) {
          map.set(String(row.id), clean);
        }
      }
    } catch (err: unknown) {
      const safeErr = isUndefinedTableError(err)
        ? "relation_missing_42P01"
        : sanitizeSecrets(err instanceof Error ? err.message : String(err), {
            maxLength: 160,
          });
      this.logger.warn(
        `[shift-roster] employee name lookup failed (fail-open): ${safeErr}`,
      );
    }
    return map;
  }

  private async queryOpenWarRooms(
    actor: ResolvedActor,
    projectId: string | null,
    memberProjectIds: Set<string> | null,
  ): Promise<
    Array<{
      id: string;
      title: string;
      severity: string | null;
      status: string | null;
      summary: string | null;
      updatedAt: Date | string | null;
    }>
  > {
    const conditions: string[] = [
      `w."status" IN ('open', 'mitigating', 'monitoring')`,
    ];
    const params: unknown[] = [];

    if (projectId) {
      params.push(projectId);
      conditions.push(`w."project_id" = $${params.length}`);
    } else if (!actor.isAdmin) {
      const memberIds = Array.from(memberProjectIds ?? []);
      params.push(actor.userId);
      const userParamIdx = params.length;
      if (memberIds.length > 0) {
        params.push(memberIds);
        const projParamIdx = params.length;
        conditions.push(
          `(w."created_by" = $${userParamIdx} OR w."lead_user_id" = $${userParamIdx} OR w."project_id" = ANY($${projParamIdx}::uuid[]))`,
        );
      } else {
        conditions.push(
          `(w."created_by" = $${userParamIdx} OR w."lead_user_id" = $${userParamIdx})`,
        );
      }
    }

    params.push(SNAPSHOT_MAX_ITEMS);
    const limitIdx = params.length;

    const rows = await this.runRawQuery<RawWarRoomRow>(
      `SELECT
         w."id" AS "id",
         w."title" AS "title",
         w."severity" AS "severity",
         w."status" AS "status",
         w."summary" AS "summary",
         w."updated_at" AS "updatedAt"
       FROM "incident_war_rooms" w
       WHERE ${conditions.join(" AND ")}
       ORDER BY
         CASE w."severity"
           WHEN 'SEV1' THEN 0
           WHEN 'SEV2' THEN 1
           WHEN 'SEV3' THEN 2
           ELSE 3
         END ASC,
         w."updated_at" DESC
       LIMIT $${limitIdx}`,
      params,
    );

    return rows
      .filter((r) => Boolean(r?.id))
      .map((r) => ({
        id: String(r.id),
        title: r.title ?? String(r.id),
        severity: r.severity,
        status: r.status,
        summary: r.summary,
        updatedAt: r.updatedAt,
      }));
  }

  private async queryPendingApprovals(now: Date): Promise<
    Array<{
      id: string;
      toolName: string | null;
      sessionId: string;
      waitingMinutes: number;
      reason: string | null;
    }>
  > {
    const rows = await this.runRawQuery<RawApprovalRow>(
      `SELECT
         COALESCE(NULLIF(TRIM(a."approvalKey"), ''), a."id"::text) AS "id",
         a."toolName" AS "toolName",
         a."sessionId" AS "sessionId",
         a."reason" AS "reason",
         a."createdAt" AS "createdAt"
       FROM "agent_approvals" a
       WHERE a."status" = 'pending'
         AND (a."expiresAt" IS NULL OR a."expiresAt" > $1)
       ORDER BY a."createdAt" ASC, a."id" ASC
       LIMIT $2`,
      [now, SNAPSHOT_MAX_ITEMS],
    );

    return rows
      .filter((r) => Boolean(r?.id) && Boolean(r?.sessionId))
      .map((r) => {
        const createdMs = toTimestampMs(r.createdAt);
        const waitingMinutes =
          createdMs > 0
            ? Math.max(
                0,
                Math.floor((now.getTime() - createdMs) / MS_PER_MINUTE),
              )
            : 0;
        return {
          id: String(r.id),
          toolName: r.toolName,
          sessionId: String(r.sessionId),
          waitingMinutes,
          reason: r.reason,
        };
      });
  }

  private async queryFailedExecutions(
    since: Date,
    now: Date,
    projectId: string | null,
  ): Promise<
    Array<{
      executionId: string;
      taskId: string;
      taskName: string | null;
      exitCode?: number;
      failedAt: Date | string;
      errorPreview: string | null;
    }>
  > {
    const params: unknown[] = [since];
    let projectJoin = "";
    let projectPredicate = "";
    if (projectId) {
      params.push(projectId);
      projectJoin = `INNER JOIN "tasks" t ON t."id" = e."taskId"`;
      projectPredicate = `AND t."projectId" = $${params.length}`;
    }
    params.push(SNAPSHOT_MAX_ITEMS);
    const limitIdx = params.length;

    const rows = await this.runRawQuery<RawFailedExecutionRow>(
      `WITH latest_per_task AS (
         SELECT
           e."taskId" AS "taskId",
           e."taskName" AS "taskName",
           e."id" AS "executionId",
           e."status" AS "status",
           e."exitCode" AS "exitCode",
           COALESCE(e."endTime", e."createdAt") AS "failedAt",
           COALESCE(NULLIF(TRIM(e."errorMessage"), ''), e."failureReason") AS "errorText",
           ROW_NUMBER() OVER (
             PARTITION BY e."taskId"
             ORDER BY COALESCE(e."endTime", e."createdAt") DESC, e."createdAt" DESC, e."id" DESC
           ) AS "rn"
         FROM "task_executions" e
         ${projectJoin}
         WHERE e."createdAt" >= $1
           AND e."synthetic" = false
           AND e."status" IN ('success', 'failed', 'timeout')
           ${projectPredicate}
       )
       SELECT
         l."executionId",
         l."taskId",
         l."taskName",
         l."exitCode",
         l."failedAt",
         l."errorText"
       FROM latest_per_task l
       WHERE l."rn" = 1
         AND l."status" IN ('failed', 'timeout')
       ORDER BY l."failedAt" DESC, l."executionId" DESC
       LIMIT $${limitIdx}`,
      params,
    );

    return rows
      .filter((r) => Boolean(r?.executionId) && Boolean(r?.taskId))
      .map((r) => ({
        executionId: String(r.executionId),
        taskId: String(r.taskId),
        taskName: r.taskName,
        exitCode: toOptionalInt(r.exitCode),
        failedAt: r.failedAt ?? now,
        errorPreview: r.errorText,
      }));
  }

  private async queryRecentDutyItems(
    since: Date,
    employeeIds: readonly string[],
    projectId: string | null,
  ): Promise<
    Array<{
      id: string;
      title: string | null;
      state: string | null;
      employeeId: string;
      priority?: number;
      slaAt: Date | string | null;
      updatedAt: Date | string | null;
    }>
  > {
    const params: unknown[] = [since, employeeIds];
    let projectPredicate = "";
    if (projectId) {
      params.push(projectId);
      projectPredicate = `AND (emp."project_id" IS NULL OR emp."project_id" = $${params.length})`;
    }
    params.push(SNAPSHOT_MAX_ITEMS);
    const limitIdx = params.length;

    const rows = await this.runRawQuery<RawDutyItemRow>(
      `SELECT
         w."id" AS "id",
         COALESCE(NULLIF(TRIM(bo."name"), ''), w."id"::text) AS "title",
         w."state" AS "state",
         w."employee_id" AS "employeeId",
         w."priority" AS "priority",
         w."sla_at" AS "slaAt",
         w."updated_at" AS "updatedAt"
       FROM "work_item" w
       LEFT JOIN "business_object" bo ON bo."id" = w."business_object_id"
       LEFT JOIN "employee" emp ON emp."id" = w."employee_id"
       WHERE (
         w."state" IN ('created', 'assigned', 'running', 'blocked', 'escalated', 'failed')
         OR w."updated_at" >= $1
       )
         AND w."employee_id" = ANY($2::uuid[])
         ${projectPredicate}
       ORDER BY
         CASE w."state"
           WHEN 'escalated' THEN 0
           WHEN 'blocked' THEN 1
           WHEN 'failed' THEN 2
           WHEN 'running' THEN 3
           ELSE 4
         END ASC,
         w."priority" DESC,
         w."updated_at" DESC
       LIMIT $${limitIdx}`,
      params,
    );

    return rows
      .filter((r) => Boolean(r?.id) && Boolean(r?.employeeId))
      .map((r) => ({
        id: String(r.id),
        title: r.title,
        state: r.state,
        employeeId: String(r.employeeId),
        priority: toOptionalInt(r.priority) ?? 0,
        slaAt: r.slaAt,
        updatedAt: r.updatedAt,
      }));
  }

  // ─── Authz, Visibility & Project Membership Helpers ───────────────────────

  private resolveActor(user: RequestUser | undefined | null): ResolvedActor {
    if (!user) {
      throw new AppError("STATUS_UNAUTHORIZED", {
        detail: "Authenticated user required",
      });
    }
    if (isApiKeyUser(user)) {
      if (
        typeof user.userId !== "number" ||
        !Number.isInteger(user.userId) ||
        user.userId <= 0
      ) {
        throw new AppError("STATUS_UNAUTHORIZED", {
          detail: "Invalid API key user identity",
        });
      }
      return {
        userId: user.userId,
        username: user.keyPrefix
          ? `api-key:${user.keyPrefix}`
          : `user:${user.userId}`,
        isAdmin: false,
      };
    }

    if (
      typeof user.id !== "number" ||
      !Number.isInteger(user.id) ||
      user.id <= 0
    ) {
      throw new AppError("STATUS_UNAUTHORIZED", {
        detail: "Invalid user identity",
      });
    }
    return {
      userId: user.id,
      username: user.username || `user:${user.id}`,
      isAdmin: user.role === UserRole.ADMIN,
    };
  }

  private requireAdmin(actor: ResolvedActor): void {
    if (!actor.isAdmin) {
      throw new AppError("STATUS_FORBIDDEN", { detail: "ADMIN role required" });
    }
  }

  private async applyReadVisibilityScope(
    actor: ResolvedActor,
    baseWhere: FindOptionsWhere<EmployeeShiftRoster>,
    requestedProjectId?: string,
  ): Promise<
    | FindOptionsWhere<EmployeeShiftRoster>
    | FindOptionsWhere<EmployeeShiftRoster>[]
  > {
    if (actor.isAdmin) {
      return baseWhere;
    }
    const memberProjectIds = await this.listUserProjectIds(actor.userId);
    if (requestedProjectId) {
      return memberProjectIds.has(requestedProjectId)
        ? baseWhere
        : { ...baseWhere, createdBy: actor.userId };
    }
    const clauses: FindOptionsWhere<EmployeeShiftRoster>[] = [
      { ...baseWhere, createdBy: actor.userId },
    ];
    if (memberProjectIds.size > 0) {
      clauses.push({
        ...baseWhere,
        projectId: In(Array.from(memberProjectIds)),
      });
    }
    return clauses;
  }

  private async applyBriefReadVisibilityScope(
    actor: ResolvedActor,
    baseWhere: FindOptionsWhere<EmployeeShiftHandoffBrief>,
    requestedProjectId?: string,
  ): Promise<
    | FindOptionsWhere<EmployeeShiftHandoffBrief>
    | FindOptionsWhere<EmployeeShiftHandoffBrief>[]
  > {
    if (actor.isAdmin) {
      return baseWhere;
    }
    const memberProjectIds = await this.listUserProjectIds(actor.userId);
    if (requestedProjectId) {
      return memberProjectIds.has(requestedProjectId)
        ? baseWhere
        : { ...baseWhere, createdBy: actor.userId };
    }
    const clauses: FindOptionsWhere<EmployeeShiftHandoffBrief>[] = [
      { ...baseWhere, createdBy: actor.userId },
    ];
    if (memberProjectIds.size > 0) {
      clauses.push({
        ...baseWhere,
        projectId: In(Array.from(memberProjectIds)),
      });
    }
    return clauses;
  }

  private async listUserProjectIds(userId: number): Promise<Set<string>> {
    try {
      const rows = await this.projectMembers.find({ where: { userId } });
      return new Set(
        rows
          .filter((row) => isProjectRole(row.role))
          .map((row) => row.projectId),
      );
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `Project membership listing failed (fail-closed) for user ${userId}: ${safeErr}`,
      );
      return new Set();
    }
  }

  // ─── Input Validation & Scrubbing ─────────────────────────────────────────

  private assertValidRoleSlot(raw: unknown): ShiftRoleSlot {
    if (
      typeof raw !== "string" ||
      !(SHIFT_ROLE_SLOTS as readonly string[]).includes(raw)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `roleSlot must be one of: ${SHIFT_ROLE_SLOTS.join(", ")}`,
      });
    }
    return raw as ShiftRoleSlot;
  }

  private assertValidTimezone(raw: unknown): string {
    if (!isValidIanaTimezone(raw)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "timezone must be a valid IANA timezone",
      });
    }
    return raw.trim();
  }

  private normalizeDaysOfWeek(raw: unknown): number[] {
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 7) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "daysOfWeek must be a non-empty array of integers 0..6",
      });
    }
    const set = new Set<number>();
    for (const value of raw) {
      if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < 0 ||
        value > 6
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail:
            "daysOfWeek entries must be integers between 0 (Sun) and 6 (Sat)",
        });
      }
      set.add(value);
    }
    return Array.from(set).sort((a, b) => a - b);
  }

  private assertStartMinute(raw: unknown): number {
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < 0 ||
      raw > 1439
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "startMinute must be an integer between 0 and 1439",
      });
    }
    return raw;
  }

  private assertEndMinute(raw: unknown): number {
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < 1 ||
      raw > 1440
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "endMinute must be an integer between 1 and 1440",
      });
    }
    return raw;
  }

  private assertBoolean(raw: unknown, field: string): boolean {
    if (typeof raw !== "boolean") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be a boolean`,
      });
    }
    return raw;
  }

  private requireUuid(raw: unknown, field: string): string {
    if (typeof raw !== "string" || !isUuidShape(raw.trim())) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be a valid UUID`,
      });
    }
    return raw.trim();
  }

  private normalizeOptionalUuid(raw: unknown, field: string): string | null {
    if (raw === undefined || raw === null || raw === "") {
      return null;
    }
    return this.requireUuid(raw, field);
  }

  private normalizeListLimit(
    raw: unknown,
    defaultLimit: number,
    maxLimit: number,
  ): number {
    if (raw === undefined || raw === null || raw === "") {
      return defaultLimit;
    }
    const n = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isInteger(n) || n < 1) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `limit must be an integer between 1 and ${maxLimit}`,
      });
    }
    return Math.min(n, maxLimit);
  }

  private normalizeWindowHours(raw: unknown): number {
    if (raw === undefined || raw === null || raw === "") {
      return DEFAULT_HANDOFF_WINDOW_HOURS;
    }
    const n = typeof raw === "number" ? raw : Number(raw);
    if (
      !Number.isInteger(n) ||
      n < MIN_HANDOFF_WINDOW_HOURS ||
      n > MAX_HANDOFF_WINDOW_HOURS
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `windowHours must be an integer between ${MIN_HANDOFF_WINDOW_HOURS} and ${MAX_HANDOFF_WINDOW_HOURS}`,
      });
    }
    return n;
  }

  private parseIsoDate(raw: unknown, field: string): Date {
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be a valid ISO-8601 date`,
      });
    }
    const ms = Date.parse(raw);
    if (Number.isNaN(ms)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be a valid ISO-8601 date`,
      });
    }
    return new Date(ms);
  }

  private assertRawTextWithinLimit(raw: unknown, field: string): string {
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be a string`,
      });
    }
    if (Buffer.byteLength(raw, "utf8") > MAX_RAW_TEXT_BYTES) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} exceeds maximum allowed payload size`,
      });
    }
    return raw;
  }

  private requireScrubbedSingleLine(
    raw: unknown,
    field: string,
    maxLength: number,
  ): string {
    const str = this.assertRawTextWithinLimit(raw, field);
    const scrubbed = scrubSingleLine(str, maxLength);
    if (!scrubbed) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be a non-empty string`,
      });
    }
    return scrubbed;
  }

  private normalizeOptionalScrubbedSingleLine(
    raw: unknown,
    field: string,
    maxLength: number,
  ): string | null {
    const str = this.assertRawTextWithinLimit(raw, field);
    const scrubbed = scrubSingleLine(str, maxLength);
    return scrubbed || null;
  }

  private normalizeScrubbedMultiLine(
    raw: unknown,
    field: string,
    maxLength: number,
  ): string | null {
    const str = this.assertRawTextWithinLimit(raw, field);
    const scrubbed = scrubMultiLine(str, maxLength);
    return scrubbed || null;
  }

  // ─── DTO Mapping & Fail-Open Audit ────────────────────────────────────────

  private toShiftDto(
    row: EmployeeShiftRoster,
    employeeName: string | null,
  ): ShiftRosterDto {
    return {
      id: row.id,
      name: row.name,
      projectId: row.projectId ?? null,
      employeeId: row.employeeId,
      employeeName,
      roleSlot: row.roleSlot,
      timezone: row.timezone || "UTC",
      daysOfWeek: Array.isArray(row.daysOfWeek) ? [...row.daysOfWeek] : [],
      startMinute: row.startMinute,
      endMinute: row.endMinute,
      enabled: Boolean(row.enabled),
      handoffChannel: row.handoffChannel ?? null,
      createdBy: row.createdBy ?? null,
      createdAt: toIsoString(row.createdAt),
      updatedAt: toIsoString(row.updatedAt),
    };
  }

  private toBriefDto(
    row: EmployeeShiftHandoffBrief,
    employeeNames: Map<string, string>,
  ): ShiftHandoffBriefDto {
    const rawJson = (row.briefJson ?? {}) as Partial<ShiftHandoffBriefJsonDto>;
    const riskLevel: HandoffRiskLevel =
      rawJson.riskLevel === "critical" ||
      rawJson.riskLevel === "high" ||
      rawJson.riskLevel === "medium" ||
      rawJson.riskLevel === "low"
        ? rawJson.riskLevel
        : "low";

    const incomingName =
      employeeNames.get(row.incomingEmployeeId) ??
      rawJson.incomingEmployee?.name ??
      null;
    const outgoingName = row.outgoingEmployeeId
      ? (employeeNames.get(row.outgoingEmployeeId) ??
        rawJson.outgoingEmployee?.name ??
        null)
      : null;

    const briefJson: ShiftHandoffBriefJsonDto = {
      schemaVersion: SHIFT_HANDOFF_BRIEF_SCHEMA_VERSION,
      generatedAt: rawJson.generatedAt ?? toIsoString(row.createdAt),
      windowHours: rawJson.windowHours ?? row.windowHours,
      roleSlot: rawJson.roleSlot ?? null,
      projectId: rawJson.projectId ?? row.projectId ?? null,
      outgoingEmployee: row.outgoingEmployeeId
        ? (rawJson.outgoingEmployee ?? {
            id: row.outgoingEmployeeId,
            name: outgoingName ?? row.outgoingEmployeeId,
          })
        : null,
      incomingEmployee: rawJson.incomingEmployee ?? {
        id: row.incomingEmployeeId,
        name: incomingName ?? row.incomingEmployeeId,
      },
      riskLevel,
      openIncidents: Array.isArray(rawJson.openIncidents)
        ? rawJson.openIncidents
        : [],
      pendingApprovals: Array.isArray(rawJson.pendingApprovals)
        ? rawJson.pendingApprovals
        : [],
      failedRuns: Array.isArray(rawJson.failedRuns) ? rawJson.failedRuns : [],
      recentDutyItems: Array.isArray(rawJson.recentDutyItems)
        ? rawJson.recentDutyItems
        : [],
      actionChecklist: Array.isArray(rawJson.actionChecklist)
        ? rawJson.actionChecklist
        : [],
      outgoingNote: rawJson.outgoingNote ?? null,
      degradedSources: Array.isArray(rawJson.degradedSources)
        ? rawJson.degradedSources
        : [],
    };

    return {
      id: row.id,
      persisted: true,
      projectId: row.projectId ?? null,
      outgoingEmployeeId: row.outgoingEmployeeId ?? null,
      outgoingEmployeeName: outgoingName,
      incomingEmployeeId: row.incomingEmployeeId,
      incomingEmployeeName: incomingName,
      windowHours: row.windowHours,
      riskLevel,
      summaryMarkdown: row.summaryMarkdown ?? "",
      briefJson,
      contentSha256: row.contentSha256,
      createdBy: row.createdBy ?? null,
      createdAt: toIsoString(row.createdAt),
    };
  }

  private async writeAuditFailOpen(
    action: string,
    resourceId: string,
    actor: ResolvedActor,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor.userId,
        username: actor.username,
        action,
        resource: SHIFT_ROSTER_AUDIT_RESOURCE,
        resourceId,
        detail,
        result: "success",
      });
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `Shift roster audit write failed (fail-open) on ${action} (${resourceId}): ${safeErr}`,
      );
    }
  }
}
