// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1014 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { type FindOptionsWhere, In, Repository } from "typeorm";
import type { QueryDeepPartialEntity } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { AuditService } from "../audit/audit.service";
import {
  isProjectRole,
  ProjectMember,
} from "../project/entities/project-member.entity";
import { UserRole } from "../users/entities/user.entity";
import {
  DEFAULT_WAR_ROOM_LIST_LIMIT,
  MAX_ACTION_ITEMS_PER_ROOM,
  MAX_ACTION_ITEM_OWNER_NOTE_LENGTH,
  MAX_ACTION_ITEM_TARGET_REF_LENGTH,
  MAX_ACTION_ITEM_TITLE_LENGTH,
  MAX_EVENT_DETAIL_LENGTH,
  MAX_EVENT_SOURCE_REF_LENGTH,
  MAX_EVENT_TITLE_LENGTH,
  MAX_LINKED_IDS_PER_GROUP,
  MAX_WAR_ROOM_LIST_LIMIT,
  MAX_WAR_ROOM_SUMMARY_LENGTH,
  MAX_WAR_ROOM_TITLE_LENGTH,
  type CreateIncidentWarRoomDto,
  type CreateIncidentWarRoomEventDto,
  type IncidentActionItemDto,
  type IncidentActionItemInputDto,
  type IncidentPostmortemExportDto,
  type IncidentWarRoomDetailDto,
  type IncidentWarRoomDto,
  type IncidentWarRoomEventDto,
  type IncidentWarRoomListResponseDto,
  type ListIncidentWarRoomsQueryDto,
  type UpdateIncidentWarRoomDto,
} from "./dto/incident-war-room.dto";
import {
  INCIDENT_ACTION_ITEM_KINDS,
  INCIDENT_ACTION_ITEM_STATUSES,
  INCIDENT_SEVERITIES,
  INCIDENT_WAR_ROOM_STATUSES,
  IncidentWarRoom,
  type IncidentActionItem,
  type IncidentActionItemKind,
  type IncidentActionItemStatus,
  type IncidentSeverity,
  type IncidentWarRoomStatus,
} from "./entities/incident-war-room.entity";
import {
  INCIDENT_WAR_ROOM_EVENT_KINDS,
  IncidentWarRoomEvent,
  type IncidentWarRoomEventKind,
} from "./entities/incident-war-room-event.entity";
import {
  compareWarRoomEventsChronologically,
  renderIncidentPostmortem,
  scrubMultiLineText,
  scrubSingleLineText,
} from "./postmortem-renderer.util";

export const INCIDENT_WAR_ROOM_AUDIT_RESOURCE = "incident_war_room" as const;
export const INCIDENT_WAR_ROOM_CREATE_AUDIT_ACTION =
  "incident_war_room.create" as const;
export const INCIDENT_WAR_ROOM_UPDATE_AUDIT_ACTION =
  "incident_war_room.update" as const;
export const INCIDENT_WAR_ROOM_POSTMORTEM_EXPORT_AUDIT_ACTION =
  "incident_war_room.postmortem_export" as const;

const MAX_RAW_TEXT_BYTES = 32_768;
const SAFE_REF_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

interface ResolvedActor {
  userId: number;
  username: string;
  isAdmin: boolean;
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
  const ms = toTimestampMs(value);
  return new Date(ms).toISOString();
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

@Injectable()
export class IncidentWarRoomService {
  private readonly logger = new Logger(IncidentWarRoomService.name);

  constructor(
    @InjectRepository(IncidentWarRoom)
    private readonly warRooms: Repository<IncidentWarRoom>,
    @InjectRepository(IncidentWarRoomEvent)
    private readonly events: Repository<IncidentWarRoomEvent>,
    @InjectRepository(ProjectMember)
    private readonly projectMembers: Repository<ProjectMember>,
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  // ─── Query & Read Paths ────────────────────────────────────────────────────

  /**
   * Lists incident war rooms visible to the caller, filtered by optional
   * `status`, `severity`, `projectId`, and capped at `limit` (1..200).
   *
   * Visibility policy:
   *  - Global `ADMIN`: all war rooms;
   *  - Non-ADMIN (`USER` or API key): creator (`createdBy === userId`), lead
   *    (`leadUserId === userId`), or member of `warRoom.projectId` via
   *    `project_members` (fail-closed on membership lookup error).
   */
  async listWarRooms(
    user: RequestUser,
    query: ListIncidentWarRoomsQueryDto = {},
  ): Promise<IncidentWarRoomListResponseDto> {
    const actor = this.resolveActor(user);

    const status =
      query.status !== undefined && (query.status as string) !== ""
        ? this.assertValidStatus(query.status)
        : undefined;
    const severity =
      query.severity !== undefined && (query.severity as string) !== ""
        ? this.assertValidSeverity(query.severity)
        : undefined;
    const projectId =
      query.projectId !== undefined && query.projectId !== ""
        ? this.requireUuid(query.projectId, "projectId")
        : undefined;
    const limit = this.normalizeListLimit(query.limit);

    const baseWhere: FindOptionsWhere<IncidentWarRoom> = {};
    if (status) baseWhere.status = status;
    if (severity) baseWhere.severity = severity;
    if (projectId) baseWhere.projectId = projectId;

    let where:
      FindOptionsWhere<IncidentWarRoom> | FindOptionsWhere<IncidentWarRoom>[];

    if (actor.isAdmin) {
      where = baseWhere;
    } else {
      const memberProjectIds = await this.listUserProjectIds(actor.userId);
      if (projectId) {
        where = memberProjectIds.has(projectId)
          ? baseWhere
          : [
              { ...baseWhere, createdBy: actor.userId },
              { ...baseWhere, leadUserId: actor.userId },
            ];
      } else {
        const visibilityClauses: FindOptionsWhere<IncidentWarRoom>[] = [
          { ...baseWhere, createdBy: actor.userId },
          { ...baseWhere, leadUserId: actor.userId },
        ];
        if (memberProjectIds.size > 0) {
          visibilityClauses.push({
            ...baseWhere,
            projectId: In(Array.from(memberProjectIds)),
          });
        }
        where = visibilityClauses;
      }
    }

    const [rows, total] = await this.warRooms.findAndCount({
      where,
      order: { updatedAt: "DESC", createdAt: "DESC", id: "DESC" },
      take: limit,
    });

    return {
      items: rows.map((row) => this.toWarRoomDto(row)),
      total,
    };
  }

  /**
   * Returns a single war room with its full chronological timeline events.
   * Enforces read visibility; returns 404 when absent or unauthorized (no
   * existence oracle).
   */
  async getWarRoomDetail(
    user: RequestUser,
    warRoomId: string,
  ): Promise<IncidentWarRoomDetailDto> {
    const actor = this.resolveActor(user);
    const id = this.requireUuid(warRoomId, "id");
    const warRoom = await this.findVisibleWarRoomOrThrow(actor, id);
    const timeline = await this.loadChronologicalEvents(warRoom.id);

    return {
      ...this.toWarRoomDto(warRoom),
      events: timeline.map((ev) => this.toEventDto(ev)),
    };
  }

  // ─── Write Paths ───────────────────────────────────────────────────────────

  /**
   * Opens a new incident war room, inserts the opening `alert` timeline event,
   * and writes a fail-open `incident_war_room.create` audit entry.
   */
  async createWarRoom(
    user: RequestUser,
    dto: CreateIncidentWarRoomDto,
  ): Promise<IncidentWarRoomDetailDto> {
    const actor = this.resolveActor(user);

    const title = this.requireScrubbedSingleLine(
      dto.title,
      "title",
      MAX_WAR_ROOM_TITLE_LENGTH,
    );
    const severity: IncidentSeverity =
      dto.severity !== undefined
        ? this.assertValidSeverity(dto.severity)
        : "SEV2";
    const summary =
      dto.summary !== undefined
        ? this.normalizeScrubbedMultiLine(
            dto.summary,
            "summary",
            MAX_WAR_ROOM_SUMMARY_LENGTH,
          )
        : "";
    const projectId = this.normalizeOptionalUuid(dto.projectId, "projectId");
    if (projectId !== null && !actor.isAdmin) {
      const canWrite = await this.hasProjectWriteRole(actor.userId, projectId);
      if (!canWrite) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail:
            "You must have editor or admin role in the specified project to open a project-scoped war room",
        });
      }
    }

    const leadUserId =
      dto.leadUserId === undefined
        ? actor.userId
        : this.normalizeOptionalUserId(dto.leadUserId, "leadUserId");

    const linkedExecutionIds = this.normalizeLinkedIdArray(
      dto.linkedExecutionIds,
      "linkedExecutionIds",
    );
    const linkedSessionIds = this.normalizeLinkedIdArray(
      dto.linkedSessionIds,
      "linkedSessionIds",
    );
    const linkedOrchestrationRunIds = this.normalizeLinkedIdArray(
      dto.linkedOrchestrationRunIds,
      "linkedOrchestrationRunIds",
    );
    const linkedSopIds = this.normalizeLinkedIdArray(
      dto.linkedSopIds,
      "linkedSopIds",
    );
    const participatingEmployeeIds = this.normalizeLinkedIdArray(
      dto.participatingEmployeeIds,
      "participatingEmployeeIds",
    );
    const actionItems = this.normalizeActionItems(dto.actionItems);

    const initialEventDetail =
      dto.initialEventDetail !== undefined
        ? this.normalizeScrubbedMultiLine(
            dto.initialEventDetail,
            "initialEventDetail",
            MAX_EVENT_DETAIL_LENGTH,
          )
        : summary ||
          `Incident war room opened at severity ${severity} by user:${actor.userId}.`;

    const entity = this.warRooms.create({
      projectId,
      title,
      severity,
      status: "open",
      summary,
      leadUserId,
      linkedExecutionIds,
      linkedSessionIds,
      linkedOrchestrationRunIds,
      linkedSopIds,
      participatingEmployeeIds,
      actionItems,
      createdBy: actor.userId,
      resolvedAt: null,
    });
    const savedRoom = await this.warRooms.save(entity);

    const initialEventTitle = scrubSingleLineText(
      `War room opened (${severity}): ${title}`,
      MAX_EVENT_TITLE_LENGTH,
    );
    const initialSourceRef =
      linkedExecutionIds[0] ??
      linkedSessionIds[0] ??
      linkedOrchestrationRunIds[0] ??
      null;

    const initialEventEntity = this.events.create({
      warRoomId: savedRoom.id,
      eventKind: "alert",
      title: initialEventTitle || "War room opened",
      detail: initialEventDetail,
      sourceRef: initialSourceRef
        ? scrubSingleLineText(initialSourceRef, MAX_EVENT_SOURCE_REF_LENGTH) ||
          null
        : null,
      actorUserId: actor.userId,
      actorEmployeeId: null,
      occurredAt: savedRoom.createdAt ?? new Date(),
    });
    const savedEvent = await this.events.save(initialEventEntity);

    await this.writeAuditFailOpen(
      INCIDENT_WAR_ROOM_CREATE_AUDIT_ACTION,
      savedRoom.id,
      actor,
      {
        projectId: savedRoom.projectId,
        severity: savedRoom.severity,
        status: savedRoom.status,
        leadUserId: savedRoom.leadUserId,
        linkedExecutionCount: linkedExecutionIds.length,
        linkedSessionCount: linkedSessionIds.length,
        linkedOrchestrationRunCount: linkedOrchestrationRunIds.length,
        linkedSopCount: linkedSopIds.length,
        participatingEmployeeCount: participatingEmployeeIds.length,
        actionItemCount: actionItems.length,
      },
    );

    return {
      ...this.toWarRoomDto(savedRoom),
      events: [this.toEventDto(savedEvent)],
    };
  }

  /**
   * Updates an existing incident war room via targeted column `update()`.
   *
   * Authorization:
   *  - Must be visible to caller (else 404 to prevent existence leakage);
   *  - Only global `ADMIN`, creator (`createdBy === userId`), or lead
   *    (`leadUserId === userId`) may mutate (else 403).
   *
   * Lifecycle hooks:
   *  - Transition into `resolved` auto-stamps `resolvedAt`;
   *  - Transition away from `resolved` clears `resolvedAt` to `null`;
   *  - Any actual `status` change appends an automatic `status_change` event;
   *  - Emits fail-open `incident_war_room.update` audit log.
   */
  async updateWarRoom(
    user: RequestUser,
    warRoomId: string,
    dto: UpdateIncidentWarRoomDto,
  ): Promise<IncidentWarRoomDetailDto> {
    const actor = this.resolveActor(user);
    const id = this.requireUuid(warRoomId, "id");
    const existing = await this.findVisibleWarRoomOrThrow(actor, id);

    const canMutate =
      actor.isAdmin ||
      existing.createdBy === actor.userId ||
      existing.leadUserId === actor.userId;
    if (!canMutate) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail:
          "Only the incident creator, lead, or an administrator can update this war room",
      });
    }

    const patch: QueryDeepPartialEntity<IncidentWarRoom> = {};
    const changedFields: string[] = [];

    if (dto.title !== undefined) {
      patch.title = this.requireScrubbedSingleLine(
        dto.title,
        "title",
        MAX_WAR_ROOM_TITLE_LENGTH,
      );
      changedFields.push("title");
    }

    if (dto.severity !== undefined) {
      patch.severity = this.assertValidSeverity(dto.severity);
      changedFields.push("severity");
    }

    let nextStatus: IncidentWarRoomStatus | undefined;
    if (dto.status !== undefined) {
      nextStatus = this.assertValidStatus(dto.status);
      patch.status = nextStatus;
      changedFields.push("status");
    }

    if (dto.summary !== undefined) {
      patch.summary = this.normalizeScrubbedMultiLine(
        dto.summary,
        "summary",
        MAX_WAR_ROOM_SUMMARY_LENGTH,
      );
      changedFields.push("summary");
    }

    if (dto.leadUserId !== undefined) {
      patch.leadUserId = this.normalizeOptionalUserId(
        dto.leadUserId,
        "leadUserId",
      );
      changedFields.push("leadUserId");
    }

    if (dto.linkedExecutionIds !== undefined) {
      patch.linkedExecutionIds = this.normalizeLinkedIdArray(
        dto.linkedExecutionIds,
        "linkedExecutionIds",
      );
      changedFields.push("linkedExecutionIds");
    }

    if (dto.linkedSessionIds !== undefined) {
      patch.linkedSessionIds = this.normalizeLinkedIdArray(
        dto.linkedSessionIds,
        "linkedSessionIds",
      );
      changedFields.push("linkedSessionIds");
    }

    if (dto.linkedOrchestrationRunIds !== undefined) {
      patch.linkedOrchestrationRunIds = this.normalizeLinkedIdArray(
        dto.linkedOrchestrationRunIds,
        "linkedOrchestrationRunIds",
      );
      changedFields.push("linkedOrchestrationRunIds");
    }

    if (dto.linkedSopIds !== undefined) {
      patch.linkedSopIds = this.normalizeLinkedIdArray(
        dto.linkedSopIds,
        "linkedSopIds",
      );
      changedFields.push("linkedSopIds");
    }

    if (dto.participatingEmployeeIds !== undefined) {
      patch.participatingEmployeeIds = this.normalizeLinkedIdArray(
        dto.participatingEmployeeIds,
        "participatingEmployeeIds",
      );
      changedFields.push("participatingEmployeeIds");
    }

    if (dto.actionItems !== undefined) {
      patch.actionItems = this.normalizeActionItems(dto.actionItems);
      changedFields.push("actionItems");
    }

    const statusNote =
      dto.statusNote !== undefined
        ? this.normalizeScrubbedMultiLine(
            dto.statusNote,
            "statusNote",
            MAX_EVENT_DETAIL_LENGTH,
          )
        : "";

    const now = new Date();
    const statusTransitioned =
      nextStatus !== undefined && nextStatus !== existing.status;

    if (statusTransitioned) {
      if (nextStatus === "resolved") {
        patch.resolvedAt = now;
        changedFields.push("resolvedAt");
      } else if (existing.status === "resolved") {
        patch.resolvedAt = null;
        changedFields.push("resolvedAt");
      }
    }

    if (changedFields.length > 0) {
      patch.updatedAt = now;
      await this.warRooms.update({ id: existing.id }, patch);
    }

    if (statusTransitioned && nextStatus) {
      const statusEventTitle = scrubSingleLineText(
        `Status changed: ${existing.status} -> ${nextStatus}`,
        MAX_EVENT_TITLE_LENGTH,
      );
      const statusEventDetail =
        statusNote ||
        `Incident status transitioned from ${existing.status} to ${nextStatus}.`;
      const statusEvent = this.events.create({
        warRoomId: existing.id,
        eventKind: "status_change",
        title: statusEventTitle,
        detail: statusEventDetail,
        sourceRef: null,
        actorUserId: actor.userId,
        actorEmployeeId: null,
        occurredAt: now,
      });
      await this.events.save(statusEvent);
    }

    if (changedFields.length > 0) {
      await this.writeAuditFailOpen(
        INCIDENT_WAR_ROOM_UPDATE_AUDIT_ACTION,
        existing.id,
        actor,
        {
          changedFields,
          previousStatus: existing.status,
          nextStatus: nextStatus ?? existing.status,
          severity:
            (patch.severity as IncidentSeverity | undefined) ??
            existing.severity,
        },
      );
    }

    const reloaded =
      (await this.warRooms.findOne({ where: { id: existing.id } })) ?? existing;
    const timeline = await this.loadChronologicalEvents(existing.id);

    return {
      ...this.toWarRoomDto(reloaded),
      events: timeline.map((ev) => this.toEventDto(ev)),
    };
  }

  /**
   * Appends a scrubbed operational timeline event to a war room visible to the
   * caller and bumps `warRoom.updatedAt` via targeted single-column update.
   */
  async appendEvent(
    user: RequestUser,
    warRoomId: string,
    dto: CreateIncidentWarRoomEventDto,
  ): Promise<IncidentWarRoomEventDto> {
    const actor = this.resolveActor(user);
    const id = this.requireUuid(warRoomId, "id");
    const warRoom = await this.findVisibleWarRoomOrThrow(actor, id);

    const canDirectlyMutate =
      actor.isAdmin ||
      warRoom.createdBy === actor.userId ||
      warRoom.leadUserId === actor.userId;
    if (!canDirectlyMutate) {
      const hasProjectWrite =
        warRoom.projectId !== null &&
        (await this.hasProjectWriteRole(actor.userId, warRoom.projectId));
      if (!hasProjectWrite) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail:
            "Only project editors/admins, the incident creator, lead, or an administrator can append timeline events",
        });
      }
    }

    const eventKind = this.assertValidEventKind(dto.eventKind);
    const title = this.requireScrubbedSingleLine(
      dto.title,
      "title",
      MAX_EVENT_TITLE_LENGTH,
    );
    const detail =
      dto.detail !== undefined
        ? this.normalizeScrubbedMultiLine(
            dto.detail,
            "detail",
            MAX_EVENT_DETAIL_LENGTH,
          )
        : "";
    const sourceRef =
      dto.sourceRef !== undefined && dto.sourceRef !== null
        ? this.normalizeOptionalScrubbedSingleLine(
            dto.sourceRef,
            "sourceRef",
            MAX_EVENT_SOURCE_REF_LENGTH,
          )
        : null;
    const actorEmployeeId = this.normalizeOptionalUuid(
      dto.actorEmployeeId,
      "actorEmployeeId",
    );

    const now = new Date();
    const occurredAt =
      dto.occurredAt !== undefined
        ? this.parseRequiredIsoDate(dto.occurredAt, "occurredAt")
        : now;

    const entity = this.events.create({
      warRoomId: warRoom.id,
      eventKind,
      title,
      detail,
      sourceRef,
      actorUserId: actor.userId,
      actorEmployeeId,
      occurredAt,
    });
    const saved = await this.events.save(entity);

    await this.warRooms.update({ id: warRoom.id }, { updatedAt: now });

    return this.toEventDto(saved);
  }

  /**
   * Synthesizes a deterministic, secret-scrubbed Auto-Postmortem Markdown &
   * JSON export with a 64-character SHA-256 `contentSha256` digest and writes
   * a fail-open `incident_war_room.postmortem_export` audit log.
   */
  async generatePostmortem(
    user: RequestUser,
    warRoomId: string,
    opts: { generatedAt?: Date } = {},
  ): Promise<IncidentPostmortemExportDto> {
    const actor = this.resolveActor(user);
    const id = this.requireUuid(warRoomId, "id");
    const warRoom = await this.findVisibleWarRoomOrThrow(actor, id);
    const timeline = await this.loadChronologicalEvents(warRoom.id);

    const exported = renderIncidentPostmortem({
      warRoom,
      events: timeline,
      generatedAt: opts.generatedAt,
    });

    await this.writeAuditFailOpen(
      INCIDENT_WAR_ROOM_POSTMORTEM_EXPORT_AUDIT_ACTION,
      warRoom.id,
      actor,
      {
        warRoomId: warRoom.id,
        severity: warRoom.severity,
        status: warRoom.status,
        eventCount: timeline.length,
        actionItemCount: exported.postmortem.actionItemSummary.total,
        contentSha256: exported.contentSha256,
        scrubbed: exported.scrubbed,
      },
    );

    return exported;
  }

  // ─── Visibility & Project Membership Helpers ───────────────────────────────

  private resolveActor(user: RequestUser | null | undefined): ResolvedActor {
    if (!user) {
      throw new AppError("STATUS_UNAUTHORIZED", {
        detail: "Authenticated user is required.",
      });
    }
    if (isApiKeyUser(user)) {
      if (!Number.isInteger(user.userId) || user.userId <= 0) {
        throw new AppError("STATUS_UNAUTHORIZED", {
          detail: "Authenticated user ID is invalid.",
        });
      }
      return {
        userId: user.userId,
        username: `api-key:${user.keyPrefix}`,
        isAdmin: false,
      };
    }
    if (!Number.isInteger(user.id) || user.id <= 0) {
      throw new AppError("STATUS_UNAUTHORIZED", {
        detail: "Authenticated user ID is invalid.",
      });
    }
    return {
      userId: user.id,
      username: user.username || `user:${user.id}`,
      isAdmin: user.role === UserRole.ADMIN,
    };
  }

  private async findVisibleWarRoomOrThrow(
    actor: ResolvedActor,
    warRoomId: string,
  ): Promise<IncidentWarRoom> {
    const warRoom = await this.warRooms.findOne({ where: { id: warRoomId } });
    if (!warRoom) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "Incident war room not found",
      });
    }
    const visible = await this.canViewWarRoom(actor, warRoom);
    if (!visible) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "Incident war room not found",
      });
    }
    return warRoom;
  }

  private async canViewWarRoom(
    actor: ResolvedActor,
    warRoom: IncidentWarRoom,
  ): Promise<boolean> {
    if (actor.isAdmin) return true;
    if (
      warRoom.createdBy === actor.userId ||
      warRoom.leadUserId === actor.userId
    ) {
      return true;
    }
    if (warRoom.projectId !== null) {
      return this.isProjectMember(actor.userId, warRoom.projectId);
    }
    return false;
  }

  private async isProjectMember(
    userId: number,
    projectId: string,
  ): Promise<boolean> {
    try {
      const row = await this.projectMembers.findOne({
        where: { projectId, userId },
      });
      return !!row && isProjectRole(row.role);
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `Project membership check failed (fail-closed) for user ${userId}: ${safeErr}`,
      );
      return false;
    }
  }

  private async hasProjectWriteRole(
    userId: number,
    projectId: string,
  ): Promise<boolean> {
    try {
      const row = await this.projectMembers.findOne({
        where: { projectId, userId },
      });
      return !!row && (row.role === "editor" || row.role === "admin");
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `Project write-role check failed (fail-closed) for user ${userId}: ${safeErr}`,
      );
      return false;
    }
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

  private async loadChronologicalEvents(
    warRoomId: string,
  ): Promise<IncidentWarRoomEvent[]> {
    const rows = await this.events.find({
      where: { warRoomId },
      order: { occurredAt: "ASC", createdAt: "ASC" },
    });
    return [...rows].sort(compareWarRoomEventsChronologically);
  }

  // ─── Input Validation & Sanitization ───────────────────────────────────────

  private assertValidSeverity(raw: unknown): IncidentSeverity {
    if (
      typeof raw !== "string" ||
      !(INCIDENT_SEVERITIES as readonly string[]).includes(raw)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `severity must be one of: ${INCIDENT_SEVERITIES.join(", ")}`,
      });
    }
    return raw as IncidentSeverity;
  }

  private assertValidStatus(raw: unknown): IncidentWarRoomStatus {
    if (
      typeof raw !== "string" ||
      !(INCIDENT_WAR_ROOM_STATUSES as readonly string[]).includes(raw)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `status must be one of: ${INCIDENT_WAR_ROOM_STATUSES.join(", ")}`,
      });
    }
    return raw as IncidentWarRoomStatus;
  }

  private assertValidEventKind(raw: unknown): IncidentWarRoomEventKind {
    if (
      typeof raw !== "string" ||
      !(INCIDENT_WAR_ROOM_EVENT_KINDS as readonly string[]).includes(raw)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `eventKind must be one of: ${INCIDENT_WAR_ROOM_EVENT_KINDS.join(", ")}`,
      });
    }
    return raw as IncidentWarRoomEventKind;
  }

  private assertValidActionItemKind(raw: unknown): IncidentActionItemKind {
    if (
      typeof raw !== "string" ||
      !(INCIDENT_ACTION_ITEM_KINDS as readonly string[]).includes(raw)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `actionItems[].kind must be one of: ${INCIDENT_ACTION_ITEM_KINDS.join(", ")}`,
      });
    }
    return raw as IncidentActionItemKind;
  }

  private assertValidActionItemStatus(raw: unknown): IncidentActionItemStatus {
    if (
      typeof raw !== "string" ||
      !(INCIDENT_ACTION_ITEM_STATUSES as readonly string[]).includes(raw)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `actionItems[].status must be one of: ${INCIDENT_ACTION_ITEM_STATUSES.join(", ")}`,
      });
    }
    return raw as IncidentActionItemStatus;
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

  private normalizeOptionalUserId(raw: unknown, field: string): number | null {
    if (raw === undefined || raw === null) {
      return null;
    }
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be a positive integer`,
      });
    }
    return raw;
  }

  private normalizeListLimit(raw: unknown): number {
    if (raw === undefined || raw === null || raw === "") {
      return DEFAULT_WAR_ROOM_LIST_LIMIT;
    }
    const n = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isInteger(n) || n < 1) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `limit must be an integer between 1 and ${MAX_WAR_ROOM_LIST_LIMIT}`,
      });
    }
    return Math.min(n, MAX_WAR_ROOM_LIST_LIMIT);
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
    const scrubbed = scrubSingleLineText(str, maxLength);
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
    const scrubbed = scrubSingleLineText(str, maxLength);
    return scrubbed || null;
  }

  private normalizeScrubbedMultiLine(
    raw: unknown,
    field: string,
    maxLength: number,
  ): string {
    const str = this.assertRawTextWithinLimit(raw, field);
    return scrubMultiLineText(str, maxLength);
  }

  private normalizeLinkedIdArray(raw: unknown, field: string): string[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be an array of strings`,
      });
    }
    if (raw.length > MAX_LINKED_IDS_PER_GROUP) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} supports at most ${MAX_LINKED_IDS_PER_GROUP} entries`,
      });
    }
    const out: string[] = [];
    const seen = new Set<string>();
    for (const entry of raw) {
      if (typeof entry !== "string") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${field} entries must be strings`,
        });
      }
      const trimmed = entry.trim();
      if (!trimmed) continue;
      if (!isUuidShape(trimmed) && !SAFE_REF_ID_RE.test(trimmed)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${field} contains an invalid identifier format`,
        });
      }
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        out.push(trimmed);
      }
    }
    return out;
  }

  private normalizeActionItems(
    raw: readonly IncidentActionItemInputDto[] | undefined,
  ): IncidentActionItem[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "actionItems must be an array",
      });
    }
    if (raw.length > MAX_ACTION_ITEMS_PER_ROOM) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `actionItems supports at most ${MAX_ACTION_ITEMS_PER_ROOM} items`,
      });
    }
    const out: IncidentActionItem[] = [];
    const seenIds = new Set<string>();
    for (const item of raw) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "actionItems entries must be objects",
        });
      }
      const candidateId =
        typeof item.id === "string" && item.id.trim().length > 0
          ? scrubSingleLineText(item.id, 64)
          : randomUUID();
      if (!candidateId || !SAFE_REF_ID_RE.test(candidateId)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "actionItems[].id has an invalid format",
        });
      }
      if (seenIds.has(candidateId)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Duplicate action item id: ${candidateId}`,
        });
      }
      seenIds.add(candidateId);

      const title = this.requireScrubbedSingleLine(
        item.title,
        "actionItems[].title",
        MAX_ACTION_ITEM_TITLE_LENGTH,
      );
      const kind = this.assertValidActionItemKind(item.kind);
      const status: IncidentActionItemStatus =
        item.status !== undefined
          ? this.assertValidActionItemStatus(item.status)
          : "open";

      const normalized: IncidentActionItem = {
        id: candidateId,
        title,
        kind,
        status,
      };
      if (item.ownerNote !== undefined && item.ownerNote !== null) {
        const ownerNote = this.normalizeOptionalScrubbedSingleLine(
          item.ownerNote,
          "actionItems[].ownerNote",
          MAX_ACTION_ITEM_OWNER_NOTE_LENGTH,
        );
        if (ownerNote) normalized.ownerNote = ownerNote;
      }
      if (item.targetRef !== undefined && item.targetRef !== null) {
        const targetRef = this.normalizeOptionalScrubbedSingleLine(
          item.targetRef,
          "actionItems[].targetRef",
          MAX_ACTION_ITEM_TARGET_REF_LENGTH,
        );
        if (targetRef) normalized.targetRef = targetRef;
      }
      out.push(normalized);
    }
    return out;
  }

  private parseRequiredIsoDate(raw: unknown, field: string): Date {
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

  // ─── Mapping & Fail-Open Audit ─────────────────────────────────────────────

  private toWarRoomDto(row: IncidentWarRoom): IncidentWarRoomDto {
    const actionItems: IncidentActionItemDto[] = Array.isArray(row.actionItems)
      ? row.actionItems.map((item) => ({
          id: item.id,
          title: item.title,
          kind: item.kind,
          status: item.status,
          ...(item.ownerNote ? { ownerNote: item.ownerNote } : {}),
          ...(item.targetRef ? { targetRef: item.targetRef } : {}),
        }))
      : [];

    return {
      id: row.id,
      projectId: row.projectId ?? null,
      title: row.title,
      severity: row.severity,
      status: row.status,
      summary: row.summary ?? "",
      leadUserId: row.leadUserId ?? null,
      linkedExecutionIds: Array.isArray(row.linkedExecutionIds)
        ? [...row.linkedExecutionIds]
        : [],
      linkedSessionIds: Array.isArray(row.linkedSessionIds)
        ? [...row.linkedSessionIds]
        : [],
      linkedOrchestrationRunIds: Array.isArray(row.linkedOrchestrationRunIds)
        ? [...row.linkedOrchestrationRunIds]
        : [],
      linkedSopIds: Array.isArray(row.linkedSopIds)
        ? [...row.linkedSopIds]
        : [],
      participatingEmployeeIds: Array.isArray(row.participatingEmployeeIds)
        ? [...row.participatingEmployeeIds]
        : [],
      actionItems,
      createdBy: row.createdBy ?? null,
      resolvedAt: toIsoOrNull(row.resolvedAt),
      createdAt: toIsoString(row.createdAt),
      updatedAt: toIsoString(row.updatedAt),
    };
  }

  private toEventDto(row: IncidentWarRoomEvent): IncidentWarRoomEventDto {
    return {
      id: row.id,
      warRoomId: row.warRoomId,
      eventKind: row.eventKind,
      title: row.title,
      detail: row.detail ?? "",
      sourceRef: row.sourceRef ?? null,
      actorUserId: row.actorUserId ?? null,
      actorEmployeeId: row.actorEmployeeId ?? null,
      occurredAt: toIsoString(row.occurredAt),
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
        resource: INCIDENT_WAR_ROOM_AUDIT_RESOURCE,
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
        `Incident war room audit write failed (fail-open) on ${action} (${resourceId}): ${safeErr}`,
      );
    }
  }
}
