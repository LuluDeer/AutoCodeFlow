import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { DataSource, In, Repository, type FindOptionsWhere } from "typeorm";

import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import { DOMAIN_EVENTS } from "../../common/events/domain-events";
import type { KbCommentMentionedEventPayload } from "../../common/events/domain-events";
import { DomainEventBus } from "../../common/services/domain-event-bus.service";
import { UserRole } from "../users/entities/user.entity";
import { KbComment } from "./entities/kb-comment.entity";
import { KbCommentsError } from "./kb-comments.errors";
import { CreateKbCommentDto } from "./dto/create-kb-comment.dto";
import { UpdateKbCommentDto } from "./dto/update-kb-comment.dto";
import { ListKbCommentsQueryDto } from "./dto/list-kb-comments-query.dto";
import {
  KbCommentListDto,
  KbCommentSummaryDto,
  KbCommentViewDto,
} from "./dto/kb-comment-view.dto";

/** 单条评论最多 @ 提及的用户数（与 DTO `@ArrayMaxSize(20)` 同口径）。 */
const MENTION_USER_MAX = 20;

/** 评论正文上限（与 DTO `@MaxLength(10000)` 同口径）。 */
const CONTENT_MAX = 10000;

/** 锚点上限（与列宽 varchar(500) / DTO `@MaxLength(500)` 同口径）。 */
const ANCHOR_MAX = 500;

/**
 * 知识库文档评论与批注服务（W7-7）。
 *
 * ## 权限口径
 * - 读面（列表 / 详情 / 统计）：登录即可（本轮不复制 KB 文档 ACL，见下）；
 * - 写面（编辑 / 删除 / 解决 / 重开）：评论作者或 ADMIN，其余 403；
 * - 创建：登录用户可对**存在的**知识库文档发表评论或回复。
 *
 * ## 文档存在性
 * 通过注入的 `DataSource` 做参数化查询（`SELECT "id" FROM "kb_docs" WHERE "id" = $1`），
 * 不 import KnowledgeBaseModule、不复制其 ACL 细节；文档不存在抛
 * `KB_COMMENT_DOC_NOT_FOUND`。
 *
 * ## 回复与状态机
 * - 回复仅支持一层：父评论必须存在、同 docId 且 `parentId IS NULL`，否则分别抛
 *   `KB_COMMENT_PARENT_MISMATCH` / `KB_COMMENT_DEPTH_EXCEEDED`；
 * - 状态只有 `open | resolved`：resolve / reopen 全部走带 `status` 谓词的条件
 *   UPDATE（并发重复操作只有一方成功，其余 409）；编辑已解决评论 409；
 * - 删除在事务内先删该评论的直接回复，再删评论本身。
 *
 * 审计走 `@Optional()` AuditService（fail-open，缺席 / 失败不阻断主链）。
 */
@Injectable()
export class KbCommentsService {
  private readonly logger = new Logger(KbCommentsService.name);

  constructor(
    @InjectRepository(KbComment)
    private readonly comments: Repository<KbComment>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    private readonly eventBus?: DomainEventBus | null,
  ) {}

  // ── 读面 ──────────────────────────────────────────────────────────────

  /** 分页列出评论（按 createdAt 倒序）；docId 给出时先校验文档存在。 */
  async list(
    user: AuthUser,
    query: ListKbCommentsQueryDto,
  ): Promise<KbCommentListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);

    const where: FindOptionsWhere<KbComment> = {};
    const docId = query.docId?.trim();
    if (docId) {
      await this.assertDocExists(docId);
      where.docId = docId;
    }
    if (query.status) where.status = query.status;
    if (query.mine) where.authorUserId = String(user.id);

    const [rows, total] = await this.comments.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    const replyCounts = await this.loadReplyCounts(rows.map((row) => row.id));

    return {
      items: rows.map((row) => ({
        ...this.toView(row),
        replyCount: replyCounts.get(row.id) ?? 0,
      })),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /** 评论详情：存在即返回，不存在 404。 */
  async get(id: string): Promise<KbCommentViewDto> {
    return this.toView(await this.loadOrThrow(id));
  }

  /** 文档评论统计：total / open / resolved / participants（去重作者数）。 */
  async summary(docId: string): Promise<KbCommentSummaryDto> {
    const normalized = docId.trim();
    if (!normalized) throw new AppError("INVALID_VALUE_FORMAT");
    await this.assertDocExists(normalized);

    const rows = await this.comments.find({
      where: { docId: normalized },
      select: { authorUserId: true, status: true },
    });
    const participants = new Set<string>();
    let open = 0;
    let resolved = 0;
    for (const row of rows) {
      participants.add(row.authorUserId);
      if (row.status === "resolved") resolved += 1;
      else if (row.status === "open") open += 1;
    }
    return {
      total: rows.length,
      open,
      resolved,
      participants: participants.size,
    };
  }

  // ── 写面 ──────────────────────────────────────────────────────────────

  /** 新建评论或一层回复：校验文档存在、父评论归属与深度、提及去重。 */
  async create(
    user: AuthUser,
    dto: CreateKbCommentDto,
  ): Promise<KbCommentViewDto> {
    const docId = (dto.docId ?? "").trim();
    if (!docId) throw new AppError("INVALID_VALUE_FORMAT");
    await this.assertDocExists(docId);

    const content = this.requireContent(dto.content);
    const anchor = this.normalizeAnchor(dto.anchor);
    const mentionUserIds = this.normalizeMentions(dto.mentionUserIds ?? []);

    let parentId: string | null = null;
    if (dto.parentId !== undefined && dto.parentId !== null) {
      const rawParentId = dto.parentId.trim();
      if (!rawParentId) throw new AppError("INVALID_VALUE_FORMAT");
      const parent = await this.comments.findOne({
        where: { id: rawParentId },
      });
      if (!parent || parent.docId !== docId) {
        throw new KbCommentsError("KB_COMMENT_PARENT_MISMATCH", {
          parentId: rawParentId,
        });
      }
      if (parent.parentId) {
        throw new KbCommentsError("KB_COMMENT_DEPTH_EXCEEDED", {
          parentId: rawParentId,
        });
      }
      parentId = rawParentId;
    }

    const id = randomUUID();
    const entity = this.comments.create({
      id,
      docId,
      parentId,
      authorUserId: String(user.id),
      content,
      anchor,
      mentionUserIds,
      status: "open",
      resolvedByUserId: null,
      resolvedAt: null,
    });
    await this.comments.insert(entity);
    const saved = await this.comments.findOneOrFail({ where: { id } });
    // R44-W8：@ 提及既成事实 → 个人自动化 mention 触发订阅方；只带标识不含正文。
    if (mentionUserIds.length > 0) {
      try {
        this.eventBus?.emit<KbCommentMentionedEventPayload>(
          DOMAIN_EVENTS.KB_COMMENT_MENTIONED,
          {
            commentId: saved.id,
            docId: saved.docId,
            authorUserId: saved.authorUserId,
            mentionUserIds,
            occurredAt: new Date().toISOString(),
          },
        );
      } catch {
        /* fail-open：事件总线异常不影响评论已落库的事实 */
      }
    }
    await this.writeAudit(user, "kb_comment.create", saved.id, {
      docId: saved.docId,
      parentId: saved.parentId,
    });
    return this.toView(saved);
  }

  /** 编辑评论正文 / 锚点：仅作者或 ADMIN；已解决评论 409。 */
  async update(
    user: AuthUser,
    id: string,
    dto: UpdateKbCommentDto,
  ): Promise<KbCommentViewDto> {
    const row = await this.loadOrThrow(id);
    this.assertOwnerOrAdmin(user, row);
    if (row.status === "resolved") {
      throw new KbCommentsError("KB_COMMENT_INVALID_STATE", {
        status: row.status,
      });
    }

    const patch: Partial<KbComment> = {};
    if (dto.content !== undefined) {
      patch.content = this.requireContent(dto.content);
    }
    if (dto.anchor !== undefined) {
      patch.anchor = this.normalizeAnchor(dto.anchor);
    }
    if (Object.keys(patch).length === 0) {
      return this.toView(row);
    }
    const fields = Object.keys(patch);
    patch.updatedAt = new Date();

    const res = await this.comments.update(
      { id: row.id, status: "open" },
      patch,
    );
    if ((res.affected ?? 0) === 0) {
      const current = await this.comments.findOne({ where: { id: row.id } });
      throw new KbCommentsError("KB_COMMENT_INVALID_STATE", {
        status: current?.status ?? row.status,
      });
    }
    const saved = await this.comments.findOneOrFail({ where: { id: row.id } });
    await this.writeAudit(user, "kb_comment.update", saved.id, {
      docId: saved.docId,
      fields,
    });
    return this.toView(saved);
  }

  /** 删除评论及其直接回复（事务）：仅作者或 ADMIN。 */
  async remove(user: AuthUser, id: string): Promise<void> {
    const row = await this.loadOrThrow(id);
    this.assertOwnerOrAdmin(user, row);

    await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(KbComment);
      await repo.delete({ parentId: row.id });
      await repo.delete({ id: row.id });
    });
    await this.writeAudit(user, "kb_comment.delete", row.id, {
      docId: row.docId,
      parentId: row.parentId,
    });
  }

  /** 解决评论：open → resolved（条件写，非 open 409）；仅作者或 ADMIN。 */
  async resolve(user: AuthUser, id: string): Promise<KbCommentViewDto> {
    const row = await this.loadOrThrow(id);
    this.assertOwnerOrAdmin(user, row);
    if (row.status !== "open") {
      throw new KbCommentsError("KB_COMMENT_INVALID_STATE", {
        status: row.status,
      });
    }

    const now = new Date();
    const res = await this.comments.update(
      { id: row.id, status: "open" },
      {
        status: "resolved",
        resolvedByUserId: String(user.id),
        resolvedAt: now,
        updatedAt: now,
      },
    );
    if ((res.affected ?? 0) === 0) {
      const current = await this.comments.findOne({ where: { id: row.id } });
      throw new KbCommentsError("KB_COMMENT_INVALID_STATE", {
        status: current?.status ?? row.status,
      });
    }
    const saved = await this.comments.findOneOrFail({ where: { id: row.id } });
    await this.writeAudit(user, "kb_comment.resolve", saved.id, {
      docId: saved.docId,
    });
    return this.toView(saved);
  }

  /** 重开评论：resolved → open（条件写，非 resolved 409）；仅作者或 ADMIN。 */
  async reopen(user: AuthUser, id: string): Promise<KbCommentViewDto> {
    const row = await this.loadOrThrow(id);
    this.assertOwnerOrAdmin(user, row);
    if (row.status !== "resolved") {
      throw new KbCommentsError("KB_COMMENT_INVALID_STATE", {
        status: row.status,
      });
    }

    const now = new Date();
    const res = await this.comments.update(
      { id: row.id, status: "resolved" },
      {
        status: "open",
        resolvedByUserId: null,
        resolvedAt: null,
        updatedAt: now,
      },
    );
    if ((res.affected ?? 0) === 0) {
      const current = await this.comments.findOne({ where: { id: row.id } });
      throw new KbCommentsError("KB_COMMENT_INVALID_STATE", {
        status: current?.status ?? row.status,
      });
    }
    const saved = await this.comments.findOneOrFail({ where: { id: row.id } });
    await this.writeAudit(user, "kb_comment.reopen", saved.id, {
      docId: saved.docId,
    });
    return this.toView(saved);
  }

  // ── 内部 ──────────────────────────────────────────────────────────────

  private async loadOrThrow(id: string): Promise<KbComment> {
    const row = await this.comments.findOne({ where: { id } });
    if (!row) throw new KbCommentsError("KB_COMMENT_NOT_FOUND", { id });
    return row;
  }

  /** 仅评论作者或管理员可编辑 / 删除 / 解决 / 重开。 */
  private assertOwnerOrAdmin(user: AuthUser, row: KbComment): void {
    if (user.role === UserRole.ADMIN) return;
    if (row.authorUserId === String(user.id)) return;
    throw new KbCommentsError("KB_COMMENT_FORBIDDEN");
  }

  /** 文档存在性校验：参数化 SQL 查 kb_docs，不复制 KB ACL 细节。 */
  private async assertDocExists(docId: string): Promise<void> {
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      'SELECT "id" FROM "kb_docs" WHERE "id" = $1',
      [docId],
    );
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new KbCommentsError("KB_COMMENT_DOC_NOT_FOUND", { docId });
    }
  }

  private async loadReplyCounts(
    parentIds: string[],
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (parentIds.length === 0) return counts;
    const replies = await this.comments.find({
      where: { parentId: In(parentIds) },
      select: { id: true, parentId: true },
    });
    for (const reply of replies) {
      if (!reply.parentId) continue;
      counts.set(reply.parentId, (counts.get(reply.parentId) ?? 0) + 1);
    }
    return counts;
  }

  private requireContent(raw: string | null | undefined): string {
    const content = (raw ?? "").trim();
    if (!content || content.length > CONTENT_MAX) {
      throw new AppError("INVALID_VALUE_FORMAT");
    }
    return content;
  }

  private normalizeAnchor(raw: string | null | undefined): string | null {
    if (raw === null || raw === undefined) return null;
    const anchor = raw.trim();
    if (anchor.length > ANCHOR_MAX) {
      throw new AppError("INVALID_VALUE_FORMAT");
    }
    return anchor ? anchor : null;
  }

  private normalizeMentions(ids: string[]): string[] {
    const seen = new Set<string>();
    for (const raw of ids) {
      const value = (raw ?? "").trim();
      if (value) seen.add(value);
    }
    if (seen.size > MENTION_USER_MAX) {
      throw new AppError("INVALID_VALUE_FORMAT");
    }
    return [...seen];
  }

  private async writeAudit(
    user: AuthUser,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "kb_comment",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(
        "audit " + action + " failed (fail-open): " + String(err),
      );
    }
  }

  private toView(row: KbComment): KbCommentViewDto {
    return {
      id: row.id,
      docId: row.docId,
      parentId: row.parentId ?? null,
      authorUserId: row.authorUserId,
      content: row.content,
      anchor: row.anchor ?? null,
      mentionUserIds: row.mentionUserIds ?? [],
      status: row.status,
      resolvedByUserId: row.resolvedByUserId ?? null,
      resolvedAt: row.resolvedAt ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
