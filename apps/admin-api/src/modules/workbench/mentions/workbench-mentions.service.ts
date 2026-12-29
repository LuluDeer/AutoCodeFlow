import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  normalizeKbDocSensitivity,
  type KbDocSensitivity,
} from "../../knowledge-base/entities/kb-doc.entity";
import {
  MENTION_UUID_SHAPE_RE,
  WORKBENCH_MENTION_KINDS,
  type ResolveWorkbenchMentionsDto,
  type ResolveWorkbenchMentionsResponseDto,
  type ResolvedWorkbenchMentionItemDto,
  type UnresolvedWorkbenchMentionDto,
  type WorkbenchMentionItemDto,
  type WorkbenchMentionKind,
  type WorkbenchMentionSearchQueryDto,
  type WorkbenchMentionSearchResponseDto,
} from "./dto/workbench-mentions.dto";
import {
  WORKBENCH_MENTION_MAX_REFERENCES,
  buildInsertToken,
  buildReferencedContextBlock,
  clipSingleLine,
  escapeLikePattern,
  formatTimestamp,
  interleaveBuckets,
  parseMentionLimit,
  sanitizeAndBoundSummary,
  stringifyBoundedJson,
} from "./workbench-mentions.format";
import {
  buildWorkbenchMentionDegradation,
  type WorkbenchMentionDegradation,
} from "./workbench-mentions-degradation.util";

interface MentionActor {
  /** `users.id`（PG integer）；null 表示主体身份不可归属，非 ADMIN 必须 fail-closed。 */
  userId: number | null;
  isAdmin: boolean;
}

interface SearchBucketResult {
  kind: WorkbenchMentionKind;
  items: WorkbenchMentionItemDto[];
  degraded: boolean;
  /** 降级时的原始错误（用于结构化降级事实 reason/severity 判定）。 */
  error?: unknown;
}

interface ParamBag {
  values: unknown[];
  add(value: unknown): string;
}

function createParamBag(): ParamBag {
  const values: unknown[] = [];
  return {
    values,
    add(value: unknown): string {
      values.push(value);
      return `$${values.length}`;
    },
  };
}

function resolveActor(user: RequestUser | undefined): MentionActor {
  if (!user) return { userId: null, isAdmin: false };
  if (isApiKeyUser(user)) {
    const id = Number(user.userId);
    return {
      userId: Number.isInteger(id) && id > 0 ? id : null,
      isAdmin: false,
    };
  }
  const id = Number(user.id);
  return {
    userId: Number.isInteger(id) && id > 0 ? id : null,
    isAdmin: user.role === UserRole.ADMIN,
  };
}

/**
 * 工作台统一 `@` 业务实体引用检索与上下文解析服务（零迁移、纯只读聚合）。
 *
 * 覆盖 5 类高频业务实体：task / execution / kb / preset / employee。
 * - `search`: 跨实体快速轻量检索，严格按用户角色与资源可见性过滤，单路失败降级不报错。
 * - `resolve`: 批量把最多 5 条引用解析为脱敏且有界（单条 ≤ 1200 字）的 `<referenced_context>` 块。
 */
@Injectable()
export class WorkbenchMentionsService {
  private readonly logger = new Logger(WorkbenchMentionsService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  async search(
    user: RequestUser | undefined,
    query: WorkbenchMentionSearchQueryDto,
  ): Promise<WorkbenchMentionSearchResponseDto> {
    const actor = resolveActor(user);
    if (!actor.isAdmin && actor.userId === null) {
      return { items: [], degradedKinds: [], degradations: [] };
    }

    const kind = query.kind ?? "all";
    const keyword = (query.q ?? "").trim().slice(0, 120);
    const likePattern = keyword ? `%${escapeLikePattern(keyword)}%` : null;
    const limit = parseMentionLimit(query.limit);

    const targetKinds: readonly WorkbenchMentionKind[] =
      kind === "all" ? WORKBENCH_MENTION_KINDS : [kind];

    const projectIds =
      !actor.isAdmin && targetKinds.includes("kb")
        ? await this.loadMemberProjectIds(actor.userId!)
        : [];

    const buckets = await Promise.all(
      targetKinds.map((k) =>
        this.searchSingleKind(k, actor, projectIds, likePattern, limit),
      ),
    );

    const degradedBuckets = buckets.filter((b) => b.degraded);
    const degradedKinds = degradedBuckets.map((b) => b.kind);
    const degradations: WorkbenchMentionDegradation[] = degradedBuckets.map(
      (b) => buildWorkbenchMentionDegradation(b.kind, b.error),
    );

    const items =
      targetKinds.length === 1
        ? buckets[0].items.slice(0, limit)
        : interleaveBuckets(
            buckets.map((b) => b.items),
            limit,
          );

    return { items, degradedKinds, degradations };
  }

  async resolve(
    user: RequestUser | undefined,
    dto: ResolveWorkbenchMentionsDto,
  ): Promise<ResolveWorkbenchMentionsResponseDto> {
    const actor = resolveActor(user);
    const rawRefs = Array.isArray(dto.references) ? dto.references : [];

    // 去重并施加服务端硬上限（≤ 5 条）
    const deduped: Array<{ kind: WorkbenchMentionKind; id: string }> = [];
    const seen = new Set<string>();
    for (const ref of rawRefs) {
      if (deduped.length >= WORKBENCH_MENTION_MAX_REFERENCES) break;
      const key = `${ref.kind}:${ref.id.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push({ kind: ref.kind, id: ref.id });
    }

    if (deduped.length === 0) {
      return { contextBlock: "", items: [], unresolved: [] };
    }
    if (!actor.isAdmin && actor.userId === null) {
      return {
        contextBlock: "",
        items: [],
        unresolved: deduped.map((r) => ({
          kind: r.kind,
          id: r.id,
          reason: "not_found_or_forbidden" as const,
        })),
      };
    }

    const needsKb = deduped.some((r) => r.kind === "kb");
    const projectIds =
      !actor.isAdmin && needsKb
        ? await this.loadMemberProjectIds(actor.userId!)
        : [];

    const settled = await Promise.all(
      deduped.map(async (ref) => {
        if (!MENTION_UUID_SHAPE_RE.test(ref.id)) {
          return {
            ok: false as const,
            unresolved: {
              kind: ref.kind,
              id: ref.id,
              reason: "not_found_or_forbidden" as const,
            },
          };
        }
        try {
          const item = await this.resolveSingleRef(
            ref.kind,
            ref.id,
            actor,
            projectIds,
          );
          if (!item) {
            return {
              ok: false as const,
              unresolved: {
                kind: ref.kind,
                id: ref.id,
                reason: "not_found_or_forbidden" as const,
              },
            };
          }
          return { ok: true as const, item };
        } catch (err) {
          this.logger.warn(
            `Workbench mention resolve failed [${ref.kind}/${ref.id}]: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
          return {
            ok: false as const,
            unresolved: {
              kind: ref.kind,
              id: ref.id,
              reason: "query_failed" as const,
            },
          };
        }
      }),
    );

    const items: ResolvedWorkbenchMentionItemDto[] = [];
    const unresolved: UnresolvedWorkbenchMentionDto[] = [];
    for (const entry of settled) {
      if (entry.ok) items.push(entry.item);
      else unresolved.push(entry.unresolved);
    }

    return {
      contextBlock: buildReferencedContextBlock(items),
      items,
      unresolved,
    };
  }

  // ── 内部：单路检索（带隔离降级）──────────────────────────────────────

  private async searchSingleKind(
    kind: WorkbenchMentionKind,
    actor: MentionActor,
    projectIds: string[],
    likePattern: string | null,
    limit: number,
  ): Promise<SearchBucketResult> {
    try {
      let items: WorkbenchMentionItemDto[];
      switch (kind) {
        case "task":
          items = await this.searchTasks(actor, likePattern, limit);
          break;
        case "execution":
          items = await this.searchExecutions(actor, likePattern, limit);
          break;
        case "kb":
          items = await this.searchKbDocs(
            actor,
            projectIds,
            likePattern,
            limit,
          );
          break;
        case "preset":
          items = await this.searchPresets(actor, likePattern, limit);
          break;
        case "employee":
          items = await this.searchEmployees(actor, likePattern, limit);
          break;
      }
      return { kind, items, degraded: false };
    } catch (err) {
      this.logger.warn(
        `Workbench mention search degraded [${kind}]: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { kind, items: [], degraded: true, error: err };
    }
  }

  private async loadMemberProjectIds(userId: number): Promise<string[]> {
    try {
      const rows = (await this.dataSource.query(
        `SELECT "projectId" FROM "project_members" WHERE "userId" = $1`,
        [userId],
      )) as Array<{ projectId?: string }>;
      return rows
        .map((r) => r.projectId)
        .filter((id): id is string => typeof id === "string" && id.length > 0);
    } catch (err) {
      this.logger.warn(
        `Failed to load project memberships for user ${userId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  private async searchTasks(
    actor: MentionActor,
    likePattern: string | null,
    limit: number,
  ): Promise<WorkbenchMentionItemDto[]> {
    const bag = createParamBag();
    const where = [`"deletedAt" IS NULL`, `status <> 'deleted'`];
    if (!actor.isAdmin) {
      where.push(`"ownerUserId" = ${bag.add(actor.userId!)}`);
    }
    if (likePattern) {
      const kw = bag.add(likePattern);
      where.push(
        `(name ILIKE ${kw} ESCAPE '\\' OR COALESCE(description, '') ILIKE ${kw} ESCAPE '\\' OR id::text ILIKE ${kw} ESCAPE '\\')`,
      );
    }
    const lim = bag.add(limit);
    const rows = (await this.dataSource.query(
      `SELECT id, name, description, status, "triggerType", runtime
       FROM "tasks"
       WHERE ${where.join(" AND ")}
       ORDER BY "updatedAt" DESC, id DESC
       LIMIT ${lim}`,
      bag.values,
    )) as Array<{
      id: string;
      name: string;
      description: string | null;
      status: string;
      triggerType: string;
      runtime: string;
    }>;

    return rows.map((row) => ({
      kind: "task",
      id: row.id,
      label: row.name,
      subtitle:
        clipSingleLine(row.description) ??
        `${row.runtime} · ${row.triggerType}`,
      badge: row.status ?? null,
      insertToken: buildInsertToken("task", row.id, row.name),
    }));
  }

  private async searchExecutions(
    actor: MentionActor,
    likePattern: string | null,
    limit: number,
  ): Promise<WorkbenchMentionItemDto[]> {
    const bag = createParamBag();
    const where: string[] = [];
    let fromClause = `FROM "task_executions" e`;
    if (!actor.isAdmin) {
      fromClause = `FROM "task_executions" e INNER JOIN "tasks" t ON t.id = e."taskId"`;
      where.push(`t."deletedAt" IS NULL`);
      where.push(`t.status <> 'deleted'`);
      where.push(`t."ownerUserId" = ${bag.add(actor.userId!)}`);
    }
    if (likePattern) {
      const kw = bag.add(likePattern);
      where.push(
        `(e."taskName" ILIKE ${kw} ESCAPE '\\' OR e.id::text ILIKE ${kw} ESCAPE '\\' OR e.status::text ILIKE ${kw} ESCAPE '\\' OR COALESCE(e."failureReason", '') ILIKE ${kw} ESCAPE '\\')`,
      );
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const lim = bag.add(limit);
    const rows = (await this.dataSource.query(
      `SELECT e.id, e."taskName", e.status, e."failureReason", e.duration, e."createdAt"
       ${fromClause}
       ${whereSql}
       ORDER BY e."createdAt" DESC, e.id DESC
       LIMIT ${lim}`,
      bag.values,
    )) as Array<{
      id: string;
      taskName: string;
      status: string;
      failureReason: string | null;
      duration: number | null;
      createdAt: Date | string | null;
    }>;

    return rows.map((row) => {
      const shortId = row.id.slice(0, 8);
      const parts = [
        row.failureReason || null,
        typeof row.duration === "number" ? `${row.duration}ms` : null,
        formatTimestamp(row.createdAt)?.slice(0, 16).replace("T", " ") ?? null,
      ].filter(Boolean);
      return {
        kind: "execution",
        id: row.id,
        label: `${row.taskName} #${shortId}`,
        subtitle: parts.length > 0 ? parts.join(" · ") : row.status,
        badge: row.status ?? null,
        insertToken: buildInsertToken("execution", row.id, row.taskName),
      };
    });
  }

  private async searchKbDocs(
    actor: MentionActor,
    projectIds: string[],
    likePattern: string | null,
    limit: number,
  ): Promise<WorkbenchMentionItemDto[]> {
    const bag = createParamBag();
    const where = [`"archivedAt" IS NULL`];
    if (!actor.isAdmin) {
      const uid = bag.add(actor.userId!);
      const acl = bag.add(JSON.stringify([actor.userId!]));
      const visBranches = [
        `visibility = 'authenticated'`,
        `"ownerUserId" = ${uid}`,
        `"aclUserIds" @> CAST(${acl} AS jsonb)`,
      ];
      if (projectIds.length > 0) {
        const pids = bag.add(projectIds);
        visBranches.push(
          `(visibility = 'project' AND "projectId" = ANY(${pids}::uuid[]))`,
        );
      }
      where.push(`(${visBranches.join(" OR ")})`);
    }
    if (likePattern) {
      const kw = bag.add(likePattern);
      where.push(
        `(title ILIKE ${kw} ESCAPE '\\' OR COALESCE(folder, '') ILIKE ${kw} ESCAPE '\\' OR content ILIKE ${kw} ESCAPE '\\')`,
      );
    }
    const lim = bag.add(limit);
    const rows = (await this.dataSource.query(
      `SELECT id, title, folder, visibility, sensitivity, tags
       FROM "kb_docs"
       WHERE ${where.join(" AND ")}
       ORDER BY "updatedAt" DESC, id DESC
       LIMIT ${lim}`,
      bag.values,
    )) as Array<{
      id: string;
      title: string;
      folder: string;
      visibility: string;
      sensitivity: KbDocSensitivity | null;
      tags: unknown;
    }>;

    return rows.map((row) => {
      const tagPreview =
        Array.isArray(row.tags) && row.tags.length > 0
          ? row.tags.slice(0, 3).map(String).join(", ")
          : null;
      return {
        kind: "kb",
        id: row.id,
        label: row.title,
        subtitle: clipSingleLine(row.folder) ?? tagPreview ?? row.visibility,
        badge: normalizeKbDocSensitivity(row.sensitivity),
        insertToken: buildInsertToken("kb", row.id, row.title),
      };
    });
  }

  private async searchPresets(
    actor: MentionActor,
    likePattern: string | null,
    limit: number,
  ): Promise<WorkbenchMentionItemDto[]> {
    const bag = createParamBag();
    const where: string[] = [];
    if (!actor.isAdmin) {
      where.push(
        `(visibility = 'team' OR "ownerUserId" = ${bag.add(actor.userId!)})`,
      );
    }
    if (likePattern) {
      const kw = bag.add(likePattern);
      where.push(
        `(name ILIKE ${kw} ESCAPE '\\' OR COALESCE(description, '') ILIKE ${kw} ESCAPE '\\')`,
      );
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const lim = bag.add(limit);
    const rows = (await this.dataSource.query(
      `SELECT id, name, description, "targetKind", visibility
       FROM "run_presets"
       ${whereSql}
       ORDER BY "updatedAt" DESC, id DESC
       LIMIT ${lim}`,
      bag.values,
    )) as Array<{
      id: string;
      name: string;
      description: string | null;
      targetKind: string;
      visibility: string;
    }>;

    return rows.map((row) => ({
      kind: "preset",
      id: row.id,
      label: row.name,
      subtitle:
        clipSingleLine(row.description) ??
        `${row.targetKind} · ${row.visibility}`,
      badge: row.targetKind ?? null,
      insertToken: buildInsertToken("preset", row.id, row.name),
    }));
  }

  private async searchEmployees(
    actor: MentionActor,
    likePattern: string | null,
    limit: number,
  ): Promise<WorkbenchMentionItemDto[]> {
    const bag = createParamBag();
    const where: string[] = [];
    let selectGranted = `false AS granted`;
    let orderBy = `e.updated_at DESC, e.id DESC`;

    if (actor.isAdmin) {
      where.push(`e.status <> 'archived'`);
    } else {
      where.push(`e.status = 'published'`);
      const uid = bag.add(actor.userId!);
      selectGranted = `EXISTS (
        SELECT 1 FROM "employee_grant" g
        WHERE g.employee_id = e.id
          AND g.principal_kind = 'user'
          AND g.user_id = ${uid}
          AND g.status = 'active'
          AND (g.expiry_at IS NULL OR g.expiry_at > NOW())
      ) AS granted`;
      orderBy = `granted DESC, e.updated_at DESC, e.id DESC`;
    }

    if (likePattern) {
      const kw = bag.add(likePattern);
      where.push(
        `(e.name ILIKE ${kw} ESCAPE '\\' OR COALESCE(e.title, '') ILIKE ${kw} ESCAPE '\\')`,
      );
    }
    const lim = bag.add(limit);
    const rows = (await this.dataSource.query(
      `SELECT e.id, e.name, e.title, e.grade, e.status, ${selectGranted}
       FROM "employee" e
       WHERE ${where.join(" AND ")}
       ORDER BY ${orderBy}
       LIMIT ${lim}`,
      bag.values,
    )) as Array<{
      id: string;
      name: string;
      title: string | null;
      grade: string;
      status: string;
      granted: boolean;
    }>;

    return rows.map((row) => ({
      kind: "employee",
      id: row.id,
      label: row.name,
      subtitle: clipSingleLine(row.title) ?? row.grade,
      badge: row.granted ? "granted" : (row.grade ?? row.status ?? null),
      insertToken: buildInsertToken("employee", row.id, row.name),
    }));
  }

  // ── 内部：单条实体上下文解析（权限过滤 + 脱敏 + ≤ 1200 字截断）────────

  private async resolveSingleRef(
    kind: WorkbenchMentionKind,
    id: string,
    actor: MentionActor,
    projectIds: string[],
  ): Promise<ResolvedWorkbenchMentionItemDto | null> {
    switch (kind) {
      case "task":
        return this.resolveTask(id, actor);
      case "execution":
        return this.resolveExecution(id, actor);
      case "kb":
        return this.resolveKbDoc(id, actor, projectIds);
      case "preset":
        return this.resolvePreset(id, actor);
      case "employee":
        return this.resolveEmployee(id, actor);
    }
  }

  private async resolveTask(
    id: string,
    actor: MentionActor,
  ): Promise<ResolvedWorkbenchMentionItemDto | null> {
    const bag = createParamBag();
    const where = [
      `id = ${bag.add(id)}`,
      `"deletedAt" IS NULL`,
      `status <> 'deleted'`,
    ];
    if (!actor.isAdmin) {
      where.push(`"ownerUserId" = ${bag.add(actor.userId!)}`);
    }
    const rows = (await this.dataSource.query(
      `SELECT id, name, description, status, "triggerType", "cronExpression", runtime, entrypoint, runbook, "updatedAt"
       FROM "tasks"
       WHERE ${where.join(" AND ")}
       LIMIT 1`,
      bag.values,
    )) as Array<{
      id: string;
      name: string;
      description: string | null;
      status: string;
      triggerType: string;
      cronExpression: string | null;
      runtime: string;
      entrypoint: string | null;
      runbook: string | null;
      updatedAt: Date | string | null;
    }>;
    const row = rows[0];
    if (!row) return null;

    const lines = [
      `任务名称: ${row.name}`,
      `状态: ${row.status} | 运行时: ${row.runtime} | 触发方式: ${row.triggerType}${row.cronExpression ? ` (${row.cronExpression})` : ""}`,
      row.entrypoint ? `入口: ${row.entrypoint}` : null,
      row.description ? `描述: ${row.description}` : null,
      row.runbook ? `运行手册:\n${row.runbook}` : null,
      formatTimestamp(row.updatedAt)
        ? `更新时间: ${formatTimestamp(row.updatedAt)}`
        : null,
    ].filter(Boolean);

    const bounded = sanitizeAndBoundSummary(lines.join("\n"));
    return {
      kind: "task",
      id: row.id,
      label: row.name,
      insertToken: buildInsertToken("task", row.id, row.name),
      ...bounded,
    };
  }

  private async resolveExecution(
    id: string,
    actor: MentionActor,
  ): Promise<ResolvedWorkbenchMentionItemDto | null> {
    const bag = createParamBag();
    const where = [`e.id = ${bag.add(id)}`];
    let fromClause = `FROM "task_executions" e`;
    if (!actor.isAdmin) {
      fromClause = `FROM "task_executions" e INNER JOIN "tasks" t ON t.id = e."taskId"`;
      where.push(`t."deletedAt" IS NULL`);
      where.push(`t.status <> 'deleted'`);
      where.push(`t."ownerUserId" = ${bag.add(actor.userId!)}`);
    }
    const rows = (await this.dataSource.query(
      `SELECT e.id, e."taskId", e."taskName", e.status, e."failureReason", e."exitCode",
              e.duration, e."startTime", e."endTime", e."errorMessage", e."aiAnalysis",
              e.logs, e.result, e."triggerType", e."createdAt"
       ${fromClause}
       WHERE ${where.join(" AND ")}
       LIMIT 1`,
      bag.values,
    )) as Array<{
      id: string;
      taskId: string;
      taskName: string;
      status: string;
      failureReason: string | null;
      exitCode: number | null;
      duration: number | null;
      startTime: Date | string | null;
      endTime: Date | string | null;
      errorMessage: string | null;
      aiAnalysis: string | null;
      logs: string | null;
      result: unknown;
      triggerType: string | null;
      createdAt: Date | string | null;
    }>;
    const row = rows[0];
    if (!row) return null;

    const shortId = row.id.slice(0, 8);
    const label = `${row.taskName} #${shortId}`;
    const resultPreview = stringifyBoundedJson(row.result, 300);
    const trimmedLogs = typeof row.logs === "string" ? row.logs.trim() : "";
    const logPreTruncated = trimmedLogs.length > 1000;
    const logTail =
      trimmedLogs.length > 0
        ? logPreTruncated
          ? `…${trimmedLogs.slice(-999)}`
          : trimmedLogs
        : null;

    const lines = [
      `执行记录: ${label} (taskId=${row.taskId})`,
      `状态: ${row.status}${row.exitCode !== null && row.exitCode !== undefined ? ` | 退出码: ${row.exitCode}` : ""}${typeof row.duration === "number" ? ` | 耗时: ${row.duration}ms` : ""}${row.triggerType ? ` | 触发: ${row.triggerType}` : ""}`,
      row.failureReason ? `失败分类: ${row.failureReason}` : null,
      row.errorMessage ? `错误信息: ${row.errorMessage}` : null,
      row.aiAnalysis ? `分析摘要: ${row.aiAnalysis}` : null,
      resultPreview ? `输出快照: ${resultPreview}` : null,
      logTail ? `日志尾部:\n${logTail}` : null,
      formatTimestamp(row.startTime ?? row.createdAt)
        ? `开始时间: ${formatTimestamp(row.startTime ?? row.createdAt)}`
        : null,
    ].filter(Boolean);

    const bounded = sanitizeAndBoundSummary(lines.join("\n"));
    return {
      kind: "execution",
      id: row.id,
      label,
      insertToken: buildInsertToken("execution", row.id, row.taskName),
      summary: bounded.summary,
      truncated: bounded.truncated || logPreTruncated,
      redacted: bounded.redacted,
    };
  }

  private async resolveKbDoc(
    id: string,
    actor: MentionActor,
    projectIds: string[],
  ): Promise<ResolvedWorkbenchMentionItemDto | null> {
    const bag = createParamBag();
    const where = [`id = ${bag.add(id)}`, `"archivedAt" IS NULL`];
    if (!actor.isAdmin) {
      const uid = bag.add(actor.userId!);
      const acl = bag.add(JSON.stringify([actor.userId!]));
      const visBranches = [
        `visibility = 'authenticated'`,
        `"ownerUserId" = ${uid}`,
        `"aclUserIds" @> CAST(${acl} AS jsonb)`,
      ];
      if (projectIds.length > 0) {
        const pids = bag.add(projectIds);
        visBranches.push(
          `(visibility = 'project' AND "projectId" = ANY(${pids}::uuid[]))`,
        );
      }
      where.push(`(${visBranches.join(" OR ")})`);
    }
    const rows = (await this.dataSource.query(
      `SELECT id, title, content, folder, tags, visibility, sensitivity, version, "updatedAt"
       FROM "kb_docs"
       WHERE ${where.join(" AND ")}
       LIMIT 1`,
      bag.values,
    )) as Array<{
      id: string;
      title: string;
      content: string;
      folder: string;
      tags: unknown;
      visibility: string;
      sensitivity: KbDocSensitivity | null;
      version: number;
      updatedAt: Date | string | null;
    }>;
    const row = rows[0];
    if (!row) return null;

    const sensitivity = normalizeKbDocSensitivity(row.sensitivity);
    const tagList =
      Array.isArray(row.tags) && row.tags.length > 0
        ? row.tags.map(String).join(", ")
        : null;

    const lines = [
      sensitivity === "confidential"
        ? "[机密文档：仅限当前组织内部上下文参考，禁止对外复述或外发]"
        : null,
      `知识库文档: ${row.title} (v${row.version})`,
      `敏感级: ${sensitivity}${row.folder ? ` | 目录: ${row.folder}` : ""}${tagList ? ` | 标签: ${tagList}` : ""}`,
      row.content ? `正文摘录:\n${row.content}` : null,
    ].filter(Boolean);

    const bounded = sanitizeAndBoundSummary(lines.join("\n"));
    return {
      kind: "kb",
      id: row.id,
      label: row.title,
      insertToken: buildInsertToken("kb", row.id, row.title),
      ...bounded,
    };
  }

  private async resolvePreset(
    id: string,
    actor: MentionActor,
  ): Promise<ResolvedWorkbenchMentionItemDto | null> {
    const bag = createParamBag();
    const where = [`id = ${bag.add(id)}`];
    if (!actor.isAdmin) {
      where.push(
        `(visibility = 'team' OR "ownerUserId" = ${bag.add(actor.userId!)})`,
      );
    }
    const rows = (await this.dataSource.query(
      `SELECT id, name, description, "targetKind", "targetId", "paramsSchema", values, visibility, "updatedAt"
       FROM "run_presets"
       WHERE ${where.join(" AND ")}
       LIMIT 1`,
      bag.values,
    )) as Array<{
      id: string;
      name: string;
      description: string | null;
      targetKind: string;
      targetId: string;
      paramsSchema: unknown;
      values: unknown;
      visibility: string;
      updatedAt: Date | string | null;
    }>;
    const row = rows[0];
    if (!row) return null;

    const schemaNames = Array.isArray(row.paramsSchema)
      ? row.paramsSchema
          .map((item) =>
            item && typeof item === "object" && "name" in item
              ? String((item as { name: unknown }).name)
              : null,
          )
          .filter(Boolean)
          .join(", ")
      : null;
    const valuesPreview = stringifyBoundedJson(row.values, 400);

    const lines = [
      `运行预设: ${row.name}`,
      `目标类型: ${row.targetKind} (targetId=${row.targetId}) | 可见性: ${row.visibility}`,
      row.description ? `说明: ${row.description}` : null,
      schemaNames ? `参数字段: ${schemaNames}` : null,
      valuesPreview ? `默认值快照: ${valuesPreview}` : null,
    ].filter(Boolean);

    const bounded = sanitizeAndBoundSummary(lines.join("\n"));
    return {
      kind: "preset",
      id: row.id,
      label: row.name,
      insertToken: buildInsertToken("preset", row.id, row.name),
      ...bounded,
    };
  }

  private async resolveEmployee(
    id: string,
    actor: MentionActor,
  ): Promise<ResolvedWorkbenchMentionItemDto | null> {
    const bag = createParamBag();
    const where = [`e.id = ${bag.add(id)}`];
    let selectGranted = `true AS granted`;
    if (actor.isAdmin) {
      where.push(`e.status <> 'archived'`);
    } else {
      where.push(`e.status = 'published'`);
      const uid = bag.add(actor.userId!);
      selectGranted = `EXISTS (
        SELECT 1 FROM "employee_grant" g
        WHERE g.employee_id = e.id
          AND g.principal_kind = 'user'
          AND g.user_id = ${uid}
          AND g.status = 'active'
          AND (g.expiry_at IS NULL OR g.expiry_at > NOW())
      ) AS granted`;
    }
    const rows = (await this.dataSource.query(
      `SELECT e.id, e.name, e.title, e.grade, e.status,
              v.version AS "versionNumber",
              v.persona_prompt AS "personaPrompt",
              v.capability_set AS "capabilitySet",
              ${selectGranted}
       FROM "employee" e
       LEFT JOIN "employee_version" v ON v.id = e.current_version_id
       WHERE ${where.join(" AND ")}
       LIMIT 1`,
      bag.values,
    )) as Array<{
      id: string;
      name: string;
      title: string | null;
      grade: string;
      status: string;
      versionNumber: number | null;
      personaPrompt: string | null;
      capabilitySet: unknown;
      granted: boolean;
    }>;
    const row = rows[0];
    if (!row) return null;

    const capabilities =
      Array.isArray(row.capabilitySet) && row.capabilitySet.length > 0
        ? row.capabilitySet.map(String).join(", ")
        : null;

    const lines = [
      `数字员工: ${row.name}${row.title ? ` (${row.title})` : ""}`,
      `级别: ${row.grade} | 状态: ${row.status}${row.versionNumber ? ` | 版本: v${row.versionNumber}` : ""}${actor.isAdmin ? "" : ` | 授权: ${row.granted ? "已授权" : "目录公开"}`}`,
      capabilities ? `能力域: ${capabilities}` : null,
      // persona_prompt 仅向管理员或持有效授权用户透出摘要，避免未授权读取完整提示词
      (actor.isAdmin || row.granted) && row.personaPrompt
        ? `岗位说明:\n${row.personaPrompt}`
        : null,
    ].filter(Boolean);

    const bounded = sanitizeAndBoundSummary(lines.join("\n"));
    return {
      kind: "employee",
      id: row.id,
      label: row.name,
      insertToken: buildInsertToken("employee", row.id, row.name),
      ...bounded,
    };
  }
}
