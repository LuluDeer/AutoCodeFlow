import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { In, type FindOptionsWhere, type Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { isUniqueViolation } from "../../common/utils/pg-unique-violation.util";
import { AuditService } from "../audit/audit.service";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { EmployeeDelegation } from "../employee-delegation/entities/employee-delegation.entity";
import { CHAT_GROUP_MEMBER_KEY_PATTERN } from "../group-chat/dto/group-chat.dto";
import { GroupChatService } from "../group-chat/group-chat.service";
import { UserRole } from "../users/entities/user.entity";
import {
  DEFAULT_DELIVERY_REPLY_LIMIT,
  MAX_DELIVERY_DELIVERABLE_IDS,
  MAX_DELIVERY_DELIVERABLE_ID_LENGTH,
  MAX_DELIVERY_REPLY_LIMIT,
  type CreateEmployeeDeliveryReplyDto,
  type CreateEmployeeDeliveryReplyResponseDto,
  type EmployeeDeliveryReplyDto,
  type EmployeeDeliveryReplyListDto,
  type ListEmployeeDeliveryRepliesQueryDto,
  type ReplayEmployeeDeliveryNoticeResponseDto,
} from "./dto/employee-delivery.dto";
import {
  buildDeliveryNoticeContent,
  readDeliverySource,
  type DelegationDeliverySource,
} from "./employee-delivery.util";
import {
  EmployeeDeliveryReply,
  type EmployeeDeliveryNoticeStatus,
} from "./entities/employee-delivery-reply.entity";

export const EMPLOYEE_DELIVERY_AUDIT_RESOURCE = "employee_delivery" as const;
export const EMPLOYEE_DELIVERY_REPLY_AUDIT_ACTION =
  "employee_delivery.reply" as const;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LIST_SCAN_MULTIPLIER = 4;
const MAX_LIST_SCAN = 200;
const MAX_SUMMARY_LENGTH = 4000;
const MAX_NOTICE_ERROR_LENGTH = 500;

/** 一次回执尝试的收敛结果（永不抛错：失败也是数据）。 */
interface NoticeOutcome {
  status: Extract<EmployeeDeliveryNoticeStatus, "sent" | "failed">;
  messageId: string | null;
  error: string | null;
}

/**
 * Wave 63 · 交付回推服务：委派单 → 来源会话（群聊 / 员工会话）的交付卡片回推。
 *
 *  - `create`：人工回推（POST /api/employee-deliveries）——委派须存在、可见、已完成；
 *    同一委派 + 同一来源幂等（唯一约束 + 先查后写，命中即 duplicated=true，不重复插群消息）；
 *  - `autoReplyForDelegation`：DelegationService.complete 收尾后经 ModuleRef 端口触发；
 *    读 structuredContext.deliverySource，无来源则静默返回，失败只 warn（fail-open）；
 *  - `list`：按当前用户可见的委派过滤读面（ADMIN 全量；普通用户限本人发起/有 grant 的员工）。
 */
@Injectable()
export class EmployeeDeliveryService {
  private readonly logger = new Logger(EmployeeDeliveryService.name);

  constructor(
    @InjectRepository(EmployeeDeliveryReply)
    private readonly replies: Repository<EmployeeDeliveryReply>,
    @InjectRepository(EmployeeDelegation)
    private readonly delegations: Repository<EmployeeDelegation>,
    @InjectRepository(EmployeeGrant)
    private readonly grants: Repository<EmployeeGrant>,
    @Optional()
    private readonly groupChat?: GroupChatService | null,
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  async list(
    user: AuthUser,
    query: ListEmployeeDeliveryRepliesQueryDto,
  ): Promise<EmployeeDeliveryReplyListDto> {
    const limit = this.clampLimit(query.limit);
    const where: FindOptionsWhere<EmployeeDeliveryReply> = {};
    if (query.delegationId) where.delegationId = query.delegationId;
    if (query.sourceKind) where.sourceKind = query.sourceKind;
    if (query.sourceRef) where.sourceRef = query.sourceRef.trim();
    const scan = Math.min(MAX_LIST_SCAN, limit * MAX_LIST_SCAN_MULTIPLIER);
    const rows = await this.replies.find({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      take: scan,
    });
    const visible = await this.filterVisible(rows, user);
    return { items: visible.slice(0, limit).map((row) => this.toDto(row)) };
  }

  async create(
    user: AuthUser,
    dto: CreateEmployeeDeliveryReplyDto,
  ): Promise<CreateEmployeeDeliveryReplyResponseDto> {
    const delegation = await this.delegations.findOne({
      where: { id: dto.delegationId },
    });
    if (!delegation || !(await this.isVisible(delegation, user))) {
      throw new AppError(ErrorCode.DELEGATION_NOT_FOUND, {
        delegationId: dto.delegationId,
      });
    }
    if (delegation.status !== "completed") {
      throw new AppError(ErrorCode.DELEGATION_INVALID_STATE, {
        status: delegation.status,
      });
    }
    const sourceRef = dto.sourceRef.trim();
    if (!sourceRef) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "sourceRef must not be empty",
      });
    }
    if (dto.sourceKind === "chat_group" && !UUID_RE.test(sourceRef)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "sourceRef must be a chat group uuid",
      });
    }
    const source: DelegationDeliverySource = {
      sourceKind: dto.sourceKind,
      sourceRef,
      sourceMemberKey: this.optionalString(dto.sourceMemberKey, 120),
      sourceMessageId: null,
    };
    const existing = await this.findExisting(
      delegation.id,
      source.sourceKind,
      source.sourceRef,
    );
    if (existing) {
      return this.duplicatedResponse(existing);
    }
    const saved = await this.insertReply({
      delegation,
      source,
      requestedByUserId: user.id,
      summary: this.optionalString(dto.summary, MAX_SUMMARY_LENGTH),
      deliverableIds: dto.deliverableIds,
    });
    if (!saved) {
      const raced = await this.findExisting(
        delegation.id,
        source.sourceKind,
        source.sourceRef,
      );
      if (raced) return this.duplicatedResponse(raced);
      throw new AppError("STATUS_CONFLICT", {
        detail: "Delivery reply already exists for this delegation source",
      });
    }
    const outcome = await this.attemptNotice(saved);
    await this.persistNoticeOutcome(saved, outcome);
    await this.writeAudit(saved, user, false);
    return {
      reply: this.toDto(saved),
      messageId: outcome.messageId,
      duplicated: false,
    };
  }

  /**
   * 委派 complete 后的自动回推（fail-open：任何异常只 warn，不影响 complete）。
   * 无 structuredContext.deliverySource → 静默返回；已回推过 → 幂等跳过。
   */
  async autoReplyForDelegation(delegationId: string): Promise<void> {
    try {
      const delegation = await this.delegations.findOne({
        where: { id: delegationId },
      });
      if (!delegation || delegation.status !== "completed") return;
      const source = readDeliverySource(delegation.structuredContext);
      if (!source) return;
      const existing = await this.findExisting(
        delegation.id,
        source.sourceKind,
        source.sourceRef,
      );
      if (existing) return;
      const saved = await this.insertReply({
        delegation,
        source,
        requestedByUserId: null,
        summary: this.optionalString(
          delegation.expectedOutcome,
          MAX_SUMMARY_LENGTH,
        ),
        deliverableIds: undefined,
      });
      if (!saved) return;
      const outcome = await this.attemptNotice(saved);
      await this.persistNoticeOutcome(saved, outcome);
      await this.writeAudit(saved, null, true);
    } catch (err) {
      this.logger.warn(
        `auto delivery reply failed (fail-open) id=${delegationId}: ${this.errorMessage(err)}`,
      );
    }
  }

  /**
   * 人工重放一次群回执（幂等）。
   *
   * 只对 chat_group 来源、且 notice_status ∈ {pending, failed} 的行可重放：
   *  - 已 sent ⇒ duplicated=true，不再发第二条群消息；
   *  - 并发重放用条件 UPDATE 抢占（pending/failed → pending），抢输的返回 409；
   *  - 结果无论成败都落库（sent + replyMessageId / failed + 原因），
   *    同一条 delivery 永远只有一行，不会因为重放多出记录。
   */
  async replayNotice(
    user: AuthUser,
    replyId: string,
  ): Promise<ReplayEmployeeDeliveryNoticeResponseDto> {
    const row = await this.replies.findOne({ where: { id: replyId } });
    const delegation = row
      ? await this.delegations.findOne({ where: { id: row.delegationId } })
      : null;
    if (!row || !delegation || !(await this.isVisible(delegation, user))) {
      throw new AppError(ErrorCode.STATUS_NOT_FOUND, {
        detail: "Delivery reply not found or not visible",
      });
    }
    if (row.sourceKind !== "chat_group") {
      throw new AppError(ErrorCode.STATUS_CONFLICT, {
        detail: "Delivery reply source has no group notice channel",
      });
    }
    if (row.noticeStatus === "sent") {
      return {
        reply: this.toDto(row),
        messageId: row.replyMessageId ?? null,
        duplicated: true,
      };
    }
    const claimed = await this.replies.update(
      { id: row.id, noticeStatus: In(["pending", "failed"]) },
      {
        noticeStatus: "pending",
        noticeError: null,
        noticeAttemptedAt: new Date(),
      },
    );
    if (!claimed || claimed.affected === 0) {
      const raced = await this.replies.findOne({ where: { id: row.id } });
      if (raced && raced.noticeStatus === "sent") {
        return {
          reply: this.toDto(raced),
          messageId: raced.replyMessageId ?? null,
          duplicated: true,
        };
      }
      throw new AppError(ErrorCode.STATUS_CONFLICT, {
        detail: "Delivery notice replay already in progress",
      });
    }
    const outcome = await this.attemptNotice(row);
    await this.persistNoticeOutcome(row, outcome);
    await this.writeAudit(row, user, false, "employee_delivery.notice_replay");
    return {
      reply: this.toDto(row),
      messageId: outcome.messageId,
      duplicated: false,
    };
  }

  // ─── Internals ───────────────────────────────────────────────────────────

  private async insertReply(input: {
    delegation: EmployeeDelegation;
    source: DelegationDeliverySource;
    requestedByUserId: number | null;
    summary: string | null;
    deliverableIds: string[] | undefined;
  }): Promise<EmployeeDeliveryReply | null> {
    const now = new Date();
    const row: EmployeeDeliveryReply = {
      id: randomUUID(),
      delegationId: input.delegation.id,
      workItemId: input.delegation.workItemId ?? null,
      sourceKind: input.source.sourceKind,
      sourceRef: input.source.sourceRef,
      sourceMemberKey: input.source.sourceMemberKey ?? null,
      requestedByUserId: input.requestedByUserId,
      replyMessageId: null,
      deliveryStatus: "delivered",
      noticeStatus:
        input.source.sourceKind === "chat_group" ? "pending" : "sent",
      noticeError: null,
      noticeAttemptedAt: null,
      title: this.buildTitle(input.delegation.title),
      summary: input.summary,
      deliverableIds: this.normalizeDeliverableIds(
        input.deliverableIds ?? input.delegation.deliverableIds ?? [],
      ),
      createdAt: now,
      updatedAt: now,
    };
    try {
      await this.replies.insert(row);
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  }

  /**
   * 尝试把交付卡片写进来源会话（永不抛错：失败收敛成 failed + 原因）。
   *
   * 与旧实现的差别：旧实现失败只 warn 并返回 null，调用方仍把行留在
   * delivered —— 界面上「已交付」但群里什么都没有。现在失败是一个**可查询的事实**，
   * 并且可以经 replayNotice 幂等重放。
   */
  private async attemptNotice(
    reply: EmployeeDeliveryReply,
  ): Promise<NoticeOutcome> {
    if (reply.sourceKind !== "chat_group") {
      return { status: "sent", messageId: null, error: null };
    }
    if (!this.groupChat) {
      return {
        status: "failed",
        messageId: null,
        error: "group chat service unavailable",
      };
    }
    const deliverableCount = Array.isArray(reply.deliverableIds)
      ? reply.deliverableIds.length
      : 0;
    const content = buildDeliveryNoticeContent({
      title: reply.title,
      summary: reply.summary,
      deliverableCount,
    });
    const mentioned =
      reply.sourceMemberKey &&
      CHAT_GROUP_MEMBER_KEY_PATTERN.test(reply.sourceMemberKey)
        ? [reply.sourceMemberKey]
        : [];
    try {
      const message = await this.groupChat.postSystemNotice(reply.sourceRef, {
        content,
        mentionedMemberKeys: mentioned,
      });
      const messageId = message?.id ?? null;
      if (!messageId) {
        return {
          status: "failed",
          messageId: null,
          error: "group chat returned no message id",
        };
      }
      return { status: "sent", messageId, error: null };
    } catch (err) {
      return {
        status: "failed",
        messageId: null,
        error: this.noticeErrorText(err),
      };
    }
  }

  /** 把回执结果写回行：成功才写 replyMessageId；失败保留原值并记录原因。 */
  private async persistNoticeOutcome(
    reply: EmployeeDeliveryReply,
    outcome: NoticeOutcome,
  ): Promise<void> {
    const patch: Partial<EmployeeDeliveryReply> = {
      noticeStatus: outcome.status,
      noticeError: outcome.error,
      noticeAttemptedAt: new Date(),
    };
    if (outcome.messageId) patch.replyMessageId = outcome.messageId;
    await this.replies.update({ id: reply.id }, patch);
    Object.assign(reply, patch);
  }

  private async findExisting(
    delegationId: string,
    sourceKind: EmployeeDeliveryReply["sourceKind"],
    sourceRef: string,
  ): Promise<EmployeeDeliveryReply | null> {
    return this.replies.findOne({
      where: { delegationId, sourceKind, sourceRef },
    });
  }

  private async filterVisible(
    rows: EmployeeDeliveryReply[],
    user: AuthUser,
  ): Promise<EmployeeDeliveryReply[]> {
    if (rows.length === 0) return [];
    if (user.role === UserRole.ADMIN) return rows;
    const ids = [...new Set(rows.map((r) => r.delegationId))];
    const delegations = await this.delegations.find({
      where: { id: In(ids) },
    });
    const byId = new Map(delegations.map((d) => [d.id, d]));
    const granted = await this.grantedEmployeeIds(user.id);
    return rows.filter((row) => {
      const d = byId.get(row.delegationId);
      if (!d) return false;
      return (
        d.fromUserId === user.id ||
        granted.has(d.fromEmployeeId) ||
        granted.has(d.toEmployeeId)
      );
    });
  }

  private async isVisible(
    row: EmployeeDelegation,
    user: AuthUser,
  ): Promise<boolean> {
    if (user.role === UserRole.ADMIN) return true;
    if (row.fromUserId === user.id) return true;
    const granted = await this.grantedEmployeeIds(user.id);
    return granted.has(row.fromEmployeeId) || granted.has(row.toEmployeeId);
  }

  private async grantedEmployeeIds(userId: number): Promise<Set<string>> {
    const grants = await this.grants.find({
      where: { userId, principalKind: "user", status: "active" },
    });
    const now = Date.now();
    return new Set(
      grants
        .filter((g) => !g.expiryAt || g.expiryAt.getTime() > now)
        .map((g) => g.employeeId),
    );
  }

  private clampLimit(raw: number | undefined): number {
    if (typeof raw !== "number" || !Number.isFinite(raw)) {
      return DEFAULT_DELIVERY_REPLY_LIMIT;
    }
    return Math.min(MAX_DELIVERY_REPLY_LIMIT, Math.max(1, Math.trunc(raw)));
  }

  private buildTitle(raw: string | null | undefined): string {
    const trimmed = (raw ?? "").trim().slice(0, 200);
    return trimmed || "交付回推";
  }

  private optionalString(
    raw: string | null | undefined,
    maxLength: number,
  ): string | null {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    return trimmed.slice(0, maxLength);
  }

  private normalizeDeliverableIds(raw: readonly unknown[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    if (!Array.isArray(raw)) return out;
    for (const item of raw) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim().slice(0, MAX_DELIVERY_DELIVERABLE_ID_LENGTH);
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
      if (out.length >= MAX_DELIVERY_DELIVERABLE_IDS) break;
    }
    return out;
  }

  private duplicatedResponse(
    row: EmployeeDeliveryReply,
  ): CreateEmployeeDeliveryReplyResponseDto {
    return {
      reply: this.toDto(row),
      messageId: row.replyMessageId ?? null,
      duplicated: true,
    };
  }

  private toDto(row: EmployeeDeliveryReply): EmployeeDeliveryReplyDto {
    return {
      id: row.id,
      delegationId: row.delegationId,
      workItemId: row.workItemId ?? null,
      sourceKind: row.sourceKind,
      sourceRef: row.sourceRef,
      sourceMemberKey: row.sourceMemberKey ?? null,
      requestedByUserId: row.requestedByUserId ?? null,
      replyMessageId: row.replyMessageId ?? null,
      deliveryStatus: row.deliveryStatus,
      noticeStatus: (row.noticeStatus ??
        "pending") as EmployeeDeliveryNoticeStatus,
      noticeError: row.noticeError ?? null,
      noticeAttemptedAt: row.noticeAttemptedAt
        ? this.toIso(row.noticeAttemptedAt)
        : null,
      title: row.title,
      summary: row.summary ?? null,
      deliverableIds: Array.isArray(row.deliverableIds)
        ? [...row.deliverableIds]
        : [],
      createdAt: this.toIso(row.createdAt),
      updatedAt: this.toIso(row.updatedAt),
    };
  }

  private toIso(value: Date | string | null | undefined): string {
    if (!value) return new Date(0).toISOString();
    const d = value instanceof Date ? value : new Date(value);
    return Number.isNaN(d.getTime())
      ? new Date(0).toISOString()
      : d.toISOString();
  }

  private async writeAudit(
    reply: EmployeeDeliveryReply,
    actor: AuthUser | null,
    auto: boolean,
    action: string = EMPLOYEE_DELIVERY_REPLY_AUDIT_ACTION,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor?.id,
        username: actor?.username ?? "system:employee_delivery",
        action,
        resource: EMPLOYEE_DELIVERY_AUDIT_RESOURCE,
        resourceId: reply.id,
        detail: {
          delegationId: reply.delegationId,
          sourceKind: reply.sourceKind,
          sourceRef: reply.sourceRef,
          replyMessageId: reply.replyMessageId ?? null,
          noticeStatus: reply.noticeStatus ?? null,
          noticeError: reply.noticeError ?? null,
          deliverableCount: Array.isArray(reply.deliverableIds)
            ? reply.deliverableIds.length
            : 0,
          auto,
        },
        result: "success",
      });
    } catch (err) {
      this.logger.warn(
        `employee delivery audit write failed (fail-open) reply=${reply.id}: ${this.errorMessage(err)}`,
      );
    }
  }

  private errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  /** 回执失败原因脱敏/有界化：压空白 + 截断，避免把超长堆栈写进表。 */
  private noticeErrorText(err: unknown): string {
    const raw = this.errorMessage(err).replace(/\s+/g, " ").trim();
    return (raw || "unknown error").slice(0, MAX_NOTICE_ERROR_LENGTH);
  }
}
