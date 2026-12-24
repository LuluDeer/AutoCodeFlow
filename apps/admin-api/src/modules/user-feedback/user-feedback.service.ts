import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import {
  DataSource,
  In,
  Repository,
  type FindOptionsOrder,
  type FindOptionsWhere,
} from "typeorm";

import { AppError } from "../../common/errors/app-error";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  USER_FEEDBACK_CATEGORIES,
  USER_FEEDBACK_PRIORITIES,
  USER_FEEDBACK_STATUSES,
  USER_FEEDBACK_TRIAGE_STATUSES,
  UserFeedback,
  type UserFeedbackCategory,
  type UserFeedbackStatus,
  type UserFeedbackTriageStatus,
} from "./entities/user-feedback.entity";
import { UserFeedbackVote } from "./entities/user-feedback-vote.entity";
import { UserFeedbackError } from "./user-feedback.errors";
import { CreateUserFeedbackDto } from "./dto/create-user-feedback.dto";
import { UpdateUserFeedbackDto } from "./dto/update-user-feedback.dto";
import { ListUserFeedbackQueryDto } from "./dto/list-user-feedback-query.dto";
import { TriageUserFeedbackDto } from "./dto/triage-user-feedback.dto";
import {
  UserFeedbackListDto,
  UserFeedbackStatsDto,
  UserFeedbackViewDto,
  UserFeedbackVoteResultDto,
} from "./dto/user-feedback-view.dto";

/**
 * 分诊允许迁移表（行 = 目标状态，值 = 允许的当前状态）。
 *
 *   open        → triaged / planned / in_progress / resolved / closed
 *   triaged     → triaged / planned / in_progress / resolved / closed
 *   planned     → triaged / planned / in_progress / resolved / closed
 *   in_progress → triaged / planned / in_progress / resolved / closed
 *   resolved    → triaged / planned / in_progress / resolved / closed（可 reopen）
 *   closed      → （终态：任何 triage 均 409 INVALID_STATE）
 *
 * 目标状态 `open` 不在 triage 白名单内（`open` 只是初始状态）。实现上先按表
 * 校验读到的当前状态，再以 `WHERE id AND status = 读到的状态` 条件 UPDATE 落库：
 * 并发下若状态已被另一管理员改动，affected=0 → 409 INVALID_STATE。
 */
const TRIAGE_ALLOWED_FROM: Record<
  UserFeedbackTriageStatus,
  readonly UserFeedbackStatus[]
> = {
  triaged: ["open", "triaged", "planned", "in_progress", "resolved"],
  planned: ["open", "triaged", "planned", "in_progress", "resolved"],
  in_progress: ["open", "triaged", "planned", "in_progress", "resolved"],
  resolved: ["open", "triaged", "planned", "in_progress", "resolved"],
  closed: ["open", "triaged", "planned", "in_progress", "resolved"],
};

/**
 * 员工建议与问题反馈箱服务（W7-6）。
 *
 * ## 可见性与权限
 * - 读面（列表 / 详情 / 统计）：所有已登录用户可见（团队公开反馈箱，不做
 *   按用户隔离；不存在才 404）；
 * - 匿名条目：`createdByUserId` / `contact` 仅创建者本人或 ADMIN 可见，其余
 *   用户在响应中拿到 null；`canEdit` 仍按真实创建者计算；
 * - 编辑 / 删除：创建者仅可操作 `status='open'` 的条目（非 open 409）；
 *   ADMIN 可编辑任意状态基础字段、删除任意条目；其余用户 403；
 * - 投票：所有已登录用户可 toggle（同一用户对同一条反馈最多一票，唯一约束
 *   兜底；票数在事务内按 votes 表 count(*) 重算回写 `voteCount`）；
 * - 分诊：仅 ADMIN（控制器 @Roles + service 再兜一次）。
 *
 * ## 并发与事务
 * - 删除：事务内先删该反馈的 votes，再删反馈行；
 * - 投票：事务内对反馈行加 `pessimistic_write` 行锁 → 查 / 增删票 → count(*)
 *   重算 → 条件 UPDATE 回写 voteCount；撞 `(feedbackId, userId)` 唯一约束
 *   （23505）映射为 409 USER_FEEDBACK_VOTE_CONFLICT；
 * - 分诊：条件 UPDATE（`id` + 读到的 `status`），失败 409。
 *
 * ## 审计
 * 记录 create / update / delete / triage，resource=`user_feedback`；投票不写
 * 审计（避免高频刷屏）。AuditService 以 @Optional() 注入，fail-open。
 */
@Injectable()
export class UserFeedbackService {
  private readonly logger = new Logger(UserFeedbackService.name);

  constructor(
    @InjectRepository(UserFeedback)
    private readonly feedback: Repository<UserFeedback>,
    @InjectRepository(UserFeedbackVote)
    private readonly votes: Repository<UserFeedbackVote>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  // ── 读面 ──────────────────────────────────────────────────────────────

  /** 分页列出反馈箱（团队公开）；支持状态 / 类别 / mine / 排序过滤。 */
  async list(
    user: AuthUser,
    query: ListUserFeedbackQueryDto,
  ): Promise<UserFeedbackListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);

    const where: FindOptionsWhere<UserFeedback> = {};
    if (query.status) where.status = query.status;
    if (query.category) where.category = query.category;
    if (query.mine === true) where.createdByUserId = String(user.id);

    const order: FindOptionsOrder<UserFeedback> =
      query.sort === "votes"
        ? { voteCount: "DESC", createdAt: "DESC", id: "DESC" }
        : { createdAt: "DESC", id: "DESC" };

    const [rows, total] = await this.feedback.findAndCount({
      where,
      order,
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    const votedIds = await this.loadVotedIds(
      String(user.id),
      rows.map((row) => row.id),
    );

    return {
      items: rows.map((row) => this.toView(row, user, votedIds.has(row.id))),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /** 反馈详情：登录可见；不存在 404。 */
  async get(user: AuthUser, id: string): Promise<UserFeedbackViewDto> {
    const row = await this.loadById(id);
    return this.toView(row, user, await this.hasVoted(id, String(user.id)));
  }

  /** 反馈箱看板统计：按状态 / 类别计数（所有键均存在，缺省 0）。 */
  async stats(): Promise<UserFeedbackStatsDto> {
    const rows = await this.feedback.find({
      select: { status: true, category: true },
    });
    const byStatus = Object.fromEntries(
      USER_FEEDBACK_STATUSES.map((status) => [status, 0]),
    ) as Record<UserFeedbackStatus, number>;
    const byCategory = Object.fromEntries(
      USER_FEEDBACK_CATEGORIES.map((category) => [category, 0]),
    ) as Record<UserFeedbackCategory, number>;
    for (const row of rows) {
      byStatus[row.status] += 1;
      byCategory[row.category] += 1;
    }
    return { total: rows.length, byStatus, byCategory };
  }

  // ── 写面 ──────────────────────────────────────────────────────────────

  /** 创建反馈（登录用户均可）；默认 category=other / status=open / priority=normal。 */
  async create(
    user: AuthUser,
    dto: CreateUserFeedbackDto,
  ): Promise<UserFeedbackViewDto> {
    const uid = String(user.id);
    const id = randomUUID();
    const entity = this.feedback.create({
      id,
      title: this.requireTitle(dto.title),
      content: this.requireContent(dto.content),
      category: this.normalizeCategory(dto.category),
      status: "open",
      priority: "normal",
      anonymous: dto.anonymous === true,
      createdByUserId: uid,
      contact: this.normalizeText(dto.contact),
      voteCount: 0,
      adminNote: null,
      triagedByUserId: null,
      triagedAt: null,
      resolvedAt: null,
    });
    await this.feedback.insert(entity);
    const saved = await this.feedback.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "user_feedback.create", saved.id, {
      title: saved.title,
      category: saved.category,
      anonymous: saved.anonymous,
    });
    return this.toView(saved, user, false);
  }

  /** 编辑基础字段：创建者仅 open 可改，ADMIN 任意状态可改；其余 403。 */
  async update(
    user: AuthUser,
    id: string,
    dto: UpdateUserFeedbackDto,
  ): Promise<UserFeedbackViewDto> {
    const row = await this.loadById(id);
    const uid = String(user.id);
    const isAdmin = user.role === UserRole.ADMIN;
    const isCreator = row.createdByUserId === uid;
    if (!isAdmin && !isCreator) {
      throw new UserFeedbackError("USER_FEEDBACK_FORBIDDEN");
    }
    if (!isAdmin && row.status !== "open") {
      throw new UserFeedbackError("USER_FEEDBACK_INVALID_STATE");
    }

    const patch: Partial<UserFeedback> = {};
    if (dto.title !== undefined) patch.title = this.requireTitle(dto.title);
    if (dto.content !== undefined) {
      patch.content = this.requireContent(dto.content);
    }
    if (dto.category !== undefined) {
      patch.category = this.normalizeCategory(dto.category);
    }
    if (dto.contact !== undefined) {
      patch.contact = this.normalizeText(dto.contact);
    }
    if (Object.keys(patch).length === 0) {
      return this.toView(row, user, await this.hasVoted(id, uid));
    }
    patch.updatedAt = new Date();

    const where: FindOptionsWhere<UserFeedback> = isAdmin
      ? { id, status: row.status }
      : { id, status: "open", createdByUserId: uid };
    const result = await this.feedback.update(where, patch);
    if (!result.affected) {
      throw new UserFeedbackError("USER_FEEDBACK_INVALID_STATE");
    }
    const saved = await this.feedback.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "user_feedback.update", saved.id, {
      title: saved.title,
      category: saved.category,
    });
    return this.toView(saved, user, await this.hasVoted(id, uid));
  }

  /** 删除反馈（事务内先删 votes 再删反馈）：创建者仅 open，ADMIN 任意。 */
  async remove(user: AuthUser, id: string): Promise<void> {
    const uid = String(user.id);
    const isAdmin = user.role === UserRole.ADMIN;
    const removed = await this.dataSource.transaction(async (manager) => {
      const fbRepo = manager.getRepository(UserFeedback);
      const voteRepo = manager.getRepository(UserFeedbackVote);
      const row = await fbRepo.findOne({ where: { id } });
      if (!row) throw new UserFeedbackError("USER_FEEDBACK_NOT_FOUND");
      if (!isAdmin) {
        if (row.createdByUserId !== uid) {
          throw new UserFeedbackError("USER_FEEDBACK_FORBIDDEN");
        }
        if (row.status !== "open") {
          throw new UserFeedbackError("USER_FEEDBACK_INVALID_STATE");
        }
      }
      await voteRepo.delete({ feedbackId: id });
      const deleted = await fbRepo.delete(
        isAdmin ? { id } : { id, status: "open", createdByUserId: uid },
      );
      if (!deleted.affected) {
        throw new UserFeedbackError("USER_FEEDBACK_INVALID_STATE");
      }
      return row;
    });
    await this.writeAudit(user, "user_feedback.delete", removed.id, {
      title: removed.title,
    });
  }

  /**
   * 投票 toggle：已投则取消，未投则插入；返回操作后的 voted 与重算后的票数。
   *
   * 事务内对反馈行加 pessimistic_write 行锁，使同一反馈的并发投票串行化；
   * votes 表 `(feedbackId, userId)` 唯一索引作为 schema 级兜底。票数以
   * votes 表 count(*) 重算后条件回写 `voteCount`（避免原子增减漂移）。
   */
  async toggleVote(
    user: AuthUser,
    id: string,
  ): Promise<UserFeedbackVoteResultDto> {
    const uid = String(user.id);
    try {
      return await this.dataSource.transaction(async (manager) => {
        const fbRepo = manager.getRepository(UserFeedback);
        const voteRepo = manager.getRepository(UserFeedbackVote);
        const row = await fbRepo.findOne({
          where: { id },
          lock: { mode: "pessimistic_write" },
        });
        if (!row) throw new UserFeedbackError("USER_FEEDBACK_NOT_FOUND");

        const existing = await voteRepo.findOne({
          where: { feedbackId: id, userId: uid },
        });
        let voted: boolean;
        if (existing) {
          await voteRepo.delete({ feedbackId: id, userId: uid });
          voted = false;
        } else {
          const vote = voteRepo.create({
            id: randomUUID(),
            feedbackId: id,
            userId: uid,
          });
          await voteRepo.insert(vote);
          voted = true;
        }
        const voteCount = await voteRepo.count({
          where: { feedbackId: id },
        });
        const updated = await fbRepo.update(
          { id, status: row.status },
          { voteCount, updatedAt: new Date() },
        );
        if (!updated.affected) {
          throw new UserFeedbackError("USER_FEEDBACK_INVALID_STATE");
        }
        return { voted, voteCount };
      });
    } catch (err: unknown) {
      if (err instanceof UserFeedbackError) throw err;
      if (this.isUniqueViolation(err)) {
        throw new UserFeedbackError("USER_FEEDBACK_VOTE_CONFLICT");
      }
      throw err;
    }
  }

  /**
   * 管理员分诊：更新状态 / 优先级 / 备注，首次分诊写 triagedBy/triagedAt，
   * resolved / closed 写 resolvedAt（reopen 清空）；closed 为终态，再分诊 409。
   * 允许迁移表见文件顶部 `TRIAGE_ALLOWED_FROM`。
   */
  async triage(
    user: AuthUser,
    id: string,
    dto: TriageUserFeedbackDto,
  ): Promise<UserFeedbackViewDto> {
    if (user.role !== UserRole.ADMIN) {
      throw new UserFeedbackError("USER_FEEDBACK_FORBIDDEN");
    }
    const target = dto.status;
    if (
      !(USER_FEEDBACK_TRIAGE_STATUSES as readonly string[]).includes(target)
    ) {
      throw new UserFeedbackError("USER_FEEDBACK_INVALID_STATE");
    }
    if (
      dto.priority !== undefined &&
      !(USER_FEEDBACK_PRIORITIES as readonly string[]).includes(dto.priority)
    ) {
      throw new AppError("INVALID_VALUE_FORMAT");
    }

    const row = await this.loadById(id);
    const allowedFrom = TRIAGE_ALLOWED_FROM[target];
    if (!allowedFrom.includes(row.status)) {
      throw new UserFeedbackError("USER_FEEDBACK_INVALID_STATE");
    }

    const uid = String(user.id);
    const now = new Date();
    const patch: Partial<UserFeedback> = {
      status: target,
      updatedAt: now,
    };
    if (dto.priority !== undefined) patch.priority = dto.priority;
    if (dto.adminNote !== undefined) {
      patch.adminNote = this.normalizeText(dto.adminNote);
    }
    if (!row.triagedByUserId) {
      patch.triagedByUserId = uid;
      patch.triagedAt = now;
    }
    if (target === "resolved" || target === "closed") {
      patch.resolvedAt = row.resolvedAt ?? now;
    } else {
      patch.resolvedAt = null;
    }

    const result = await this.feedback.update(
      { id, status: row.status },
      patch,
    );
    if (!result.affected) {
      throw new UserFeedbackError("USER_FEEDBACK_INVALID_STATE");
    }
    const saved = await this.feedback.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "user_feedback.triage", saved.id, {
      status: saved.status,
      priority: saved.priority,
    });
    return this.toView(saved, user, await this.hasVoted(id, uid));
  }

  // ── 内部 ──────────────────────────────────────────────────────────────

  private async loadById(id: string): Promise<UserFeedback> {
    const row = await this.feedback.findOne({ where: { id } });
    if (!row) throw new UserFeedbackError("USER_FEEDBACK_NOT_FOUND");
    return row;
  }

  private async hasVoted(feedbackId: string, userId: string): Promise<boolean> {
    const row = await this.votes.findOne({
      where: { feedbackId, userId },
    });
    return row !== null;
  }

  private async loadVotedIds(
    userId: string,
    feedbackIds: string[],
  ): Promise<Set<string>> {
    if (feedbackIds.length === 0) return new Set<string>();
    const rows = await this.votes.find({
      where: { userId, feedbackId: In(feedbackIds) },
      select: { feedbackId: true },
    });
    return new Set(rows.map((row) => row.feedbackId));
  }

  /** 类别归一化：缺省 other；非法值（绕过 DTO 的直调）抛 400。 */
  private normalizeCategory(
    raw: UserFeedbackCategory | string | undefined,
  ): UserFeedbackCategory {
    if (raw === undefined || raw === null) return "other";
    if (!(USER_FEEDBACK_CATEGORIES as readonly string[]).includes(raw)) {
      throw new UserFeedbackError("USER_FEEDBACK_INVALID_CATEGORY");
    }
    return raw as UserFeedbackCategory;
  }

  /** 标题归一化（DTO 已守 HTTP 入口，这里兜编程式调用）。 */
  private requireTitle(raw: string): string {
    const title = (raw ?? "").trim();
    if (!title) throw new AppError("INVALID_VALUE_FORMAT");
    return title;
  }

  /** 正文归一化（DTO 已守 HTTP 入口，这里兜编程式调用）。 */
  private requireContent(raw: string): string {
    const content = (raw ?? "").trim();
    if (!content) throw new AppError("INVALID_VALUE_FORMAT");
    return content;
  }

  private normalizeText(raw: string | null | undefined): string | null {
    if (raw === null || raw === undefined) return null;
    const text = raw.trim();
    return text ? text : null;
  }

  private isUniqueViolation(err: unknown): boolean {
    if (!err || typeof err !== "object") return false;
    const candidate = err as {
      code?: unknown;
      driverError?: { code?: unknown } | null;
    };
    return (
      candidate.code === "23505" || candidate.driverError?.code === "23505"
    );
  }

  private toView(
    row: UserFeedback,
    user: AuthUser,
    voted: boolean,
  ): UserFeedbackViewDto {
    const uid = String(user.id);
    const isAdmin = user.role === UserRole.ADMIN;
    const isCreator = row.createdByUserId === uid;
    const hideAnonymousIdentity = row.anonymous && !isAdmin && !isCreator;
    return {
      id: row.id,
      title: row.title,
      content: row.content,
      category: row.category,
      status: row.status,
      priority: row.priority,
      anonymous: row.anonymous,
      createdByUserId: hideAnonymousIdentity ? null : row.createdByUserId,
      contact: hideAnonymousIdentity ? null : (row.contact ?? null),
      voteCount: row.voteCount,
      adminNote: row.adminNote ?? null,
      triagedByUserId: row.triagedByUserId ?? null,
      triagedAt: row.triagedAt ?? null,
      resolvedAt: row.resolvedAt ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      voted,
      canEdit: isAdmin || (isCreator && row.status === "open"),
    };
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
        resource: "user_feedback",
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
}
