// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1509 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { type FindOptionsWhere, In, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { AiService } from "../ai/ai.service";
import { AuditService } from "../audit/audit.service";
import { Employee } from "../employee/entities/employee.entity";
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
  type ListRoundtableRoomsQueryDto,
  type PostRoundtableMessageDto,
  type PostRoundtableMessageResponseDto,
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

export const ROUNDTABLE_AUDIT_RESOURCE = "roundtable_room" as const;
export const ROUNDTABLE_CREATE_AUDIT_ACTION = "roundtable.create" as const;
export const ROUNDTABLE_CONCLUDE_AUDIT_ACTION = "roundtable.conclude" as const;
export const ROUNDTABLE_ARCHIVE_AUDIT_ACTION = "roundtable.archive" as const;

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
    const [roomParticipants, roomTurns] = await Promise.all([
      this.loadParticipants(room.id),
      this.loadChronologicalTurns(room.id),
    ]);
    return this.toRoomDetailDto(room, roomParticipants, roomTurns);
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
      return {
        roomId: room.id,
        status: room.status,
        persisted: true,
        minutesSha256: room.minutesSha256,
        minutes: this.toMinutesDto(room.minutesJson),
      };
    }

    const [roomParticipants, roomTurns] = await Promise.all([
      this.loadParticipants(room.id),
      this.loadChronologicalTurns(room.id),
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
    };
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
          roundNo: nextRound,
          targetIndex: idx,
          targetCount: targets.length,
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

    const [roomParticipants, roomTurns] = await Promise.all([
      this.loadParticipants(room.id),
      this.loadChronologicalTurns(room.id),
    ]);
    return this.toRoomDetailDto(room, roomParticipants, roomTurns);
  }

  // ─── Specialist Generation (Shared Transcript Only) ────────────────────────

  private async generateSpecialistTurn(params: {
    room: RoundtableRoom;
    participant: RoundtableParticipant;
    sharedTranscript: readonly RoundtableTurn[];
    latestHumanMessage: string;
    roundNo: number;
    targetIndex: number;
    targetCount: number;
  }): Promise<GeneratedSpecialistReply> {
    const {
      room,
      participant,
      sharedTranscript,
      latestHumanMessage,
      roundNo,
      targetIndex,
      targetCount,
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

        const userPrompt = JSON.stringify({
          title: room.title,
          topic: room.topic,
          moderatorMode: room.moderatorMode,
          roundNo,
          maxRounds: room.maxRounds,
          yourRole: participant.roleLabel,
          sharedTranscript: recentTranscript,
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
    action: "conclude" | "archive",
  ): void {
    if (actor.isAdmin) return;
    if (room.createdBy === actor.userId) return;
    throw new AppError("STATUS_FORBIDDEN", {
      detail: `Only ADMIN or the roundtable creator can ${action} this room`,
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

  private toRoomDetailDto(
    room: RoundtableRoom,
    participants: readonly RoundtableParticipant[],
    turns: readonly RoundtableTurn[],
  ): RoundtableRoomDetailDto {
    return {
      ...this.toRoomSummaryDto(room, participants, turns.length),
      turns: turns.map((t) => this.toTurnDto(t)),
      minutes: room.minutesJson ? this.toMinutesDto(room.minutesJson) : null,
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
