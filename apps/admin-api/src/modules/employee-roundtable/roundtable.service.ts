// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1509 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { type FindOptionsWhere, In, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { isUniqueViolation } from "../../common/utils/pg-unique-violation.util";
import {
  isApiKeyUser,
  type AuthUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { AiService } from "../ai/ai.service";
import { AuditService } from "../audit/audit.service";
import { Employee } from "../employee/entities/employee.entity";
import { EmployeeDelegationService } from "../employee-delegation/delegation.service";
import { RoundtableDelegationLinkService } from "../employee-delegation/roundtable-delegation-link.service";
import type { ProposeDelegationOptions } from "../employee-delegation/roundtable-delegation.util";
import {
  isProjectRole,
  ProjectMember,
} from "../project/entities/project-member.entity";
import { UserRole } from "../users/entities/user.entity";
import {
  DEFAULT_ROUNDTABLE_LIST_LIMIT,
  DEFAULT_ROUNDTABLE_MAX_ROUNDS,
  MAX_ROUNDTABLE_CLOSING_NOTE_LENGTH,
  MAX_ROUNDTABLE_DISPLAY_NAME_LENGTH,
  MAX_ROUNDTABLE_LIST_LIMIT,
  MAX_ROUNDTABLE_MAX_ROUNDS,
  MAX_ROUNDTABLE_PARTICIPANTS,
  MAX_ROUNDTABLE_ROLE_LABEL_LENGTH,
  MAX_ROUNDTABLE_SPEAKER_LABEL_LENGTH,
  MAX_ROUNDTABLE_TITLE_LENGTH,
  MAX_ROUNDTABLE_TOPIC_LENGTH,
  MAX_ROUNDTABLE_TURN_CONTENT_LENGTH,
  MIN_ROUNDTABLE_MAX_ROUNDS,
  MIN_ROUNDTABLE_PARTICIPANTS,
  type ConcludeRoundtableDto,
  type ConcludeRoundtableResponseDto,
  type CreateRoundtableParticipantInputDto,
  type CreateRoundtableRoomDto,
  type DelegateRoundtableActionItemDto,
  type DelegateRoundtableActionItemResponseDto,
  type ListRoundtableRoomsQueryDto,
  type PostRoundtableEmployeeMessageDto,
  type PostRoundtableMessageDto,
  type PostRoundtableMessageResponseDto,
  type PreviewRoundtableRecipientsDto,
  type RoundtableEmployeeMessageResponseDto,
  type UpdateRoundtableSeatDto,
  type RoundtableActionItemDelegationDto,
  type RoundtableRecipientPreviewResponseDto,
  type RoundtableMinutesDto,
  type RoundtableMinutesReadResponseDto,
  type RoundtableParticipantDto,
  type RoundtableRoomDetailDto,
  type RoundtableRoomListResponseDto,
  type RoundtableRoomSummaryDto,
  type RoundtableTurnDto,
} from "./dto/roundtable.dto";
import { RoundtableParticipant } from "./entities/roundtable-participant.entity";
import {
  ROUNDTABLE_MODERATOR_MODES,
  ROUNDTABLE_ROOM_STATUSES,
  RoundtableRoom,
  type RoundtableDispatchStatus,
  type RoundtableMinutes,
  type RoundtableModeratorMode,
  type RoundtableRoomStatus,
} from "./entities/roundtable-room.entity";
import {
  ROUNDTABLE_TURN_STANCES,
  RoundtableTurn,
  type RoundtableTurnStance,
} from "./entities/roundtable-turn.entity";
import {
  ROUNDTABLE_SHARED_GROUP_RULES,
  buildRoundtableDeliveryEnvelope,
  buildRoundtableRoster,
  previewRoundtableRecipients,
} from "./roundtable-delivery-envelope";
import {
  compareParticipantsDeterministically,
  compareTurnsChronologically,
  extractMentionedParticipants,
  scrubMultiLineText,
  scrubSingleLineText,
  selectDispatchTargets,
  synthesizeDeterministicSpecialistReply,
  synthesizeRoundtableMinutes,
  type GeneratedSpecialistReply,
} from "./roundtable.util";
import {
  DEFAULT_FLOOD_DOWNGRADE_POLICY,
  normalizeSeatListenMode,
  normalizeSeatNotificationLevel,
  resolveEffectiveListenMode,
  validateEmployeeGroupMessage,
} from "./seat-listening.util";

export const ROUNDTABLE_AUDIT_RESOURCE = "roundtable_room" as const;
export const ROUNDTABLE_CREATE_AUDIT_ACTION = "roundtable.create" as const;
export const ROUNDTABLE_CONCLUDE_AUDIT_ACTION = "roundtable.conclude" as const;
export const ROUNDTABLE_ARCHIVE_AUDIT_ACTION = "roundtable.archive" as const;
export const ROUNDTABLE_DELEGATE_ACTION_ITEM_AUDIT_ACTION =
  "roundtable.delegate_action_item" as const;
export const ROUNDTABLE_SEAT_UPDATE_AUDIT_ACTION =
  "roundtable.seat_update" as const;
export const ROUNDTABLE_EMPLOYEE_MESSAGE_AUDIT_ACTION =
  "roundtable.employee_message" as const;

/** 决议纪要 `contentSha256` 即 `conclusionId`：64 位小写十六进制。 */
const ROUNDTABLE_CONCLUSION_ID_PATTERN = /^[0-9a-f]{64}$/;
const MAX_ROUNDTABLE_ACTION_ITEM_ID_LENGTH = 64;
const ROUNDTABLE_ACTION_ITEM_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;

const MAX_RAW_TEXT_BYTES = 32_768;
const SPECIALIST_AI_TIMEOUT_MS = 12_000;
const TRANSCRIPT_PROMPT_TURN_LIMIT = 24;

interface ResolvedActor {
  userId: number;
  username: string;
  isAdmin: boolean;
}

interface NormalizedParticipantDraft {
  employeeId: string;
  roleLabel: string;
  displayName: string;
  sortOrder: number;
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

function compareRoomsNewestFirst(a: RoundtableRoom, b: RoundtableRoom): number {
  const updDiff = toTimestampMs(b.updatedAt) - toTimestampMs(a.updatedAt);
  if (updDiff !== 0) return updDiff;
  const createdDiff = toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt);
  if (createdDiff !== 0) return createdDiff;
  return String(b.id ?? "").localeCompare(String(a.id ?? ""));
}

function parseAiSpecialistPayload(
  raw: string,
): GeneratedSpecialistReply | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const body = fenced ? fenced[1].trim() : trimmed;
  const open = body.indexOf("{");
  const close = body.lastIndexOf("}");
  if (open >= 0 && close > open) {
    try {
      const parsed: unknown = JSON.parse(body.slice(open, close + 1));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        const contentRaw =
          typeof obj.content === "string"
            ? obj.content
            : typeof obj.reply === "string"
              ? obj.reply
              : "";
        const content = scrubMultiLineText(
          contentRaw,
          MAX_ROUNDTABLE_TURN_CONTENT_LENGTH,
        );
        if (content) {
          const stanceRaw =
            typeof obj.stance === "string" ? obj.stance.trim() : "";
          const stance: RoundtableTurnStance = (
            ROUNDTABLE_TURN_STANCES as readonly string[]
          ).includes(stanceRaw)
            ? (stanceRaw as RoundtableTurnStance)
            : "neutral";
          return { content, stance };
        }
      }
    } catch {
      // Fall through to plain-text parsing below.
    }
  }

  const scrubbed = scrubMultiLineText(body, MAX_ROUNDTABLE_TURN_CONTENT_LENGTH);
  if (!scrubbed) return null;
  const stance: RoundtableTurnStance =
    /\b(concern|risk|blocker|hold|veto)\b|风险|阻塞|担忧/i.test(scrubbed)
      ? "concern"
      : /\b(support|agree|aligned|approve)\b|同意|赞成|支持/i.test(scrubbed)
        ? "support"
        : /\b(propose|recommend|action|suggest)\b|建议|提案|方案/i.test(
              scrubbed,
            )
          ? "proposal"
          : "neutral";
  return { content: scrubbed, stance };
}

@Injectable()
export class RoundtableService {
  private readonly logger = new Logger(RoundtableService.name);

  constructor(
    @InjectRepository(RoundtableRoom)
    private readonly rooms: Repository<RoundtableRoom>,
    @InjectRepository(RoundtableParticipant)
    private readonly participants: Repository<RoundtableParticipant>,
    @InjectRepository(RoundtableTurn)
    private readonly turns: Repository<RoundtableTurn>,
    @InjectRepository(ProjectMember)
    private readonly projectMembers: Repository<ProjectMember>,
    @Optional()
    @InjectRepository(Employee)
    private readonly employees?: Repository<Employee> | null,
    @Optional()
    private readonly audit?: AuditService | null,
    @Optional()
    private readonly ai?: AiService | null,
    @Optional()
    private readonly delegations?: EmployeeDelegationService | null,
    @Optional()
    private readonly delegationLinks?: RoundtableDelegationLinkService | null,
  ) {}

  // ─── Query & Read Paths ────────────────────────────────────────────────────

  /**
   * Lists roundtable rooms visible to the caller.
   *
   * Visibility policy:
   *  - Global `ADMIN`: all rooms;
   *  - Non-ADMIN (`USER` or API key): rooms created by the caller
   *    (`createdBy === userId`) or scoped to a project in which the caller holds
   *    membership via `project_members` (fail-closed on membership lookup error).
   */
  async listRooms(
    user: RequestUser,
    query: ListRoundtableRoomsQueryDto = {},
  ): Promise<RoundtableRoomListResponseDto> {
    const actor = this.resolveActor(user);

    const status =
      query.status !== undefined && (query.status as string) !== ""
        ? this.assertValidStatus(query.status)
        : undefined;
    const moderatorMode =
      query.moderatorMode !== undefined &&
      (query.moderatorMode as string) !== ""
        ? this.assertValidModeratorMode(query.moderatorMode)
        : undefined;
    const projectId =
      query.projectId !== undefined && query.projectId !== ""
        ? this.requireUuid(query.projectId, "projectId")
        : undefined;
    const limit = this.normalizeListLimit(query.limit);

    const where: FindOptionsWhere<RoundtableRoom> = {};
    if (status) where.status = status;
    if (moderatorMode) where.moderatorMode = moderatorMode;
    if (projectId) where.projectId = projectId;

    const candidates = await this.rooms.find({ where });

    let memberProjectIds: Set<string> = new Set();
    if (!actor.isAdmin) {
      const needsMembershipLookup = candidates.some(
        (row) => row.projectId !== null && row.createdBy !== actor.userId,
      );
      if (needsMembershipLookup) {
        memberProjectIds = await this.listUserProjectIds(actor.userId);
      }
    }

    const visible = candidates
      .filter((row) => {
        if (status && row.status !== status) return false;
        if (moderatorMode && row.moderatorMode !== moderatorMode) return false;
        if (projectId && row.projectId !== projectId) return false;

        if (actor.isAdmin) return true;
        if (row.createdBy === actor.userId) return true;
        if (row.projectId !== null && memberProjectIds.has(row.projectId)) {
          return true;
        }
        return false;
      })
      .sort(compareRoomsNewestFirst);

    const pageRows = visible.slice(0, limit);
    const items: RoundtableRoomSummaryDto[] = [];
    for (const room of pageRows) {
      const [roomParticipants, roomTurns] = await Promise.all([
        this.loadParticipants(room.id),
        this.loadChronologicalTurns(room.id),
      ]);
      items.push(
        this.toRoomSummaryDto(room, roomParticipants, roomTurns.length),
      );
    }

    return {
      items,
      total: visible.length,
    };
  }

  /**
   * Returns a single roundtable room with seated participants (including live
   * dispatch status & latency), chronological shared transcript turns, and
   * persisted Decision Minutes (when concluded).
   */
  async getRoomDetail(
    user: RequestUser,
    roomId: string,
  ): Promise<RoundtableRoomDetailDto> {
    const actor = this.resolveActor(user);
    const id = this.requireUuid(roomId, "id");
    const room = await this.findVisibleRoomOrThrow(actor, id);
    const [roomParticipants, roomTurns, actionItemDelegations] =
      await Promise.all([
        this.loadParticipants(room.id),
        this.loadChronologicalTurns(room.id),
        this.loadActionItemDelegations(room.id),
      ]);
    return this.toRoomDetailDto(
      room,
      roomParticipants,
      roomTurns,
      actionItemDelegations,
    );
  }

  /**
   * Returns persisted Decision Minutes when concluded, or synthesizes an
   * on-demand scrubbed preview while the roundtable is still active.
   */
  async getMinutes(
    user: RequestUser,
    roomId: string,
  ): Promise<RoundtableMinutesReadResponseDto> {
    const actor = this.resolveActor(user);
    const id = this.requireUuid(roomId, "id");
    const room = await this.findVisibleRoomOrThrow(actor, id);

    if (room.status === "concluded" && room.minutesJson && room.minutesSha256) {
      const actionItemDelegations = await this.loadActionItemDelegations(
        room.id,
      );
      return {
        roomId: room.id,
        status: room.status,
        persisted: true,
        minutesSha256: room.minutesSha256,
        minutes: this.toMinutesDto(room.minutesJson),
        actionItemDelegations,
      };
    }

    const [roomParticipants, roomTurns, actionItemDelegations] =
      await Promise.all([
        this.loadParticipants(room.id),
        this.loadChronologicalTurns(room.id),
        this.loadActionItemDelegations(room.id),
      ]);
    const preview = synthesizeRoundtableMinutes(
      room,
      roomParticipants,
      roomTurns,
    );
    return {
      roomId: room.id,
      status: room.status,
      persisted: false,
      minutesSha256: preview.contentSha256,
      minutes: this.toMinutesDto(preview),
      actionItemDelegations,
    };
  }

  // ─── Read-Only Recipient Preview (R16) ────────────────────────────────────

  /**
   * 只读受众预览（不写库、不派发、不产生轮次）。
   *
   * 与 `selectWakeRecipients` 共用同一谓词（单一事实源）：`recipientIds` 即该消息
   * 将唤醒的成员集合，可直接与写入侧生成/拉取目标集对照；名单不完整时
   * `incomplete=true` 且缺省 `activeIds`（前端据此不展示「全员」）。
   */
  async previewRecipients(
    user: RequestUser,
    roomId: string,
    dto: PreviewRoundtableRecipientsDto,
  ): Promise<RoundtableRecipientPreviewResponseDto> {
    const actor = this.resolveActor(user);
    const id = this.requireUuid(roomId, "id");
    const room = await this.findVisibleRoomOrThrow(actor, id);
    const roomParticipants = await this.loadParticipants(room.id);
    const recentMessageCount = await this.countRecentRoomMessages(
      room.id,
      DEFAULT_FLOOD_DOWNGRADE_POLICY.windowMs,
    );
    const roster = buildRoundtableRoster(roomParticipants, {
      recentMessageCount,
    });

    const explicitMentions = this.normalizeOptionalMentionIds(
      dto.mentionedEmployeeIds,
    );
    const rawMessage = typeof dto.message === "string" ? dto.message : "";
    const scrubbedMessage = rawMessage
      ? scrubMultiLineText(rawMessage, MAX_ROUNDTABLE_TURN_CONTENT_LENGTH)
      : "";
    const extractedMentions = scrubbedMessage
      ? extractMentionedParticipants(scrubbedMessage, roomParticipants)
      : [];
    const seen = new Set<string>();
    const mergedMentions: string[] = [];
    for (const empId of [...explicitMentions, ...extractedMentions]) {
      if (seen.has(empId)) continue;
      seen.add(empId);
      mergedMentions.push(empId);
    }

    const isWhisper = dto.isWhisper === true;
    const whisperToMemberIds = isWhisper
      ? (dto.whisperToMemberIds ?? dto.toMemberIds ?? [])
      : dto.whisperToMemberIds;
    const mentionAll =
      dto.mentionAll === true || /(^|[^\w@])@all\b/i.test(scrubbedMessage);

    const preview = previewRoundtableRecipients(roster, {
      senderId:
        typeof dto.senderId === "string" && dto.senderId.trim() !== ""
          ? dto.senderId.trim()
          : `user:${actor.userId}`,
      senderKind: "human",
      mentionedMemberIds: mergedMentions,
      mentionAll,
      replyToMemberId: dto.replyToId ?? null,
      whisperToMemberIds: whisperToMemberIds ?? null,
      toMemberIds: dto.toMemberIds,
      important: dto.important === true,
    });

    return {
      roomId: room.id,
      directed: preview.directed,
      everyone: preview.everyone,
      recipientIds: preview.recipientIds,
      ...(preview.activeIds ? { activeIds: preview.activeIds } : {}),
      blockedCount: preview.blockedCount,
      incomplete: preview.incomplete,
      unknownMemberIds: preview.unknownMemberIds,
    };
  }

  /**
   * R16：更新单个席位的监听 / 通知档位（ADMIN 或房间创建者）。
   * 至少提供 listenMode / notificationLevel 之一；非法取值 400。
   */
  async updateSeat(
    user: RequestUser,
    roomId: string,
    employeeId: string,
    dto: UpdateRoundtableSeatDto,
  ): Promise<RoundtableParticipantDto> {
    const actor = this.resolveActor(user);
    const id = this.requireUuid(roomId, "id");
    const targetEmployeeId = this.requireUuid(employeeId, "employeeId");
    const room = await this.findVisibleRoomOrThrow(actor, id);
    this.assertCanManageRoom(actor, room, "update_seat");

    const hasListenMode = dto?.listenMode !== undefined;
    const hasNotificationLevel = dto?.notificationLevel !== undefined;
    if (!hasListenMode && !hasNotificationLevel) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "At least one seat setting (listenMode / notificationLevel) must be provided",
      });
    }
    const roomParticipants = await this.loadParticipants(room.id);
    const seat = roomParticipants.find(
      (p) => p.employeeId === targetEmployeeId,
    );
    if (!seat) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "Roundtable participant not found",
      });
    }
    const patch: Partial<RoundtableParticipant> = {};
    if (hasListenMode) {
      if (dto.listenMode !== "passive" && dto.listenMode !== "active") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "Invalid listenMode: expected passive or active",
        });
      }
      patch.listenMode = dto.listenMode;
    }
    if (hasNotificationLevel) {
      if (
        dto.notificationLevel !== "all" &&
        dto.notificationLevel !== "important" &&
        dto.notificationLevel !== "none"
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "Invalid notificationLevel: expected all, important or none",
        });
      }
      patch.notificationLevel = dto.notificationLevel;
    }
    await this.participants.update({ id: seat.id, roomId: room.id }, patch);
    Object.assign(seat, patch);
    await this.writeAuditFailOpen("roundtable.seat_update", room.id, actor, {
      employeeId: targetEmployeeId,
      listenMode: normalizeSeatListenMode(seat.listenMode),
      notificationLevel: normalizeSeatNotificationLevel(seat.notificationLevel),
    });
    return this.toParticipantDto(seat);
  }

  /**
   * R16：数字员工群消息写入（写侧 recipients-required）。
   * toMemberIds 必填（[] = 仅告知不唤醒）；拒自唤醒 / 花名册外成员；
   * 唤醒集合与只读预览共用 selectWakeRecipients 同一谓词。
   */
  async postEmployeeMessage(
    user: RequestUser,
    roomId: string,
    dto: PostRoundtableEmployeeMessageDto,
  ): Promise<RoundtableEmployeeMessageResponseDto> {
    const actor = this.resolveActor(user);
    const id = this.requireUuid(roomId, "id");
    const employeeId = this.requireUuid(dto?.employeeId, "employeeId");
    const room = await this.findVisibleRoomOrThrow(actor, id);
    if (room.status !== "active") {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Roundtable room cannot accept messages while status is "${room.status}"`,
      });
    }
    const roomParticipants = await this.loadParticipants(room.id);
    const seat = roomParticipants.find((p) => p.employeeId === employeeId);
    if (!seat) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail:
          "Only seated digital employees can post employee messages in this room",
      });
    }
    const recentMessageCount = await this.countRecentRoomMessages(
      room.id,
      DEFAULT_FLOOD_DOWNGRADE_POLICY.windowMs,
    );
    const roster = buildRoundtableRoster(roomParticipants, {
      recentMessageCount,
    });
    const check = validateEmployeeGroupMessage(
      {
        senderId: employeeId,
        toMemberIds: dto?.toMemberIds,
        mentionedMemberIds: dto?.mentionedEmployeeIds,
        important: dto?.important === true,
      },
      roster,
    );
    if ("violation" in check) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Employee group message rejected (${check.violation.code}): ${check.violation.detail}`,
      });
    }
    const scrubbedContent = this.requireScrubbedMultiLine(
      dto.content,
      "content",
      MAX_ROUNDTABLE_TURN_CONTENT_LENGTH,
    );
    const stance =
      dto.stance !== undefined ? this.assertValidStance(dto.stance) : "neutral";
    const turn = this.turns.create({
      id: randomUUID(),
      roomId: room.id,
      roundNo: room.currentRound,
      speakerType: "employee",
      speakerUserId: null,
      employeeId,
      speakerLabel: seat.displayName,
      content: scrubbedContent,
      mentionedEmployeeIds: [...check.wakeIds],
      stance,
      createdAt: new Date(),
    });
    await this.turns.insert(turn);
    await this.writeAuditFailOpen(
      "roundtable.employee_message",
      room.id,
      actor,
      {
        employeeId,
        turnId: turn.id,
        toMemberIds: check.toMemberIds,
        wakeIds: check.wakeIds,
      },
    );
    return { turn: this.toTurnDto(turn), wakeIds: [...check.wakeIds] };
  }

  // ─── Write Paths ───────────────────────────────────────────────────────────

  /**
   * Creates a new multi-digital-employee technical roundtable room with 2..6
   * seated participants, appends the opening moderator brief (round 0), and
   * records a fail-open `roundtable.create` audit entry.
   */
  async createRoom(
    user: RequestUser,
    dto: CreateRoundtableRoomDto,
  ): Promise<RoundtableRoomDetailDto> {
    const actor = this.resolveActor(user);

    const title = this.requireScrubbedSingleLine(
      dto.title,
      "title",
      MAX_ROUNDTABLE_TITLE_LENGTH,
    );
    const topic = this.requireScrubbedMultiLine(
      dto.topic,
      "topic",
      MAX_ROUNDTABLE_TOPIC_LENGTH,
    );
    const moderatorMode: RoundtableModeratorMode =
      dto.moderatorMode !== undefined
        ? this.assertValidModeratorMode(dto.moderatorMode)
        : "mention";
    const maxRounds = this.normalizeMaxRounds(dto.maxRounds);

    const projectId = this.normalizeOptionalUuid(dto.projectId, "projectId");
    if (projectId !== null && !actor.isAdmin) {
      const canWrite = await this.hasProjectWriteRole(actor.userId, projectId);
      if (!canWrite) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail:
            "Only project editors/admins or administrators can create a project-scoped roundtable",
        });
      }
    }

    const participantDrafts = await this.normalizeParticipantDrafts(
      dto.participants,
      actor,
    );

    const now = new Date();
    const roomId = randomUUID();
    const roomEntity = this.rooms.create({
      id: roomId,
      projectId,
      title,
      topic,
      moderatorMode,
      maxRounds,
      currentRound: 0,
      status: "active",
      minutesJson: null,
      minutesSha256: null,
      createdBy: actor.userId,
      concludedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    // adr-026-exempt: initial entity insert for a brand-new roundtable room
    await this.rooms.insert(roomEntity);

    const participantEntities: RoundtableParticipant[] = participantDrafts.map(
      (draft) =>
        this.participants.create({
          id: randomUUID(),
          roomId,
          employeeId: draft.employeeId,
          roleLabel: draft.roleLabel,
          displayName: draft.displayName,
          dispatchStatus: "idle",
          lastLatencyMs: null,
          turnCount: 0,
          sortOrder: draft.sortOrder,
          listenMode: "active",
          notificationLevel: "all",
          createdAt: now,
        }),
    );
    for (const participantEntity of participantEntities) {
      await this.participants.insert(participantEntity);
    }

    const panelSummary = participantEntities
      .map((p) => `${p.displayName} (${p.roleLabel})`)
      .join(", ");
    const openingContent = scrubMultiLineText(
      `Roundtable convened: "${title}". Mode: ${moderatorMode} (max ${maxRounds} rounds). ` +
        `Panel: ${panelSummary}. Scope: ${topic}. ` +
        `Shared-transcript isolation is active; participants only view turns posted inside this room.`,
      MAX_ROUNDTABLE_TURN_CONTENT_LENGTH,
    );

    const openingTurn = this.turns.create({
      id: randomUUID(),
      roomId,
      roundNo: 0,
      speakerType: "moderator",
      speakerUserId: actor.userId,
      employeeId: null,
      speakerLabel: "Moderator",
      content: openingContent,
      mentionedEmployeeIds: [],
      stance: "neutral",
      createdAt: now,
    });
    await this.turns.insert(openingTurn);

    await this.writeAuditFailOpen(
      ROUNDTABLE_CREATE_AUDIT_ACTION,
      roomId,
      actor,
      {
        projectId,
        moderatorMode,
        maxRounds,
        participantCount: participantEntities.length,
        participantEmployeeIds: participantEntities.map((p) => p.employeeId),
      },
    );

    return this.toRoomDetailDto(roomEntity, participantEntities, [openingTurn]);
  }

  /**
   * Appends a scrubbed human prompt, dispatches target digital employees per
   * `moderatorMode` / `@mentions`, updates dispatch statuses & latencies,
   * enforces `maxRounds` and active-state caps, and bumps `currentRound`.
   *
   * Private memory isolation invariant:
   *  - Specialist prompts receive ONLY the room title, topic, mode, their own
   *    role label, and the shared room transcript (`roundtable_turns` of this
   *    `room_id`). Private employee memories are NEVER read or injected.
   */
  async postMessage(
    user: RequestUser,
    roomId: string,
    dto: PostRoundtableMessageDto,
  ): Promise<PostRoundtableMessageResponseDto> {
    const actor = this.resolveActor(user);
    const id = this.requireUuid(roomId, "id");
    const room = await this.findVisibleRoomOrThrow(actor, id);

    if (!actor.isAdmin && room.createdBy !== actor.userId) {
      const canWrite =
        room.projectId !== null &&
        (await this.hasProjectWriteRole(actor.userId, room.projectId));
      if (!canWrite) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail:
            "Only project editors/admins, the roundtable creator, or administrators can post messages",
        });
      }
    }

    if (room.status !== "active") {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Roundtable room cannot accept messages while status is "${room.status}"`,
      });
    }
    if (room.currentRound >= room.maxRounds) {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Roundtable has reached its maximum round cap (${room.maxRounds}); conclude the room to synthesize minutes`,
      });
    }

    const scrubbedContent = this.requireScrubbedMultiLine(
      dto.content,
      "content",
      MAX_ROUNDTABLE_TURN_CONTENT_LENGTH,
    );
    const humanStance: RoundtableTurnStance =
      dto.stance !== undefined ? this.assertValidStance(dto.stance) : "neutral";

    const roomParticipants = await this.loadParticipants(room.id);
    if (roomParticipants.length === 0) {
      throw new AppError("STATUS_CONFLICT", {
        detail: "Roundtable room has no seated participants",
      });
    }
    if (
      roomParticipants.some(
        (p) => p.dispatchStatus === "queued" || p.dispatchStatus === "speaking",
      )
    ) {
      throw new AppError("STATUS_CONFLICT", {
        detail:
          "Roundtable dispatch is already in progress; wait for active speakers to finish before posting again",
      });
    }

    const explicitMentions = this.normalizeOptionalMentionIds(
      dto.mentionedEmployeeIds,
    );
    const extractedMentions = extractMentionedParticipants(
      scrubbedContent,
      roomParticipants,
    );
    const seatedEmployeeIds = new Set(
      roomParticipants.map((p) => p.employeeId),
    );
    const mergedMentions: string[] = [];
    const seenMention = new Set<string>();
    for (const empId of [...explicitMentions, ...extractedMentions]) {
      if (seatedEmployeeIds.has(empId) && !seenMention.has(empId)) {
        seenMention.add(empId);
        mergedMentions.push(empId);
      }
    }

    const targets = selectDispatchTargets(
      room.moderatorMode,
      roomParticipants,
      mergedMentions,
      room.currentRound,
      room.maxRounds,
    );
    if (targets.length === 0) {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Roundtable has reached its maximum round cap (${room.maxRounds})`,
      });
    }

    const nextRound = room.currentRound + 1;
    const roundBumpTime = new Date();
    const bumpRes = await this.rooms.update(
      { id: room.id, status: "active", currentRound: room.currentRound },
      { currentRound: nextRound, updatedAt: roundBumpTime },
    );
    if (!bumpRes.affected) {
      throw new AppError("STATUS_CONFLICT", {
        detail:
          "Roundtable state changed concurrently; please refresh and retry",
      });
    }
    room.currentRound = nextRound;
    room.updatedAt = roundBumpTime;

    // Queue all selected targets via CAS immediately after winning the round bump
    // so concurrent dispatches cannot overlap on the same room.
    const claimedTargets: Array<{
      participant: RoundtableParticipant;
      previousStatus: RoundtableDispatchStatus;
    }> = [];
    for (const target of targets) {
      const previousStatus = target.dispatchStatus;
      const claimed = await this.updateParticipantStatus(target, "queued");
      if (!claimed) {
        for (const item of claimedTargets) {
          await this.updateParticipantStatus(
            item.participant,
            item.previousStatus,
          );
        }
        throw new AppError("STATUS_CONFLICT", {
          detail:
            "Roundtable dispatch is already in progress; please refresh and retry",
        });
      }
      claimedTargets.push({ participant: target, previousStatus });
    }

    let humanTurn: RoundtableTurn;
    let sharedTranscript: RoundtableTurn[];
    try {
      const priorTurns = await this.loadChronologicalTurns(room.id);
      const humanSpeakerLabel =
        scrubSingleLineText(
          actor.username,
          MAX_ROUNDTABLE_SPEAKER_LABEL_LENGTH,
        ) || `user:${actor.userId}`;
      humanTurn = this.turns.create({
        id: randomUUID(),
        roomId: room.id,
        roundNo: nextRound,
        speakerType: "human",
        speakerUserId: actor.userId,
        employeeId: null,
        speakerLabel: humanSpeakerLabel,
        content: scrubbedContent,
        mentionedEmployeeIds: mergedMentions,
        stance: humanStance,
        createdAt: new Date(),
      });
      await this.turns.insert(humanTurn);

      // Working transcript strictly scoped to THIS room (zero private memories)
      sharedTranscript = [...priorTurns, humanTurn];
    } catch (err: unknown) {
      for (const item of claimedTargets) {
        await this.updateParticipantStatus(item.participant, "failed");
      }
      throw err;
    }

    const recentMessageCount = await this.countRecentRoomMessages(
      room.id,
      DEFAULT_FLOOD_DOWNGRADE_POLICY.windowMs,
    );
    const dispatchedTurns: RoundtableTurn[] = [];
    for (let idx = 0; idx < targets.length; idx += 1) {
      const target = targets[idx];
      await this.updateParticipantStatus(target, "speaking");
      const startedAt = Date.now();
      try {
        const reply = await this.generateSpecialistTurn({
          room,
          participant: target,
          sharedTranscript,
          latestHumanMessage: scrubbedContent,
          latestHumanTurn: humanTurn,
          roundNo: nextRound,
          targetIndex: idx,
          targetCount: targets.length,
          recentMessageCount,
        });
        const latencyMs = Math.max(0, Date.now() - startedAt);
        const scrubbedReply = scrubMultiLineText(
          reply.content,
          MAX_ROUNDTABLE_TURN_CONTENT_LENGTH,
        );
        if (!scrubbedReply) {
          throw new Error("Specialist returned empty response after scrubbing");
        }

        const empTurn = this.turns.create({
          id: randomUUID(),
          roomId: room.id,
          roundNo: nextRound,
          speakerType: "employee",
          speakerUserId: null,
          employeeId: target.employeeId,
          speakerLabel: target.displayName,
          content: scrubbedReply,
          mentionedEmployeeIds: [],
          stance: reply.stance,
          createdAt: new Date(),
        });
        await this.turns.insert(empTurn);

        sharedTranscript.push(empTurn);
        dispatchedTurns.push(empTurn);

        const nextTurnCount = (target.turnCount ?? 0) + 1;
        await this.markParticipantRepliedAtomic(
          target,
          latencyMs,
          nextTurnCount,
        );
      } catch (err: unknown) {
        const latencyMs = Math.max(0, Date.now() - startedAt);
        const safeErr = sanitizeSecrets(
          err instanceof Error ? err.message : String(err),
          { maxLength: 200 },
        );
        this.logger.warn(
          `Roundtable specialist dispatch failed (room=${room.id}, employee=${target.employeeId}): ${safeErr}`,
        );
        await this.participants.update(
          { id: target.id, dispatchStatus: "speaking" },
          {
            dispatchStatus: "failed",
            lastLatencyMs: latencyMs,
          },
        );
        target.dispatchStatus = "failed";
        target.lastLatencyMs = latencyMs;
      }
    }

    const finishedAt = new Date();
    // adr-026-exempt: best-effort updatedAt refresh after guarded round bump
    await this.rooms.update({ id: room.id }, { updatedAt: finishedAt });
    room.updatedAt = finishedAt;

    const sortedParticipants = [...roomParticipants].sort(
      compareParticipantsDeterministically,
    );

    return {
      room: this.toRoomSummaryDto(
        room,
        sortedParticipants,
        sharedTranscript.length,
      ),
      humanTurn: this.toTurnDto(humanTurn),
      dispatchedTurns: dispatchedTurns.map((t) => this.toTurnDto(t)),
      participants: sortedParticipants.map((p) => this.toParticipantDto(p)),
      roundNo: nextRound,
      maxRoundsReached: room.currentRound >= room.maxRounds,
    };
  }

  /**
   * Concludes an active roundtable room (creator or ADMIN only), synthesizes &
   * persists scrubbed Decision Minutes (`minutes_json`, `minutes_sha256`),
   * transitions `status = "concluded"`, and writes `roundtable.conclude` audit.
   */
  async concludeRoom(
    user: RequestUser,
    roomId: string,
    dto: ConcludeRoundtableDto = {},
  ): Promise<ConcludeRoundtableResponseDto> {
    const actor = this.resolveActor(user);
    const id = this.requireUuid(roomId, "id");
    const room = await this.findVisibleRoomOrThrow(actor, id);

    this.assertCanManageRoom(actor, room, "conclude");

    if (room.status !== "active") {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Roundtable room is already "${room.status}" and cannot be concluded again`,
      });
    }

    const [roomParticipants, existingTurns] = await Promise.all([
      this.loadParticipants(room.id),
      this.loadChronologicalTurns(room.id),
    ]);
    const allTurns = [...existingTurns];

    const concludedAt = new Date();
    let closingTurn: RoundtableTurn | null = null;
    if (dto?.closingNote !== undefined && dto.closingNote !== null) {
      const closingRaw = this.assertRawTextWithinLimit(
        dto.closingNote,
        "closingNote",
      );
      const closingScrubbed = scrubMultiLineText(
        closingRaw,
        MAX_ROUNDTABLE_CLOSING_NOTE_LENGTH,
      );
      if (closingScrubbed) {
        closingTurn = this.turns.create({
          id: randomUUID(),
          roomId: room.id,
          roundNo: room.currentRound,
          speakerType: "moderator",
          speakerUserId: actor.userId,
          employeeId: null,
          speakerLabel: "Moderator",
          content: closingScrubbed,
          mentionedEmployeeIds: [],
          stance: "neutral",
          createdAt: concludedAt,
        });
        allTurns.push(closingTurn);
      }
    }

    const minutes = synthesizeRoundtableMinutes(
      room,
      roomParticipants,
      allTurns,
      { generatedAt: concludedAt },
    );

    const updateRes = await this.rooms.update(
      { id: room.id, status: "active" },
      {
        status: "concluded",
        minutesJson: minutes,
        minutesSha256: minutes.contentSha256,
        concludedAt,
        updatedAt: concludedAt,
      },
    );
    if (!updateRes.affected) {
      throw new AppError("STATUS_CONFLICT", {
        detail:
          "Roundtable room was already concluded or archived concurrently",
      });
    }

    // Insert the closing moderator turn ONLY after the active -> concluded CAS
    // succeeds so a losing concurrent caller never leaves an orphan turn row.
    if (closingTurn) {
      await this.turns.insert(closingTurn);
    }

    room.status = "concluded";
    room.minutesJson = minutes;
    room.minutesSha256 = minutes.contentSha256;
    room.concludedAt = concludedAt;
    room.updatedAt = concludedAt;

    await this.writeAuditFailOpen(
      ROUNDTABLE_CONCLUDE_AUDIT_ACTION,
      room.id,
      actor,
      {
        roomId: room.id,
        moderatorMode: room.moderatorMode,
        roundsCompleted: minutes.roundsCompleted,
        participantCount: roomParticipants.length,
        turnCount: allTurns.length,
        consensusCount: minutes.consensus.length,
        dissentCount: minutes.dissents.length,
        riskCount: minutes.risks.length,
        actionItemCount: minutes.actionItems.length,
        minutesSha256: minutes.contentSha256,
        scrubbed: minutes.scrubbed,
      },
    );

    return {
      room: this.toRoomDetailDto(room, roomParticipants, allTurns),
      minutes: this.toMinutesDto(minutes),
      minutesSha256: minutes.contentSha256,
    };
  }

  /**
   * 圆桌决议行动项 → 待受理委派单（W59 闭环）。
   *
   * 幂等键 `(projectId, roomId, actionItemId)`：同一行动项重复点击返回同一委派
   * ID / 状态，不新建第二单、不改委派状态机（仍由既有 pending→accept 人工闸
   * 受理）。写权限：ADMIN、圆桌创建者，或房间所属项目的 editor/admin；
   * 房间不可见 → 404，可见但无写权 → 403。
   */
  async delegateActionItem(
    user: RequestUser,
    roomId: string,
    conclusionId: string,
    actionItemId: string,
    dto: DelegateRoundtableActionItemDto = {},
  ): Promise<DelegateRoundtableActionItemResponseDto> {
    if (isApiKeyUser(user)) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail:
          "API keys cannot convert roundtable action items into delegations",
      });
    }
    const actor = this.resolveActor(user);
    const id = this.requireUuid(roomId, "id");
    const conclusion = this.requireConclusionId(conclusionId);
    const itemId = this.requireActionItemId(actionItemId);
    const room = await this.findVisibleRoomOrThrow(actor, id);

    await this.assertCanDelegateActionItem(actor, room);

    if (room.status !== "concluded" && room.status !== "archived") {
      throw new AppError("STATUS_CONFLICT", {
        detail:
          "Roundtable must be concluded before its action items can be converted into delegations",
      });
    }
    const minutes = room.minutesJson;
    const persistedSha = room.minutesSha256;
    if (!minutes || !persistedSha) {
      throw new AppError("STATUS_CONFLICT", {
        detail: "Roundtable has no persisted Decision Minutes to delegate from",
      });
    }
    if (persistedSha !== conclusion) {
      throw new AppError("STATUS_CONFLICT", {
        detail:
          "conclusionId does not match the persisted Decision Minutes (sha256); refresh the room and retry",
      });
    }
    const item = minutes.actionItems.find((entry) => entry.id === itemId);
    if (!item) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail:
          "Roundtable action item not found in the persisted Decision Minutes",
      });
    }
    if (!item.ownerEmployeeId) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "Action item has no ownerEmployeeId; assign a digital employee owner before converting it into a delegation",
      });
    }
    const ownerEmployeeId = this.requireUuid(
      item.ownerEmployeeId,
      "actionItem.ownerEmployeeId",
    );

    const participants = await this.loadParticipants(room.id);
    const fromEmployeeId = this.resolveDelegationFromEmployee(
      participants,
      ownerEmployeeId,
      dto?.fromEmployeeId,
    );

    if (!this.delegations) {
      throw new AppError("STATUS_CONFLICT", {
        detail:
          "Delegation service is unavailable; cannot create a pending delegation",
      });
    }
    const delegationService = this.delegations;
    const linkService = this.delegationLinks;
    const auditAttempt = (delegationId: string, alreadyDelegated: boolean) =>
      this.writeAuditFailOpen(
        ROUNDTABLE_DELEGATE_ACTION_ITEM_AUDIT_ACTION,
        room.id,
        actor,
        {
          roomId: room.id,
          projectId: room.projectId ?? null,
          conclusionId: persistedSha,
          actionItemId: item.id,
          delegationId,
          ownerEmployeeId,
          fromEmployeeId,
          alreadyDelegated,
        },
      );
    const respond = (
      link: { delegationId: string; status: string },
      alreadyDelegated: boolean,
    ) => ({
      delegationId: link.delegationId,
      delegationStatus: link.status,
      roomId: room.id,
      actionItemId: item.id,
      conclusionId: persistedSha,
      projectId: room.projectId ?? null,
      alreadyDelegated,
    });

    const existingLink =
      (await linkService?.findLink(room.id, item.id)) ?? null;
    if (existingLink) {
      await auditAttempt(existingLink.delegationId, true);
      return respond(existingLink, true);
    }

    const title =
      scrubSingleLineText(item.title, 200) ||
      `Roundtable action item ${item.id}`;
    const handoffNote = this.buildActionItemHandoffNote(
      room,
      item,
      persistedSha,
    );
    const options: ProposeDelegationOptions = {
      // 圆桌房间 uuid 作为源会话引用（圆桌不是 agent session，但同 uuid 可反查）。
      sourceSessionId: room.id,
      deliverableIds: [`roundtable:${room.id}:${item.id}`],
      structuredContext: {
        source: "roundtable",
        projectId: room.projectId ?? null,
        roomId: room.id,
        conclusionId: persistedSha,
        actionItemId: item.id,
        actionItemTitle: item.title,
        priority: item.priority,
        ownerEmployeeId,
        ownerLabel: item.ownerLabel,
        sourceTurnId: item.sourceTurnId ?? null,
      },
      roundtable: {
        projectId: room.projectId ?? null,
        roomId: room.id,
        turnId: item.sourceTurnId ?? null,
        actionItemId: item.id,
      },
    };

    const proposeDto = {
      fromEmployeeId,
      toEmployeeId: ownerEmployeeId,
      title,
      handoffNote,
    };
    let delegation;
    try {
      delegation = await delegationService.propose(
        proposeDto,
        user as AuthUser,
        options,
      );
    } catch (err: unknown) {
      // 并发唯一索引仲裁：败者回读胜者行，不裸抛 23505。
      if (!isUniqueViolation(err)) throw err;
      const winner = (await linkService?.findLink(room.id, item.id)) ?? null;
      if (!winner) throw err;
      await auditAttempt(winner.delegationId, true);
      return respond(winner, true);
    }
    await auditAttempt(delegation.id, false);
    return respond(
      { delegationId: delegation.id, status: delegation.status },
      false,
    );
  }

  /**
   * Archives a roundtable room (creator or ADMIN only), transitioning
   * `status = "archived"` and writing a fail-open `roundtable.archive` audit.
   */
  async archiveRoom(
    user: RequestUser,
    roomId: string,
  ): Promise<RoundtableRoomDetailDto> {
    const actor = this.resolveActor(user);
    const id = this.requireUuid(roomId, "id");
    const room = await this.findVisibleRoomOrThrow(actor, id);

    this.assertCanManageRoom(actor, room, "archive");

    if (room.status === "archived") {
      throw new AppError("STATUS_CONFLICT", {
        detail: "Roundtable room is already archived",
      });
    }

    const previousStatus = room.status;
    const now = new Date();
    const res = await this.rooms.update(
      { id: room.id, status: previousStatus },
      { status: "archived", updatedAt: now },
    );
    if (!res.affected) {
      throw new AppError("STATUS_CONFLICT", {
        detail: "Roundtable room state changed concurrently; please refresh",
      });
    }

    room.status = "archived";
    room.updatedAt = now;

    await this.writeAuditFailOpen(
      ROUNDTABLE_ARCHIVE_AUDIT_ACTION,
      room.id,
      actor,
      {
        roomId: room.id,
        previousStatus,
        nextStatus: "archived",
      },
    );

    const [roomParticipants, roomTurns, actionItemDelegations] =
      await Promise.all([
        this.loadParticipants(room.id),
        this.loadChronologicalTurns(room.id),
        this.loadActionItemDelegations(room.id),
      ]);
    return this.toRoomDetailDto(
      room,
      roomParticipants,
      roomTurns,
      actionItemDelegations,
    );
  }

  // ─── Specialist Generation (Shared Transcript Only) ────────────────────────

  private async generateSpecialistTurn(params: {
    room: RoundtableRoom;
    participant: RoundtableParticipant;
    sharedTranscript: readonly RoundtableTurn[];
    latestHumanMessage: string;
    latestHumanTurn?: RoundtableTurn | null;
    roundNo: number;
    targetIndex: number;
    targetCount: number;
    recentMessageCount?: number;
  }): Promise<GeneratedSpecialistReply> {
    const {
      room,
      participant,
      sharedTranscript,
      latestHumanMessage,
      latestHumanTurn,
      roundNo,
      targetIndex,
      targetCount,
      recentMessageCount = 0,
    } = params;

    // Strictly build prompt from SHARED room transcript ONLY (no private memory lookup)
    if (this.ai && typeof this.ai.chatMultimodal === "function") {
      try {
        const recentTranscript = sharedTranscript
          .slice(-TRANSCRIPT_PROMPT_TURN_LIMIT)
          .map((t) => ({
            roundNo: t.roundNo,
            speakerType: t.speakerType,
            speakerLabel: t.speakerLabel,
            stance: t.stance ?? "neutral",
            content: scrubMultiLineText(t.content, 1200),
          }));

        const systemPrompt =
          `You are ${participant.displayName}, serving in the "${participant.roleLabel}" seat ` +
          `of an enterprise technical roundtable decision room. ` +
          `You MUST rely strictly on the shared room transcript provided below; ` +
          `never claim access to external private memories or credentials. ` +
          `Respond concisely as a single JSON object with keys "stance" ` +
          `("support" | "concern" | "proposal" | "neutral") and "content" (plain technical text with concrete actions/risks).`;

        // R16：投递信封只带来源事实与索引（发送者、消息 id、序号、回复目标、
        // 私语范围、监听档位、群规原文、then / in_reply_to），与正文分离且
        // 不含任何收件人指令；`mode` 为 request 才是请求（notice 不产生待办）。
        const effectiveListenMode = resolveEffectiveListenMode(
          { listenMode: participant.listenMode },
          recentMessageCount,
          DEFAULT_FLOOD_DOWNGRADE_POLICY,
        );
        const effectiveNotificationLevel = normalizeSeatNotificationLevel(
          participant.notificationLevel,
        );
        const deliveryEnvelope = buildRoundtableDeliveryEnvelope({
          roomId: room.id,
          roomTitle: room.title,
          messageId: latestHumanTurn?.id ?? null,
          seq: roundNo,
          senderKind: "human",
          senderId:
            latestHumanTurn?.speakerUserId !== undefined &&
            latestHumanTurn?.speakerUserId !== null
              ? `user:${latestHumanTurn.speakerUserId}`
              : null,
          senderLabel: latestHumanTurn?.speakerLabel ?? "human",
          recipientId: participant.employeeId,
          recipientDisplayName: participant.displayName,
          recipientRoleLabel: participant.roleLabel,
          listenMode: effectiveListenMode,
          notificationLevel: effectiveNotificationLevel,
          mentionedMemberIds: latestHumanTurn?.mentionedEmployeeIds ?? [],
          mentionAll: false,
          whisperToMemberIds: null,
          toMemberIds: null,
          groupRules: ROUNDTABLE_SHARED_GROUP_RULES,
          inReplyTo: latestHumanTurn?.id ?? null,
          important: false,
        });

        const userPrompt = JSON.stringify({
          title: room.title,
          topic: room.topic,
          moderatorMode: room.moderatorMode,
          roundNo,
          maxRounds: room.maxRounds,
          yourRole: participant.roleLabel,
          sharedTranscript: recentTranscript,
          deliveryEnvelope,
        });

        const aiResult = await this.withTimeout(
          this.ai.chatMultimodal({
            purpose: "agent",
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
            responseFormat: "json_object",
            maxTokens: 500,
          }),
          SPECIALIST_AI_TIMEOUT_MS,
        );

        const rawText =
          aiResult && typeof aiResult.content === "string"
            ? aiResult.content
            : "";
        const parsed = parseAiSpecialistPayload(rawText);
        if (parsed) {
          return parsed;
        }
      } catch (err: unknown) {
        const safeErr = sanitizeSecrets(
          err instanceof Error ? err.message : String(err),
          { maxLength: 200 },
        );
        this.logger.warn(
          `Roundtable AI generation degraded to deterministic synthesis (room=${room.id}, employee=${participant.employeeId}): ${safeErr}`,
        );
      }
    }

    return synthesizeDeterministicSpecialistReply({
      room: {
        title: room.title,
        topic: room.topic,
        moderatorMode: room.moderatorMode,
        currentRound: room.currentRound,
        maxRounds: room.maxRounds,
      },
      participant: {
        employeeId: participant.employeeId,
        displayName: participant.displayName,
        roleLabel: participant.roleLabel,
        sortOrder: participant.sortOrder,
      },
      transcript: sharedTranscript,
      latestHumanMessage,
      roundNo,
      targetIndex,
      targetCount,
    });
  }

  private async withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`AI specialist call timed out after ${ms}ms`));
          }, ms);
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  private async updateParticipantStatus(
    participant: RoundtableParticipant,
    status: RoundtableDispatchStatus,
  ): Promise<boolean> {
    const previousStatus = participant.dispatchStatus;
    const res = await this.participants.update(
      { id: participant.id, dispatchStatus: previousStatus },
      { dispatchStatus: status },
    );
    if (res && typeof res.affected === "number" && res.affected === 0) {
      return false;
    }
    participant.dispatchStatus = status;
    return true;
  }

  private async markParticipantRepliedAtomic(
    participant: RoundtableParticipant,
    latencyMs: number,
    nextTurnCount: number,
  ): Promise<void> {
    if (typeof this.participants.createQueryBuilder === "function") {
      await this.participants
        .createQueryBuilder()
        .update(RoundtableParticipant)
        .set({
          dispatchStatus: "replied",
          lastLatencyMs: latencyMs,
          turnCount: () => '"turn_count" + 1',
        })
        .where('"id" = :id AND "dispatch_status" = :dispatchStatus', {
          id: participant.id,
          dispatchStatus: "speaking",
        })
        .execute();
    } else {
      await this.participants.update(
        {
          id: participant.id,
          dispatchStatus: "speaking",
          turnCount: participant.turnCount ?? 0,
        },
        {
          dispatchStatus: "replied",
          lastLatencyMs: latencyMs,
          turnCount: nextTurnCount,
        },
      );
    }
    participant.dispatchStatus = "replied";
    participant.lastLatencyMs = latencyMs;
    participant.turnCount = nextTurnCount;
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

  private async findVisibleRoomOrThrow(
    actor: ResolvedActor,
    roomId: string,
  ): Promise<RoundtableRoom> {
    const room = await this.rooms.findOne({ where: { id: roomId } });
    if (!room) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "Roundtable room not found",
      });
    }
    const visible = await this.canViewRoom(actor, room);
    if (!visible) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "Roundtable room not found",
      });
    }
    return room;
  }

  private async canViewRoom(
    actor: ResolvedActor,
    room: RoundtableRoom,
  ): Promise<boolean> {
    if (actor.isAdmin) return true;
    if (room.createdBy === actor.userId) return true;
    if (room.projectId !== null) {
      return this.isProjectMember(actor.userId, room.projectId);
    }
    return false;
  }

  private assertCanManageRoom(
    actor: ResolvedActor,
    room: RoundtableRoom,
    action: "conclude" | "archive" | "update_seat",
  ): void {
    if (actor.isAdmin) return;
    if (room.createdBy === actor.userId) return;
    const verb = action === "update_seat" ? "update seats in" : action;
    throw new AppError("STATUS_FORBIDDEN", {
      detail: `Only ADMIN or the roundtable creator can ${verb} this room`,
    });
  }

  /**
   * 「转为委派」的写权限：ADMIN / 圆桌创建者，或房间所属项目的 editor/admin。
   * 未绑定项目的房间只允许前两者（与 postMessage 的项目写权口径一致）。
   */
  private async assertCanDelegateActionItem(
    actor: ResolvedActor,
    room: RoundtableRoom,
  ): Promise<void> {
    if (actor.isAdmin) return;
    if (room.createdBy === actor.userId) return;
    if (room.projectId !== null) {
      const canWrite = await this.hasProjectWriteRole(
        actor.userId,
        room.projectId,
      );
      if (canWrite) return;
    }
    throw new AppError("STATUS_FORBIDDEN", {
      detail:
        "Only project editors/admins, the roundtable creator, or administrators can convert action items into delegations",
    });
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

  private async listUserActiveGrantedEmployeeIds(
    userId: number,
    employeeIds: readonly string[],
  ): Promise<Set<string>> {
    if (employeeIds.length === 0) return new Set();
    const manager = this.employees?.manager ?? this.rooms?.manager;
    if (!manager || typeof manager.query !== "function") {
      return new Set();
    }
    try {
      const rows = (await manager.query(
        `SELECT DISTINCT "employee_id" AS "employeeId" ` +
          `FROM "employee_grant" ` +
          `WHERE "user_id" = $1 ` +
          `  AND "principal_kind" = 'user' ` +
          `  AND "status" = 'active' ` +
          `  AND ("expiry_at" IS NULL OR "expiry_at" > NOW()) ` +
          `  AND "employee_id" = ANY($2::uuid[])`,
        [userId, employeeIds],
      )) as Array<{ employeeId?: string | null; employee_id?: string | null }>;
      const out = new Set<string>();
      if (Array.isArray(rows)) {
        for (const row of rows) {
          const id = row?.employeeId ?? row?.employee_id;
          if (typeof id === "string" && isUuidShape(id)) {
            out.add(id);
          }
        }
      }
      return out;
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `Roundtable active employee_grant lookup failed (fail-closed) for user ${userId}: ${safeErr}`,
      );
      return new Set();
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

  private async loadParticipants(
    roomId: string,
  ): Promise<RoundtableParticipant[]> {
    const rows = await this.participants.find({
      where: { roomId },
      order: { sortOrder: "ASC", createdAt: "ASC" },
    });
    return [...rows].sort(compareParticipantsDeterministically);
  }

  private async loadChronologicalTurns(
    roomId: string,
  ): Promise<RoundtableTurn[]> {
    const rows = await this.turns.find({
      where: { roomId },
      order: { roundNo: "ASC", createdAt: "ASC" },
    });
    return [...rows].sort(compareTurnsChronologically);
  }

  /**
   * R16：统计窗口内近期消息数（供洪峰自动 passive 降级共用）。
   * 走既有 turns 仓储（不新增 count 依赖）；查询失败按 0 处理（不阻断读路径）。
   */
  private async countRecentRoomMessages(
    roomId: string,
    windowMs: number,
    nowMs: number = Date.now(),
  ): Promise<number> {
    try {
      const rows = await this.turns.find({ where: { roomId } });
      const cutoff = nowMs - windowMs;
      let count = 0;
      for (const row of rows ?? []) {
        const createdAt = (row as { createdAt?: unknown }).createdAt;
        const ts =
          createdAt instanceof Date
            ? createdAt.getTime()
            : new Date(String(createdAt ?? "")).getTime();
        if (Number.isFinite(ts) && ts >= cutoff) count += 1;
      }
      return count;
    } catch {
      return 0;
    }
  }

  /**
   * 行动项已生成的委派链接（读面徽标 / 双端互跳）。
   * 委派服务缺席或查询失败按空数组降级——读面不因旁路信息失败而 500。
   */
  private async loadActionItemDelegations(
    roomId: string,
  ): Promise<RoundtableActionItemDelegationDto[]> {
    if (!this.delegations) return [];
    try {
      const links = (await this.delegationLinks?.listLinks(roomId)) ?? [];
      return links.map((link) => ({
        actionItemId: link.actionItemId,
        delegationId: link.delegationId,
        status: link.status,
        projectId: link.projectId,
        turnId: link.turnId,
      }));
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `Roundtable action item delegation links unavailable (room=${roomId}): ${safeErr}`,
      );
      return [];
    }
  }

  /**
   * 委派方：显式指定优先（必须是在座员工且非 owner），否则取排序后首位非 owner
   * 的座席员工。全部在座员工都是 owner 时 fail-closed（不能 origination === target）。
   */
  private resolveDelegationFromEmployee(
    participants: readonly RoundtableParticipant[],
    ownerEmployeeId: string,
    requestedFromEmployeeId: string | undefined,
  ): string {
    const requested = this.normalizeOptionalUuid(
      requestedFromEmployeeId,
      "fromEmployeeId",
    );
    const seated = new Set(participants.map((p) => p.employeeId));
    if (requested) {
      if (!seated.has(requested)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail:
            "fromEmployeeId must be a seated digital employee in this roundtable",
        });
      }
      if (requested === ownerEmployeeId) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "fromEmployeeId cannot be the action item owner",
        });
      }
      return requested;
    }
    const candidate = participants.find(
      (p) => p.employeeId !== ownerEmployeeId,
    );
    if (!candidate) {
      throw new AppError("STATUS_CONFLICT", {
        detail:
          "Roundtable has no seated digital employee other than the action item owner to act as delegator",
      });
    }
    return candidate.employeeId;
  }

  // ─── Input Validation & Sanitization ───────────────────────────────────────

  private assertValidModeratorMode(raw: unknown): RoundtableModeratorMode {
    if (
      typeof raw !== "string" ||
      !(ROUNDTABLE_MODERATOR_MODES as readonly string[]).includes(raw)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `moderatorMode must be one of: ${ROUNDTABLE_MODERATOR_MODES.join(", ")}`,
      });
    }
    return raw as RoundtableModeratorMode;
  }

  private assertValidStatus(raw: unknown): RoundtableRoomStatus {
    if (
      typeof raw !== "string" ||
      !(ROUNDTABLE_ROOM_STATUSES as readonly string[]).includes(raw)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `status must be one of: ${ROUNDTABLE_ROOM_STATUSES.join(", ")}`,
      });
    }
    return raw as RoundtableRoomStatus;
  }

  private assertValidStance(raw: unknown): RoundtableTurnStance {
    if (
      typeof raw !== "string" ||
      !(ROUNDTABLE_TURN_STANCES as readonly string[]).includes(raw)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `stance must be one of: ${ROUNDTABLE_TURN_STANCES.join(", ")}`,
      });
    }
    return raw as RoundtableTurnStance;
  }

  private requireUuid(raw: unknown, field: string): string {
    if (typeof raw !== "string" || !isUuidShape(raw.trim())) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be a valid UUID`,
      });
    }
    return raw.trim();
  }

  private requireConclusionId(raw: unknown): string {
    if (
      typeof raw !== "string" ||
      !ROUNDTABLE_CONCLUSION_ID_PATTERN.test(raw.trim())
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "conclusionId must be the 64-char lowercase SHA-256 of the persisted Decision Minutes",
      });
    }
    return raw.trim();
  }

  private requireActionItemId(raw: unknown): string {
    const value = typeof raw === "string" ? raw.trim() : "";
    if (
      value === "" ||
      value.length > MAX_ROUNDTABLE_ACTION_ITEM_ID_LENGTH ||
      !ROUNDTABLE_ACTION_ITEM_ID_PATTERN.test(value)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "actionItemId must be a Decision Minutes action item id (max 64 chars)",
      });
    }
    return value;
  }

  private normalizeOptionalUuid(raw: unknown, field: string): string | null {
    if (raw === undefined || raw === null || raw === "") {
      return null;
    }
    return this.requireUuid(raw, field);
  }

  private normalizeMaxRounds(raw: unknown): number {
    if (raw === undefined || raw === null) {
      return DEFAULT_ROUNDTABLE_MAX_ROUNDS;
    }
    const n = typeof raw === "number" ? raw : Number(raw);
    if (
      !Number.isInteger(n) ||
      n < MIN_ROUNDTABLE_MAX_ROUNDS ||
      n > MAX_ROUNDTABLE_MAX_ROUNDS
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `maxRounds must be an integer between ${MIN_ROUNDTABLE_MAX_ROUNDS} and ${MAX_ROUNDTABLE_MAX_ROUNDS}`,
      });
    }
    return n;
  }

  private normalizeListLimit(raw: unknown): number {
    if (raw === undefined || raw === null || raw === "") {
      return DEFAULT_ROUNDTABLE_LIST_LIMIT;
    }
    const n = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isInteger(n) || n < 1) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `limit must be an integer between 1 and ${MAX_ROUNDTABLE_LIST_LIMIT}`,
      });
    }
    return Math.min(n, MAX_ROUNDTABLE_LIST_LIMIT);
  }

  private normalizeOptionalMentionIds(raw: unknown): string[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "mentionedEmployeeIds must be an array of UUIDs",
      });
    }
    if (raw.length > MAX_ROUNDTABLE_PARTICIPANTS) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `mentionedEmployeeIds supports at most ${MAX_ROUNDTABLE_PARTICIPANTS} entries`,
      });
    }
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      const id = this.requireUuid(item, "mentionedEmployeeIds[]");
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  }

  private async normalizeParticipantDrafts(
    raw: readonly CreateRoundtableParticipantInputDto[] | undefined,
    actor: ResolvedActor,
  ): Promise<NormalizedParticipantDraft[]> {
    if (!Array.isArray(raw)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "participants must be an array",
      });
    }
    if (
      raw.length < MIN_ROUNDTABLE_PARTICIPANTS ||
      raw.length > MAX_ROUNDTABLE_PARTICIPANTS
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `participants must contain between ${MIN_ROUNDTABLE_PARTICIPANTS} and ${MAX_ROUNDTABLE_PARTICIPANTS} digital employees`,
      });
    }

    const parsed: Array<{
      employeeId: string;
      roleLabel: string;
      displayName: string | null;
      sortOrder: number;
    }> = [];
    const seenEmployeeIds = new Set<string>();

    for (let idx = 0; idx < raw.length; idx += 1) {
      const entry = raw[idx];
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "participants entries must be objects",
        });
      }
      const employeeId = this.requireUuid(
        entry.employeeId,
        "participants[].employeeId",
      );
      if (seenEmployeeIds.has(employeeId)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Duplicate participant employeeId: ${employeeId}`,
        });
      }
      seenEmployeeIds.add(employeeId);

      const roleLabel = this.requireScrubbedSingleLine(
        entry.roleLabel,
        "participants[].roleLabel",
        MAX_ROUNDTABLE_ROLE_LABEL_LENGTH,
      );

      let displayName: string | null = null;
      if (entry.displayName !== undefined && entry.displayName !== null) {
        const str = this.assertRawTextWithinLimit(
          entry.displayName,
          "participants[].displayName",
        );
        const scrubbed = scrubSingleLineText(
          str,
          MAX_ROUNDTABLE_DISPLAY_NAME_LENGTH,
        );
        displayName = scrubbed || null;
      }

      const sortOrder =
        entry.sortOrder !== undefined && entry.sortOrder !== null
          ? Number(entry.sortOrder)
          : idx;
      if (!Number.isInteger(sortOrder) || sortOrder < 0) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "participants[].sortOrder must be a non-negative integer",
        });
      }

      parsed.push({ employeeId, roleLabel, displayName, sortOrder });
    }

    // Optional read-only name enrichment from `employee` table (NEVER private memories),
    // strictly filtered to employees visible to the caller (ADMIN, member project, or
    // active user employee_grant) to prevent cross-tenant employee name enumeration.
    const missingNameIds = parsed
      .filter((p) => !p.displayName)
      .map((p) => p.employeeId);
    const employeeNameMap = new Map<string, string>();
    if (missingNameIds.length > 0 && this.employees) {
      try {
        const rows = await this.employees.find({
          where: { id: In(missingNameIds) },
          select: { id: true, name: true, projectId: true },
        });
        let memberProjectIds = new Set<string>();
        let grantedEmployeeIds = new Set<string>();
        if (!actor.isAdmin && rows.length > 0) {
          const hasProjectScopedEmployee = rows.some(
            (emp) =>
              typeof emp.projectId === "string" && emp.projectId.length > 0,
          );
          if (hasProjectScopedEmployee) {
            memberProjectIds = await this.listUserProjectIds(actor.userId);
          }
          const needGrantCheckIds = rows
            .filter(
              (emp) =>
                !(
                  typeof emp.projectId === "string" &&
                  memberProjectIds.has(emp.projectId)
                ),
            )
            .map((emp) => emp.id);
          if (needGrantCheckIds.length > 0) {
            grantedEmployeeIds = await this.listUserActiveGrantedEmployeeIds(
              actor.userId,
              needGrantCheckIds,
            );
          }
        }
        for (const emp of rows) {
          const isVisible =
            actor.isAdmin ||
            (typeof emp.projectId === "string" &&
              memberProjectIds.has(emp.projectId)) ||
            grantedEmployeeIds.has(emp.id);
          if (!isVisible) continue;
          const cleanName = scrubSingleLineText(
            emp.name ?? "",
            MAX_ROUNDTABLE_DISPLAY_NAME_LENGTH,
          );
          if (cleanName) {
            employeeNameMap.set(emp.id, cleanName);
          }
        }
      } catch (err: unknown) {
        const safeErr = sanitizeSecrets(
          err instanceof Error ? err.message : String(err),
          { maxLength: 200 },
        );
        this.logger.warn(
          `Roundtable employee name enrichment skipped: ${safeErr}`,
        );
      }
    }

    return parsed
      .map((p) => ({
        employeeId: p.employeeId,
        roleLabel: p.roleLabel,
        displayName:
          p.displayName ?? employeeNameMap.get(p.employeeId) ?? p.roleLabel,
        sortOrder: p.sortOrder,
      }))
      .sort(compareParticipantsDeterministically);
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

  private requireScrubbedMultiLine(
    raw: unknown,
    field: string,
    maxLength: number,
  ): string {
    const str = this.assertRawTextWithinLimit(raw, field);
    const scrubbed = scrubMultiLineText(str, maxLength);
    if (!scrubbed) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be a non-empty string`,
      });
    }
    return scrubbed;
  }

  // ─── Mapping & Fail-Open Audit ─────────────────────────────────────────────

  private toParticipantDto(
    row: RoundtableParticipant,
  ): RoundtableParticipantDto {
    return {
      id: row.id,
      roomId: row.roomId,
      employeeId: row.employeeId,
      roleLabel: row.roleLabel,
      displayName: row.displayName,
      dispatchStatus: row.dispatchStatus,
      lastLatencyMs: row.lastLatencyMs ?? null,
      turnCount: row.turnCount ?? 0,
      sortOrder: row.sortOrder ?? 0,
      listenMode: normalizeSeatListenMode(row.listenMode),
      notificationLevel: normalizeSeatNotificationLevel(row.notificationLevel),
      createdAt: toIsoString(row.createdAt),
    };
  }

  private toTurnDto(row: RoundtableTurn): RoundtableTurnDto {
    return {
      id: row.id,
      roomId: row.roomId,
      roundNo: row.roundNo,
      speakerType: row.speakerType,
      speakerUserId: row.speakerUserId ?? null,
      employeeId: row.employeeId ?? null,
      speakerLabel: row.speakerLabel,
      content: row.content,
      mentionedEmployeeIds: Array.isArray(row.mentionedEmployeeIds)
        ? [...row.mentionedEmployeeIds]
        : [],
      stance: row.stance ?? null,
      createdAt: toIsoString(row.createdAt),
    };
  }

  private toMinutesDto(minutes: RoundtableMinutes): RoundtableMinutesDto {
    return {
      schemaVersion: minutes.schemaVersion,
      roomId: minutes.roomId,
      title: minutes.title,
      topic: minutes.topic,
      moderatorMode: minutes.moderatorMode,
      roundsCompleted: minutes.roundsCompleted,
      generatedAt: minutes.generatedAt,
      summary: minutes.summary,
      consensus: [...minutes.consensus],
      dissents: [...minutes.dissents],
      risks: [...minutes.risks],
      actionItems: minutes.actionItems.map((item) => ({ ...item })),
      participantStats: minutes.participantStats.map((stat) => ({
        ...stat,
        stances: { ...stat.stances },
      })),
      markdown: minutes.markdown,
      contentSha256: minutes.contentSha256,
      scrubbed: true,
    };
  }

  private toRoomSummaryDto(
    room: RoundtableRoom,
    participants: readonly RoundtableParticipant[],
    turnCount: number,
  ): RoundtableRoomSummaryDto {
    return {
      id: room.id,
      projectId: room.projectId ?? null,
      title: room.title,
      topic: room.topic,
      moderatorMode: room.moderatorMode,
      maxRounds: room.maxRounds,
      currentRound: room.currentRound,
      status: room.status,
      minutesSha256: room.minutesSha256 ?? null,
      createdBy: room.createdBy ?? null,
      concludedAt: toIsoOrNull(room.concludedAt),
      createdAt: toIsoString(room.createdAt),
      updatedAt: toIsoString(room.updatedAt),
      participantCount: participants.length,
      turnCount,
      participants: participants.map((p) => this.toParticipantDto(p)),
    };
  }

  private buildActionItemHandoffNote(
    room: RoundtableRoom,
    item: RoundtableMinutes["actionItems"][number],
    conclusionId: string,
  ): string {
    const lines = [
      `圆桌决议行动项：${item.title}`,
      `所属圆桌：${room.title}`,
      `议题：${room.topic}`,
      `优先级：${item.priority}`,
      `行动项负责人：${item.ownerLabel}（${item.ownerEmployeeId ?? "未指定"}）`,
      `来源圆桌房间：${room.id}`,
      `决议纪要 SHA-256（conclusionId）：${conclusionId}`,
    ];
    if (item.sourceTurnId) {
      lines.push(`来源发言：${item.sourceTurnId}`);
    }
    lines.push(
      "受理闸：本委派单初始为 pending，须由接收方员工人工受理后才进入执行。",
    );
    const scrubbed = scrubMultiLineText(lines.join("\n"), 4000);
    return scrubbed || `圆桌行动项：${item.id}`;
  }

  private toRoomDetailDto(
    room: RoundtableRoom,
    participants: readonly RoundtableParticipant[],
    turns: readonly RoundtableTurn[],
    actionItemDelegations: readonly RoundtableActionItemDelegationDto[] = [],
  ): RoundtableRoomDetailDto {
    return {
      ...this.toRoomSummaryDto(room, participants, turns.length),
      turns: turns.map((t) => this.toTurnDto(t)),
      minutes: room.minutesJson ? this.toMinutesDto(room.minutesJson) : null,
      actionItemDelegations: [...actionItemDelegations],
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
        resource: ROUNDTABLE_AUDIT_RESOURCE,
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
        `Roundtable audit write failed (fail-open) on ${action} (${resourceId}): ${safeErr}`,
      );
    }
  }
}
