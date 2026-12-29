// ALLOW: Wave 62 群聊 MVP 服务：群 CRUD/成员/消息/唤醒回帖/读游标/转委派集中于单一服务（非注释行 > 900）；拆分属独立重构任务，先登记豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import {
  isApiKeyUser,
  type AuthUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { isUniqueViolation } from "../../common/utils/pg-unique-violation.util";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { AiService } from "../ai/ai.service";
import { AuditService } from "../audit/audit.service";
import { Employee } from "../employee/entities/employee.entity";
import { EmployeeDelegationService } from "../employee-delegation/delegation.service";
import {
  ROUNDTABLE_SHARED_GROUP_RULES,
  buildRoundtableDeliveryEnvelope,
} from "../employee-roundtable/roundtable-delivery-envelope";
import {
  DEFAULT_FLOOD_DOWNGRADE_POLICY,
  resolveFloodPolicy,
} from "../employee-roundtable/seat-listening.util";
import { User, UserRole } from "../users/entities/user.entity";
import {
  CHAT_GROUP_MEMBER_KEY_PATTERN,
  DEFAULT_CHAT_GROUP_MESSAGE_LIMIT,
  MAX_CHAT_GROUP_LIST_LIMIT,
  type AckChatGroupReadDto,
  type AddChatGroupMemberDto,
  type ChatGroupDetailDto,
  type ChatGroupListResponseDto,
  type ChatGroupMemberDto,
  type ChatGroupMessageDto,
  type ChatGroupMessageListDto,
  type ChatGroupReadCursorDto,
  type ChatGroupRecipientPreviewDto,
  type ChatGroupSummaryDto,
  type CreateChatGroupDto,
  type DelegateChatGroupMessageDto,
  type DelegateChatGroupMessageResponseDto,
  type ListChatGroupMessagesQueryDto,
  type PostChatGroupMessageDto,
  type PostChatGroupMessageResponseDto,
  type PreviewChatGroupRecipientsDto,
  type UpdateChatGroupDto,
  type UpdateChatGroupMemberDto,
} from "./dto/group-chat.dto";
import { ChatGroup } from "./entities/chat-group.entity";
import { ChatGroupMember } from "./entities/chat-group-member.entity";
import { ChatGroupMessage } from "./entities/chat-group-message.entity";
import {
  buildGroupRoster,
  countGroupUnreadForMember,
  isGroupMessageVisibleTo,
  resolveGroupRecipients,
  type GroupRosterInput,
  type GroupRosterMember,
} from "./group-chat-wake.util";

export const CHAT_GROUP_AUDIT_RESOURCE = "chat_group" as const;
export const CHAT_GROUP_CREATE_AUDIT_ACTION = "chat_group.create" as const;
export const CHAT_GROUP_MEMBER_UPDATE_AUDIT_ACTION =
  "chat_group.member_update" as const;
export const CHAT_GROUP_ARCHIVE_AUDIT_ACTION = "chat_group.archive" as const;
export const CHAT_GROUP_MESSAGE_DELEGATE_AUDIT_ACTION =
  "chat_group.message_delegate" as const;

const MAX_VISIBLE_SCAN = 1000;
const MAX_AI_TRANSCRIPT_LINES = 12;
const AI_REPLY_TIMEOUT_MS = 8_000;
const MAX_REPLY_CONTENT_LENGTH = 2000;
const GROUP_RULES_TEXT = ROUNDTABLE_SHARED_GROUP_RULES;
const MAX_CLIENT_MESSAGE_ID_LENGTH = 64;
const MESSAGE_IDEMPOTENCY_MAX_ENTRIES = 512;
const CLIENT_MESSAGE_ID_UNIQUE_INDEX =
  "uq_chat_group_messages_group_sender_client_id";

/** 幂等键归一：去空白、截断、小写（UUID 大小写不敏感）。缺省/空串 → null（保持旧行为）。 */
function normalizeClientMessageId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().toLowerCase();
  if (value === "") return null;
  return value.slice(0, MAX_CLIENT_MESSAGE_ID_LENGTH);
}

/** 只把「客户端幂等键」唯一索引冲突当作可回读的重放，避免与群内 seq 冲突混淆。 */
function isClientMessageIdUniqueViolation(err: unknown): boolean {
  if (!isUniqueViolation(err)) return false;
  const candidate = err as {
    constraint?: unknown;
    driverError?: { constraint?: unknown };
    message?: unknown;
  };
  const named = [candidate?.constraint, candidate?.driverError?.constraint];
  return named.some(
    (name) =>
      typeof name === "string" && name.includes(CLIENT_MESSAGE_ID_UNIQUE_INDEX),
  );
}

interface ResolvedActor {
  userId: number;
  username: string;
  isAdmin: boolean;
  userKey: string;
}

interface GroupMessageSignals {
  mentionedMemberKeys: string[];
  mentionAll: boolean;
  whisperToMemberKeys: string[] | null;
  toMemberKeys: string[] | null;
  important: boolean;
  replyToMessageId: string | null;
}

@Injectable()
export class GroupChatService {
  private readonly logger = new Logger(GroupChatService.name);
  private readonly groupWriteLocks = new Map<string, Promise<void>>();

  /**
   * 进程内幂等收敛（Wave 64 / R79 S1）：key = actor::group::clientMessageId。
   * 并发同键请求共享同一次落库/唤醒；成功后保留原响应供重放，失败即删除允许重试。
   */
  private readonly messageIdempotency = new Map<
    string,
    Promise<PostChatGroupMessageResponseDto>
  >();

  constructor(
    @InjectRepository(ChatGroup)
    private readonly groups: Repository<ChatGroup>,
    @InjectRepository(ChatGroupMember)
    private readonly members: Repository<ChatGroupMember>,
    @InjectRepository(ChatGroupMessage)
    private readonly messages: Repository<ChatGroupMessage>,
    @Optional()
    @InjectRepository(Employee)
    private readonly employees?: Repository<Employee> | null,
    @Optional()
    @InjectRepository(User)
    private readonly users?: Repository<User> | null,
    @Optional()
    private readonly audit?: AuditService | null,
    @Optional()
    private readonly ai?: AiService | null,
    @Optional()
    private readonly delegations?: EmployeeDelegationService | null,
  ) {}

  // ─── Groups ────────────────────────────────────────────────────────────────

  async listGroups(user: RequestUser): Promise<ChatGroupListResponseDto> {
    const actor = this.resolveActor(user);
    const all = await this.groups.find({ order: { updatedAt: "DESC" } });
    const items: ChatGroupSummaryDto[] = [];
    for (const group of all) {
      const groupMembers = await this.loadMembers(group.id);
      const isActiveMember = groupMembers.some(
        (m) => m.memberKey === actor.userKey && m.active === true,
      );
      if (
        !actor.isAdmin &&
        group.createdBy !== actor.userKey &&
        !isActiveMember
      ) {
        continue;
      }
      items.push(await this.buildSummary(actor, group, groupMembers));
    }
    items.sort((a, b) => {
      const at = a.lastMessageAt ?? a.updatedAt;
      const bt = b.lastMessageAt ?? b.updatedAt;
      if (at === bt) return b.updatedAt.localeCompare(a.updatedAt);
      return bt.localeCompare(at);
    });
    return { items };
  }

  async createGroup(
    user: RequestUser,
    dto: CreateChatGroupDto,
  ): Promise<ChatGroupDetailDto> {
    const actor = this.resolveActor(user);
    if (isApiKeyUser(user)) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "API keys cannot create chat groups",
      });
    }
    const name = typeof dto.name === "string" ? dto.name.trim() : "";
    if (!name) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "Group name must not be empty",
      });
    }
    const humanIds = this.uniqueNumbers([
      actor.userId,
      ...(dto.memberUserIds ?? []),
    ]);
    const humans: Array<{ id: number; username: string }> = [];
    for (const id of humanIds) {
      const row = await this.users?.findOne({ where: { id } });
      if (!row) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Unknown user id: ${id}`,
        });
      }
      humans.push({ id: row.id, username: row.username });
    }
    const employeeIds = this.uniqueStrings(dto.memberEmployeeIds ?? []);
    const records: Array<{ id: string; name: string; title: string | null }> =
      [];
    for (const id of employeeIds) {
      const row = await this.employees?.findOne({ where: { id } });
      if (!row) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Unknown employee id: ${id}`,
        });
      }
      if (row.status === "archived") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Archived employee cannot join a group: ${id}`,
        });
      }
      records.push({ id: row.id, name: row.name, title: row.title ?? null });
    }
    const group = await this.groups.save(
      this.groups.create({
        name,
        description:
          typeof dto.description === "string" && dto.description.trim() !== ""
            ? dto.description.trim()
            : null,
        projectId: dto.projectId ?? null,
        createdBy: actor.userKey,
        status: "active",
        lastMessageAt: null,
      }),
    );
    for (const human of humans) {
      await this.members.save(
        this.members.create({
          groupId: group.id,
          memberType: "human",
          memberKey: `user:${human.id}`,
          memberRef: String(human.id),
          displayName: human.username.slice(0, 120),
          roleLabel: null,
          listenMode: "active",
          notificationLevel: "all",
          active: true,
          lastReadSeq: 0,
        }),
      );
    }
    for (const emp of records) {
      await this.members.save(
        this.members.create({
          groupId: group.id,
          memberType: "employee",
          memberKey: `employee:${emp.id}`,
          memberRef: emp.id,
          displayName: emp.name.slice(0, 120),
          roleLabel: emp.title ? emp.title.slice(0, 64) : null,
          listenMode: "active",
          notificationLevel: "all",
          active: true,
          lastReadSeq: 0,
        }),
      );
    }
    await this.writeAuditFailOpen(
      CHAT_GROUP_CREATE_AUDIT_ACTION,
      group.id,
      actor,
      { name: group.name, memberCount: humans.length + records.length },
    );
    return this.buildDetail(actor, group, await this.loadMembers(group.id));
  }

  async getGroupDetail(
    user: RequestUser,
    groupId: string,
  ): Promise<ChatGroupDetailDto> {
    const actor = this.resolveActor(user);
    const group = await this.requireVisibleGroup(actor, groupId);
    return this.buildDetail(actor, group, await this.loadMembers(group.id));
  }

  async updateGroup(
    user: RequestUser,
    groupId: string,
    dto: UpdateChatGroupDto,
  ): Promise<ChatGroupDetailDto> {
    const actor = this.resolveActor(user);
    const group = await this.requireVisibleGroup(actor, groupId);
    this.assertCanManageGroup(actor, group);
    if (group.status === "archived") {
      throw new AppError("STATUS_CONFLICT", {
        detail: "Archived chat groups are read-only",
      });
    }
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "Group name must not be empty",
        });
      }
      group.name = name;
    }
    if (dto.description !== undefined) {
      group.description = dto.description.trim() || null;
    }
    const saved = await this.groups.save(group);
    return this.buildDetail(actor, saved, await this.loadMembers(saved.id));
  }

  async archiveGroup(
    user: RequestUser,
    groupId: string,
  ): Promise<ChatGroupDetailDto> {
    const actor = this.resolveActor(user);
    const group = await this.requireVisibleGroup(actor, groupId);
    this.assertCanManageGroup(actor, group);
    group.status = "archived";
    const saved = await this.groups.save(group);
    await this.writeAuditFailOpen(
      CHAT_GROUP_ARCHIVE_AUDIT_ACTION,
      saved.id,
      actor,
      { name: saved.name },
    );
    return this.buildDetail(actor, saved, await this.loadMembers(saved.id));
  }

  // ─── Members ───────────────────────────────────────────────────────────────

  async addMember(
    user: RequestUser,
    groupId: string,
    dto: AddChatGroupMemberDto,
  ): Promise<ChatGroupDetailDto> {
    const actor = this.resolveActor(user);
    const group = await this.requireVisibleGroup(actor, groupId);
    this.assertCanManageGroup(actor, group);
    if (group.status === "archived") {
      throw new AppError("STATUS_CONFLICT", {
        detail: "Archived chat groups are read-only",
      });
    }
    const resolved = await this.resolveMemberIdentity(
      dto.memberType,
      dto.memberRef,
    );
    const existing = await this.members.findOne({
      where: { groupId: group.id, memberKey: resolved.memberKey },
    });
    const maxSeq = await this.currentMaxSeq(group.id);
    if (existing) {
      existing.active = true;
      existing.displayName = resolved.displayName;
      if (dto.roleLabel !== undefined) {
        existing.roleLabel = dto.roleLabel ? dto.roleLabel.slice(0, 64) : null;
      } else if (existing.roleLabel === null && resolved.roleLabel) {
        existing.roleLabel = resolved.roleLabel;
      }
      if (dto.listenMode !== undefined) existing.listenMode = dto.listenMode;
      if (dto.notificationLevel !== undefined) {
        existing.notificationLevel = dto.notificationLevel;
      }
      await this.members.save(existing);
    } else {
      await this.members.save(
        this.members.create({
          groupId: group.id,
          memberType: dto.memberType,
          memberKey: resolved.memberKey,
          memberRef: resolved.memberRef,
          displayName: resolved.displayName,
          roleLabel: dto.roleLabel
            ? dto.roleLabel.slice(0, 64)
            : resolved.roleLabel,
          listenMode: dto.listenMode ?? "active",
          notificationLevel: dto.notificationLevel ?? "all",
          active: true,
          lastReadSeq: maxSeq,
        }),
      );
    }
    await this.writeAuditFailOpen(
      CHAT_GROUP_MEMBER_UPDATE_AUDIT_ACTION,
      group.id,
      actor,
      {
        action: existing ? "reactivate" : "add",
        memberKey: resolved.memberKey,
      },
    );
    return this.buildDetail(actor, group, await this.loadMembers(group.id));
  }

  async updateMember(
    user: RequestUser,
    groupId: string,
    memberKey: string,
    dto: UpdateChatGroupMemberDto,
  ): Promise<ChatGroupMemberDto> {
    const actor = this.resolveActor(user);
    const group = await this.requireVisibleGroup(actor, groupId);
    if (!actor.isAdmin && actor.userKey !== memberKey) {
      this.assertCanManageGroup(actor, group);
    }
    const member = await this.members.findOne({
      where: { groupId: group.id, memberKey },
    });
    if (!member) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Group member not found: ${memberKey}`,
      });
    }
    if (dto.listenMode !== undefined) member.listenMode = dto.listenMode;
    if (dto.notificationLevel !== undefined) {
      member.notificationLevel = dto.notificationLevel;
    }
    if (dto.active !== undefined) member.active = dto.active;
    const saved = await this.members.save(member);
    await this.writeAuditFailOpen(
      CHAT_GROUP_MEMBER_UPDATE_AUDIT_ACTION,
      group.id,
      actor,
      {
        action: "update",
        memberKey,
        listenMode: saved.listenMode,
        notificationLevel: saved.notificationLevel,
        active: saved.active,
      },
    );
    return this.toMemberDto(saved);
  }

  async removeMember(
    user: RequestUser,
    groupId: string,
    memberKey: string,
  ): Promise<{ ok: boolean }> {
    const actor = this.resolveActor(user);
    const group = await this.requireVisibleGroup(actor, groupId);
    this.assertCanManageGroup(actor, group);
    const member = await this.members.findOne({
      where: { groupId: group.id, memberKey },
    });
    if (!member) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Group member not found: ${memberKey}`,
      });
    }
    member.active = false;
    await this.members.save(member);
    await this.writeAuditFailOpen(
      CHAT_GROUP_MEMBER_UPDATE_AUDIT_ACTION,
      group.id,
      actor,
      { action: "remove", memberKey },
    );
    return { ok: true };
  }

  // ─── Messages ──────────────────────────────────────────────────────────────

  async listMessages(
    user: RequestUser,
    groupId: string,
    query: ListChatGroupMessagesQueryDto,
  ): Promise<ChatGroupMessageListDto> {
    const actor = this.resolveActor(user);
    const group = await this.requireVisibleGroup(actor, groupId);
    const limit =
      typeof query.limit === "number" && Number.isFinite(query.limit)
        ? Math.min(
            MAX_CHAT_GROUP_LIST_LIMIT,
            Math.max(1, Math.trunc(query.limit)),
          )
        : DEFAULT_CHAT_GROUP_MESSAGE_LIMIT;
    const rows = await this.messages.find({
      where: { groupId: group.id },
      order: { seq: "DESC" },
      take: MAX_VISIBLE_SCAN,
    });
    const lastSeq = rows.length > 0 ? Number(rows[0].seq) : 0;
    const beforeSeq =
      typeof query.beforeSeq === "number" && Number.isFinite(query.beforeSeq)
        ? query.beforeSeq
        : null;
    const afterSeq =
      typeof query.afterSeq === "number" && Number.isFinite(query.afterSeq)
        ? query.afterSeq
        : null;
    const keyword =
      typeof query.q === "string" && query.q.trim() !== ""
        ? query.q.trim().toLowerCase()
        : null;
    const filtered = rows.filter((m) => {
      if (!isGroupMessageVisibleTo(m, actor.userKey)) return false;
      if (beforeSeq !== null && Number(m.seq) >= beforeSeq) return false;
      if (afterSeq !== null && Number(m.seq) <= afterSeq) return false;
      if (keyword !== null && !m.content.toLowerCase().includes(keyword)) {
        return false;
      }
      return true;
    });
    const hasMore = filtered.length > limit;
    const page = filtered.slice(0, limit).reverse();
    return {
      items: page.map((m) => this.toMessageDto(m)),
      lastSeq,
      hasMore,
    };
  }

  async postMessage(
    user: RequestUser,
    groupId: string,
    dto: PostChatGroupMessageDto,
  ): Promise<PostChatGroupMessageResponseDto> {
    const clientMessageId = normalizeClientMessageId(dto.clientMessageId);
    if (!clientMessageId) {
      return this.postMessageOnce(user, groupId, dto, null);
    }
    const actor = this.resolveActor(user);
    const scopeKey = `${actor.userKey}::${groupId}::${clientMessageId}`;
    const inFlight = this.messageIdempotency.get(scopeKey);
    if (inFlight) {
      const settled = await inFlight;
      return { ...settled, duplicated: true };
    }
    const pending = this.postMessageOnce(user, groupId, dto, clientMessageId);
    this.rememberIdempotentResult(scopeKey, pending);
    try {
      return await pending;
    } catch (err) {
      this.messageIdempotency.delete(scopeKey);
      throw err;
    }
  }

  /**
   * R82-X3：DB 回读（幂等命中既有行，含跨进程/进程重启）时尽量回填该消息对应的回帖。
   * 回帖在数据模型里就是 `replyToMessageId = 原消息 id` 的消息；查到就原样回放。
   * 查不到或查询失败 ⇒ replies 为空但显式标 `repliesOmitted: true`——空数组不等于「没有回帖」。
   * `wakeMemberKeys` 无法从库里重建，回读路径保持空数组（不伪造）。
   */
  private async buildReplayedResponse(
    groupId: string,
    replayed: ChatGroupMessage,
  ): Promise<PostChatGroupMessageResponseDto> {
    let replies: ChatGroupMessage[] = [];
    let omitted = false;
    try {
      replies = await this.messages.find({
        where: { groupId, replyToMessageId: replayed.id },
        order: { seq: "ASC" },
      });
    } catch (err) {
      omitted = true;
      this.logger.warn(
        `Group chat idempotent readback replies failed [${groupId}/${replayed.id}]: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    if (replies.length === 0) omitted = true;
    return {
      message: this.toMessageDto(replayed),
      replies: replies.map((r) => this.toMessageDto(r)),
      wakeMemberKeys: [] as string[],
      duplicated: true,
      ...(omitted ? { repliesOmitted: true } : {}),
    };
  }

  /** 保留最近的幂等结果（有界，避免进程内 Map 无上限增长）。 */
  private rememberIdempotentResult(
    scopeKey: string,
    pending: Promise<PostChatGroupMessageResponseDto>,
  ): void {
    if (this.messageIdempotency.size >= MESSAGE_IDEMPOTENCY_MAX_ENTRIES) {
      const oldest = this.messageIdempotency.keys().next();
      if (!oldest.done) this.messageIdempotency.delete(oldest.value);
    }
    this.messageIdempotency.set(scopeKey, pending);
  }

  private async postMessageOnce(
    user: RequestUser,
    groupId: string,
    dto: PostChatGroupMessageDto,
    clientMessageId: string | null,
  ): Promise<PostChatGroupMessageResponseDto> {
    const actor = this.resolveActor(user);
    const group = await this.requireVisibleGroup(actor, groupId);
    if (group.status === "archived") {
      throw new AppError("STATUS_CONFLICT", {
        detail: "Archived chat groups are read-only",
      });
    }
    const groupMembers = await this.loadMembers(group.id);
    const senderMember = groupMembers.find(
      (m) => m.memberKey === actor.userKey && m.active === true,
    );
    if (!senderMember && !actor.isAdmin) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Only active human group members can post messages",
      });
    }
    const content = sanitizeSecrets(dto.content ?? "", {
      maxLength: 32_768,
    }).slice(0, 8000);
    if (!content.trim()) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "Message content must not be empty",
      });
    }
    if (clientMessageId) {
      const replayed = await this.messages.findOne({
        where: {
          groupId: group.id,
          senderKey: actor.userKey,
          clientMessageId,
        },
      });
      if (replayed) {
        return this.buildReplayedResponse(group.id, replayed);
      }
    }
    const signals = await this.normalizeSignals(group.id, groupMembers, {
      mentionedMemberKeys: dto.mentionedMemberKeys ?? [],
      mentionAll: dto.mentionAll === true,
      whisperToMemberKeys: dto.whisperToMemberKeys ?? null,
      toMemberKeys: dto.toMemberKeys ?? null,
      important: dto.important === true,
      replyToMessageId: dto.replyToMessageId ?? null,
    });
    const senderLabel = (
      senderMember?.displayName ??
      actor.username ??
      actor.userKey
    ).slice(0, 120);
    return this.withGroupLock(group.id, async () => {
      const recentMessageCount = await this.countRecentMessages(group.id);
      const roster = this.buildRoster(groupMembers, recentMessageCount);
      const replyTarget = signals.replyToMessageId
        ? await this.messages.findOne({
            where: { id: signals.replyToMessageId, groupId: group.id },
          })
        : null;
      const resolution = resolveGroupRecipients(
        {
          senderId: actor.userKey,
          senderKind: "human",
          mentionedMemberIds: signals.mentionedMemberKeys,
          mentionAll: signals.mentionAll,
          replyToMemberId: replyTarget?.senderKey ?? null,
          whisperToMemberIds: signals.whisperToMemberKeys,
          toMemberIds: signals.toMemberKeys,
          important: signals.important,
        },
        roster,
      );
      const mode = dto.mode === "notice" ? "notice" : "request";
      const now = new Date();
      let created: ChatGroupMessage;
      try {
        created = await this.appendMessage(
          group.id,
          (seq) =>
            this.messages.create({
              groupId: group.id,
              seq,
              senderType: "human",
              senderKey: actor.userKey,
              senderLabel,
              content,
              mode,
              mentionedMemberKeys: signals.mentionedMemberKeys,
              mentionAll: signals.mentionAll,
              whisperToMemberKeys: signals.whisperToMemberKeys,
              toMemberKeys: signals.toMemberKeys,
              replyToMessageId: signals.replyToMessageId,
              clientMessageId,
              important: signals.important,
              createdAt: now,
            }),
          { failFastOnUnique: isClientMessageIdUniqueViolation },
        );
      } catch (err) {
        // 跨进程并发：唯一索引冲突时回读原消息，不报 500、不二次唤醒。
        if (clientMessageId && isClientMessageIdUniqueViolation(err)) {
          const replayed = await this.messages.findOne({
            where: {
              groupId: group.id,
              senderKey: actor.userKey,
              clientMessageId,
            },
          });
          if (replayed) {
            return this.buildReplayedResponse(group.id, replayed);
          }
        }
        throw err;
      }
      const replies: ChatGroupMessage[] = [];
      const memberByKey = new Map(groupMembers.map((m) => [m.memberKey, m]));
      const employeeWakeKeys =
        mode === "notice" ? [] : resolution.employeeWakeKeys;
      for (const employeeKey of employeeWakeKeys) {
        const member = memberByKey.get(employeeKey);
        if (!member || member.memberType !== "employee") continue;
        const replyText = await this.generateEmployeeReply({
          group,
          member,
          rosterMember: roster.find((r) => r.memberKey === employeeKey) ?? null,
          incoming: created,
          senderLabel,
          whisperToMemberKeys: signals.whisperToMemberKeys,
        });
        const reply = await this.appendMessage(group.id, (seq) =>
          this.messages.create({
            groupId: group.id,
            seq,
            senderType: "employee",
            senderKey: member.memberKey,
            senderLabel: member.displayName.slice(0, 120),
            content: replyText,
            mode: "request",
            mentionedMemberKeys: [],
            mentionAll: false,
            whisperToMemberKeys: signals.whisperToMemberKeys
              ? [...signals.whisperToMemberKeys]
              : null,
            toMemberKeys: null,
            replyToMessageId: created.id,
            important: false,
            createdAt: new Date(),
          }),
        );
        replies.push(reply);
      }
      group.lastMessageAt = now;
      await this.groups.save(group);
      return {
        message: this.toMessageDto(created),
        replies: replies.map((r) => this.toMessageDto(r)),
        wakeMemberKeys: mode === "notice" ? [] : resolution.wakeKeys,
        duplicated: false,
      };
    });
  }

  async previewRecipients(
    user: RequestUser,
    groupId: string,
    dto: PreviewChatGroupRecipientsDto,
  ): Promise<ChatGroupRecipientPreviewDto> {
    const actor = this.resolveActor(user);
    const group = await this.requireVisibleGroup(actor, groupId);
    const groupMembers = await this.loadMembers(group.id);
    const signals = await this.normalizeSignals(
      group.id,
      groupMembers,
      {
        mentionedMemberKeys: dto.mentionedMemberKeys ?? [],
        mentionAll: dto.mentionAll === true,
        whisperToMemberKeys: dto.whisperToMemberKeys ?? null,
        toMemberKeys: dto.toMemberKeys ?? null,
        important: dto.important === true,
        replyToMessageId: dto.replyToMessageId ?? null,
      },
      { rejectUnknown: false },
    );
    const replyTarget = signals.replyToMessageId
      ? await this.messages.findOne({
          where: { id: signals.replyToMessageId, groupId: group.id },
        })
      : null;
    const recentMessageCount = await this.countRecentMessages(group.id);
    const roster = this.buildRoster(groupMembers, recentMessageCount);
    return resolveGroupRecipients(
      {
        senderId: actor.userKey,
        senderKind: "human",
        mentionedMemberIds: signals.mentionedMemberKeys,
        mentionAll: signals.mentionAll,
        replyToMemberId: replyTarget?.senderKey ?? null,
        whisperToMemberIds: signals.whisperToMemberKeys,
        toMemberIds: signals.toMemberKeys,
        important: signals.important,
      },
      roster,
    ).preview;
  }

  // ─── Read cursor ───────────────────────────────────────────────────────────

  async getReadCursor(
    user: RequestUser,
    groupId: string,
  ): Promise<ChatGroupReadCursorDto> {
    const actor = this.resolveActor(user);
    const group = await this.requireVisibleGroup(actor, groupId);
    const member = await this.members.findOne({
      where: { groupId: group.id, memberKey: actor.userKey },
    });
    const lastReadSeq = member?.lastReadSeq ?? 0;
    const unreadCount = await this.countUnread(
      group.id,
      actor.userKey,
      lastReadSeq,
    );
    return { groupId: group.id, lastReadSeq, unreadCount };
  }

  async ackReadCursor(
    user: RequestUser,
    groupId: string,
    dto: AckChatGroupReadDto,
  ): Promise<ChatGroupReadCursorDto> {
    const actor = this.resolveActor(user);
    const group = await this.requireVisibleGroup(actor, groupId);
    const member = await this.members.findOne({
      where: { groupId: group.id, memberKey: actor.userKey },
    });
    if (!member) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Only group members have a read cursor",
      });
    }
    const requested =
      typeof dto.seq === "number" && Number.isFinite(dto.seq) && dto.seq > 0
        ? Math.trunc(dto.seq)
        : 0;
    const next = Math.max(member.lastReadSeq ?? 0, requested);
    if (next !== member.lastReadSeq) {
      member.lastReadSeq = next;
      await this.members.save(member);
    }
    const unreadCount = await this.countUnread(group.id, actor.userKey, next);
    return { groupId: group.id, lastReadSeq: next, unreadCount };
  }

  // ─── Delegation from message ───────────────────────────────────────────────

  async delegateMessage(
    user: RequestUser,
    groupId: string,
    messageId: string,
    dto: DelegateChatGroupMessageDto,
  ): Promise<DelegateChatGroupMessageResponseDto> {
    const actor = this.resolveActor(user);
    if (isApiKeyUser(user)) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "API keys cannot convert group messages into delegations",
      });
    }
    const group = await this.requireVisibleGroup(actor, groupId);
    const message = await this.messages.findOne({
      where: { id: messageId, groupId: group.id },
    });
    if (!message) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Group message not found: ${messageId}`,
      });
    }
    if (dto.fromEmployeeId === dto.toEmployeeId) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "fromEmployeeId and toEmployeeId must differ",
      });
    }
    const groupMembers = await this.loadMembers(group.id);
    const activeEmployeeKeys = new Set(
      groupMembers
        .filter((m) => m.memberType === "employee" && m.active === true)
        .map((m) => m.memberKey),
    );
    for (const employeeId of [dto.fromEmployeeId, dto.toEmployeeId]) {
      if (!activeEmployeeKeys.has(`employee:${employeeId}`)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Employee is not an active group member: ${employeeId}`,
        });
      }
    }
    const delegationService = this.delegations;
    if (!delegationService) {
      throw new AppError("STATUS_CONFLICT", {
        detail:
          "Delegation service is unavailable; cannot create a pending delegation",
      });
    }
    const title =
      typeof dto.title === "string" && dto.title.trim() !== ""
        ? dto.title.trim().slice(0, 200)
        : message.content.trim().slice(0, 60) || "群消息委派";
    const handoffNote =
      `群「${group.name}」消息 #${message.seq}（${message.senderLabel}）：\n` +
      message.content.slice(0, 1000);
    const delegation = await delegationService.propose(
      {
        fromEmployeeId: dto.fromEmployeeId,
        toEmployeeId: dto.toEmployeeId,
        title,
        handoffNote,
        expectedOutcome: dto.expectedOutcome ?? null,
      },
      user as AuthUser,
      {
        structuredContext: {
          deliverySource: {
            sourceKind: "chat_group",
            sourceRef: group.id,
            sourceMemberKey: actor.userKey,
            sourceMessageId: message.id,
          },
        },
      },
    );
    await this.writeAuditFailOpen(
      CHAT_GROUP_MESSAGE_DELEGATE_AUDIT_ACTION,
      group.id,
      actor,
      {
        messageId: message.id,
        fromEmployeeId: dto.fromEmployeeId,
        toEmployeeId: dto.toEmployeeId,
        delegationId: delegation.id,
      },
    );
    return { delegationId: delegation.id, status: "pending" };
  }

  // ─── System notices ────────────────────────────────────────────────────────

  /**
   * Wave 63：写入一条系统通知消息（sender=system，mode=notice）。
   * 不进唤醒集、不生成员工回帖；群不存在或已归档返回 null（调用方 fail-open）。
   * 传入 mentionedMemberKeys 时按群成员显示名在正文前补 `@显示名` 前缀。
   */
  async postSystemNotice(
    groupId: string,
    input: { content: string; mentionedMemberKeys?: string[] },
  ): Promise<ChatGroupMessageDto | null> {
    const group = await this.groups.findOne({ where: { id: groupId } });
    if (!group || group.status === "archived") return null;
    const body = sanitizeSecrets(input.content ?? "", { maxLength: 8000 })
      .slice(0, 8000)
      .trim();
    if (!body) return null;
    const mentioned = this.uniqueStrings(input.mentionedMemberKeys ?? [])
      .filter((key) => CHAT_GROUP_MEMBER_KEY_PATTERN.test(key))
      .slice(0, 50);
    return this.withGroupLock(group.id, async () => {
      const members = await this.loadMembers(group.id);
      const names = mentioned
        .map(
          (key) => members.find((m) => m.memberKey === key)?.displayName ?? "",
        )
        .filter((name) => name.trim() !== "");
      const content = (
        names.length > 0 ? `@${names.join(" @")} ${body}` : body
      ).slice(0, 8000);
      const now = new Date();
      const created = await this.appendMessage(group.id, (seq) =>
        this.messages.create({
          groupId: group.id,
          seq,
          senderType: "system",
          senderKey: "system:employee_delivery",
          senderLabel: "交付回推",
          content,
          mode: "notice",
          mentionedMemberKeys: mentioned,
          mentionAll: false,
          whisperToMemberKeys: null,
          toMemberKeys: null,
          replyToMessageId: null,
          important: false,
          createdAt: now,
        }),
      );
      group.lastMessageAt = now;
      await this.groups.save(group);
      return this.toMessageDto(created);
    });
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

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
        userKey: `user:${user.userId}`,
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
      userKey: `user:${user.id}`,
    };
  }

  private async requireVisibleGroup(
    actor: ResolvedActor,
    groupId: string,
  ): Promise<ChatGroup> {
    const group = await this.groups.findOne({ where: { id: groupId } });
    if (!group) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "Chat group not found",
      });
    }
    if (actor.isAdmin || group.createdBy === actor.userKey) return group;
    const member = await this.members.findOne({
      where: { groupId: group.id, memberKey: actor.userKey, active: true },
    });
    if (!member) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "Chat group not found",
      });
    }
    return group;
  }

  private assertCanManageGroup(actor: ResolvedActor, group: ChatGroup): void {
    if (actor.isAdmin || group.createdBy === actor.userKey) return;
    throw new AppError("STATUS_FORBIDDEN", {
      detail: "Only the group creator or an admin can manage this group",
    });
  }

  private loadMembers(groupId: string): Promise<ChatGroupMember[]> {
    return this.members.find({
      where: { groupId },
      order: { joinedAt: "ASC" },
    });
  }

  private async resolveMemberIdentity(
    memberType: "human" | "employee",
    memberRefRaw: string,
  ): Promise<{
    memberKey: string;
    memberRef: string;
    displayName: string;
    roleLabel: string | null;
  }> {
    const memberRef = String(memberRefRaw ?? "").trim();
    if (memberType === "human") {
      if (!/^[1-9][0-9]{0,18}$/.test(memberRef)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "Human memberRef must be a positive user id",
        });
      }
      const userId = Number(memberRef);
      const row = await this.users?.findOne({ where: { id: userId } });
      if (!row) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Unknown user id: ${userId}`,
        });
      }
      return {
        memberKey: `user:${userId}`,
        memberRef: String(userId),
        displayName: row.username.slice(0, 120),
        roleLabel: null,
      };
    }
    const memberKey = `employee:${memberRef}`;
    if (!CHAT_GROUP_MEMBER_KEY_PATTERN.test(memberKey)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "Employee memberRef must be a UUID",
      });
    }
    const row = await this.employees?.findOne({ where: { id: memberRef } });
    if (!row) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Unknown employee id: ${memberRef}`,
      });
    }
    if (row.status === "archived") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Archived employee cannot join a group: ${memberRef}`,
      });
    }
    return {
      memberKey,
      memberRef,
      displayName: row.name.slice(0, 120),
      roleLabel: row.title ? row.title.slice(0, 64) : null,
    };
  }

  private async normalizeSignals(
    groupId: string,
    groupMembers: readonly ChatGroupMember[],
    raw: {
      mentionedMemberKeys: string[];
      mentionAll: boolean;
      whisperToMemberKeys: string[] | null;
      toMemberKeys: string[] | null;
      important: boolean;
      replyToMessageId: string | null;
    },
    options?: { rejectUnknown?: boolean },
  ): Promise<GroupMessageSignals> {
    const known = new Set(groupMembers.map((m) => m.memberKey));
    const mentioned = this.uniqueStrings(raw.mentionedMemberKeys);
    const whisper =
      raw.whisperToMemberKeys === null
        ? null
        : this.uniqueStrings(raw.whisperToMemberKeys);
    const to =
      raw.toMemberKeys === null ? null : this.uniqueStrings(raw.toMemberKeys);
    if (options?.rejectUnknown !== false) {
      for (const key of [...mentioned, ...(whisper ?? []), ...(to ?? [])]) {
        if (!known.has(key)) {
          throw new AppError("STATUS_BAD_REQUEST", {
            detail: `Unknown group member key: ${key}`,
          });
        }
      }
    }
    let replyToMessageId: string | null = null;
    if (raw.replyToMessageId) {
      const target = await this.messages.findOne({
        where: { id: raw.replyToMessageId, groupId },
      });
      if (!target) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Reply target message not found: ${raw.replyToMessageId}`,
        });
      }
      replyToMessageId = target.id;
    }
    return {
      mentionedMemberKeys: mentioned,
      mentionAll: raw.mentionAll === true,
      whisperToMemberKeys: whisper && whisper.length > 0 ? whisper : null,
      toMemberKeys: to,
      important: raw.important === true,
      replyToMessageId,
    };
  }

  private buildRoster(
    groupMembers: readonly ChatGroupMember[],
    recentMessageCount: number,
  ): GroupRosterMember[] {
    const inputs: GroupRosterInput[] = groupMembers.map((m) => ({
      memberKey: m.memberKey,
      memberType: m.memberType,
      displayName: m.displayName,
      roleLabel: m.roleLabel,
      listenMode: m.listenMode,
      notificationLevel: m.notificationLevel,
      active: m.active !== false,
    }));
    return buildGroupRoster(inputs, recentMessageCount);
  }

  private async countRecentMessages(groupId: string): Promise<number> {
    const policy = resolveFloodPolicy(DEFAULT_FLOOD_DOWNGRADE_POLICY);
    const cutoff = Date.now() - policy.windowMs;
    const rows = await this.messages.find({
      where: { groupId },
      order: { seq: "DESC" },
      take: 200,
    });
    let count = 0;
    for (const row of rows) {
      const at = new Date(row.createdAt).getTime();
      if (Number.isFinite(at) && at >= cutoff) count += 1;
    }
    return count;
  }

  private async currentMaxSeq(groupId: string): Promise<number> {
    const latest = await this.messages.find({
      where: { groupId },
      order: { seq: "DESC" },
      take: 1,
    });
    return latest.length > 0 ? Number(latest[0].seq) : 0;
  }

  private async appendMessage(
    groupId: string,
    build: (seq: number) => ChatGroupMessage,
    options?: { failFastOnUnique?: (err: unknown) => boolean },
  ): Promise<ChatGroupMessage> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const nextSeq = (await this.currentMaxSeq(groupId)) + 1;
      try {
        return await this.messages.save(build(nextSeq));
      } catch (err: unknown) {
        // 幂等键冲突不是 seq 冲突：立即上抛，由调用方回读原行；重试会插出重复消息。
        if (options?.failFastOnUnique?.(err)) throw err;
        if (!isUniqueViolation(err) || attempt === 2) throw err;
      }
    }
    throw new AppError("STATUS_CONFLICT", {
      detail: "Unable to allocate a group message sequence",
    });
  }

  private async countUnread(
    groupId: string,
    memberKey: string,
    lastReadSeq: number,
  ): Promise<number> {
    const rows = await this.messages.find({
      where: { groupId },
      order: { seq: "DESC" },
      take: MAX_VISIBLE_SCAN,
    });
    return countGroupUnreadForMember(
      rows.map((r) => ({
        seq: Number(r.seq),
        senderKey: r.senderKey,
        whisperToMemberKeys: r.whisperToMemberKeys,
      })),
      memberKey,
      lastReadSeq,
    );
  }

  private async generateEmployeeReply(params: {
    group: ChatGroup;
    member: ChatGroupMember;
    rosterMember: GroupRosterMember | null;
    incoming: ChatGroupMessage;
    senderLabel: string;
    whisperToMemberKeys: string[] | null;
  }): Promise<string> {
    const { group, member, rosterMember, incoming, senderLabel } = params;
    const fallback = `已收到 ${senderLabel} 的消息（离线兜底回复：AI 暂不可用，未生成模型回复）。`;
    if (!this.ai || typeof this.ai.chatMultimodal !== "function") {
      return fallback;
    }
    try {
      const recent = await this.messages.find({
        where: { groupId: group.id },
        order: { seq: "DESC" },
        take: MAX_AI_TRANSCRIPT_LINES,
      });
      const transcript = recent
        .slice()
        .reverse()
        .filter((m) => isGroupMessageVisibleTo(m, member.memberKey))
        .map((m) => ({
          seq: Number(m.seq),
          senderType: m.senderType,
          senderLabel: m.senderLabel,
          content: m.content.slice(0, 800),
        }));
      const envelope = buildRoundtableDeliveryEnvelope({
        roomId: group.id,
        roomTitle: group.name,
        messageId: incoming.id,
        seq: Number(incoming.seq),
        senderKind: "human",
        senderId: incoming.senderKey,
        senderLabel,
        recipientId: member.memberKey,
        recipientDisplayName: member.displayName,
        recipientRoleLabel: member.roleLabel ?? "",
        listenMode: rosterMember?.listenMode ?? "active",
        notificationLevel: rosterMember?.notificationLevel ?? "all",
        replyToMessageId: incoming.replyToMessageId,
        mentionedMemberIds: incoming.mentionedMemberKeys,
        mentionAll: incoming.mentionAll,
        whisperToMemberIds: incoming.whisperToMemberKeys,
        toMemberIds: incoming.toMemberKeys,
        groupRules: GROUP_RULES_TEXT,
        inReplyTo: incoming.replyToMessageId,
        important: incoming.important,
      });
      const systemPrompt =
        `你是群「${group.name}」中的数字员工「${member.displayName}」` +
        `${member.roleLabel ? `（${member.roleLabel}）` : ""}。` +
        `请只依据下方群内共享记录回复最新消息，简洁、可执行；` +
        `不要声称能访问未提供的私有记忆或凭据。` +
        `只输出 JSON 对象：{"content":"回复正文"}。`;
      const aiResult = await this.withTimeout(
        this.ai.chatMultimodal({
          purpose: "agent",
          messages: [
            { role: "system", content: systemPrompt },
            {
              role: "user",
              content: JSON.stringify({
                groupTitle: group.name,
                transcript,
                incoming: {
                  id: incoming.id,
                  seq: Number(incoming.seq),
                  senderLabel,
                  content: incoming.content.slice(0, 2000),
                },
                deliveryEnvelope: envelope,
              }),
            },
          ],
          responseFormat: "json_object",
          maxTokens: 400,
        }),
        AI_REPLY_TIMEOUT_MS,
      );
      const text = this.extractReplyContent(aiResult?.content);
      if (text) {
        return sanitizeSecrets(text, { maxLength: 4000 }).slice(
          0,
          MAX_REPLY_CONTENT_LENGTH,
        );
      }
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `Group chat AI reply degraded to fallback (group=${group.id}, member=${member.memberKey}): ${safeErr}`,
      );
    }
    return fallback;
  }

  private extractReplyContent(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    let candidate = trimmed;
    if (candidate.startsWith("```")) {
      candidate = candidate.replace(/^```[a-zA-Z]*\s*/, "").replace(/```$/, "");
    }
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === "object") {
        const content = (parsed as { content?: unknown }).content;
        if (typeof content === "string" && content.trim() !== "") {
          return content.trim();
        }
      }
    } catch {
      // 非 JSON：回退到首个 JSON 对象片段解析。
    }
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        const parsed: unknown = JSON.parse(candidate.slice(start, end + 1));
        if (parsed && typeof parsed === "object") {
          const content = (parsed as { content?: unknown }).content;
          if (typeof content === "string" && content.trim() !== "") {
            return content.trim();
          }
        }
      } catch {
        // 放弃：按无内容回退兜底。
      }
    }
    return null;
  }

  private async withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`AI group reply timed out after ${ms}ms`));
          }, ms);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async withGroupLock<T>(
    groupId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const previous = this.groupWriteLocks.get(groupId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => gate);
    this.groupWriteLocks.set(groupId, chained);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (this.groupWriteLocks.get(groupId) === chained) {
        this.groupWriteLocks.delete(groupId);
      }
    }
  }

  private async buildSummary(
    actor: ResolvedActor,
    group: ChatGroup,
    groupMembers: readonly ChatGroupMember[],
  ): Promise<ChatGroupSummaryDto> {
    const rows = await this.messages.find({
      where: { groupId: group.id },
      order: { seq: "DESC" },
      take: 500,
    });
    const visible = rows.filter((m) =>
      isGroupMessageVisibleTo(m, actor.userKey),
    );
    const me = groupMembers.find((m) => m.memberKey === actor.userKey);
    const unreadCount = countGroupUnreadForMember(
      visible.map((r) => ({
        seq: Number(r.seq),
        senderKey: r.senderKey,
        whisperToMemberKeys: r.whisperToMemberKeys,
      })),
      actor.userKey,
      me?.lastReadSeq ?? 0,
    );
    const last = visible.length > 0 ? visible[0] : null;
    const lastMessageAt = group.lastMessageAt
      ? this.toIso(group.lastMessageAt)
      : last
        ? this.toIso(last.createdAt)
        : null;
    return {
      id: group.id,
      name: group.name,
      description: group.description ?? null,
      status: group.status,
      memberCount: groupMembers.filter((m) => m.active !== false).length,
      unreadCount,
      lastMessageAt,
      lastMessagePreview: last ? last.content.slice(0, 120) : null,
      createdAt: this.toIso(group.createdAt),
      updatedAt: this.toIso(group.updatedAt),
    };
  }

  private async buildDetail(
    actor: ResolvedActor,
    group: ChatGroup,
    groupMembers: readonly ChatGroupMember[],
  ): Promise<ChatGroupDetailDto> {
    const summary = await this.buildSummary(actor, group, groupMembers);
    return {
      ...summary,
      members: groupMembers.map((m) => this.toMemberDto(m)),
    };
  }

  private toMemberDto(m: ChatGroupMember): ChatGroupMemberDto {
    return {
      id: m.id,
      memberType: m.memberType,
      memberKey: m.memberKey,
      memberRef: m.memberRef,
      displayName: m.displayName,
      roleLabel: m.roleLabel ?? null,
      listenMode: m.listenMode,
      notificationLevel: m.notificationLevel,
      active: m.active !== false,
      lastReadSeq: Number(m.lastReadSeq ?? 0),
    };
  }

  private toMessageDto(m: ChatGroupMessage): ChatGroupMessageDto {
    return {
      id: m.id,
      seq: Number(m.seq),
      senderType: m.senderType,
      senderKey: m.senderKey,
      senderLabel: m.senderLabel,
      content: m.content,
      mode: m.mode,
      mentionedMemberKeys: Array.isArray(m.mentionedMemberKeys)
        ? [...m.mentionedMemberKeys]
        : [],
      mentionAll: m.mentionAll === true,
      whisperToMemberKeys: Array.isArray(m.whisperToMemberKeys)
        ? [...m.whisperToMemberKeys]
        : null,
      toMemberKeys: Array.isArray(m.toMemberKeys) ? [...m.toMemberKeys] : null,
      replyToMessageId: m.replyToMessageId ?? null,
      important: m.important === true,
      createdAt: this.toIso(m.createdAt),
    };
  }

  private toIso(value: Date | string | null | undefined): string {
    if (!value) return new Date(0).toISOString();
    const d = value instanceof Date ? value : new Date(value);
    return Number.isNaN(d.getTime())
      ? new Date(0).toISOString()
      : d.toISOString();
  }

  private uniqueStrings(raw: readonly string[] | null | undefined): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    if (!Array.isArray(raw)) return out;
    for (const item of raw) {
      if (typeof item !== "string") continue;
      const v = item.trim();
      if (!v || seen.has(v)) continue;
      seen.add(v);
      out.push(v);
    }
    return out;
  }

  private uniqueNumbers(raw: readonly number[]): number[] {
    const out: number[] = [];
    const seen = new Set<number>();
    for (const n of raw) {
      if (!Number.isInteger(n) || n <= 0 || seen.has(n)) continue;
      seen.add(n);
      out.push(n);
    }
    return out;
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
        resource: CHAT_GROUP_AUDIT_RESOURCE,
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
        `Group chat audit write failed (fail-open) on ${action} (${resourceId}): ${safeErr}`,
      );
    }
  }
}
