import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import {
  In,
  IsNull,
  MoreThan,
  Not,
  Or,
  Raw,
  Repository,
  type FindOptionsWhere,
} from "typeorm";

import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  Announcement,
  type AnnouncementAudienceType,
} from "./entities/announcement.entity";
import { AnnouncementRead } from "./entities/announcement-read.entity";
import { AnnouncementsError } from "./announcements.errors";
import { CreateAnnouncementDto } from "./dto/create-announcement.dto";
import { UpdateAnnouncementDto } from "./dto/update-announcement.dto";
import { ListAnnouncementsQueryDto } from "./dto/list-announcements-query.dto";
import {
  AnnouncementListDto,
  AnnouncementReadResultDto,
  AnnouncementUnreadCountDto,
  AnnouncementViewDto,
} from "./dto/announcement-view.dto";

/** PG 唯一约束冲突（已读回执并发写入时由唯一约束兜底）。 */
const PG_UNIQUE_VIOLATION = "23505";

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === PG_UNIQUE_VIOLATION
  );
}

interface ResolvedAudience {
  audienceType: AnnouncementAudienceType;
  audienceRoles: string[];
  audienceProjectIds: string[];
}

/**
 * 公司公告与已读回执服务（W7-1）。
 *
 * 可见性：
 *  - 普通用户只可见 `status=published`、未过期（`expiresAt` 为空或晚于当前时间）
 *    且受众匹配的公告；不可见与不存在同形 404（不泄露存在性）；
 *  - `audienceType=all` 全员可见；`role` 匹配用户角色；`project` 匹配用户所属
 *    项目（只读 `project_members` 表，查询失败按不匹配处理，不抛错）；
 *  - ADMIN 详情可见任意；列表默认走同一可见过滤，`scope=all` 才可看全部
 *    （含草稿 / 归档）。
 *
 * 写面：创建 / 更新 / 发布 / 归档 / 删除仅 ADMIN；已读回执任何已登录用户对
 * 可见公告幂等写入。状态变更走条件写（WHERE 含前置状态），重复发布 / 重复
 * 归档 / 已归档再修改一律 409。
 */
@Injectable()
export class AnnouncementsService {
  private readonly logger = new Logger(AnnouncementsService.name);

  constructor(
    @InjectRepository(Announcement)
    private readonly announcements: Repository<Announcement>,
    @InjectRepository(AnnouncementRead)
    private readonly reads: Repository<AnnouncementRead>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  // ── 读面 ──────────────────────────────────────────────────────────────

  /** 分页列出公告；默认只返回当前用户可见面，ADMIN 可用 scope=all 看全部。 */
  async list(
    user: AuthUser,
    query: ListAnnouncementsQueryDto,
  ): Promise<AnnouncementListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const now = new Date();
    const adminAll = this.isAdmin(user) && query.scope === "all";

    const base: FindOptionsWhere<Announcement> = {};
    if (query.category) base.category = query.category;
    if (query.pinned !== undefined) base.pinned = query.pinned;

    let where: FindOptionsWhere<Announcement>[];
    if (adminAll) {
      if (query.status) base.status = query.status;
      where = [base];
    } else {
      // 可见面恒要求 published；非 published 的 status 过滤结果必为空。
      if (query.status && query.status !== "published") {
        return { items: [], total: 0, page, pageSize, totalPages: 0 };
      }
      where = await this.visibleWhere(user, base, now);
    }

    const [rows, total] = await this.announcements.findAndCount({
      where,
      order: {
        pinned: "DESC",
        publishedAt: "DESC",
        createdAt: "DESC",
        id: "DESC",
      },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    const readIds = await this.readIdsFor(
      user,
      rows.map((row) => row.id),
    );
    return {
      items: rows.map((row) => this.toView(row, readIds.has(row.id))),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /** 当前用户可见公告中未读数量（按已读回执集合排除）。 */
  async unreadCount(user: AuthUser): Promise<AnnouncementUnreadCountDto> {
    const now = new Date();
    const visible = await this.visibleWhere(user, {}, now);
    const uid = String(user.id);
    const receipts = await this.reads.find({ where: { userId: uid } });
    const readIds = receipts.map((receipt) => receipt.announcementId);
    const where =
      readIds.length > 0
        ? visible.map((condition) => ({
            ...condition,
            id: Not(In(readIds)),
          }))
        : visible;
    const count = await this.announcements.count({ where });
    return { count };
  }

  /** 读取公告详情；普通用户不可见一律 404，ADMIN 可见任意。 */
  async get(user: AuthUser, id: string): Promise<AnnouncementViewDto> {
    const row = await this.loadVisible(user, id);
    return this.toView(row, await this.isRead(user, row.id));
  }

  // ── 写面 ──────────────────────────────────────────────────────────────

  /** 新建公告草稿（仅 ADMIN）。 */
  async create(
    user: AuthUser,
    dto: CreateAnnouncementDto,
  ): Promise<AnnouncementViewDto> {
    this.assertAdmin(user);
    const now = new Date();
    const audience = this.resolveAudience(
      dto.audienceType ?? "all",
      dto.audienceRoles,
      dto.audienceProjectIds,
    );
    const expiresAt = this.parseExpiresAt(dto.expiresAt, now);

    const saved = await this.announcements.save(
      this.announcements.create({
        title: this.requireText(dto.title),
        content: this.requireText(dto.content),
        category: this.normalizeCategory(dto.category),
        priority: dto.priority ?? "normal",
        audienceType: audience.audienceType,
        audienceRoles: audience.audienceRoles,
        audienceProjectIds: audience.audienceProjectIds,
        status: "draft",
        pinned: dto.pinned ?? false,
        publishedAt: null,
        expiresAt,
        createdByUserId: String(user.id),
      }),
    );
    await this.writeAudit(user, "announcement.create", saved.id, {
      title: saved.title,
      priority: saved.priority,
      audienceType: saved.audienceType,
    });
    return this.toView(saved, false);
  }

  /** 更新公告（仅 ADMIN）；已归档（archived）一律 409。 */
  async update(
    user: AuthUser,
    id: string,
    dto: UpdateAnnouncementDto,
  ): Promise<AnnouncementViewDto> {
    this.assertAdmin(user);
    const row = await this.loadById(id);
    if (row.status === "archived") {
      throw new AnnouncementsError("ANNOUNCEMENT_INVALID_STATE");
    }

    const now = new Date();
    const patch: Partial<Announcement> = { updatedAt: now };
    const changedFields: string[] = [];

    if (dto.title !== undefined) {
      patch.title = this.requireText(dto.title);
      changedFields.push("title");
    }
    if (dto.content !== undefined) {
      patch.content = this.requireText(dto.content);
      changedFields.push("content");
    }
    if (dto.category !== undefined) {
      patch.category = this.normalizeCategory(dto.category);
      changedFields.push("category");
    }
    if (dto.priority !== undefined) {
      patch.priority = dto.priority;
      changedFields.push("priority");
    }
    if (dto.pinned !== undefined) {
      patch.pinned = dto.pinned;
      changedFields.push("pinned");
    }
    if (dto.expiresAt !== undefined) {
      patch.expiresAt = this.parseExpiresAt(dto.expiresAt, now);
      changedFields.push("expiresAt");
    }
    if (
      dto.audienceType !== undefined ||
      dto.audienceRoles !== undefined ||
      dto.audienceProjectIds !== undefined
    ) {
      const audience = this.resolveAudience(
        dto.audienceType ?? row.audienceType,
        dto.audienceRoles !== undefined ? dto.audienceRoles : row.audienceRoles,
        dto.audienceProjectIds !== undefined
          ? dto.audienceProjectIds
          : row.audienceProjectIds,
      );
      patch.audienceType = audience.audienceType;
      patch.audienceRoles = audience.audienceRoles;
      patch.audienceProjectIds = audience.audienceProjectIds;
      changedFields.push("audience");
    }

    const result = await this.announcements.update(
      { id: row.id, status: In(["draft", "published"]) },
      patch,
    );
    if (!result.affected) {
      await this.resolveConflict(id);
    }

    const updated: Announcement = { ...row, ...patch };
    await this.writeAudit(user, "announcement.update", row.id, {
      title: updated.title,
      fields: changedFields,
    });
    return this.toView(updated, await this.isRead(user, row.id));
  }

  /** 发布公告：draft → published（条件写 status='draft'）；非 draft 409。 */
  async publish(user: AuthUser, id: string): Promise<AnnouncementViewDto> {
    this.assertAdmin(user);
    const row = await this.loadById(id);
    if (row.status !== "draft") {
      throw new AnnouncementsError("ANNOUNCEMENT_INVALID_STATE");
    }

    const now = new Date();
    const result = await this.announcements.update(
      { id: row.id, status: "draft" },
      { status: "published", publishedAt: now, updatedAt: now },
    );
    if (!result.affected) {
      await this.resolveConflict(id);
    }

    const updated: Announcement = {
      ...row,
      status: "published",
      publishedAt: now,
      updatedAt: now,
    };
    await this.writeAudit(user, "announcement.publish", row.id, {
      title: row.title,
    });
    return this.toView(updated, await this.isRead(user, row.id));
  }

  /** 归档公告：draft/published → archived（条件写）；重复归档 409。 */
  async archive(user: AuthUser, id: string): Promise<AnnouncementViewDto> {
    this.assertAdmin(user);
    const row = await this.loadById(id);
    if (row.status === "archived") {
      throw new AnnouncementsError("ANNOUNCEMENT_INVALID_STATE");
    }

    const now = new Date();
    const result = await this.announcements.update(
      { id: row.id, status: In(["draft", "published"]) },
      { status: "archived", updatedAt: now },
    );
    if (!result.affected) {
      await this.resolveConflict(id);
    }

    const updated: Announcement = {
      ...row,
      status: "archived",
      updatedAt: now,
    };
    await this.writeAudit(user, "announcement.archive", row.id, {
      title: row.title,
    });
    return this.toView(updated, await this.isRead(user, row.id));
  }

  /** 删除公告及其全部已读回执（仅 ADMIN，事务内）。 */
  async remove(user: AuthUser, id: string): Promise<void> {
    this.assertAdmin(user);
    const row = await this.loadById(id);
    await this.deleteWithReads(row.id);
    await this.writeAudit(user, "announcement.delete", row.id, {
      title: row.title,
    });
  }

  /**
   * 写已读回执（任何已登录用户，对可见公告；幂等）。
   *
   * 先查后插；并发重复由 `(announcementId, userId)` 唯一约束兜底，命中唯一冲突
   * 时回读既有回执并返回其首次已读时间。
   */
  async markRead(
    user: AuthUser,
    id: string,
  ): Promise<AnnouncementReadResultDto> {
    const row = await this.loadVisible(user, id);
    const uid = String(user.id);
    const existing = await this.reads.findOne({
      where: { announcementId: row.id, userId: uid },
    });
    if (existing) {
      await this.writeAudit(user, "announcement.read", row.id, {
        alreadyRead: true,
      });
      return { announcementId: row.id, readAt: existing.readAt };
    }

    const now = new Date();
    try {
      const saved = await this.reads.save(
        this.reads.create({
          announcementId: row.id,
          userId: uid,
          readAt: now,
        }),
      );
      await this.writeAudit(user, "announcement.read", row.id, {
        alreadyRead: false,
      });
      return { announcementId: row.id, readAt: saved.readAt ?? now };
    } catch (err: unknown) {
      if (isUniqueViolation(err)) {
        const again = await this.reads.findOne({
          where: { announcementId: row.id, userId: uid },
        });
        if (again) {
          await this.writeAudit(user, "announcement.read", row.id, {
            alreadyRead: true,
          });
          return { announcementId: row.id, readAt: again.readAt };
        }
      }
      throw err;
    }
  }

  // ── 内部 ──────────────────────────────────────────────────────────────

  private isAdmin(user: AuthUser): boolean {
    return user.role === UserRole.ADMIN;
  }

  private assertAdmin(user: AuthUser): void {
    if (this.isAdmin(user)) return;
    throw new AnnouncementsError("ANNOUNCEMENT_FORBIDDEN");
  }

  private async loadById(id: string): Promise<Announcement> {
    const row = await this.announcements.findOne({ where: { id } });
    if (!row) throw new AnnouncementsError("ANNOUNCEMENT_NOT_FOUND");
    return row;
  }

  /** 读取可见公告；不存在或不可见一律 404（不泄露存在性）。 */
  private async loadVisible(user: AuthUser, id: string): Promise<Announcement> {
    const row = await this.announcements.findOne({ where: { id } });
    if (!row || !(await this.isViewable(user, row))) {
      throw new AnnouncementsError("ANNOUNCEMENT_NOT_FOUND");
    }
    return row;
  }

  /** 可见判定：ADMIN 任意；其余需 published + 未过期 + 受众匹配。 */
  private async isViewable(
    user: AuthUser,
    row: Announcement,
  ): Promise<boolean> {
    if (this.isAdmin(user)) return true;
    const now = new Date();
    if (row.status !== "published") return false;
    if (row.expiresAt && new Date(row.expiresAt).getTime() <= now.getTime()) {
      return false;
    }
    if (row.audienceType === "all") return true;
    if (row.audienceType === "role") {
      return (row.audienceRoles ?? []).includes(user.role);
    }
    if (row.audienceType === "project") {
      const projectIds = await this.userProjectIds(user.id);
      return (row.audienceProjectIds ?? []).some((projectId) =>
        projectIds.includes(projectId),
      );
    }
    return false;
  }

  /**
   * 可见面的 FindOptionsWhere 条件数组（数组元素之间 OR）。
   *
   * 每条条件都要求 published + 未过期；受众分支：all / role（jsonb @> 探针）/
   * project（每个用户项目一个 @> 探针，OR 即交集非空）。项目成员查询失败时
   * 返回空集合，等价于不匹配 project 受众（不抛错）。
   */
  private async visibleWhere(
    user: AuthUser,
    base: FindOptionsWhere<Announcement>,
    now: Date,
  ): Promise<FindOptionsWhere<Announcement>[]> {
    const conditions: FindOptionsWhere<Announcement>[] = [
      {
        ...base,
        status: "published",
        audienceType: "all",
        expiresAt: this.expiresFilter(now),
      },
      {
        ...base,
        status: "published",
        audienceType: "role",
        audienceRoles: Raw((alias) => alias + " @> CAST(:roleProbe AS jsonb)", {
          roleProbe: JSON.stringify([user.role]),
        }),
        expiresAt: this.expiresFilter(now),
      },
    ];

    const projectIds = await this.userProjectIds(user.id);
    projectIds.forEach((projectId, index) => {
      const paramName = "projectProbe" + index;
      conditions.push({
        ...base,
        status: "published",
        audienceType: "project",
        audienceProjectIds: Raw(
          (alias) => alias + " @> CAST(:" + paramName + " AS jsonb)",
          { [paramName]: JSON.stringify([projectId]) },
        ),
        expiresAt: this.expiresFilter(now),
      });
    });
    return conditions;
  }

  /** 未过期条件：expiresAt IS NULL OR expiresAt > now。 */
  private expiresFilter(now: Date) {
    return Or(IsNull(), MoreThan(now));
  }

  /** 当前用户所属项目 id 集（只读 project_members；失败按空集合）。 */
  private async userProjectIds(userId: number): Promise<string[]> {
    const manager = this.announcements.manager;
    if (!manager || typeof manager.query !== "function") return [];
    try {
      const rows = (await manager.query(
        `SELECT "projectId" FROM "project_members" WHERE "userId" = $1`,
        [userId],
      )) as Array<{ projectId?: unknown }>;
      return rows
        .map((row) => (typeof row.projectId === "string" ? row.projectId : ""))
        .filter((projectId) => projectId.length > 0);
    } catch (err: unknown) {
      this.logger.warn(
        "announcement project membership lookup failed: " + String(err),
      );
      return [];
    }
  }

  /** 批量查询当前用户对给定公告的已读集合。 */
  private async readIdsFor(
    user: AuthUser,
    announcementIds: string[],
  ): Promise<Set<string>> {
    if (announcementIds.length === 0) return new Set<string>();
    const receipts = await this.reads.find({
      where: {
        userId: String(user.id),
        announcementId: In(announcementIds),
      },
    });
    return new Set(receipts.map((receipt) => receipt.announcementId));
  }

  private async isRead(
    user: AuthUser,
    announcementId: string,
  ): Promise<boolean> {
    const receipt = await this.reads.findOne({
      where: { announcementId, userId: String(user.id) },
    });
    return !!receipt;
  }

  /** 条件更新命中 0 行：区分「已被并发删除（404）」与「状态已变（409）」。 */
  private async resolveConflict(id: string): Promise<never> {
    const latest = await this.announcements.findOne({ where: { id } });
    if (!latest) throw new AnnouncementsError("ANNOUNCEMENT_NOT_FOUND");
    throw new AnnouncementsError("ANNOUNCEMENT_INVALID_STATE");
  }

  /**
   * 事务内删除已读回执与公告。
   *
   * 真仓储走 manager.transaction；极简内存替身没有 transaction 时退回顺序删除
   * （单测只证明分支语义，事务性留给真 PG）。
   */
  private async deleteWithReads(id: string): Promise<void> {
    const manager = this.announcements.manager;
    if (manager && typeof manager.transaction === "function") {
      await manager.transaction(async (em) => {
        await em.getRepository(AnnouncementRead).delete({
          announcementId: id,
        });
        await em.getRepository(Announcement).delete({ id });
      });
      return;
    }
    await this.reads.delete({ announcementId: id });
    await this.announcements.delete({ id });
  }

  private resolveAudience(
    audienceType: AnnouncementAudienceType,
    rawRoles?: string[] | null,
    rawProjects?: string[] | null,
  ): ResolvedAudience {
    if (audienceType === "role") {
      const roles = this.normalizeStringList(rawRoles ?? []);
      if (roles.length === 0) {
        throw new AnnouncementsError("ANNOUNCEMENT_INVALID_AUDIENCE");
      }
      return {
        audienceType: "role",
        audienceRoles: roles,
        audienceProjectIds: [],
      };
    }
    if (audienceType === "project") {
      const projects = this.normalizeStringList(rawProjects ?? []);
      if (projects.length === 0) {
        throw new AnnouncementsError("ANNOUNCEMENT_INVALID_AUDIENCE");
      }
      return {
        audienceType: "project",
        audienceRoles: [],
        audienceProjectIds: projects,
      };
    }
    if (audienceType === "all") {
      return {
        audienceType: "all",
        audienceRoles: [],
        audienceProjectIds: [],
      };
    }
    throw new AnnouncementsError("ANNOUNCEMENT_INVALID_AUDIENCE");
  }

  private normalizeStringList(values: ReadonlyArray<string>): string[] {
    const seen = new Set<string>();
    for (const value of values) {
      const trimmed = String(value ?? "").trim();
      if (trimmed) seen.add(trimmed);
    }
    return [...seen];
  }

  /** 过期时间：null/缺省 = 不过期；提供时必须晚于当前时间。 */
  private parseExpiresAt(
    raw: string | null | undefined,
    now: Date,
  ): Date | null {
    if (raw === null || raw === undefined) return null;
    const text = String(raw).trim();
    if (!text) return null;
    const date = new Date(text);
    if (Number.isNaN(date.getTime()) || date.getTime() <= now.getTime()) {
      throw new AppError("INVALID_VALUE_FORMAT");
    }
    return date;
  }

  private normalizeCategory(raw: string | null | undefined): string | null {
    if (raw === null || raw === undefined) return null;
    const value = raw.trim();
    return value ? value.slice(0, 32) : null;
  }

  /**
   * 标题 / 正文归一化。DTO 边界已用 @IsNotEmpty 守 HTTP 入口，这里只兜
   * 编程式调用（绕过 ValidationPipe 的内部调用方），复用全局 INVALID_VALUE_FORMAT。
   */
  private requireText(raw: string | null | undefined): string {
    const value = (raw ?? "").trim();
    if (!value) throw new AppError("INVALID_VALUE_FORMAT");
    return value;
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
        resource: "announcement",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        "audit " + action + " failed (fail-open): " + String(err),
      );
    }
  }

  private toView(row: Announcement, read: boolean): AnnouncementViewDto {
    return {
      id: row.id,
      title: row.title,
      content: row.content,
      category: row.category ?? null,
      priority: row.priority,
      audienceType: row.audienceType,
      audienceRoles: row.audienceRoles ?? [],
      audienceProjectIds: row.audienceProjectIds ?? [],
      status: row.status,
      pinned: row.pinned,
      publishedAt: row.publishedAt ?? null,
      expiresAt: row.expiresAt ?? null,
      createdByUserId: row.createdByUserId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      read,
    };
  }
}
