// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1057 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import {
  Brackets,
  Repository,
  type ObjectLiteral,
  type SelectQueryBuilder,
} from "typeorm";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import {
  AGENT_SESSION_STATUSES,
  AgentSession,
} from "../agent/entities/agent-session.entity";
import {
  resolveViewerUserId,
  viewerOwnerTokens,
} from "../agent/runtime/agent-session-ownership";
import { ExecutionArtifactRow } from "../artifacts/entities/execution-artifact.entity";
import { Employee } from "../employee/entities/employee.entity";
import {
  KB_DOC_SENSITIVITIES,
  KB_DOC_VISIBILITIES,
  KbDoc,
  normalizeKbDocSensitivity,
} from "../knowledge-base/entities/kb-doc.entity";
import {
  isProjectRole,
  PROJECT_ROLE_RANK,
  ProjectMember,
} from "../project/entities/project-member.entity";
import { DEFAULT_PROJECT_ID, Project } from "../project/project.entity";
import { SOP_STATUSES, Sop } from "../sop/entities/sop.entity";
import { Task, TaskStatus } from "../task/entities/task.entity";
import { UserRole } from "../users/entities/user.entity";
import type {
  FacetedSearchItemDto,
  FacetedSearchQueryDto,
  FacetedSearchResponseDto,
  SearchFacetsCatalogResponseDto,
} from "./dto/faceted-search.dto";
import { searchHref } from "./search.constants";
import {
  buildFacetLikePattern,
  clampFacetedLimit,
  escapeFacetLikeTerm,
  extractFacetedSnippet,
  parseExplicitFacetedKinds,
  parseFacetedSearchQuery,
  parseIsoDateBoundary,
  rankFacetedItems,
  resolveEffectiveKinds,
  SEARCH_FACET_TOKENS,
  toPublicParsedFacets,
  type FacetedKind,
  type ParsedFacetedSearchQuery,
} from "./search-facets.util";
import {
  buildFacetedDegradation,
  type FacetedDegradation,
} from "./search-degradation.util";

const VALID_TASK_STATUSES: readonly string[] = [
  TaskStatus.ACTIVE,
  TaskStatus.PAUSED,
];
const VALID_EMPLOYEE_STATUSES: readonly string[] = [
  "draft",
  "published",
  "archived",
];
const VALID_EMPLOYEE_GRADES: readonly string[] = ["l1", "l2"];

interface SearchActor {
  userId: number | null;
  isAdmin: boolean;
  ownerTokens: string[];
}

interface ViewerScope {
  actor: SearchActor;
  memberProjectIds: string[];
  editorProjectIds: string[];
  matchedProjectIds: string[];
  matchedEmployeeIds: string[];
}

interface FacetedExecutionContext {
  parsed: ParsedFacetedSearchQuery;
  scope: ViewerScope;
  afterDate: Date | null;
  beforeDate: Date | null;
  perKindLimit: number;
}

interface ArtifactJoinedRow {
  id: string;
  executionId: string;
  taskId: string;
  name: string;
  size: number | string;
  sha256: string;
  createdAt: Date | string;
  taskName: string | null;
  taskStatus: string | null;
  projectId: string | null;
}

/**
 * 统一企业分面搜索服务（`GET /search/faceted` & `GET /search/facets`）。
 *
 * ## 架构取舍（零迁移、零模块环、单源降级）
 *  - 沿用 `SearchService` 的只读仓储聚合模式（`TypeOrmModule.forFeature`），
 *    不注入任何跨模块 service，避免循环依赖；
 *  - 全部查询经 TypeORM QueryBuilder 参数化绑定 + `ESCAPE '\'`，绝不拼接用户输入；
 *  - 每个数据源独立 try/catch：单个表/查询异常不会拖垮全站检索，失败类型记入
 *    `degradedKinds` 并打印脱敏告警；
 *  - 权限严格 fail-closed：非 ADMIN 恒按各域单一事实源收窄（任务仅属主、会话仅
 *    发起人/交接接收人、知识库仅公开/属主/ACL/成员项目、SOP 仅已发布/本人创建、
 *    数字员工仅已发布、产物仅本人任务或 editor+ 成员项目的有主任务）。
 */
@Injectable()
export class FacetedSearchService {
  private readonly logger = new Logger(FacetedSearchService.name);

  constructor(
    @InjectRepository(Task)
    private readonly tasks: Repository<Task>,
    @InjectRepository(Sop)
    private readonly sops: Repository<Sop>,
    @InjectRepository(KbDoc)
    private readonly kbDocs: Repository<KbDoc>,
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    @InjectRepository(ExecutionArtifactRow)
    private readonly artifacts: Repository<ExecutionArtifactRow>,
    @InjectRepository(Project)
    private readonly projects: Repository<Project>,
    @InjectRepository(ProjectMember)
    private readonly projectMembers: Repository<ProjectMember>,
  ) {}

  /** 返回前端命令面板自动补全使用的内联分面语法目录。 */
  getFacetCatalog(): SearchFacetsCatalogResponseDto {
    return {
      facets: SEARCH_FACET_TOKENS.map((spec) => ({ ...spec })),
    };
  }

  /** 执行跨 6 类资源的统一分面搜索与相关性排序。 */
  async search(
    user: RequestUser | null | undefined,
    dto: FacetedSearchQueryDto,
  ): Promise<FacetedSearchResponseDto> {
    const parsed = parseFacetedSearchQuery(dto.q);
    const explicitKinds = parseExplicitFacetedKinds(dto.kinds);
    const effectiveKinds = resolveEffectiveKinds(parsed.kinds, explicitKinds);
    const limit = clampFacetedLimit(dto.limit);

    const hasKindFilter = parsed.kinds.length > 0 || explicitKinds.length > 0;
    const publicFacets = toPublicParsedFacets(
      parsed,
      hasKindFilter ? effectiveKinds : [],
    );

    const emptyResponse = (): FacetedSearchResponseDto => ({
      query: parsed.raw,
      parsedFacets: publicFacets,
      items: [],
      total: 0,
      countsByKind: {},
      degradedKinds: [],
      degradations: [],
    });

    // 无自由文本、无内联分面、无显式 kinds ⇒ 不做无界全表扫。
    if (!parsed.keywords && !parsed.hasFacets && explicitKinds.length === 0) {
      return emptyResponse();
    }

    // 显式 kinds 与内联 kind: 交集为空，或时间窗口倒置 ⇒ 确定无命中。
    const afterDate = parseIsoDateBoundary(parsed.after, "start");
    const beforeDate = parseIsoDateBoundary(parsed.before, "end");
    if (
      effectiveKinds.length === 0 ||
      (afterDate && beforeDate && afterDate.getTime() > beforeDate.getTime())
    ) {
      return emptyResponse();
    }

    // 鉴权主体归一化：非 ADMIN 缺合法用户 ID 时严格 fail-closed。
    const actor = resolveSearchActor(user);
    if (!actor.isAdmin && actor.userId === null) {
      return emptyResponse();
    }

    const scope = await this.resolveViewerScope(actor, parsed, effectiveKinds);
    const ctx: FacetedExecutionContext = {
      parsed,
      scope,
      afterDate,
      beforeDate,
      perKindLimit: limit,
    };

    const settled = await Promise.all(
      effectiveKinds.map(async (kind) => {
        try {
          const items = await this.searchKind(kind, ctx);
          return { kind, items, degraded: false, degradation: null };
        } catch (err) {
          this.logger.warn(
            `Faceted search source "${kind}" degraded: ${errorSummary(err)}`,
          );
          return {
            kind,
            items: [] as FacetedSearchItemDto[],
            degraded: true,
            degradation: buildFacetedDegradation(kind, err),
          };
        }
      }),
    );

    const countsByKind: Partial<Record<FacetedKind, number>> = {};
    const degradedKinds: string[] = [];
    const degradations: FacetedDegradation[] = [];
    const allCandidates: FacetedSearchItemDto[] = [];
    let total = 0;

    for (const outcome of settled) {
      countsByKind[outcome.kind] = outcome.items.length;
      total += outcome.items.length;
      if (outcome.degraded) {
        degradedKinds.push(outcome.kind);
        if (outcome.degradation) degradations.push(outcome.degradation);
      } else {
        allCandidates.push(...outcome.items);
      }
    }

    const ranked = rankFacetedItems(allCandidates, parsed, limit);

    return {
      query: parsed.raw,
      parsedFacets: publicFacets,
      items: ranked,
      total,
      countsByKind,
      degradedKinds,
      degradations,
    };
  }

  private async resolveViewerScope(
    actor: SearchActor,
    parsed: ParsedFacetedSearchQuery,
    effectiveKinds: readonly FacetedKind[],
  ): Promise<ViewerScope> {
    let memberProjectIds: string[] = [];
    const editorProjectIds: string[] = [];

    if (!actor.isAdmin && actor.userId !== null) {
      try {
        const rows = await this.projectMembers.find({
          where: { userId: actor.userId },
          select: { projectId: true, role: true },
        });
        const roleByProject = new Map<string, ProjectMember["role"]>();
        for (const row of rows) {
          if (
            typeof row.projectId === "string" &&
            !roleByProject.has(row.projectId)
          ) {
            roleByProject.set(row.projectId, row.role);
          }
        }
        memberProjectIds = [...roleByProject.keys()];
        for (const [projectId, role] of roleByProject) {
          if (
            isProjectRole(role) &&
            PROJECT_ROLE_RANK[role] >= PROJECT_ROLE_RANK.editor
          ) {
            editorProjectIds.push(projectId);
          }
        }
      } catch (err) {
        this.logger.warn(
          `Faceted search project_members scope lookup degraded: ${errorSummary(err)}`,
        );
      }
    }

    const [matchedProjectIds, matchedEmployeeIds] = await Promise.all([
      parsed.inScope
        ? this.resolveMatchingProjectIds(
            actor,
            memberProjectIds,
            parsed.inScope,
          )
        : Promise.resolve<string[]>([]),
      parsed.emp &&
      (effectiveKinds.includes("employee") ||
        effectiveKinds.includes("session") ||
        effectiveKinds.includes("sop"))
        ? this.resolveMatchingEmployeeIds(actor, parsed.emp)
        : Promise.resolve<string[]>([]),
    ]);

    return {
      actor,
      memberProjectIds,
      editorProjectIds,
      matchedProjectIds,
      matchedEmployeeIds,
    };
  }

  private async resolveMatchingProjectIds(
    actor: SearchActor,
    memberProjectIds: readonly string[],
    inScope: string,
  ): Promise<string[]> {
    try {
      const qb = this.projects.createQueryBuilder("p").select(["p.id"]);

      if (!actor.isAdmin) {
        const visibleIds = [
          DEFAULT_PROJECT_ID,
          ...memberProjectIds.filter((id) => id !== DEFAULT_PROJECT_ID),
        ];
        qb.andWhere("p.id IN (:...visibleIds)", { visibleIds });
      }

      const like = buildFacetLikePattern(inScope);
      qb.andWhere(
        new Brackets((b) => {
          b.where("p.name ILIKE :inLike ESCAPE '\\'", { inLike: like });
          if (isUuidShape(inScope)) {
            b.orWhere("p.id = :inId", { inId: inScope });
          }
        }),
      );

      const rows = await qb.take(50).getMany();
      return rows.map((r) => r.id);
    } catch (err) {
      this.logger.warn(
        `Faceted search project filter lookup degraded: ${errorSummary(err)}`,
      );
      return [];
    }
  }

  private async resolveMatchingEmployeeIds(
    actor: SearchActor,
    empQuery: string,
  ): Promise<string[]> {
    try {
      const qb = this.employees.createQueryBuilder("e").select(["e.id"]);

      if (!actor.isAdmin) {
        qb.andWhere("e.status = :publishedStatus", {
          publishedStatus: "published",
        });
      }

      const like = buildFacetLikePattern(empQuery);
      qb.andWhere(
        new Brackets((b) => {
          b.where("e.name ILIKE :empLike ESCAPE '\\'", {
            empLike: like,
          }).orWhere("e.title ILIKE :empLike ESCAPE '\\'", { empLike: like });
          if (isUuidShape(empQuery)) {
            b.orWhere("e.id = :empId", { empId: empQuery });
          }
        }),
      );

      const rows = await qb.take(50).getMany();
      return rows.map((r) => r.id);
    } catch (err) {
      this.logger.warn(
        `Faceted search employee filter lookup degraded: ${errorSummary(err)}`,
      );
      return [];
    }
  }

  private searchKind(
    kind: FacetedKind,
    ctx: FacetedExecutionContext,
  ): Promise<FacetedSearchItemDto[]> {
    switch (kind) {
      case "session":
        return this.searchSessions(ctx);
      case "kb":
        return this.searchKbDocs(ctx);
      case "sop":
        return this.searchSops(ctx);
      case "task":
        return this.searchTasks(ctx);
      case "employee":
        return this.searchEmployees(ctx);
      case "artifact":
        return this.searchArtifacts(ctx);
    }
  }

  /* ─────────────────────────── 各域参数化检索 ─────────────────────────── */

  private async searchSessions(
    ctx: FacetedExecutionContext,
  ): Promise<FacetedSearchItemDto[]> {
    const { parsed, scope } = ctx;
    const allowedStatuses = intersectStatuses(
      parsed.statuses,
      AGENT_SESSION_STATUSES,
    );
    if (allowedStatuses === null) return [];

    if (parsed.inScope && scope.matchedProjectIds.length === 0) return [];

    const qb = this.sessions.createQueryBuilder("s");

    if (!scope.actor.isAdmin) {
      const hasTokens = scope.actor.ownerTokens.length > 0;
      const hasUid = scope.actor.userId !== null;
      if (!hasTokens && !hasUid) return [];
      qb.andWhere(
        new Brackets((b) => {
          if (hasTokens) {
            b.where("s.createdBy IN (:...ownerTokens)", {
              ownerTokens: scope.actor.ownerTokens,
            });
          }
          if (hasUid) {
            const clause = "s.assignedToUserId = :viewerId";
            if (hasTokens) {
              b.orWhere(clause, { viewerId: scope.actor.userId });
            } else {
              b.where(clause, { viewerId: scope.actor.userId });
            }
          }
        }),
      );
    }

    if (allowedStatuses.length > 0) {
      qb.andWhere("s.status IN (:...statuses)", { statuses: allowedStatuses });
    }
    if (ctx.afterDate) {
      qb.andWhere("s.updatedAt >= :afterDate", { afterDate: ctx.afterDate });
    }
    if (ctx.beforeDate) {
      qb.andWhere("s.updatedAt <= :beforeDate", { beforeDate: ctx.beforeDate });
    }

    parsed.tags.forEach((tag, idx) => {
      const param = `tag_${idx}`;
      qb.andWhere(
        `(LOWER(s.kind) = :${param} OR (jsonb_typeof(s."contextJson"->'tags') = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(s."contextJson"->'tags') AS _t WHERE LOWER(_t) = :${param})))`,
        { [param]: tag.toLowerCase() },
      );
    });

    if (parsed.emp) {
      const empLike = buildFacetLikePattern(parsed.emp);
      qb.andWhere(
        new Brackets((b) => {
          b.where(
            `COALESCE(s."contextJson"->>'employeeName', s."contextJson"->'extra'->>'employeeName', '') ILIKE :empNameLike ESCAPE '\\'`,
            { empNameLike: empLike },
          );
          if (scope.matchedEmployeeIds.length > 0) {
            b.orWhere(`s."contextJson"->>'employeeId' IN (:...empIds)`, {
              empIds: scope.matchedEmployeeIds,
            }).orWhere(
              `s."contextJson"->'extra'->>'employeeId' IN (:...empIds)`,
              { empIds: scope.matchedEmployeeIds },
            );
          }
        }),
      );
    }

    if (parsed.inScope && scope.matchedProjectIds.length > 0) {
      qb.andWhere(
        `COALESCE(s."scopeJson"->>'projectId', s."contextJson"->>'projectId') IN (:...projectIds)`,
        { projectIds: scope.matchedProjectIds },
      );
    }

    applyKeywordFilter(qb, parsed.keywordTokens, [
      "s.title",
      "s.summary",
      "s.kind",
      "s.waitingFor",
    ]);

    const rows = await qb
      .orderBy("s.updatedAt", "DESC")
      .addOrderBy("s.id", "DESC")
      .take(ctx.perKindLimit)
      .getMany();

    return rows.map((row) => {
      const ctxTags = extractStringArray(row.contextJson?.tags);
      const tags = dedupeStrings([row.kind, ...ctxTags]);
      const empId = readSessionEmployeeId(row.contextJson);
      return {
        id: row.id,
        kind: "session",
        title: row.title?.trim() || row.kind,
        snippet: extractFacetedSnippet(
          row.summary || row.waitingFor || "",
          parsed.keywordTokens,
        ),
        status: row.status,
        updatedAt: toIsoString(row.updatedAt),
        route: searchHref("sessions", row.id),
        tags,
        metadata: {
          sessionKind: row.kind,
          ...(empId ? { employeeId: empId } : {}),
        },
      };
    });
  }

  private async searchKbDocs(
    ctx: FacetedExecutionContext,
  ): Promise<FacetedSearchItemDto[]> {
    const { parsed, scope } = ctx;
    if (parsed.emp) return [];

    let allowedVisibilities: string[] = [];
    let allowedSensitivities: string[] = [];
    if (parsed.statuses.length > 0) {
      allowedVisibilities = parsed.statuses.filter((s) =>
        (KB_DOC_VISIBILITIES as readonly string[]).includes(s),
      );
      allowedSensitivities = parsed.statuses.filter((s) =>
        (KB_DOC_SENSITIVITIES as readonly string[]).includes(s),
      );
      if (
        allowedVisibilities.length === 0 &&
        allowedSensitivities.length === 0
      ) {
        return [];
      }
    }

    const qb = this.kbDocs
      .createQueryBuilder("doc")
      .where("doc.archivedAt IS NULL");

    if (!scope.actor.isAdmin) {
      const viewerId = scope.actor.userId;
      if (viewerId === null) return [];
      qb.andWhere(
        new Brackets((b) => {
          b.where("doc.visibility = 'authenticated'")
            .orWhere("doc.ownerUserId = :viewerId", { viewerId })
            .orWhere(
              `doc.visibility = 'private' AND doc."aclUserIds" @> CAST(:aclParam AS jsonb)`,
              { aclParam: JSON.stringify([viewerId]) },
            );
          if (scope.memberProjectIds.length > 0) {
            b.orWhere(
              new Brackets((p) =>
                p
                  .where("doc.visibility = 'project'")
                  .andWhere("doc.projectId IN (:...memberProjectIds)", {
                    memberProjectIds: scope.memberProjectIds,
                  }),
              ),
            );
          }
        }),
      );
    }

    if (allowedVisibilities.length > 0 || allowedSensitivities.length > 0) {
      qb.andWhere(
        new Brackets((b) => {
          if (allowedVisibilities.length > 0) {
            b.where("doc.visibility IN (:...visibilities)", {
              visibilities: allowedVisibilities,
            });
          }
          if (allowedSensitivities.length > 0) {
            const includeInternalNull =
              allowedSensitivities.includes("internal");
            const clause = includeInternalNull
              ? "(doc.sensitivity IN (:...sensitivities) OR doc.sensitivity IS NULL)"
              : "doc.sensitivity IN (:...sensitivities)";
            if (allowedVisibilities.length > 0) {
              b.orWhere(clause, { sensitivities: allowedSensitivities });
            } else {
              b.where(clause, { sensitivities: allowedSensitivities });
            }
          }
        }),
      );
    }

    if (ctx.afterDate) {
      qb.andWhere("doc.updatedAt >= :afterDate", { afterDate: ctx.afterDate });
    }
    if (ctx.beforeDate) {
      qb.andWhere("doc.updatedAt <= :beforeDate", {
        beforeDate: ctx.beforeDate,
      });
    }

    parsed.tags.forEach((tag, idx) => {
      const param = `tag_${idx}`;
      qb.andWhere(
        `EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(doc."tags", '[]'::jsonb)) AS _t WHERE LOWER(_t) = :${param})`,
        { [param]: tag.toLowerCase() },
      );
    });

    if (parsed.inScope) {
      const inLike = buildFacetLikePattern(parsed.inScope);
      qb.andWhere(
        new Brackets((b) => {
          b.where("doc.folder ILIKE :inLike ESCAPE '\\'", { inLike });
          if (scope.matchedProjectIds.length > 0) {
            b.orWhere("doc.projectId IN (:...projectIds)", {
              projectIds: scope.matchedProjectIds,
            });
          }
        }),
      );
    }

    applyKeywordFilter(qb, parsed.keywordTokens, [
      "doc.title",
      "doc.folder",
      "doc.content",
    ]);

    const rows = await qb
      .orderBy("doc.updatedAt", "DESC")
      .addOrderBy("doc.id", "DESC")
      .take(ctx.perKindLimit)
      .getMany();

    return rows.map((row) => ({
      id: row.id,
      kind: "kb",
      title: row.title,
      snippet: extractFacetedSnippet(
        row.content || row.folder || "",
        parsed.keywordTokens,
      ),
      status: row.visibility,
      updatedAt: toIsoString(row.updatedAt),
      route: searchHref("kbDocs", row.id),
      tags: Array.isArray(row.tags)
        ? row.tags.filter((t): t is string => typeof t === "string")
        : [],
      metadata: {
        folder: row.folder || "",
        visibility: row.visibility,
        sensitivity: normalizeKbDocSensitivity(row.sensitivity),
        ...(row.projectId ? { projectId: row.projectId } : {}),
      },
    }));
  }

  private async searchSops(
    ctx: FacetedExecutionContext,
  ): Promise<FacetedSearchItemDto[]> {
    const { parsed, scope } = ctx;
    const allowedStatuses = intersectStatuses(parsed.statuses, SOP_STATUSES);
    if (allowedStatuses === null) return [];

    if (parsed.emp && scope.matchedEmployeeIds.length === 0) return [];

    const qb = this.sops.createQueryBuilder("sop");

    if (!scope.actor.isAdmin) {
      if (scope.actor.userId === null) return [];
      qb.andWhere(
        new Brackets((b) =>
          b
            .where("sop.status = :publishedStatus", {
              publishedStatus: "published",
            })
            .orWhere("sop.createdBy = :creatorToken", {
              creatorToken: `user:${scope.actor.userId}`,
            }),
        ),
      );
    }

    if (allowedStatuses.length > 0) {
      qb.andWhere("sop.status IN (:...statuses)", {
        statuses: allowedStatuses,
      });
    }
    if (ctx.afterDate) {
      qb.andWhere("sop.updatedAt >= :afterDate", { afterDate: ctx.afterDate });
    }
    if (ctx.beforeDate) {
      qb.andWhere("sop.updatedAt <= :beforeDate", {
        beforeDate: ctx.beforeDate,
      });
    }

    parsed.tags.forEach((tag, idx) => {
      const param = `tag_${idx}`;
      qb.andWhere(
        `(jsonb_typeof(sop."frontMatterJson"->'tags') = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(sop."frontMatterJson"->'tags') AS _t WHERE LOWER(_t) = :${param}))`,
        { [param]: tag.toLowerCase() },
      );
    });

    if (parsed.emp && scope.matchedEmployeeIds.length > 0) {
      qb.andWhere(`sop."frontMatterJson"->>'employeeId' IN (:...empIds)`, {
        empIds: scope.matchedEmployeeIds,
      });
    }

    if (parsed.inScope) {
      const inLike = buildFacetLikePattern(parsed.inScope);
      qb.andWhere(
        new Brackets((b) => {
          b.where(
            `COALESCE(sop."frontMatterJson"->>'folder', sop."frontMatterJson"->>'category', '') ILIKE :inLike ESCAPE '\\'`,
            { inLike },
          );
          if (scope.matchedProjectIds.length > 0) {
            b.orWhere(
              `sop."frontMatterJson"->>'projectId' IN (:...projectIds)`,
              {
                projectIds: scope.matchedProjectIds,
              },
            );
          }
        }),
      );
    }

    applyKeywordFilter(qb, parsed.keywordTokens, [
      "sop.title",
      "sop.slug",
      "sop.bodyMarkdown",
    ]);

    const rows = await qb
      .orderBy("sop.updatedAt", "DESC")
      .addOrderBy("sop.id", "DESC")
      .take(ctx.perKindLimit)
      .getMany();

    return rows.map((row) => ({
      id: row.id,
      kind: "sop",
      title: row.title,
      snippet: extractFacetedSnippet(
        row.bodyMarkdown || row.slug || "",
        parsed.keywordTokens,
      ),
      status: row.status,
      updatedAt: toIsoString(row.updatedAt),
      route: searchHref("sops", row.id),
      tags: extractStringArray(row.frontMatterJson?.tags),
      metadata: {
        slug: row.slug,
        ...(row.currentVersion ? { currentVersion: row.currentVersion } : {}),
      },
    }));
  }

  private async searchTasks(
    ctx: FacetedExecutionContext,
  ): Promise<FacetedSearchItemDto[]> {
    const { parsed, scope } = ctx;
    if (parsed.emp) return [];

    const allowedStatuses = intersectStatuses(
      parsed.statuses,
      VALID_TASK_STATUSES,
    );
    if (allowedStatuses === null) return [];

    if (parsed.inScope && scope.matchedProjectIds.length === 0) return [];

    const qb = this.tasks
      .createQueryBuilder("t")
      .where("t.deletedAt IS NULL")
      .andWhere("t.status <> :deletedStatus", {
        deletedStatus: TaskStatus.DELETED,
      });

    if (!scope.actor.isAdmin) {
      if (scope.actor.userId === null) return [];
      qb.andWhere("t.ownerUserId = :viewerId", {
        viewerId: scope.actor.userId,
      });
    }

    if (allowedStatuses.length > 0) {
      qb.andWhere("t.status IN (:...statuses)", { statuses: allowedStatuses });
    }
    if (ctx.afterDate) {
      qb.andWhere("t.updatedAt >= :afterDate", { afterDate: ctx.afterDate });
    }
    if (ctx.beforeDate) {
      qb.andWhere("t.updatedAt <= :beforeDate", { beforeDate: ctx.beforeDate });
    }

    parsed.tags.forEach((tag, idx) => {
      const param = `tag_${idx}`;
      qb.andWhere(
        `(LOWER(:${param}) = ANY(string_to_array(LOWER(COALESCE(t."executorTags", '')), ',')) OR LOWER(:${param}) = ANY(string_to_array(LOWER(COALESCE(t."executorAffinityTags", '')), ',')))`,
        { [param]: tag.toLowerCase() },
      );
    });

    if (parsed.inScope && scope.matchedProjectIds.length > 0) {
      applyProjectIdFilter(qb, "t.projectId", scope.matchedProjectIds);
    }

    applyKeywordFilter(qb, parsed.keywordTokens, [
      "t.name",
      "t.description",
      "t.runbook",
    ]);

    const rows = await qb
      .orderBy("t.updatedAt", "DESC")
      .addOrderBy("t.id", "DESC")
      .take(ctx.perKindLimit)
      .getMany();

    return rows.map((row) => ({
      id: row.id,
      kind: "task",
      title: row.name,
      snippet: extractFacetedSnippet(
        row.description || row.runbook || "",
        parsed.keywordTokens,
      ),
      status: row.status,
      updatedAt: toIsoString(row.updatedAt),
      route: searchHref("tasks", row.id),
      tags: dedupeStrings([
        ...(row.executorTags ?? []),
        ...(row.executorAffinityTags ?? []),
      ]),
      metadata: {
        runtime: row.runtime,
        triggerType: row.triggerType,
        ...(row.projectId ? { projectId: row.projectId } : {}),
      },
    }));
  }

  private async searchEmployees(
    ctx: FacetedExecutionContext,
  ): Promise<FacetedSearchItemDto[]> {
    const { parsed, scope } = ctx;
    const baseStatuses = scope.actor.isAdmin
      ? VALID_EMPLOYEE_STATUSES
      : ["published"];
    const allowedStatuses = intersectStatuses(parsed.statuses, baseStatuses);
    if (allowedStatuses === null) return [];

    if (parsed.inScope && scope.matchedProjectIds.length === 0) return [];
    if (parsed.emp && scope.matchedEmployeeIds.length === 0) return [];

    if (parsed.tags.length > 0) {
      if (
        parsed.tags.length > 1 ||
        !VALID_EMPLOYEE_GRADES.includes(parsed.tags[0].toLowerCase())
      ) {
        return [];
      }
    }

    const qb = this.employees.createQueryBuilder("e");

    if (!scope.actor.isAdmin) {
      qb.andWhere("e.status = :publishedStatus", {
        publishedStatus: "published",
      });
    }
    if (allowedStatuses.length > 0) {
      qb.andWhere("e.status IN (:...statuses)", { statuses: allowedStatuses });
    }
    if (ctx.afterDate) {
      qb.andWhere("e.updatedAt >= :afterDate", { afterDate: ctx.afterDate });
    }
    if (ctx.beforeDate) {
      qb.andWhere("e.updatedAt <= :beforeDate", { beforeDate: ctx.beforeDate });
    }
    if (parsed.tags.length === 1) {
      qb.andWhere("LOWER(e.grade) = :grade", {
        grade: parsed.tags[0].toLowerCase(),
      });
    }
    if (parsed.emp && scope.matchedEmployeeIds.length > 0) {
      qb.andWhere("e.id IN (:...empIds)", { empIds: scope.matchedEmployeeIds });
    }
    if (parsed.inScope && scope.matchedProjectIds.length > 0) {
      qb.andWhere("e.projectId IN (:...projectIds)", {
        projectIds: scope.matchedProjectIds,
      });
    }

    applyKeywordFilter(qb, parsed.keywordTokens, ["e.name", "e.title"]);

    const rows = await qb
      .orderBy("e.updatedAt", "DESC")
      .addOrderBy("e.id", "DESC")
      .take(ctx.perKindLimit)
      .getMany();

    return rows.map((row) => ({
      id: row.id,
      kind: "employee",
      title: row.name,
      snippet: extractFacetedSnippet(row.title || "", parsed.keywordTokens),
      status: row.status,
      updatedAt: toIsoString(row.updatedAt),
      route: searchHref("employees", row.id),
      tags: row.grade ? [row.grade] : [],
      metadata: {
        grade: row.grade,
        ...(row.projectId ? { projectId: row.projectId } : {}),
      },
    }));
  }

  private async searchArtifacts(
    ctx: FacetedExecutionContext,
  ): Promise<FacetedSearchItemDto[]> {
    const { parsed, scope } = ctx;
    if (parsed.emp) return [];

    const allowedStatuses = intersectStatuses(
      parsed.statuses,
      VALID_TASK_STATUSES,
    );
    if (allowedStatuses === null) return [];

    if (parsed.inScope && scope.matchedProjectIds.length === 0) return [];

    const qb = this.artifacts
      .createQueryBuilder("ea")
      .select([
        'ea."id" AS "id"',
        'ea."executionId" AS "executionId"',
        'ea."taskId" AS "taskId"',
        'ea."name" AS "name"',
        'ea."size" AS "size"',
        'ea."sha256" AS "sha256"',
        'ea."createdAt" AS "createdAt"',
        't."name" AS "taskName"',
        't."status" AS "taskStatus"',
        't."projectId" AS "projectId"',
      ]);

    if (scope.actor.isAdmin) {
      qb.leftJoin(Task, "t", "t.id = ea.taskId");
    } else {
      if (scope.actor.userId === null) return [];
      qb.innerJoin(Task, "t", "t.id = ea.taskId")
        .andWhere("t.deletedAt IS NULL")
        .andWhere("t.status <> :deletedStatus", {
          deletedStatus: TaskStatus.DELETED,
        })
        .andWhere("t.ownerUserId IS NOT NULL");

      if (scope.editorProjectIds.length === 0) {
        qb.andWhere("t.ownerUserId = :viewerId", {
          viewerId: scope.actor.userId,
        });
      } else {
        qb.andWhere(
          new Brackets((b) =>
            b
              .where("t.ownerUserId = :viewerId", {
                viewerId: scope.actor.userId,
              })
              .orWhere("t.projectId IN (:...editorProjectIds)", {
                editorProjectIds: scope.editorProjectIds,
              }),
          ),
        );
      }
    }

    if (allowedStatuses.length > 0) {
      qb.andWhere("t.status IN (:...statuses)", { statuses: allowedStatuses });
    }
    if (ctx.afterDate) {
      qb.andWhere("ea.createdAt >= :afterDate", { afterDate: ctx.afterDate });
    }
    if (ctx.beforeDate) {
      qb.andWhere("ea.createdAt <= :beforeDate", {
        beforeDate: ctx.beforeDate,
      });
    }

    parsed.tags.forEach((tag, idx) => {
      const extParam = `artExt_${idx}`;
      const tagParam = `artTag_${idx}`;
      const lower = tag.toLowerCase();
      qb.andWhere(
        `(LOWER(ea.name) LIKE :${extParam} ESCAPE '\\' OR LOWER(:${tagParam}) = ANY(string_to_array(LOWER(COALESCE(t."executorTags", '')), ',')) OR LOWER(:${tagParam}) = ANY(string_to_array(LOWER(COALESCE(t."executorAffinityTags", '')), ',')))`,
        {
          [extParam]: `%.${escapeFacetLikeTerm(lower)}`,
          [tagParam]: lower,
        },
      );
    });

    if (parsed.inScope && scope.matchedProjectIds.length > 0) {
      applyProjectIdFilter(qb, "t.projectId", scope.matchedProjectIds);
    }

    applyKeywordFilter(qb, parsed.keywordTokens, ["ea.name", "t.name"]);

    const rows = await qb
      .orderBy("ea.createdAt", "DESC")
      .addOrderBy("ea.id", "DESC")
      .limit(ctx.perKindLimit)
      .getRawMany<ArtifactJoinedRow>();

    return rows.map((row) => {
      const sizeBytes = Number(row.size) || 0;
      const ext = fileExtensionOf(row.name);
      const snippet = row.taskName
        ? `任务「${row.taskName}」产物（${formatFileSize(sizeBytes)}）`
        : `执行产物（${formatFileSize(sizeBytes)}）`;
      return {
        id: row.id,
        kind: "artifact",
        title: row.name,
        snippet,
        status: row.taskStatus ?? null,
        updatedAt: toIsoString(row.createdAt),
        route: `/tasks/${row.taskId}/executions/${row.executionId}`,
        tags: ext ? [ext] : [],
        metadata: {
          executionId: row.executionId,
          taskId: row.taskId,
          size: sizeBytes,
          ...(row.taskName ? { taskName: row.taskName } : {}),
          ...(row.projectId ? { projectId: row.projectId } : {}),
        },
      };
    });
  }
}

/* ─────────────────────────── 纯内部辅助 ─────────────────────────── */

function resolveSearchActor(user: RequestUser | null | undefined): SearchActor {
  if (!user) return { userId: null, isAdmin: false, ownerTokens: [] };
  if (isApiKeyUser(user)) {
    const uid = resolveViewerUserId(user);
    return {
      userId: uid,
      isAdmin: false,
      ownerTokens: uid !== null ? [String(uid), `user:${uid}`] : [],
    };
  }
  return {
    userId: resolveViewerUserId(user),
    isAdmin: user.role === UserRole.ADMIN,
    ownerTokens: viewerOwnerTokens(user),
  };
}

/**
 * 求请求状态与该域合法值域的交集：
 *  - 未传 `status:` → 返回 `[]`（表示不加状态过滤）；
 *  - 传了 `status:` 且交集为空 → 返回 `null`（调用方短路返回空列表，避免 PG enum 报错）。
 */
function intersectStatuses(
  requested: readonly string[],
  allowed: readonly string[],
): string[] | null {
  if (requested.length === 0) return [];
  const hit = requested.filter((s) => allowed.includes(s));
  return hit.length > 0 ? hit : null;
}

function applyKeywordFilter<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  tokens: readonly string[],
  columns: readonly string[],
): void {
  tokens.forEach((token, idx) => {
    const paramName = `kw_${idx}`;
    const pattern = buildFacetLikePattern(token);
    qb.andWhere(
      new Brackets((b) => {
        columns.forEach((col, colIdx) => {
          const clause = `${col} ILIKE :${paramName} ESCAPE '\\'`;
          if (colIdx === 0) {
            b.where(clause, { [paramName]: pattern });
          } else {
            b.orWhere(clause, { [paramName]: pattern });
          }
        });
      }),
    );
  });
}

function applyProjectIdFilter<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  columnExpr: string,
  projectIds: readonly string[],
): void {
  if (projectIds.includes(DEFAULT_PROJECT_ID)) {
    qb.andWhere(
      new Brackets((b) =>
        b
          .where(`${columnExpr} IN (:...projectIds)`, { projectIds })
          .orWhere(`${columnExpr} IS NULL`),
      ),
    );
  } else {
    qb.andWhere(`${columnExpr} IN (:...projectIds)`, { projectIds });
  }
}

function extractStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim());
}

function dedupeStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function readSessionEmployeeId(
  contextJson: Record<string, unknown> | null | undefined,
): string | null {
  if (!contextJson || typeof contextJson !== "object") return null;
  const direct = contextJson.employeeId;
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  const extra = contextJson.extra;
  if (extra && typeof extra === "object" && !Array.isArray(extra)) {
    const nested = (extra as Record<string, unknown>).employeeId;
    if (typeof nested === "string" && nested.trim()) return nested.trim();
  }
  return null;
}

function toIsoString(raw: Date | string | null | undefined): string {
  if (raw instanceof Date && Number.isFinite(raw.getTime())) {
    return raw.toISOString();
  }
  if (typeof raw === "string" && raw.trim()) {
    const parsed = new Date(raw);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
    return raw;
  }
  return new Date(0).toISOString();
}

function fileExtensionOf(name: string): string {
  const idx = name.lastIndexOf(".");
  if (idx <= 0 || idx === name.length - 1) return "";
  return name.slice(idx + 1).toLowerCase();
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.trunc(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function errorSummary(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
