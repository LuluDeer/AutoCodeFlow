import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { ILike, In, IsNull, type FindOptionsWhere, Repository } from "typeorm";

import { AuditService } from "../audit/audit.service";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import { isUniqueViolation } from "../../common/utils/pg-unique-violation.util";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import {
  PROMPT_VISIBILITIES,
  PromptTemplate,
  type PromptVisibility,
} from "./entities/prompt-template.entity";
import { PromptTemplateFavorite } from "./entities/prompt-template-favorite.entity";
import {
  escapeLikePattern,
  extractPromptVariables,
  renderPromptBody,
} from "./prompt-template.util";
import { PromptLibraryError } from "./prompt-library.errors";
import type {
  CreatePromptTemplateDto,
  ListPromptTemplatesQueryDto,
  UpdatePromptTemplateDto,
} from "./dto/prompt-template.dto";
import type {
  PromptTemplateFavoriteResultDto,
  PromptTemplateListDto,
  PromptTemplateRenderResultDto,
  PromptTemplateUseResultDto,
  PromptTemplateViewDto,
} from "./dto/prompt-template-view.dto";

/** 克隆副本的标题后缀（追加在原标题尾部，超长时截断原标题）。 */
const CLONE_TITLE_SUFFIX = " (副本)";

/**
 * W6-6：团队提示词库服务。
 *
 * ## 可见性口径（本仓尚无团队体系）
 *
 * 读面可见当且仅当满足其一：
 *  - 当前用户是属主（任何可见性）；
 *  - `visibility = 'org'`（组织内全员）；
 *  - `visibility = 'team'` 且 `teamKey` 为空 ⇒ 视为**全员可见**（无团队模型
 *    可归属，见切片任务书）；`teamKey` 非空时**仅属主可见**（fail-closed：不把
 *    「知道 key」当成授权，等团队成员表落地后再放开）。
 *
 * 不存在 / 已归档 / 无权查看三者对**非属主**同形 404，不泄露存在性；属主读到
 * 自己的已归档模板返回 `PROMPT_LIBRARY_ARCHIVED`（409），以便前端提示「已归档」
 * 而不是「链接坏了」。管理员在**写面**（改 / 删 / 克隆目标）可越过属主限制，
 * 但读面不额外放大可见范围（用户级数据按 JWT 隔离）。
 *
 * ## 写面口径
 *
 * 改 / 删仅属主或 ADMIN；可见但非属主给 403（他本来就能看到这个模板），
 * 不可见给 404。归档是软删除（`archivedAt`），归档行不再进列表、不可渲染 /
 * 使用 / 克隆。
 *
 * ## 变量
 *
 * `variables` 永远由服务端从 `body` 重算（`extractPromptVariables`），不接受
 * 调用方传入；渲染是**纯文本替换**，不做任何表达式求值（见 util 头注）。
 */
@Injectable()
export class PromptLibraryService {
  private readonly logger = new Logger(PromptLibraryService.name);

  constructor(
    @InjectRepository(PromptTemplate)
    private readonly templates: Repository<PromptTemplate>,
    @InjectRepository(PromptTemplateFavorite)
    private readonly favorites: Repository<PromptTemplateFavorite>,
    // 审计旁路：standalone 单测 / 裁剪装配没有 AuditModule 时为 null，失败不阻断业务写。
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  // ── 读面 ──────────────────────────────────────────────────────────────

  /** 分页检索当前用户可见的模板；支持关键字 / 分类 / 可见性 / 我的 / 收藏过滤。 */
  async list(
    user: AuthUser,
    query: ListPromptTemplatesQueryDto,
  ): Promise<PromptTemplateListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const me = String(user.id);

    let favoriteIds: string[] | null = null;
    if (query.favorites) {
      const rows = await this.favorites.find({ where: { userId: me } });
      favoriteIds = rows.map((row) => row.templateId);
      // 收藏集为空 ⇒ 结果必然为空，省掉主查询（也避免 In([]) 生成恒假 SQL）。
      if (favoriteIds.length === 0) {
        return { items: [], total: 0, page, pageSize };
      }
    }

    // 可见性谓词进 SQL WHERE（不先召回再内存过滤）：三条分支由 TypeORM 的
    // where 数组 OR 语义拼接。
    const visible: FindOptionsWhere<PromptTemplate>[] = [
      // org：组织内全员可见
      { archivedAt: IsNull(), visibility: "org" },
      // team 且无 teamKey：无团队体系下的「全员可见」（见类头注）
      { archivedAt: IsNull(), visibility: "team", teamKey: IsNull() },
      // 属主自己的任何可见性（含 team + teamKey 非空的 fail-closed 分支）
      { archivedAt: IsNull(), ownerUserId: me },
    ];

    const extra: FindOptionsWhere<PromptTemplate> = {};
    if (query.category?.trim()) extra.category = query.category.trim();
    if (query.visibility) extra.visibility = query.visibility;
    if (query.mine) extra.ownerUserId = me;
    if (favoriteIds) extra.id = In(favoriteIds);

    // 关键字跨「标题 + 正文」两列：where 数组是 OR、对象内是 AND，故对两列
    // 做一次叉乘，等价于 (V1∨V2∨V3) ∧ (标题命中 ∨ 正文命中)。
    // escapeLikePattern 按 ILIKE 默认转义符（反斜杠）转义 % 与 _，用户搜
    // a_b 或 % 不会误命中全表。
    const keyword = query.q?.trim();
    const keywordBranches: FindOptionsWhere<PromptTemplate>[] = keyword
      ? [
          { title: ILike("%" + escapeLikePattern(keyword) + "%") },
          { body: ILike("%" + escapeLikePattern(keyword) + "%") },
        ]
      : [{}];

    const where: FindOptionsWhere<PromptTemplate>[] = [];
    for (const visibilityBranch of visible) {
      for (const keywordBranch of keywordBranches) {
        where.push({ ...visibilityBranch, ...keywordBranch, ...extra });
      }
    }

    const [rows, total] = await this.templates.findAndCount({
      where,
      order: { updatedAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    const favoritedIds = await this.loadFavoritedIds(
      me,
      rows.map((row) => row.id),
    );
    return {
      items: rows.map((row) => this.toView(row, me, favoritedIds.has(row.id))),
      total,
      page,
      pageSize,
    };
  }

  /** 读取可见模板详情；不可见 / 不存在 404，已归档 409（见类头注）。 */
  async get(user: AuthUser, id: string): Promise<PromptTemplateViewDto> {
    const row = await this.loadViewable(user, id);
    const favoritedIds = await this.loadFavoritedIds(String(user.id), [row.id]);
    return this.toView(row, String(user.id), favoritedIds.has(row.id));
  }

  // ── 写面 ──────────────────────────────────────────────────────────────

  /** 新建模板：`variables` 从正文重算；非 team 可见性强制清空 `teamKey`。 */
  async create(
    user: AuthUser,
    dto: CreatePromptTemplateDto,
  ): Promise<PromptTemplateViewDto> {
    const visibility = this.assertVisibility(dto.visibility);
    const body = dto.body;
    const row = this.templates.create({
      title: dto.title.trim(),
      description: dto.description?.trim() || null,
      body,
      category: dto.category?.trim() || null,
      variables: extractPromptVariables(body),
      visibility,
      teamKey: visibility === "team" ? dto.teamKey?.trim() || null : null,
      ownerUserId: String(user.id),
      usageCount: 0,
      version: 1,
      archivedAt: null,
    });
    await this.templates.insert(row);
    const saved = await this.templates.findOneOrFail({ where: { id: row.id } });
    await this.writeAudit(user, "prompt_template.create", saved.id, {
      visibility: saved.visibility,
      variables: saved.variables,
    });
    return this.toView(saved, String(user.id), false);
  }

  /** 局部更新（属主或 ADMIN）：正文改动时重算变量，版本号 +1。 */
  async update(
    user: AuthUser,
    id: string,
    dto: UpdatePromptTemplateDto,
  ): Promise<PromptTemplateViewDto> {
    const row = await this.loadForWrite(user, id);

    const body = dto.body ?? row.body;
    const visibility =
      dto.visibility !== undefined
        ? this.assertVisibility(dto.visibility)
        : row.visibility;
    let teamKey = row.teamKey;
    if (visibility !== "team") teamKey = null;
    else if (dto.visibility === "team" && dto.teamKey !== undefined) {
      teamKey = dto.teamKey.trim() || null;
    }

    // 乐观锁：version 既自增也是谓词，并发编辑同一模板时后到者命中 0 行。
    await this.templates.update(
      { id, version: row.version },
      {
        title: dto.title?.trim() ?? row.title,
        description:
          dto.description !== undefined
            ? dto.description.trim() || null
            : row.description,
        body,
        category:
          dto.category !== undefined
            ? dto.category.trim() || null
            : row.category,
        variables:
          body === row.body ? row.variables : extractPromptVariables(body),
        visibility,
        teamKey,
        version: row.version + 1,
      },
    );
    const updated = await this.templates.findOne({ where: { id } });
    await this.writeAudit(user, "prompt_template.update", id, {
      fields: Object.keys(dto),
    });
    const me = String(user.id);
    const favoritedIds = await this.loadFavoritedIds(me, [id]);
    return this.toView(updated ?? row, me, favoritedIds.has(id));
  }

  /** 软归档（属主或 ADMIN）：写 `archivedAt`，行保留。 */
  async remove(user: AuthUser, id: string): Promise<void> {
    const row = await this.loadForWrite(user, id);
    // 幂等归档：只对未归档行写入，重复归档命中 0 行不覆盖首次时间。
    await this.templates.update(
      { id, archivedAt: IsNull() },
      { archivedAt: new Date() },
    );
    await this.writeAudit(user, "prompt_template.archive", id, {
      title: row.title,
    });
  }

  // ── 渲染 / 使用 / 克隆 / 收藏 ─────────────────────────────────────────

  /** 渲染占位符：缺失变量 400 并列出全部 `missing`（不渲染半成品）。 */
  async render(
    user: AuthUser,
    id: string,
    variables: Record<string, unknown> = {},
  ): Promise<PromptTemplateRenderResultDto> {
    const row = await this.loadViewable(user, id);
    const result = renderPromptBody(row.body, variables ?? {});
    if (result.missing.length > 0) {
      throw new PromptLibraryError("PROMPT_LIBRARY_MISSING_VARIABLES", {
        missing: result.missing,
        missingText: result.missing.join(", "),
        count: result.missing.length,
      });
    }
    return { text: result.text, usedVariables: result.usedVariables };
  }

  /**
   * 使用计数原子自增。
   *
   * 走 TypeORM 的 `increment`（生成 `SET "usageCount" = "usageCount" + 1`），
   * **不是**「读 current → 写 current+1」：后者在并发下会丢计数（两个请求同时
   * 读到 5，都写 6）。
   */
  async use(user: AuthUser, id: string): Promise<PromptTemplateUseResultDto> {
    await this.loadViewable(user, id);
    await this.templates.increment(
      { id, archivedAt: IsNull() },
      "usageCount",
      1,
    );
    const fresh = await this.templates.findOne({ where: { id } });
    await this.writeAudit(user, "prompt_template.use", id, {
      usageCount: fresh?.usageCount,
    });
    return { id, usageCount: fresh?.usageCount ?? 0 };
  }

  /** 克隆为当前用户的私有副本（标题加「(副本)」，超长截断原标题）。 */
  async clone(user: AuthUser, id: string): Promise<PromptTemplateViewDto> {
    const source = await this.loadViewable(user, id);
    const maxBase = Math.max(1, 120 - CLONE_TITLE_SUFFIX.length);
    const title = `${source.title.slice(0, maxBase)}${CLONE_TITLE_SUFFIX}`;

    const row = this.templates.create({
      title,
      description: source.description,
      body: source.body,
      category: source.category,
      variables: source.variables,
      visibility: "private",
      teamKey: null,
      ownerUserId: String(user.id),
      usageCount: 0,
      version: 1,
      archivedAt: null,
    });
    await this.templates.insert(row);
    const saved = await this.templates.findOneOrFail({ where: { id: row.id } });
    await this.writeAudit(user, "prompt_template.clone", saved.id, {
      sourceId: source.id,
    });
    return this.toView(saved, String(user.id), false);
  }

  /** 收藏（幂等：唯一键冲突视为已收藏，不报错）。 */
  async favorite(
    user: AuthUser,
    id: string,
  ): Promise<PromptTemplateFavoriteResultDto> {
    await this.loadViewable(user, id);
    const me = String(user.id);
    try {
      const row = this.favorites.create({ templateId: id, userId: me });
      await this.favorites.insert(row);
      await this.writeAudit(user, "prompt_template.favorite", id, {});
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // 并发重复收藏：唯一索引已保证只有一行，按幂等成功处理。
    }
    return { id, favorited: true };
  }

  /** 取消收藏（幂等：未收藏也返回成功）。 */
  async unfavorite(
    user: AuthUser,
    id: string,
  ): Promise<PromptTemplateFavoriteResultDto> {
    await this.loadViewable(user, id);
    const me = String(user.id);
    await this.favorites.delete({ templateId: id, userId: me });
    await this.writeAudit(user, "prompt_template.unfavorite", id, {});
    return { id, favorited: false };
  }

  // ── 内部谓词 ──────────────────────────────────────────────────────────

  /** 读面可见性（不放大管理员范围，见类头注）。 */
  private canView(row: PromptTemplate, userId: string): boolean {
    if (row.ownerUserId === userId) return true;
    if (row.visibility === "org") return true;
    return row.visibility === "team" && !row.teamKey;
  }

  /** 读取可见且未归档的模板；否则 404 / 409（不泄露他人私有行存在性）。 */
  private async loadViewable(
    user: AuthUser,
    id: string,
  ): Promise<PromptTemplate> {
    const row = await this.templates.findOne({ where: { id } });
    if (!row || !this.canView(row, String(user.id))) {
      throw new PromptLibraryError("PROMPT_LIBRARY_NOT_FOUND");
    }
    if (row.archivedAt) {
      throw new PromptLibraryError("PROMPT_LIBRARY_ARCHIVED");
    }
    return row;
  }

  /** 写面载入：属主 / ADMIN 才能改删；可见但非属主 403，不可见 404，已归档 409。 */
  private async loadForWrite(
    user: AuthUser,
    id: string,
  ): Promise<PromptTemplate> {
    const row = await this.templates.findOne({ where: { id } });
    if (!row) throw new PromptLibraryError("PROMPT_LIBRARY_NOT_FOUND");

    const mine = row.ownerUserId === String(user.id);
    const admin = user.role === UserRole.ADMIN;
    if (!mine && !admin) {
      if (this.canView(row, String(user.id)) && !row.archivedAt) {
        throw new PromptLibraryError("PROMPT_LIBRARY_FORBIDDEN");
      }
      throw new PromptLibraryError("PROMPT_LIBRARY_NOT_FOUND");
    }
    if (row.archivedAt) {
      throw new PromptLibraryError("PROMPT_LIBRARY_ARCHIVED");
    }
    // 属主 / ADMIN 断言落证：控制器当前声明 scope="authenticated"（不改共享的
    // write-guard-coverage 钉死清单），但证据先落好——将来把 PATCH / DELETE
    // 升级为 scope="ownership" 时无需再动 service。
    recordOwnershipAssertion("prompt-template", "write");
    return row;
  }

  /** 可见性白名单（DTO 之外的第二道闸；内部调用不过 ValidationPipe）。 */
  private assertVisibility(value?: string): PromptVisibility {
    const visibility = (value ?? "private") as PromptVisibility;
    if (!PROMPT_VISIBILITIES.includes(visibility)) {
      throw new PromptLibraryError("PROMPT_LIBRARY_INVALID_VISIBILITY");
    }
    return visibility;
  }

  /** 当前用户在给定模板集合里已收藏的 id 集。 */
  private async loadFavoritedIds(
    userId: string,
    templateIds: string[],
  ): Promise<Set<string>> {
    if (templateIds.length === 0) return new Set<string>();
    const rows = await this.favorites.find({
      where: { userId, templateId: In(templateIds) },
    });
    return new Set(rows.map((row) => row.templateId));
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
        resource: "prompt_template",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }

  private toView(
    row: PromptTemplate,
    userId: string,
    favorited: boolean,
  ): PromptTemplateViewDto {
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      body: row.body,
      category: row.category,
      variables: row.variables ?? [],
      visibility: row.visibility,
      teamKey: row.teamKey,
      ownerUserId: row.ownerUserId,
      usageCount: row.usageCount,
      version: row.version,
      archivedAt: row.archivedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      favorited,
      isMine: row.ownerUserId === userId,
    };
  }
}
