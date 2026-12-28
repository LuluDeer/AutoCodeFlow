import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import {
  ILike,
  In,
  IsNull,
  Not,
  Repository,
  type FindOptionsOrder,
  type FindOptionsWhere,
} from "typeorm";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { visibleScopeWhere } from "../capability/capability-visibility";
import { viewerOwnerTokens } from "../agent/runtime/agent-session-ownership";
import { Task, TaskStatus } from "../task/entities/task.entity";
import { Sop } from "../sop/entities/sop.entity";
import { Employee } from "../employee/entities/employee.entity";
import { KbDoc } from "../knowledge-base/entities/kb-doc.entity";
import { AgentSession } from "../agent/entities/agent-session.entity";
import { Capability } from "../capability/entities/capability.entity";
import { DEFAULT_PROJECT_ID, Project } from "../project/project.entity";
import { ProjectMember } from "../project/entities/project-member.entity";
import {
  DEFAULT_LIMIT,
  DEFAULT_SUGGEST_LIMIT,
  MAX_LIMIT,
  MAX_SUGGEST_LIMIT,
  SEARCH_GROUP_LABELS,
  SUGGEST_SEARCH_TYPES,
  searchHref,
  type SearchType,
} from "./search.constants";
import {
  buildLikePattern,
  normalizeQuery,
  parseLimit,
  parseSearchTypes,
} from "./search.util";
import type {
  SearchQueryDto,
  SearchSuggestQueryDto,
} from "./dto/search-query.dto";
import type {
  SearchGroupDto,
  SearchItemDto,
  SearchResultDto,
  SearchSuggestItemDto,
  SearchSuggestResultDto,
} from "./dto/search-result.dto";

/**
 * W6-5 全局搜索服务：跨任务 / SOP / 员工 / 知识库 / 会话 / 技能 / 项目返回分组结果。
 *
 * ## 为什么不注入其它模块的 service
 *
 * 搜索是**读面聚合器**，几乎要摸到全仓实体；若改成注入各域 service，模块依赖图
 * 会立刻成环（task → search → task 之类）。故只注册只读仓储、直接走 Repository
 * 查询，与 workbench-pins 同款取舍。
 *
 * ## 权限口径（ADMIN 全量，非 ADMIN 收窄）
 *
 * 「ADMIN 全量」的唯一例外是 skills：即使 ADMIN 也只返回 `kind='skill'` 且
 * `enabled=true` 的行——被禁用的技能不是可用资产，搜出来只会引导用户点进一个
 * 不可用条目。
 *
 * | 分组 | 非 ADMIN 可见 |
 * |---|---|
 * | tasks | 仅 ownerUserId = 自己（**不**按项目放宽：任务列表的读过滤只有属主 +
 * 绑定设备，搜索不得比列表看得更多） |
 * | sops | status = published 或 createdBy = user:<自己的 id> |
 * | employees | status = published |
 * | kbDocs | archivedAt IS NULL 且（visibility = authenticated 或属主，或
 * visibility = project 且项目是自己的成员项目） |
 * | sessions | createdBy 命中本人 token 集（viewerOwnerTokens，与 inbox 同源） |
 * | skills | 能力目录既有可见性谓词（visibleScopeWhere）+ kind = skill + enabled |
 * | projects | 默认项目 + 自己的成员项目 |
 *
 * 可见性谓词全部复用既有单一事实源（visibleScopeWhere / viewerOwnerTokens /
 * escapeLikePattern），不在本模块抄第二份——抄一份就会在权限口径演进时漂移。
 *
 * ## 已知边界
 *
 * kb_docs 的 aclUserIds（private 文档的额外授权名单）**未参与**搜索过滤：
 * 被显式授权的用户搜不到这些文档（under-inclusion，方向安全）。要补需要 jsonb
 * 包含查询（aclUserIds @> :uid），留给后续轮次。
 */
@Injectable()
export class SearchService {
  constructor(
    @InjectRepository(Task)
    private readonly tasks: Repository<Task>,
    @InjectRepository(Sop)
    private readonly sops: Repository<Sop>,
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    @InjectRepository(KbDoc)
    private readonly kbDocs: Repository<KbDoc>,
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    @InjectRepository(Capability)
    private readonly capabilities: Repository<Capability>,
    @InjectRepository(Project)
    private readonly projects: Repository<Project>,
    @InjectRepository(ProjectMember)
    private readonly projectMembers: Repository<ProjectMember>,
  ) {}

  /** GET /search：按类型分组返回，组内 updatedAt 倒序，每组至多 limit 条。 */
  async search(user: AuthUser, dto: SearchQueryDto): Promise<SearchResultDto> {
    const keyword = normalizeQuery(dto.q);
    const types = parseSearchTypes(dto.types);
    const limit = parseLimit(dto.limit, DEFAULT_LIMIT, MAX_LIMIT);
    const projectIds = await this.memberProjectIds(user);
    const ctx: SearchContext = {
      like: buildLikePattern(keyword),
      limit,
      user,
      projectIds,
    };

    const groups: SearchGroupDto[] = [];
    let truncated = false;
    for (const type of types) {
      const group = await this.loadGroup(type, ctx);
      if (group.items.length === 0) continue;
      truncated = truncated || group.truncated;
      groups.push({
        type,
        label: SEARCH_GROUP_LABELS[type],
        items: group.items,
      });
    }

    return { query: keyword, groups, truncated };
  }

  /**
   * GET /search/suggest：只查标题可读的四类，扁平返回。
   *
   * 每类各取至多 limit 条后**轮转交错**，而不是把类型配额一次切死：把 limit
   * 全给第一类会让建议清一色任务（使用者可能在找 SOP 或员工），而固定
   * ceil(limit/4) 又会在某类无命中时白白浪费名额。轮转对两种情形都成立。
   */
  async suggest(
    user: AuthUser,
    dto: SearchSuggestQueryDto,
  ): Promise<SearchSuggestResultDto> {
    const keyword = normalizeQuery(dto.q);
    const limit = parseLimit(
      dto.limit,
      DEFAULT_SUGGEST_LIMIT,
      MAX_SUGGEST_LIMIT,
    );
    const projectIds = await this.memberProjectIds(user);
    const ctx: SearchContext = {
      like: buildLikePattern(keyword),
      limit,
      user,
      projectIds,
    };

    const buckets: SearchSuggestItemDto[][] = [];
    let truncated = false;
    for (const type of SUGGEST_SEARCH_TYPES) {
      const group = await this.loadGroup(type, ctx);
      truncated = truncated || group.truncated;
      buckets.push(
        group.items.map((item) => ({
          type,
          id: item.id,
          title: item.title,
          href: item.href,
        })),
      );
    }

    // 轮转交错：第 0 位取 tasks → sops → employees → kbDocs，再取第 1 位……
    const collected: SearchSuggestItemDto[] = [];
    for (let index = 0; collected.length < limit; index += 1) {
      const before = collected.length;
      for (const bucket of buckets) {
        if (bucket[index] && collected.length < limit) {
          collected.push(bucket[index]);
        }
      }
      if (collected.length === before) break;
    }
    return { query: keyword, items: collected, truncated };
  }

  /** 当前用户的成员项目 id（ADMIN 不需要，直接空数组省一次查询）。 */
  private async memberProjectIds(user: AuthUser): Promise<string[]> {
    if (user.role === UserRole.ADMIN) return [];
    const rows = await this.projectMembers.find({
      where: { userId: user.id },
      select: { projectId: true },
    });
    return rows
      .map((row) => row.projectId)
      .filter((id): id is string => typeof id === "string");
  }

  private async loadGroup(
    type: SearchType,
    ctx: SearchContext,
  ): Promise<LoadedGroup> {
    switch (type) {
      case "tasks":
        return this.loadTasks(ctx);
      case "sops":
        return this.loadSops(ctx);
      case "employees":
        return this.loadEmployees(ctx);
      case "kbDocs":
        return this.loadKbDocs(ctx);
      case "sessions":
        return this.loadSessions(ctx);
      case "skills":
        return this.loadSkills(ctx);
      case "projects":
        return this.loadProjects(ctx);
    }
  }

  private async loadTasks(ctx: SearchContext): Promise<LoadedGroup> {
    const permissions: FindOptionsWhere<Task>[] =
      ctx.user.role === UserRole.ADMIN ? [{}] : [{ ownerUserId: ctx.user.id }];
    const where = crossColumns(
      permissions,
      ["name", "description"],
      ctx.like,
    ).map((row) => ({ ...row, status: Not(TaskStatus.DELETED) }));
    const result = await this.findPage(this.tasks, where, ctx.limit);
    return {
      truncated: result.truncated,
      items: result.rows.map((row) => ({
        id: row.id,
        title: row.name,
        subtitle: clip(row.description),
        href: searchHref("tasks", row.id),
        updatedAt: row.updatedAt,
      })),
    };
  }

  private async loadSops(ctx: SearchContext): Promise<LoadedGroup> {
    const permissions: FindOptionsWhere<Sop>[] =
      ctx.user.role === UserRole.ADMIN
        ? [{}]
        : [{ status: "published" }, { createdBy: "user:" + ctx.user.id }];
    const where = crossColumns(permissions, ["title", "slug"], ctx.like);
    const result = await this.findPage(this.sops, where, ctx.limit);
    return {
      truncated: result.truncated,
      items: result.rows.map((row) => ({
        id: row.id,
        title: row.title,
        subtitle: clip(row.slug),
        href: searchHref("sops", row.id),
        updatedAt: row.updatedAt,
      })),
    };
  }

  private async loadEmployees(ctx: SearchContext): Promise<LoadedGroup> {
    const permissions: FindOptionsWhere<Employee>[] =
      ctx.user.role === UserRole.ADMIN ? [{}] : [{ status: "published" }];
    const where = crossColumns(permissions, ["name", "title"], ctx.like);
    const result = await this.findPage(this.employees, where, ctx.limit);
    return {
      truncated: result.truncated,
      items: result.rows.map((row) => ({
        id: row.id,
        title: row.name,
        subtitle: clip(row.title),
        href: searchHref("employees", row.id),
        updatedAt: row.updatedAt,
      })),
    };
  }

  private async loadKbDocs(ctx: SearchContext): Promise<LoadedGroup> {
    const permissions: FindOptionsWhere<KbDoc>[] =
      ctx.user.role === UserRole.ADMIN
        ? [{}]
        : [
            { visibility: "authenticated" },
            { ownerUserId: ctx.user.id },
            ...(ctx.projectIds.length > 0
              ? [
                  {
                    visibility: "project" as const,
                    projectId: In(ctx.projectIds),
                  },
                ]
              : []),
          ];
    const where = crossColumns(permissions, ["title", "folder"], ctx.like).map(
      (row) => ({ ...row, archivedAt: IsNull() }),
    );
    const result = await this.findPage(this.kbDocs, where, ctx.limit);
    return {
      truncated: result.truncated,
      items: result.rows.map((row) => ({
        id: row.id,
        title: row.title,
        subtitle: clip(row.folder),
        href: searchHref("kbDocs", row.id),
        updatedAt: row.updatedAt,
      })),
    };
  }

  private async loadSessions(ctx: SearchContext): Promise<LoadedGroup> {
    // 归属 token 集与 agent-inbox 的视域同源（user:<id> / user:<username> / 历史裸值）。
    // 无 token ⇒ 不可归属 ⇒ 一条都不返回（fail-closed），而不是退化成全量。
    const tokens = viewerOwnerTokens(ctx.user);
    const permissions: FindOptionsWhere<AgentSession>[] =
      ctx.user.role === UserRole.ADMIN
        ? [{}]
        : tokens.length > 0
          ? [{ createdBy: In(tokens) }]
          : [];
    if (permissions.length === 0) return emptyGroup();
    const where = crossColumns(permissions, ["title", "summary"], ctx.like);
    const result = await this.findPage(this.sessions, where, ctx.limit);
    return {
      truncated: result.truncated,
      items: result.rows.map((row) => ({
        id: row.id,
        title: row.title ?? row.kind,
        subtitle: clip(row.summary),
        href: searchHref("sessions", row.id),
        updatedAt: row.updatedAt,
      })),
    };
  }

  private async loadSkills(ctx: SearchContext): Promise<LoadedGroup> {
    // 可见性谓词直接复用能力目录的单一事实源（global / 自有 private；project 行对
    // 非 ADMIN fail-closed——目录侧今天没有项目归属列，搜索不擅自放宽）。
    const permissions: FindOptionsWhere<Capability>[] = visibleScopeWhere(
      ctx.user,
    ).map((row) => ({ ...row, kind: "skill", enabled: true }));
    const where = crossColumns(
      permissions,
      ["label", "key", "description"],
      ctx.like,
    );
    const result = await this.findPage(this.capabilities, where, ctx.limit);
    return {
      truncated: result.truncated,
      items: result.rows.map((row) => ({
        id: row.id,
        title: row.label,
        subtitle: clip(row.description) ?? clip(row.key),
        href: searchHref("skills", row.id),
        updatedAt: row.updatedAt,
      })),
    };
  }

  private async loadProjects(ctx: SearchContext): Promise<LoadedGroup> {
    const permissions: FindOptionsWhere<Project>[] =
      ctx.user.role === UserRole.ADMIN
        ? [{}]
        : [
            { id: DEFAULT_PROJECT_ID },
            ...(ctx.projectIds.length > 0 ? [{ id: In(ctx.projectIds) }] : []),
          ];
    const where = crossColumns(permissions, ["name", "description"], ctx.like);
    const result = await this.findPage(this.projects, where, ctx.limit);
    return {
      truncated: result.truncated,
      items: result.rows.map((row) => ({
        id: row.id,
        title: row.name,
        subtitle: clip(row.description),
        href: searchHref("projects", row.id),
        updatedAt: row.updatedAt,
      })),
    };
  }

  /**
   * 取 limit + 1 行判断截断，再切回 limit 条：比 COUNT(*) 便宜，且不需要两套
   * 查询口径（计数与取行一旦分家就可能出现「说不截断但少了一条」）。
   */
  private async findPage<T extends { id: string; updatedAt: Date }>(
    repo: Repository<T>,
    where: FindOptionsWhere<T>[],
    limit: number,
  ): Promise<{ rows: T[]; truncated: boolean }> {
    if (where.length === 0) return { rows: [], truncated: false };
    const order = { updatedAt: "DESC", id: "DESC" } as FindOptionsOrder<T>;
    const rows = await repo.find({ where, order, take: limit + 1 });
    return { rows: rows.slice(0, limit), truncated: rows.length > limit };
  }
}

interface SearchContext {
  like: string;
  limit: number;
  user: AuthUser;
  projectIds: string[];
}

interface LoadedGroup {
  items: SearchItemDto[];
  truncated: boolean;
}

const emptyGroup = (): LoadedGroup => ({ items: [], truncated: false });

/**
 * 权限组 × 关键词列 的笛卡尔积：每个权限条件与每一列的 ILIKE 组合成
 * FindOptionsWhere（数组元素间 OR、元素内 AND）。
 */
function crossColumns<T>(
  permissions: FindOptionsWhere<T>[],
  columns: (keyof T)[],
  like: string,
): FindOptionsWhere<T>[] {
  const out: FindOptionsWhere<T>[] = [];
  for (const permission of permissions) {
    for (const column of columns) {
      out.push({ ...permission, [column]: ILike(like) } as FindOptionsWhere<T>);
    }
  }
  return out;
}

/** 副标题裁剪：描述 / 摘要类字段可能很长，列表只留一段。 */
function clip(value: string | null | undefined, max = 160): string | null {
  const text = (value ?? "").trim();
  if (!text) return null;
  return text.length > max ? text.slice(0, max) + "…" : text;
}
