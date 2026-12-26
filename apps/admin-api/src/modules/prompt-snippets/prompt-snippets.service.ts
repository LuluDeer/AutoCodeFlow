import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { AuditService } from "../audit/audit.service";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import {
  PromptSnippet,
  type PromptSnippetScope,
  type PromptSnippetVariable,
} from "./entities/prompt-snippet.entity";
import {
  SNIPPET_TITLE_MAX,
  escapeLikePattern,
  mergeVariablesWithContent,
  normalizeCategory,
  normalizeSlashCommand,
  normalizeSlashQuery,
  normalizeTags,
  renderSnippetContent,
  type RenderSnippetResult,
} from "./prompt-snippet-template.util";
import { PromptSnippetsError } from "./prompt-snippets.errors";
import type {
  CreatePromptSnippetDto,
  ImportLocalPromptSnippetsDto,
  ListPromptSnippetsQueryDto,
  RenderPromptSnippetDto,
  UpdatePromptSnippetDto,
} from "./dto/prompt-snippet.dto";

/** 对外暴露的指令片段视图（字段与响应 DTO 对齐）。 */
export interface PromptSnippetView {
  id: string;
  ownerUserId: number;
  scope: PromptSnippetScope;
  title: string;
  description: string | null;
  content: string;
  variables: PromptSnippetVariable[];
  category: string;
  tags: string[];
  employeeId: string | null;
  slashCommand: string | null;
  usageCount: number;
  isPinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PromptSnippetListResult {
  items: PromptSnippetView[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ImportLocalResult {
  imported: number;
  skipped: number;
  items: PromptSnippetView[];
}

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as { code?: unknown; driverError?: { code?: unknown } };
  return record.code === "23505" || record.driverError?.code === "23505";
}

/**
 * W44-8：服务端持久化企业指令片段 / 参数化 Playbook 库服务。
 *
 * ## 权限与可见性口径
 * - **读面（list / detail / render）**：
 *   - `team` 片段全员可读可渲染；
 *   - `private` 片段**严格仅属主本人可见**，非属主（含 ADMIN）访问他人私有片段
 *     与不存在同形返回 404，绝不泄露存在性。
 * - **写面（update / remove）**：
 *   - 先经过 `getVisible` 收口可见性，再由 `assertOwnerOrAdmin` 校验「属主或 ADMIN」，
 *     并在放行时落证 `recordOwnershipAssertion("prompt-snippet", "write")`
 *     以满足 `WriteGuardEnforcementInterceptor` 运行时强校验；
 *   - 团队共享片段普通非创建者尝试改 / 删返回 403；ADMIN 可管理团队共享片段，
 *     更新与删除条件均绑定 `snippet.ownerUserId` 以同时满足 ADR-026 条件写与跨属主管理。
 * - **斜杠指令唯一性**：
 *   - 校验仅在「团队共享 + 属主本人私有」范围内查重，绝不探查他人私有斜杠指令，
 *     同时配合库内两张部分唯一索引防并发竞态。
 */
@Injectable()
export class PromptSnippetsService {
  private readonly logger = new Logger(PromptSnippetsService.name);

  constructor(
    @InjectRepository(PromptSnippet)
    private readonly snippetRepo: Repository<PromptSnippet>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  // ── 读面 ──────────────────────────────────────────────────────────────

  async list(
    user: AuthUser,
    query: ListPromptSnippetsQueryDto,
  ): Promise<PromptSnippetListResult> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const scope = query.scope ?? "all";

    const qb = this.snippetRepo.createQueryBuilder("s");

    if (scope === "private") {
      qb.where("s.scope = :priv AND s.owner_user_id = :uid", {
        priv: "private",
        uid: user.id,
      });
    } else if (scope === "team") {
      qb.where("s.scope = :team", { team: "team" });
    } else {
      qb.where(
        "(s.scope = :team OR (s.scope = :priv AND s.owner_user_id = :uid))",
        {
          team: "team",
          priv: "private",
          uid: user.id,
        },
      );
    }

    const category = query.category?.trim();
    if (category) {
      qb.andWhere("s.category = :category", { category });
    }

    const employeeId = query.employeeId?.trim();
    if (employeeId) {
      qb.andWhere("s.employee_id = :employeeId", { employeeId });
    }

    const slashNeedle = normalizeSlashQuery(query.slash);
    if (slashNeedle) {
      qb.andWhere("s.slash_command LIKE :slashPrefix ESCAPE '\\'", {
        slashPrefix: `${escapeLikePattern(slashNeedle)}%`,
      });
    }

    const keyword = query.q?.trim();
    if (keyword) {
      qb.andWhere(
        "(s.title ILIKE :q ESCAPE '\\' OR COALESCE(s.description, '') ILIKE :q ESCAPE '\\' OR s.content ILIKE :q ESCAPE '\\' OR COALESCE(s.slash_command, '') ILIKE :q ESCAPE '\\' OR s.tags::text ILIKE :q ESCAPE '\\')",
        { q: `%${escapeLikePattern(keyword)}%` },
      );
    }

    qb.orderBy("s.is_pinned", "DESC")
      .addOrderBy("s.usage_count", "DESC")
      .addOrderBy("s.updated_at", "DESC")
      .addOrderBy("s.id", "DESC")
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [rows, total] = await qb.getManyAndCount();
    return {
      items: rows.map((row) => this.toView(row)),
      total,
      page,
      pageSize,
    };
  }

  /** 读取当前用户可见的片段；不存在或为他人私有片段统一 404，不泄露存在性。 */
  async getVisible(user: AuthUser, id: string): Promise<PromptSnippet> {
    const snippet = await this.snippetRepo.findOne({ where: { id } });
    if (!snippet) {
      throw new PromptSnippetsError("PROMPT_SNIPPET_NOT_FOUND");
    }
    if (snippet.scope === "private" && snippet.ownerUserId !== user.id) {
      throw new PromptSnippetsError("PROMPT_SNIPPET_NOT_FOUND");
    }
    return snippet;
  }

  async detail(user: AuthUser, id: string): Promise<PromptSnippetView> {
    const snippet = await this.getVisible(user, id);
    return this.toView(snippet);
  }

  // ── 写面 ──────────────────────────────────────────────────────────────

  async create(
    user: AuthUser,
    dto: CreatePromptSnippetDto,
  ): Promise<PromptSnippetView> {
    const title = this.requireNonEmpty(dto.title, "标题", SNIPPET_TITLE_MAX);
    const content = this.requireNonEmpty(dto.content, "正文");
    const scope: PromptSnippetScope = dto.scope ?? "private";
    const variables = mergeVariablesWithContent(content, dto.variables);
    const slashCommand = normalizeSlashCommand(dto.slashCommand);

    if (slashCommand) {
      await this.assertSlashCommandAvailable(user.id, slashCommand, null);
    }

    const entity = this.snippetRepo.create({
      ownerUserId: user.id,
      scope,
      title,
      description: dto.description?.trim() || null,
      content,
      variables,
      category: normalizeCategory(dto.category),
      tags: normalizeTags(dto.tags),
      employeeId: dto.employeeId ?? null,
      slashCommand,
      usageCount: 0,
      isPinned: Boolean(dto.isPinned),
    });

    let saved: PromptSnippet;
    try {
      // adr-026-exempt: 新建实体首次落库 INSERT（新主键，不覆盖既有行状态）。
      saved = await this.snippetRepo.save(entity);
    } catch (err) {
      if (slashCommand && isPgUniqueViolation(err)) {
        throw new PromptSnippetsError("PROMPT_SNIPPET_SLASH_CONFLICT", {
          slashCommand,
        });
      }
      throw err;
    }

    await this.recordAudit("prompt_snippet.create", saved.id, {
      scope: saved.scope,
      category: saved.category,
      slashCommand: saved.slashCommand,
      employeeId: saved.employeeId,
    });
    return this.toView(saved);
  }

  async update(
    user: AuthUser,
    id: string,
    dto: UpdatePromptSnippetDto,
  ): Promise<PromptSnippetView> {
    const snippet = await this.getVisible(user, id);
    this.assertOwnerOrAdmin(user, snippet);

    const nextTitle =
      dto.title !== undefined
        ? this.requireNonEmpty(dto.title, "标题", SNIPPET_TITLE_MAX)
        : snippet.title;
    const nextDescription =
      dto.description !== undefined
        ? dto.description === null
          ? null
          : dto.description.trim() || null
        : snippet.description;
    const nextContent =
      dto.content !== undefined
        ? this.requireNonEmpty(dto.content, "正文")
        : snippet.content;
    const nextScope: PromptSnippetScope = dto.scope ?? snippet.scope;
    const nextVariables =
      dto.variables !== undefined || dto.content !== undefined
        ? mergeVariablesWithContent(
            nextContent,
            dto.variables !== undefined ? dto.variables : snippet.variables,
          )
        : snippet.variables;
    const nextCategory =
      dto.category !== undefined
        ? normalizeCategory(dto.category)
        : snippet.category;
    const nextTags =
      dto.tags !== undefined ? normalizeTags(dto.tags) : snippet.tags;
    const nextEmployeeId =
      dto.employeeId !== undefined ? dto.employeeId : snippet.employeeId;
    const nextSlashCommand =
      dto.slashCommand !== undefined
        ? normalizeSlashCommand(dto.slashCommand)
        : snippet.slashCommand;
    const nextPinned =
      dto.isPinned !== undefined ? Boolean(dto.isPinned) : snippet.isPinned;

    if (
      nextSlashCommand &&
      (nextSlashCommand !== snippet.slashCommand || nextScope !== snippet.scope)
    ) {
      await this.assertSlashCommandAvailable(
        snippet.ownerUserId,
        nextSlashCommand,
        snippet.id,
      );
    }

    try {
      // 双键谓词 (id, ownerUserId)：既满足 ADR-026 条件写，又允许 ADMIN 更新他人团队片段。
      await this.snippetRepo.update(
        { id: snippet.id, ownerUserId: snippet.ownerUserId },
        {
          title: nextTitle,
          description: nextDescription,
          content: nextContent,
          scope: nextScope,
          variables: nextVariables,
          category: nextCategory,
          tags: nextTags,
          employeeId: nextEmployeeId,
          slashCommand: nextSlashCommand,
          isPinned: nextPinned,
        },
      );
    } catch (err) {
      if (nextSlashCommand && isPgUniqueViolation(err)) {
        throw new PromptSnippetsError("PROMPT_SNIPPET_SLASH_CONFLICT", {
          slashCommand: nextSlashCommand,
        });
      }
      throw err;
    }

    const updated = await this.snippetRepo.findOne({
      where: { id: snippet.id },
    });
    await this.recordAudit("prompt_snippet.update", snippet.id, {
      fields: Object.keys(dto ?? {}),
      scope: nextScope,
    });
    return this.toView(
      updated ?? {
        ...snippet,
        title: nextTitle,
        description: nextDescription,
        content: nextContent,
        scope: nextScope,
        variables: nextVariables,
        category: nextCategory,
        tags: nextTags,
        employeeId: nextEmployeeId,
        slashCommand: nextSlashCommand,
        isPinned: nextPinned,
      },
    );
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    const snippet = await this.getVisible(user, id);
    this.assertOwnerOrAdmin(user, snippet);
    await this.snippetRepo.delete({
      id: snippet.id,
      ownerUserId: snippet.ownerUserId,
    });
    await this.recordAudit("prompt_snippet.delete", snippet.id, {
      scope: snippet.scope,
      title: snippet.title,
    });
  }

  // ── 渲染与使用计数 ────────────────────────────────────────────────────

  async render(
    user: AuthUser,
    id: string,
    dto: RenderPromptSnippetDto,
  ): Promise<RenderSnippetResult> {
    const snippet = await this.getVisible(user, id);
    const result = renderSnippetContent(
      snippet.content,
      Array.isArray(snippet.variables) ? snippet.variables : [],
      dto?.values,
    );

    if (result.missingRequired.length === 0) {
      await this.snippetRepo.increment(
        { id: snippet.id, ownerUserId: snippet.ownerUserId },
        "usageCount",
        1,
      );
    }

    return result;
  }

  // ── 旧 localStorage 批量零痛导入 ──────────────────────────────────────

  async importLocal(
    user: AuthUser,
    dto: ImportLocalPromptSnippetsDto,
  ): Promise<ImportLocalResult> {
    const incoming = Array.isArray(dto?.entries) ? dto.entries : [];
    if (incoming.length === 0) {
      return { imported: 0, skipped: 0, items: [] };
    }

    const existing = await this.snippetRepo.find({
      select: { id: true, title: true },
      where: { ownerUserId: user.id, scope: "private" },
    });
    const seenTitles = new Set(
      existing.map((row) => row.title.trim().toLowerCase()),
    );

    const toCreate: PromptSnippet[] = [];
    let skipped = 0;

    for (const raw of incoming) {
      const content =
        typeof raw?.content === "string" ? raw.content.trim() : "";
      if (!content) {
        skipped += 1;
        continue;
      }

      const rawTitle =
        typeof raw.title === "string" && raw.title.trim()
          ? raw.title.trim()
          : content.slice(0, 24);
      const title = rawTitle.slice(0, SNIPPET_TITLE_MAX);
      const dedupeKey = title.toLowerCase();

      if (seenTitles.has(dedupeKey)) {
        skipped += 1;
        continue;
      }
      seenTitles.add(dedupeKey);

      toCreate.push(
        this.snippetRepo.create({
          ownerUserId: user.id,
          scope: "private",
          title,
          description: raw.description?.trim() || null,
          content,
          variables: mergeVariablesWithContent(content, []),
          category: normalizeCategory(raw.category),
          tags: normalizeTags(raw.tags),
          employeeId: null,
          slashCommand: null,
          usageCount: 0,
          isPinned: false,
        }),
      );
    }

    if (toCreate.length === 0) {
      return { imported: 0, skipped, items: [] };
    }

    // adr-026-exempt: 批量导入新建私有片段首次落库 INSERT（均带新主键，不覆盖既有行）。
    const saved = await this.snippetRepo.save(toCreate);
    await this.recordAudit("prompt_snippet.import_local", `user:${user.id}`, {
      imported: saved.length,
      skipped,
    });

    return {
      imported: saved.length,
      skipped,
      items: saved.map((row) => this.toView(row)),
    };
  }

  // ── 内部守卫与辅助 ────────────────────────────────────────────────────

  private assertOwnerOrAdmin(user: AuthUser, snippet: PromptSnippet): void {
    if (snippet.ownerUserId === user.id || user.role === UserRole.ADMIN) {
      recordOwnershipAssertion("prompt-snippet", "write");
      return;
    }
    throw new PromptSnippetsError("PROMPT_SNIPPET_FORBIDDEN");
  }

  /**
   * 校验斜杠指令在当前属主可见范围内唯一：
   * 只查「全部 team 片段 + 属主本人 private 片段」，绝不探查他人私有片段。
   */
  private async assertSlashCommandAvailable(
    ownerUserId: number,
    slashCommand: string,
    excludeId: string | null,
  ): Promise<void> {
    const qb = this.snippetRepo
      .createQueryBuilder("s")
      .select("s.id")
      .where("s.slash_command = :slashCommand", { slashCommand })
      .andWhere(
        "(s.scope = :team OR (s.scope = :priv AND s.owner_user_id = :ownerUserId))",
        {
          team: "team",
          priv: "private",
          ownerUserId,
        },
      );

    if (excludeId) {
      qb.andWhere("s.id != :excludeId", { excludeId });
    }

    const conflict = await qb.getOne();
    if (conflict) {
      throw new PromptSnippetsError("PROMPT_SNIPPET_SLASH_CONFLICT", {
        slashCommand,
      });
    }
  }

  private requireNonEmpty(
    raw: string | undefined,
    fieldLabel: string,
    maxLen?: number,
  ): string {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed) {
      throw new PromptSnippetsError("PROMPT_SNIPPET_INVALID_INPUT", {
        detail: `${fieldLabel}不能为空`,
      });
    }
    if (maxLen && trimmed.length > maxLen) {
      throw new PromptSnippetsError("PROMPT_SNIPPET_INVALID_INPUT", {
        detail: `${fieldLabel}不能超过 ${maxLen} 个字符`,
      });
    }
    return trimmed;
  }

  private async recordAudit(
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "prompt_snippet",
        resourceId,
        detail,
      });
    } catch (err) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }

  private toView(snippet: PromptSnippet): PromptSnippetView {
    return {
      id: snippet.id,
      ownerUserId: snippet.ownerUserId,
      scope: snippet.scope,
      title: snippet.title,
      description: snippet.description ?? null,
      content: snippet.content,
      variables: Array.isArray(snippet.variables) ? snippet.variables : [],
      category: snippet.category,
      tags: Array.isArray(snippet.tags) ? snippet.tags : [],
      employeeId: snippet.employeeId ?? null,
      slashCommand: snippet.slashCommand ?? null,
      usageCount: snippet.usageCount ?? 0,
      isPinned: Boolean(snippet.isPinned),
      createdAt:
        snippet.createdAt instanceof Date
          ? snippet.createdAt.toISOString()
          : String(snippet.createdAt),
      updatedAt:
        snippet.updatedAt instanceof Date
          ? snippet.updatedAt.toISOString()
          : String(snippet.updatedAt),
    };
  }
}
