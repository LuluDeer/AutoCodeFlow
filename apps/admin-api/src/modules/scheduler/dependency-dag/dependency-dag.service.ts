// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1521 > 900、assembleGraph@L1091 函数体 623 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import { DataSource } from "typeorm";
import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { DEFAULT_PROJECT_ID } from "../../project/project.entity";
import { TaskStatus } from "../../task/entities/task.entity";
import { resolveTaskLogReadActor } from "../../task/task-log-read-scope.util";
import {
  BlastRadiusSimulationResult,
  DEFAULT_BLAST_RADIUS_MAX_DEPTH,
  DependencyEdgeRelation,
  DependencyGraph,
  DependencyGraphEdge,
  DependencyGraphNode,
  DependencyNodeKind,
  MAX_BLAST_RADIUS_MAX_DEPTH,
  MIN_BLAST_RADIUS_MAX_DEPTH,
  analyzeDependencyGraph,
  matchesTopicPattern,
  simulateNodeBlastRadius,
} from "./dependency-dag.util";
import {
  DependencyDagGraphQueryDto,
  DependencyDagGraphResponseDto,
  InlineDependencyGraphDto,
  SimulateBlastRadiusDto,
} from "./dto/dependency-dag.dto";

/** Hard row cap per source table to bound single-request latency and memory. */
const MAX_SOURCE_ROWS = 2000;

interface RawTaskRow {
  id: string;
  name: string;
  status: string;
  triggerType: string | null;
  cronExpression: string | null;
  fixedRate: number | null;
  dependencies: Record<string, unknown> | null;
  runOnUpstreamFailure: boolean | null;
  executorId: string | null;
  executorGroup: string | null;
  executorAppName: string | null;
  projectId: string | null;
  ownerUserId: number | null;
  params: Record<string, unknown> | null;
}

interface RawInboundTriggerRow {
  id: string;
  project_id: string | null;
  name: string;
  source_type: string;
  target_kind: string;
  target_id: string;
  session_strategy: string | null;
  enabled: boolean;
  created_by: number | null;
}

interface RawTopicSubscriptionRow {
  id: string;
  name: string;
  project_id: string | null;
  topic_pattern: string;
  target_kind: string;
  target_id: string;
  session_strategy: string | null;
  max_cascade_depth: number | null;
  cooldown_sec: number | null;
  enabled: boolean;
  match_count: number | null;
  created_by: number | null;
}

interface RawBriefingScheduleRow {
  id: string;
  name: string;
  digest_kind: string;
  enabled: boolean;
  cron_expr: string;
  timezone: string;
  window_hours: number;
  project_id: string | null;
  delivery_channel: string;
  last_status: string | null;
  created_by: number | null;
}

interface RawOrchestrationGraphRow {
  id: string;
  name: string;
  version: number;
  owner_employee_id: string;
  spec: Record<string, unknown> | null;
  status: string;
  created_by: number | null;
}

interface RawOrchestrationNodeRow {
  id: string;
  graph_id: string;
  node_key: string;
  node_type: string;
  config: Record<string, unknown> | null;
}

interface RawEmployeeRow {
  id: string;
  name: string;
  project_id: string | null;
  status: string;
}

interface RawExecutorRow {
  id: string;
  appName: string;
  address: string;
  status: string;
  offlineReason: string | null;
  dispatchMode: string | null;
  groupName: string | null;
  runningTaskCount: number | null;
  maxConcurrentTasks: number | null;
  projectId: string | null;
}

interface RawCredentialRow {
  id: string;
  userId: number;
  providerKey: string;
  label: string;
  kind: string;
  expiresAt: Date | string | null;
  refreshState: string | null;
  revokedAt: Date | string | null;
}

interface RawEnvBindingRow {
  employee_id: string;
  env_key: string;
  credential_id: string;
  enabled: boolean;
}

interface RawCredentialGrantRow {
  id: string;
  credentialId: string;
  subjectKind: string;
  subjectId: string;
  expiresAt: Date | string | null;
  revokedAt: Date | string | null;
}

interface SafeQueryOutcome<T> {
  rows: T[];
  degraded: boolean;
}

function makeNodeId(kind: DependencyNodeKind, entityId: string): string {
  return `${kind}:${entityId}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toDateOrNull(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function deriveCredentialStatus(row: RawCredentialRow, now: Date): string {
  if (toDateOrNull(row.revokedAt)) return "revoked";
  const expiresAt = toDateOrNull(row.expiresAt);
  if (expiresAt && expiresAt.getTime() <= now.getTime()) return "expired";
  if (row.refreshState === "failed") return "refresh_failed";
  return "active";
}

function extractPublishedTopicsFromObject(
  obj: Record<string, unknown> | null | undefined,
): string[] {
  if (!isPlainObject(obj)) return [];
  const topics = new Set<string>();
  const singleKeys = [
    "publishTopic",
    "publish_topic",
    "emitTopic",
    "emit_topic",
    "eventTopic",
    "event_topic",
    "topic",
  ];
  for (const key of singleKeys) {
    const val = asNonEmptyString(obj[key]);
    if (val) topics.add(val);
  }
  const arrayKeys = ["publishTopics", "publish_topics", "topics"];
  for (const key of arrayKeys) {
    const arr = obj[key];
    if (Array.isArray(arr)) {
      for (const item of arr) {
        const val = asNonEmptyString(item);
        if (val) topics.add(val);
      }
    }
  }
  return [...topics];
}

function extractCredentialIdsFromObject(
  obj: Record<string, unknown> | null | undefined,
): string[] {
  if (!isPlainObject(obj)) return [];
  const ids = new Set<string>();
  for (const key of ["credentialId", "credential_id"]) {
    const val = asNonEmptyString(obj[key]);
    if (val && isUuidShape(val)) ids.add(val);
  }
  for (const key of ["credentialIds", "credential_ids"]) {
    const arr = obj[key];
    if (Array.isArray(arr)) {
      for (const item of arr) {
        const val = asNonEmptyString(item);
        if (val && isUuidShape(val)) ids.add(val);
      }
    }
  }
  return [...ids];
}

/**
 * Recognizes PostgreSQL missing table / missing column errors so optional or
 * unmigrated tables fail-open cleanly into `degradedSources`.
 */
export function isMissingTableOrColumnError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as {
    code?: unknown;
    message?: unknown;
    driverError?: { code?: unknown; message?: unknown };
  };
  const code =
    typeof record.code === "string"
      ? record.code
      : typeof record.driverError?.code === "string"
        ? record.driverError.code
        : "";
  // PostgreSQL SQLSTATE 42P01 (undefined_table) / 42703 (undefined_column)
  if (code === "42P01" || code === "42703") {
    return true;
  }
  const msg =
    typeof record.message === "string"
      ? record.message
      : typeof record.driverError?.message === "string"
        ? record.driverError.message
        : "";
  return /relation\s+["']?[\w.]+["']?\s+does not exist|no such table|undefined table|column\s+["']?[\w.]+["']?\s+does not exist/i.test(
    msg,
  );
}

/**
 * Cross-Task Dependency & Trigger Graph Analyzer Service (Zero Migration, Strictly Read-Only).
 *
 * Security & Safety Invariants:
 * 1. All database queries are strictly read-only parameterized SQL (`SELECT`).
 * 2. Secret/credential payload columns (`tasks."secrets"`, `tasks."webhookSecret"`,
 *    `agent_inbound_triggers."secret_encrypted"`, `briefing_schedules."delivery_target"`,
 *    `executors."tokenHash"`, `user_credentials."payloadEnc"`) are NEVER queried.
 * 3. ADMIN sees full fleet (or requested `projectId`); non-admin USER is scoped to
 *    accessible project memberships plus owned resources, and only their own credentials.
 * 4. Every source table fails-open independently on PostgreSQL `42P01` (missing table),
 *    recording the table name in `degradedSources[]`.
 */
@Injectable()
export class DependencyDagService {
  private readonly logger = new Logger(DependencyDagService.name);

  constructor(@Optional() private readonly dataSource?: DataSource) {}

  async getGraph(
    user: RequestUser | null | undefined,
    query?: DependencyDagGraphQueryDto,
    now: Date = new Date(),
  ): Promise<DependencyDagGraphResponseDto> {
    const actor = resolveTaskLogReadActor(user);
    if (!actor) {
      throw new UnauthorizedException("Authentication required");
    }

    const projectId = this.normalizeOptionalProjectId(query?.projectId);
    const { graph, degradedSources } = await this.buildLiveGraph(
      {
        actorId: actor.id,
        isAdmin: actor.isAdmin,
        projectId,
      },
      now,
    );

    const analysis = analyzeDependencyGraph(graph);

    return {
      nodes: graph.nodes,
      edges: graph.edges,
      cycles: analysis.cycles,
      orphans: analysis.orphans,
      spofs: analysis.spofs,
      stats: analysis.stats,
      degradedSources,
      generatedAt: now.toISOString(),
    };
  }

  async simulateBlastRadius(
    user: RequestUser | null | undefined,
    dto: SimulateBlastRadiusDto,
    now: Date = new Date(),
  ): Promise<BlastRadiusSimulationResult> {
    const actor = resolveTaskLogReadActor(user);
    if (!actor) {
      throw new UnauthorizedException("Authentication required");
    }

    const targetNodeId = asNonEmptyString(dto?.targetNodeId);
    if (!targetNodeId) {
      throw new BadRequestException("targetNodeId must be a non-empty string");
    }

    let maxDepth = DEFAULT_BLAST_RADIUS_MAX_DEPTH;
    if (dto?.maxDepth !== undefined && dto?.maxDepth !== null) {
      if (
        typeof dto.maxDepth !== "number" ||
        !Number.isInteger(dto.maxDepth) ||
        dto.maxDepth < MIN_BLAST_RADIUS_MAX_DEPTH ||
        dto.maxDepth > MAX_BLAST_RADIUS_MAX_DEPTH
      ) {
        throw new BadRequestException(
          `maxDepth must be an integer between ${MIN_BLAST_RADIUS_MAX_DEPTH} and ${MAX_BLAST_RADIUS_MAX_DEPTH}`,
        );
      }
      maxDepth = dto.maxDepth;
    }

    let graph: DependencyGraph;
    let degradedSources: string[] = [];

    if (dto?.graph) {
      graph = this.normalizeInlineGraph(dto.graph);
    } else {
      const projectId = this.normalizeOptionalProjectId(dto?.projectId);
      const built = await this.buildLiveGraph(
        {
          actorId: actor.id,
          isAdmin: actor.isAdmin,
          projectId,
        },
        now,
      );
      graph = built.graph;
      degradedSources = built.degradedSources;
    }

    const result = simulateNodeBlastRadius(graph, targetNodeId, maxDepth, {
      degradedSources,
      now,
    });
    if (!result) {
      throw new NotFoundException(
        `Target node "${targetNodeId}" was not found in the dependency graph`,
      );
    }

    return result;
  }

  private normalizeOptionalProjectId(
    raw: string | undefined | null,
  ): string | null {
    if (raw === undefined || raw === null) return null;
    const trimmed = String(raw).trim();
    if (!trimmed) return null;
    if (!isUuidShape(trimmed)) {
      throw new BadRequestException(
        `Invalid UUID format for projectId: "${trimmed}"`,
      );
    }
    return trimmed;
  }

  private normalizeInlineGraph(dto: InlineDependencyGraphDto): DependencyGraph {
    const nodes: DependencyGraphNode[] = [];
    const seenNodeIds = new Set<string>();
    for (const rawNode of dto.nodes ?? []) {
      const id = asNonEmptyString(rawNode?.id);
      if (!id || seenNodeIds.has(id)) continue;
      seenNodeIds.add(id);
      nodes.push({
        id,
        kind: rawNode.kind,
        label: asNonEmptyString(rawNode.label) ?? id,
        status: asNonEmptyString(rawNode.status) ?? "active",
        projectId: rawNode.projectId ?? null,
        meta: isPlainObject(rawNode.meta) ? { ...rawNode.meta } : {},
      });
    }

    const edges: DependencyGraphEdge[] = [];
    for (const rawEdge of dto.edges ?? []) {
      const fromId = asNonEmptyString(rawEdge?.fromId);
      const toId = asNonEmptyString(rawEdge?.toId);
      if (!fromId || !toId) continue;
      edges.push({
        fromId,
        toId,
        relation: rawEdge.relation,
        ...(rawEdge.label ? { label: rawEdge.label } : {}),
        ...(isPlainObject(rawEdge.meta) ? { meta: { ...rawEdge.meta } } : {}),
      });
    }

    return { nodes, edges };
  }

  private async safeQuery<T>(
    sourceName: string,
    sql: string,
    params: unknown[],
  ): Promise<SafeQueryOutcome<T>> {
    if (!this.dataSource) {
      return { rows: [], degraded: true };
    }
    try {
      const raw = await this.dataSource.query(sql, params);
      const rows = Array.isArray(raw) ? (raw as T[]) : [];
      if (rows.length >= MAX_SOURCE_ROWS) {
        this.logger.warn(
          `Dependency DAG scan reached row cap (${MAX_SOURCE_ROWS}) for "${sourceName}"`,
        );
      }
      return { rows, degraded: false };
    } catch (err: unknown) {
      if (isMissingTableOrColumnError(err)) {
        this.logger.warn(
          `Dependency DAG scan skipped "${sourceName}" (missing table/column, fail-open empty): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return { rows: [], degraded: true };
      }
      throw err;
    }
  }

  private async buildLiveGraph(
    scope: {
      actorId: number;
      isAdmin: boolean;
      projectId: string | null;
    },
    now: Date,
  ): Promise<{ graph: DependencyGraph; degradedSources: string[] }> {
    const degradedSet = new Set<string>();

    // Step 1: Resolve accessible project memberships once for non-admin users.
    let accessibleProjectIds: string[] = [];
    if (!scope.isAdmin) {
      const pmResult = await this.safeQuery<{ projectId: string }>(
        "project_members",
        `SELECT pm."projectId" FROM "project_members" pm WHERE pm."userId" = $1 LIMIT $2`,
        [scope.actorId, MAX_SOURCE_ROWS],
      );
      if (pmResult.degraded) {
        degradedSet.add("project_members");
      } else {
        accessibleProjectIds = [
          ...new Set(
            pmResult.rows
              .map((r) => asNonEmptyString(r.projectId))
              .filter((v): v is string => v !== null && isUuidShape(v)),
          ),
        ];
      }
    }

    // Step 2: Load primary domain tables in parallel (each independently fail-open on 42P01).
    const [
      tasksRes,
      triggersRes,
      topicSubsRes,
      briefingsRes,
      employeesRes,
      credentialsRes,
    ] = await Promise.all([
      this.queryTasks(scope, accessibleProjectIds),
      this.queryInboundTriggers(scope, accessibleProjectIds),
      this.queryTopicSubscriptions(scope, accessibleProjectIds),
      this.queryBriefingSchedules(scope, accessibleProjectIds),
      this.queryEmployees(scope, accessibleProjectIds),
      this.queryCredentials(scope),
    ]);

    if (tasksRes.degraded) degradedSet.add("tasks");
    if (triggersRes.degraded) degradedSet.add("agent_inbound_triggers");
    if (topicSubsRes.degraded) degradedSet.add("agent_topic_subscriptions");
    if (briefingsRes.degraded) degradedSet.add("briefing_schedules");
    if (employeesRes.degraded) degradedSet.add("employee");
    if (credentialsRes.degraded) degradedSet.add("user_credentials");

    const employeeById = new Map<string, RawEmployeeRow>();
    for (const emp of employeesRes.rows) {
      employeeById.set(String(emp.id), emp);
    }

    // Collect pinned executor IDs from visible tasks so shared-pool pinned executors
    // remain visible to the task owner even under a specific project filter.
    const pinnedExecutorIds = [
      ...new Set(
        tasksRes.rows
          .map((t) => asNonEmptyString(t.executorId))
          .filter((id): id is string => id !== null && isUuidShape(id)),
      ),
    ];

    const accessibleEmployeeIds = [...employeeById.keys()];
    const loadedCredentialIds = credentialsRes.rows
      .map((c) => asNonEmptyString(c.id))
      .filter((id): id is string => id !== null && isUuidShape(id));

    // Step 3: Load orchestration graphs, executors, and credential bindings in parallel.
    const [orchGraphsRes, executorsRes, envBindingsRes, grantsRes] =
      await Promise.all([
        this.queryOrchestrationGraphs(
          scope,
          accessibleProjectIds,
          accessibleEmployeeIds,
          employeesRes.degraded,
        ),
        this.queryExecutors(scope, accessibleProjectIds, pinnedExecutorIds),
        loadedCredentialIds.length > 0
          ? this.queryEmployeeEnvBindings(loadedCredentialIds)
          : Promise.resolve<SafeQueryOutcome<RawEnvBindingRow>>({
              rows: [],
              degraded: false,
            }),
        loadedCredentialIds.length > 0
          ? this.queryActiveCredentialGrants(loadedCredentialIds, now)
          : Promise.resolve<SafeQueryOutcome<RawCredentialGrantRow>>({
              rows: [],
              degraded: false,
            }),
      ]);

    if (orchGraphsRes.degraded) degradedSet.add("orchestration_graph");
    if (executorsRes.degraded) degradedSet.add("executors");
    if (envBindingsRes.degraded) degradedSet.add("employee_env_bindings");
    if (grantsRes.degraded) degradedSet.add("credential_grants");

    // Step 4: Load orchestration nodes for loaded graphs (when any exist).
    const loadedGraphIds = orchGraphsRes.rows
      .map((g) => asNonEmptyString(g.id))
      .filter((id): id is string => id !== null && isUuidShape(id));
    const orchNodesRes =
      loadedGraphIds.length > 0
        ? await this.queryOrchestrationNodes(loadedGraphIds)
        : { rows: [] as RawOrchestrationNodeRow[], degraded: false };
    if (orchNodesRes.degraded) degradedSet.add("orchestration_node");

    // Step 5: Synthesize unified nodes & edges deterministically.
    const graph = this.assembleGraph({
      tasks: tasksRes.rows,
      triggers: triggersRes.rows,
      topicSubs: topicSubsRes.rows,
      briefings: briefingsRes.rows,
      orchGraphs: orchGraphsRes.rows,
      orchNodes: orchNodesRes.rows,
      employees: employeeById,
      executors: executorsRes.rows,
      credentials: credentialsRes.rows,
      envBindings: envBindingsRes.rows,
      grants: grantsRes.rows,
      degradedTables: degradedSet,
      now,
    });

    return {
      graph,
      degradedSources: [...degradedSet].sort(),
    };
  }

  private async queryTasks(
    scope: { actorId: number; isAdmin: boolean; projectId: string | null },
    accessibleProjectIds: string[],
  ): Promise<SafeQueryOutcome<RawTaskRow>> {
    const params: unknown[] = [TaskStatus.DELETED];
    const where: string[] = [`t."deletedAt" IS NULL`, `t."status" <> $1`];

    if (scope.projectId) {
      params.push(DEFAULT_PROJECT_ID);
      const defaultIdx = params.length;
      params.push(scope.projectId);
      const projIdx = params.length;
      where.push(
        `COALESCE(t."projectId", $${defaultIdx}::uuid) = $${projIdx}::uuid`,
      );
    }

    if (!scope.isAdmin) {
      params.push(scope.actorId);
      const actorIdx = params.length;
      if (accessibleProjectIds.length > 0) {
        params.push(DEFAULT_PROJECT_ID);
        const defaultIdx = params.length;
        params.push(accessibleProjectIds);
        const projectsIdx = params.length;
        where.push(
          `(t."ownerUserId" = $${actorIdx} OR COALESCE(t."projectId", $${defaultIdx}::uuid) = ANY($${projectsIdx}::uuid[]))`,
        );
      } else {
        where.push(`t."ownerUserId" = $${actorIdx}`);
      }
    }

    params.push(MAX_SOURCE_ROWS);
    const limitIdx = params.length;

    const sql =
      `SELECT t."id", t."name", t."status", t."triggerType", t."cronExpression", ` +
      `t."fixedRate", t."dependencies", t."runOnUpstreamFailure", ` +
      `t."executorId", t."executorGroup", t."executorAppName", ` +
      `t."projectId", t."ownerUserId", t."params" ` +
      `FROM "tasks" t ` +
      `WHERE ${where.join(" AND ")} ` +
      `ORDER BY t."id" ASC ` +
      `LIMIT $${limitIdx}`;

    return this.safeQuery<RawTaskRow>("tasks", sql, params);
  }

  private async queryInboundTriggers(
    scope: { actorId: number; isAdmin: boolean; projectId: string | null },
    accessibleProjectIds: string[],
  ): Promise<SafeQueryOutcome<RawInboundTriggerRow>> {
    const params: unknown[] = [];
    const where: string[] = [];

    if (scope.projectId) {
      params.push(DEFAULT_PROJECT_ID);
      const defaultIdx = params.length;
      params.push(scope.projectId);
      const projIdx = params.length;
      where.push(
        `COALESCE(it."project_id", $${defaultIdx}::uuid) = $${projIdx}::uuid`,
      );
    }

    if (!scope.isAdmin) {
      params.push(scope.actorId);
      const actorIdx = params.length;
      if (accessibleProjectIds.length > 0) {
        params.push(DEFAULT_PROJECT_ID);
        const defaultIdx = params.length;
        params.push(accessibleProjectIds);
        const projectsIdx = params.length;
        where.push(
          `(it."created_by" = $${actorIdx} OR COALESCE(it."project_id", $${defaultIdx}::uuid) = ANY($${projectsIdx}::uuid[]))`,
        );
      } else {
        where.push(`it."created_by" = $${actorIdx}`);
      }
    }

    params.push(MAX_SOURCE_ROWS);
    const limitIdx = params.length;

    const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")} ` : "";
    const sql =
      `SELECT it."id", it."project_id", it."name", it."source_type", ` +
      `it."target_kind", it."target_id", it."session_strategy", ` +
      `it."enabled", it."created_by" ` +
      `FROM "agent_inbound_triggers" it ` +
      whereClause +
      `ORDER BY it."id" ASC ` +
      `LIMIT $${limitIdx}`;

    return this.safeQuery<RawInboundTriggerRow>(
      "agent_inbound_triggers",
      sql,
      params,
    );
  }

  private async queryTopicSubscriptions(
    scope: { actorId: number; isAdmin: boolean; projectId: string | null },
    accessibleProjectIds: string[],
  ): Promise<SafeQueryOutcome<RawTopicSubscriptionRow>> {
    const params: unknown[] = [];
    const where: string[] = [];

    if (scope.projectId) {
      params.push(DEFAULT_PROJECT_ID);
      const defaultIdx = params.length;
      params.push(scope.projectId);
      const projIdx = params.length;
      where.push(
        `COALESCE(ts."project_id", $${defaultIdx}::uuid) = $${projIdx}::uuid`,
      );
    }

    if (!scope.isAdmin) {
      params.push(scope.actorId);
      const actorIdx = params.length;
      if (accessibleProjectIds.length > 0) {
        params.push(DEFAULT_PROJECT_ID);
        const defaultIdx = params.length;
        params.push(accessibleProjectIds);
        const projectsIdx = params.length;
        where.push(
          `(ts."created_by" = $${actorIdx} OR COALESCE(ts."project_id", $${defaultIdx}::uuid) = ANY($${projectsIdx}::uuid[]))`,
        );
      } else {
        where.push(`ts."created_by" = $${actorIdx}`);
      }
    }

    params.push(MAX_SOURCE_ROWS);
    const limitIdx = params.length;

    const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")} ` : "";
    const sql =
      `SELECT ts."id", ts."name", ts."project_id", ts."topic_pattern", ` +
      `ts."target_kind", ts."target_id", ts."session_strategy", ` +
      `ts."max_cascade_depth", ts."cooldown_sec", ts."enabled", ` +
      `ts."match_count", ts."created_by" ` +
      `FROM "agent_topic_subscriptions" ts ` +
      whereClause +
      `ORDER BY ts."id" ASC ` +
      `LIMIT $${limitIdx}`;

    return this.safeQuery<RawTopicSubscriptionRow>(
      "agent_topic_subscriptions",
      sql,
      params,
    );
  }

  private async queryBriefingSchedules(
    scope: { actorId: number; isAdmin: boolean; projectId: string | null },
    accessibleProjectIds: string[],
  ): Promise<SafeQueryOutcome<RawBriefingScheduleRow>> {
    const params: unknown[] = [];
    const where: string[] = [];

    if (scope.projectId) {
      params.push(DEFAULT_PROJECT_ID);
      const defaultIdx = params.length;
      params.push(scope.projectId);
      const projIdx = params.length;
      where.push(
        `COALESCE(bs."project_id", $${defaultIdx}::uuid) = $${projIdx}::uuid`,
      );
    }

    if (!scope.isAdmin) {
      params.push(scope.actorId);
      const actorIdx = params.length;
      if (accessibleProjectIds.length > 0) {
        params.push(DEFAULT_PROJECT_ID);
        const defaultIdx = params.length;
        params.push(accessibleProjectIds);
        const projectsIdx = params.length;
        where.push(
          `(bs."created_by" = $${actorIdx} OR COALESCE(bs."project_id", $${defaultIdx}::uuid) = ANY($${projectsIdx}::uuid[]))`,
        );
      } else {
        where.push(`bs."created_by" = $${actorIdx}`);
      }
    }

    params.push(MAX_SOURCE_ROWS);
    const limitIdx = params.length;

    const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")} ` : "";
    const sql =
      `SELECT bs."id", bs."name", bs."digest_kind", bs."enabled", ` +
      `bs."cron_expr", bs."timezone", bs."window_hours", ` +
      `bs."project_id", bs."delivery_channel", bs."last_status", ` +
      `bs."created_by" ` +
      `FROM "briefing_schedules" bs ` +
      whereClause +
      `ORDER BY bs."id" ASC ` +
      `LIMIT $${limitIdx}`;

    return this.safeQuery<RawBriefingScheduleRow>(
      "briefing_schedules",
      sql,
      params,
    );
  }

  private async queryEmployees(
    scope: { actorId: number; isAdmin: boolean; projectId: string | null },
    accessibleProjectIds: string[],
  ): Promise<SafeQueryOutcome<RawEmployeeRow>> {
    const params: unknown[] = [];
    const where: string[] = [];

    if (scope.projectId) {
      params.push(DEFAULT_PROJECT_ID);
      const defaultIdx = params.length;
      params.push(scope.projectId);
      const projIdx = params.length;
      where.push(
        `COALESCE(e."project_id", $${defaultIdx}::uuid) = $${projIdx}::uuid`,
      );
    }

    if (!scope.isAdmin) {
      if (accessibleProjectIds.length === 0) {
        return { rows: [], degraded: false };
      }
      params.push(DEFAULT_PROJECT_ID);
      const defaultIdx = params.length;
      params.push(accessibleProjectIds);
      const projectsIdx = params.length;
      where.push(
        `COALESCE(e."project_id", $${defaultIdx}::uuid) = ANY($${projectsIdx}::uuid[])`,
      );
    }

    params.push(MAX_SOURCE_ROWS);
    const limitIdx = params.length;

    const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")} ` : "";
    const sql =
      `SELECT e."id", e."name", e."project_id", e."status" ` +
      `FROM "employee" e ` +
      whereClause +
      `ORDER BY e."id" ASC ` +
      `LIMIT $${limitIdx}`;

    return this.safeQuery<RawEmployeeRow>("employee", sql, params);
  }

  private async queryOrchestrationGraphs(
    scope: { actorId: number; isAdmin: boolean; projectId: string | null },
    accessibleProjectIds: string[],
    accessibleEmployeeIds: string[],
    employeesDegraded: boolean,
  ): Promise<SafeQueryOutcome<RawOrchestrationGraphRow>> {
    const params: unknown[] = [];
    const where: string[] = [];

    if (scope.projectId) {
      if (!employeesDegraded) {
        if (accessibleEmployeeIds.length === 0) {
          return { rows: [], degraded: false };
        }
        params.push(accessibleEmployeeIds);
        where.push(`og."owner_employee_id" = ANY($${params.length}::uuid[])`);
      } else {
        // Fallback when employee table is unavailable: filter via spec->>'projectId'
        params.push(scope.projectId);
        where.push(`og."spec"->>'projectId' = $${params.length}`);
      }
    }

    if (!scope.isAdmin) {
      params.push(scope.actorId);
      const actorIdx = params.length;
      const canSeeProjectEmployees =
        accessibleEmployeeIds.length > 0 &&
        (!scope.projectId || accessibleProjectIds.includes(scope.projectId));

      if (canSeeProjectEmployees) {
        params.push(accessibleEmployeeIds);
        const empIdx = params.length;
        where.push(
          `(og."created_by" = $${actorIdx} OR og."owner_employee_id" = ANY($${empIdx}::uuid[]))`,
        );
      } else {
        where.push(`og."created_by" = $${actorIdx}`);
      }
    }

    params.push(MAX_SOURCE_ROWS);
    const limitIdx = params.length;

    const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")} ` : "";
    const sql =
      `SELECT og."id", og."name", og."version", og."owner_employee_id", ` +
      `og."spec", og."status", og."created_by" ` +
      `FROM "orchestration_graph" og ` +
      whereClause +
      `ORDER BY og."id" ASC ` +
      `LIMIT $${limitIdx}`;

    return this.safeQuery<RawOrchestrationGraphRow>(
      "orchestration_graph",
      sql,
      params,
    );
  }

  private async queryOrchestrationNodes(
    graphIds: string[],
  ): Promise<SafeQueryOutcome<RawOrchestrationNodeRow>> {
    const sql =
      `SELECT onode."id", onode."graph_id", onode."node_key", ` +
      `onode."node_type", onode."config" ` +
      `FROM "orchestration_node" onode ` +
      `WHERE onode."graph_id" = ANY($1::uuid[]) ` +
      `ORDER BY onode."graph_id" ASC, onode."id" ASC ` +
      `LIMIT $2`;

    return this.safeQuery<RawOrchestrationNodeRow>("orchestration_node", sql, [
      graphIds,
      MAX_SOURCE_ROWS,
    ]);
  }

  private async queryExecutors(
    scope: { actorId: number; isAdmin: boolean; projectId: string | null },
    accessibleProjectIds: string[],
    pinnedExecutorIds: string[],
  ): Promise<SafeQueryOutcome<RawExecutorRow>> {
    const params: unknown[] = [];
    const where: string[] = [];

    if (scope.isAdmin) {
      if (scope.projectId) {
        params.push(DEFAULT_PROJECT_ID);
        const defaultIdx = params.length;
        params.push(scope.projectId);
        const projIdx = params.length;
        if (pinnedExecutorIds.length > 0) {
          params.push(pinnedExecutorIds);
          const pinnedIdx = params.length;
          where.push(
            `(COALESCE(ex."projectId", $${defaultIdx}::uuid) = $${projIdx}::uuid OR ex."id" = ANY($${pinnedIdx}::uuid[]))`,
          );
        } else {
          where.push(
            `COALESCE(ex."projectId", $${defaultIdx}::uuid) = $${projIdx}::uuid`,
          );
        }
      }
    } else {
      const allowedProjects = scope.projectId
        ? accessibleProjectIds.includes(scope.projectId)
          ? [scope.projectId]
          : []
        : accessibleProjectIds;

      if (allowedProjects.length === 0 && pinnedExecutorIds.length === 0) {
        return { rows: [], degraded: false };
      }

      const orParts: string[] = [];
      if (allowedProjects.length > 0) {
        params.push(DEFAULT_PROJECT_ID);
        const defaultIdx = params.length;
        params.push(allowedProjects);
        const projIdx = params.length;
        orParts.push(
          `COALESCE(ex."projectId", $${defaultIdx}::uuid) = ANY($${projIdx}::uuid[])`,
        );
      }
      if (pinnedExecutorIds.length > 0) {
        params.push(pinnedExecutorIds);
        const pinnedIdx = params.length;
        orParts.push(`ex."id" = ANY($${pinnedIdx}::uuid[])`);
      }
      where.push(`(${orParts.join(" OR ")})`);
    }

    params.push(MAX_SOURCE_ROWS);
    const limitIdx = params.length;

    const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")} ` : "";
    const sql =
      `SELECT ex."id", ex."appName", ex."address", ex."status", ` +
      `ex."offlineReason", ex."dispatchMode", ex."groupName", ` +
      `ex."runningTaskCount", ex."maxConcurrentTasks", ex."projectId" ` +
      `FROM "executors" ex ` +
      whereClause +
      `ORDER BY ex."id" ASC ` +
      `LIMIT $${limitIdx}`;

    return this.safeQuery<RawExecutorRow>("executors", sql, params);
  }

  private async queryCredentials(scope: {
    actorId: number;
    isAdmin: boolean;
  }): Promise<SafeQueryOutcome<RawCredentialRow>> {
    const params: unknown[] = [];
    const where: string[] = [];

    if (!scope.isAdmin) {
      params.push(scope.actorId);
      where.push(`c."userId" = $${params.length}`);
    }

    params.push(MAX_SOURCE_ROWS);
    const limitIdx = params.length;

    const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")} ` : "";
    const sql =
      `SELECT c."id", c."userId", c."providerKey", c."label", c."kind", ` +
      `c."expiresAt", c."refreshState", c."revokedAt" ` +
      `FROM "user_credentials" c ` +
      whereClause +
      `ORDER BY c."id" ASC ` +
      `LIMIT $${limitIdx}`;

    return this.safeQuery<RawCredentialRow>("user_credentials", sql, params);
  }

  private async queryEmployeeEnvBindings(
    credentialIds: string[],
  ): Promise<SafeQueryOutcome<RawEnvBindingRow>> {
    const sql =
      `SELECT b."employee_id", b."env_key", b."credential_id", b."enabled" ` +
      `FROM "employee_env_bindings" b ` +
      `WHERE b."value_kind" = 'credential_ref' ` +
      `AND b."enabled" = true ` +
      `AND b."credential_id" = ANY($1::uuid[]) ` +
      `ORDER BY b."employee_id" ASC, b."env_key" ASC ` +
      `LIMIT $2`;

    return this.safeQuery<RawEnvBindingRow>("employee_env_bindings", sql, [
      credentialIds,
      MAX_SOURCE_ROWS,
    ]);
  }

  private async queryActiveCredentialGrants(
    credentialIds: string[],
    now: Date,
  ): Promise<SafeQueryOutcome<RawCredentialGrantRow>> {
    const sql =
      `SELECT g."id", g."credentialId", g."subjectKind", g."subjectId", ` +
      `g."expiresAt", g."revokedAt" ` +
      `FROM "credential_grants" g ` +
      `WHERE g."credentialId" = ANY($1::uuid[]) ` +
      `AND g."revokedAt" IS NULL ` +
      `AND (g."expiresAt" IS NULL OR g."expiresAt" > $2) ` +
      `ORDER BY g."credentialId" ASC, g."id" ASC ` +
      `LIMIT $3`;

    return this.safeQuery<RawCredentialGrantRow>("credential_grants", sql, [
      credentialIds,
      now,
      MAX_SOURCE_ROWS,
    ]);
  }

  private assembleGraph(input: {
    tasks: RawTaskRow[];
    triggers: RawInboundTriggerRow[];
    topicSubs: RawTopicSubscriptionRow[];
    briefings: RawBriefingScheduleRow[];
    orchGraphs: RawOrchestrationGraphRow[];
    orchNodes: RawOrchestrationNodeRow[];
    employees: Map<string, RawEmployeeRow>;
    executors: RawExecutorRow[];
    credentials: RawCredentialRow[];
    envBindings: RawEnvBindingRow[];
    grants: RawCredentialGrantRow[];
    degradedTables: ReadonlySet<string>;
    now: Date;
  }): DependencyGraph {
    const {
      tasks,
      triggers,
      topicSubs,
      briefings,
      orchGraphs,
      orchNodes,
      employees,
      executors,
      credentials,
      envBindings,
      grants,
      degradedTables,
      now,
    } = input;

    const nodes: DependencyGraphNode[] = [];
    const nodeById = new Map<string, DependencyGraphNode>();
    const edges: DependencyGraphEdge[] = [];
    const edgeDedup = new Set<string>();

    const addNode = (node: DependencyGraphNode): void => {
      if (nodeById.has(node.id)) return;
      nodeById.set(node.id, node);
      nodes.push(node);
    };

    const addEdge = (
      fromId: string,
      toId: string,
      relation: DependencyEdgeRelation,
      label?: string,
      meta?: Record<string, unknown>,
    ): void => {
      const key = `${fromId}\0${toId}\0${relation}`;
      if (edgeDedup.has(key)) return;
      edgeDedup.add(key);
      edges.push({
        fromId,
        toId,
        relation,
        ...(label ? { label } : {}),
        ...(meta ? { meta } : {}),
      });
    };

    // Index helper structures
    const taskIdSet = new Set(tasks.map((t) => String(t.id)));
    const executorById = new Map<string, RawExecutorRow>();
    const executorsByGroup = new Map<string, RawExecutorRow[]>();
    const executorsByApp = new Map<string, RawExecutorRow[]>();

    for (const ex of executors) {
      const id = String(ex.id);
      executorById.set(id, ex);
      const grp = asNonEmptyString(ex.groupName);
      if (grp) {
        const list = executorsByGroup.get(grp) ?? [];
        list.push(ex);
        executorsByGroup.set(grp, list);
      }
      const app = asNonEmptyString(ex.appName);
      if (app) {
        const list = executorsByApp.get(app) ?? [];
        list.push(ex);
        executorsByApp.set(app, list);
      }
    }

    const credentialIdSet = new Set(credentials.map((c) => String(c.id)));
    const orchByOwnerEmployee = new Map<string, RawOrchestrationGraphRow[]>();
    const orchBySopId = new Map<string, Set<string>>();

    for (const og of orchGraphs) {
      const empId = asNonEmptyString(og.owner_employee_id);
      if (empId) {
        const list = orchByOwnerEmployee.get(empId) ?? [];
        list.push(og);
        orchByOwnerEmployee.set(empId, list);
      }
    }

    // Group orchestration nodes by graph_id
    const orchNodesByGraph = new Map<string, RawOrchestrationNodeRow[]>();
    for (const onode of orchNodes) {
      const gid = String(onode.graph_id);
      const list = orchNodesByGraph.get(gid) ?? [];
      list.push(onode);
      orchNodesByGraph.set(gid, list);

      if (isPlainObject(onode.config)) {
        const sopId =
          asNonEmptyString(onode.config.sopId) ??
          asNonEmptyString(onode.config.sop_id);
        if (sopId) {
          const set = orchBySopId.get(sopId) ?? new Set<string>();
          set.add(gid);
          orchBySopId.set(sopId, set);
        }
      }
    }

    // ── 1. Register all nodes ───────────────────────────────────────────────

    for (const ex of executors) {
      const id = String(ex.id);
      addNode({
        id: makeNodeId("executor", id),
        kind: "executor",
        label: ex.appName?.trim()
          ? `${ex.appName.trim()} (${ex.address})`
          : ex.address || id,
        status: ex.status || "offline",
        projectId: ex.projectId ?? null,
        meta: {
          entityId: id,
          appName: ex.appName,
          address: ex.address,
          groupName: ex.groupName ?? null,
          dispatchMode: ex.dispatchMode ?? "push",
          offlineReason: ex.offlineReason ?? null,
          runningTaskCount: Number(ex.runningTaskCount ?? 0),
          maxConcurrentTasks: ex.maxConcurrentTasks ?? null,
        },
      });
    }

    for (const cred of credentials) {
      const id = String(cred.id);
      const providerKey = cred.providerKey?.trim() || "credential";
      const labelPart = cred.label?.trim();
      addNode({
        id: makeNodeId("credential", id),
        kind: "credential",
        label: labelPart ? `${providerKey}/${labelPart}` : providerKey,
        status: deriveCredentialStatus(cred, now),
        projectId: null,
        meta: {
          entityId: id,
          providerKey,
          credentialKind: cred.kind,
          refreshState: cred.refreshState ?? "none",
          expiresAt: toDateOrNull(cred.expiresAt)?.toISOString() ?? null,
          revokedAt: toDateOrNull(cred.revokedAt)?.toISOString() ?? null,
        },
      });
    }

    for (const task of tasks) {
      const id = String(task.id);
      addNode({
        id: makeNodeId("task", id),
        kind: "task",
        label: task.name?.trim() || id,
        status: task.status || "paused",
        projectId: task.projectId ?? null,
        meta: {
          entityId: id,
          triggerType: task.triggerType ?? null,
          cronExpression: task.cronExpression ?? null,
          fixedRate: task.fixedRate ?? null,
          executorId: task.executorId ?? null,
          executorGroup: task.executorGroup ?? null,
          executorAppName: task.executorAppName ?? null,
          runOnUpstreamFailure: Boolean(task.runOnUpstreamFailure),
        },
      });
    }

    for (const og of orchGraphs) {
      const id = String(og.id);
      const ownerEmp = employees.get(String(og.owner_employee_id));
      addNode({
        id: makeNodeId("orchestration", id),
        kind: "orchestration",
        label: og.name?.trim() ? `${og.name.trim()} (v${og.version})` : id,
        status: og.status || "active",
        projectId: ownerEmp?.project_id ?? null,
        meta: {
          entityId: id,
          version: og.version,
          ownerEmployeeId: og.owner_employee_id,
          ownerEmployeeName: ownerEmp?.name ?? null,
          nodeCount: (orchNodesByGraph.get(id) ?? []).length,
        },
      });
    }

    for (const trig of triggers) {
      const id = String(trig.id);
      addNode({
        id: makeNodeId("trigger", id),
        kind: "trigger",
        label: trig.name?.trim() || id,
        status: trig.enabled ? "enabled" : "disabled",
        projectId: trig.project_id ?? null,
        meta: {
          entityId: id,
          sourceType: trig.source_type,
          targetKind: trig.target_kind,
          targetId: trig.target_id,
          sessionStrategy: trig.session_strategy ?? "isolated",
        },
      });
    }

    for (const sub of topicSubs) {
      const id = String(sub.id);
      addNode({
        id: makeNodeId("topic_sub", id),
        kind: "topic_sub",
        label: sub.name?.trim()
          ? `${sub.name.trim()} [${sub.topic_pattern}]`
          : sub.topic_pattern || id,
        status: sub.enabled ? "enabled" : "disabled",
        projectId: sub.project_id ?? null,
        meta: {
          entityId: id,
          topicPattern: sub.topic_pattern,
          targetKind: sub.target_kind,
          targetId: sub.target_id,
          maxCascadeDepth: Number(sub.max_cascade_depth ?? 3),
          cooldownSec: Number(sub.cooldown_sec ?? 60),
          matchCount: Number(sub.match_count ?? 0),
        },
      });
    }

    for (const bs of briefings) {
      const id = String(bs.id);
      addNode({
        id: makeNodeId("briefing", id),
        kind: "briefing",
        label: bs.name?.trim() || id,
        status: bs.enabled ? "enabled" : "disabled",
        projectId: bs.project_id ?? null,
        meta: {
          entityId: id,
          digestKind: bs.digest_kind,
          cronExpr: bs.cron_expr,
          timezone: bs.timezone,
          windowHours: bs.window_hours,
          deliveryChannel: bs.delivery_channel,
          lastStatus: bs.last_status ?? null,
        },
      });
    }

    // ── 2. Synthesize Edges ─────────────────────────────────────────────────

    // 2a. Task dependencies (upstream -> downstream via `chains_to`),
    //     executor bindings (`executes_on`), topic publication (`publishes_to`),
    //     credential usage (`uses_credential`), and SOP/orchestration calls (`invokes_sop`).
    for (const task of tasks) {
      const taskId = String(task.id);
      const taskNodeId = makeNodeId("task", taskId);
      const taskNode = nodeById.get(taskNodeId)!;

      // Task dependencies: value is the upstream task ID (per FIX-1.1 contract)
      if (isPlainObject(task.dependencies)) {
        const missingDeps: string[] = [];
        for (const [alias, rawUpstreamId] of Object.entries(
          task.dependencies,
        )) {
          const upstreamId = asNonEmptyString(rawUpstreamId);
          if (!upstreamId) continue;
          if (taskIdSet.has(upstreamId)) {
            addEdge(
              makeNodeId("task", upstreamId),
              taskNodeId,
              "chains_to",
              task.runOnUpstreamFailure ? `${alias} (on failure)` : alias,
              {
                alias,
                runOnUpstreamFailure: Boolean(task.runOnUpstreamFailure),
              },
            );
          } else if (!degradedTables.has("tasks")) {
            missingDeps.push(makeNodeId("task", upstreamId));
          }
        }
        if (missingDeps.length > 0) {
          taskNode.meta.missingDependencyIds = missingDeps;
        }
      }

      // Executor binding
      const pinnedExecId = asNonEmptyString(task.executorId);
      if (pinnedExecId) {
        if (executorById.has(pinnedExecId)) {
          addEdge(
            taskNodeId,
            makeNodeId("executor", pinnedExecId),
            "executes_on",
            "pinned",
            { binding: "pinned" },
          );
        } else if (!degradedTables.has("executors")) {
          taskNode.meta.missingExecutorId = makeNodeId(
            "executor",
            pinnedExecId,
          );
        }
      } else {
        const group = asNonEmptyString(task.executorGroup);
        const appName = asNonEmptyString(task.executorAppName);
        if (group && executorsByGroup.has(group)) {
          for (const ex of executorsByGroup.get(group)!) {
            addEdge(
              taskNodeId,
              makeNodeId("executor", String(ex.id)),
              "executes_on",
              `group:${group}`,
              { binding: "group", groupName: group },
            );
          }
        } else if (appName && executorsByApp.has(appName)) {
          for (const ex of executorsByApp.get(appName)!) {
            addEdge(
              taskNodeId,
              makeNodeId("executor", String(ex.id)),
              "executes_on",
              `app:${appName}`,
              { binding: "appName", appName },
            );
          }
        }
      }

      // Task params: published topics, credentials, SOP/orchestration refs
      const publishedTopics = extractPublishedTopicsFromObject(task.params);
      if (publishedTopics.length > 0) {
        taskNode.meta.publishedTopics = publishedTopics;
        for (const topic of publishedTopics) {
          for (const sub of topicSubs) {
            if (matchesTopicPattern(topic, sub.topic_pattern)) {
              addEdge(
                taskNodeId,
                makeNodeId("topic_sub", String(sub.id)),
                "publishes_to",
                topic,
                { topic, matchedPattern: sub.topic_pattern },
              );
            }
          }
        }
      }

      for (const credId of extractCredentialIdsFromObject(task.params)) {
        if (credentialIdSet.has(credId)) {
          addEdge(
            taskNodeId,
            makeNodeId("credential", credId),
            "uses_credential",
          );
        }
      }

      if (isPlainObject(task.params)) {
        const sopId =
          asNonEmptyString(task.params.sopId) ??
          asNonEmptyString(task.params.sop_id);
        if (sopId && orchBySopId.has(sopId)) {
          for (const gid of orchBySopId.get(sopId)!) {
            addEdge(
              taskNodeId,
              makeNodeId("orchestration", gid),
              "invokes_sop",
              sopId,
            );
          }
        }
        const orchId =
          asNonEmptyString(task.params.orchestrationId) ??
          asNonEmptyString(task.params.graphId);
        if (orchId && nodeById.has(makeNodeId("orchestration", orchId))) {
          addEdge(
            taskNodeId,
            makeNodeId("orchestration", orchId),
            "invokes_sop",
          );
        }
      }
    }

    // 2b. Inbound triggers -> target tasks or employee orchestrations
    for (const trig of triggers) {
      const trigNodeId = makeNodeId("trigger", String(trig.id));
      const trigNode = nodeById.get(trigNodeId)!;
      const targetId = String(trig.target_id);

      if (trig.target_kind === "task") {
        if (taskIdSet.has(targetId)) {
          addEdge(
            trigNodeId,
            makeNodeId("task", targetId),
            "triggers",
            trig.source_type,
          );
        } else if (!degradedTables.has("tasks")) {
          trigNode.meta.missingTargetId = makeNodeId("task", targetId);
        }
      } else if (trig.target_kind === "employee") {
        const ownedGraphs = orchByOwnerEmployee.get(targetId) ?? [];
        for (const og of ownedGraphs) {
          addEdge(
            trigNodeId,
            makeNodeId("orchestration", String(og.id)),
            "triggers",
            trig.source_type,
          );
        }
        if (employees.has(targetId)) {
          trigNode.meta.externalTargetValid = true;
          trigNode.meta.targetEmployeeName = employees.get(targetId)!.name;
        } else if (
          ownedGraphs.length === 0 &&
          !degradedTables.has("employee")
        ) {
          trigNode.meta.missingTargetId = `employee:${targetId}`;
        }
      }
    }

    // 2c. Topic subscriptions -> target tasks / orchestrations / SOPs
    for (const sub of topicSubs) {
      const subNodeId = makeNodeId("topic_sub", String(sub.id));
      const subNode = nodeById.get(subNodeId)!;
      const targetId = String(sub.target_id);

      if (sub.target_kind === "task") {
        if (taskIdSet.has(targetId)) {
          addEdge(
            subNodeId,
            makeNodeId("task", targetId),
            "triggers",
            sub.topic_pattern,
          );
        } else if (!degradedTables.has("tasks")) {
          subNode.meta.missingTargetId = makeNodeId("task", targetId);
        }
      } else if (sub.target_kind === "employee") {
        const ownedGraphs = orchByOwnerEmployee.get(targetId) ?? [];
        for (const og of ownedGraphs) {
          addEdge(
            subNodeId,
            makeNodeId("orchestration", String(og.id)),
            "triggers",
            sub.topic_pattern,
          );
        }
        if (employees.has(targetId)) {
          subNode.meta.externalTargetValid = true;
          subNode.meta.targetEmployeeName = employees.get(targetId)!.name;
        } else if (
          ownedGraphs.length === 0 &&
          !degradedTables.has("employee")
        ) {
          subNode.meta.missingTargetId = `employee:${targetId}`;
        }
      } else if (sub.target_kind === "sop") {
        const matchingGraphs = orchBySopId.get(targetId);
        if (matchingGraphs && matchingGraphs.size > 0) {
          for (const gid of matchingGraphs) {
            addEdge(
              subNodeId,
              makeNodeId("orchestration", gid),
              "invokes_sop",
              sub.topic_pattern,
            );
          }
        }
        // SOPs live in `sops` table rather than graph nodes; avoid false missing_target
        subNode.meta.externalTargetValid = true;
      }
    }

    // 2d. Briefing schedules -> matching topic subscriptions (`publishes_to`)
    for (const bs of briefings) {
      const briefingNodeId = makeNodeId("briefing", String(bs.id));
      const syntheticTopics = [
        `briefing.${bs.digest_kind}`,
        `ops.briefing.${bs.digest_kind}`,
      ];
      for (const sub of topicSubs) {
        for (const topic of syntheticTopics) {
          if (matchesTopicPattern(topic, sub.topic_pattern)) {
            addEdge(
              briefingNodeId,
              makeNodeId("topic_sub", String(sub.id)),
              "publishes_to",
              topic,
              { topic, matchedPattern: sub.topic_pattern },
            );
            break;
          }
        }
      }
    }

    // 2e. Orchestration nodes -> tasks, executors, credentials, topics, sub-orchestrations
    for (const og of orchGraphs) {
      const graphId = String(og.id);
      const orchNodeId = makeNodeId("orchestration", graphId);
      const gNodes = orchNodesByGraph.get(graphId) ?? [];

      for (const onode of gNodes) {
        const cfg = isPlainObject(onode.config) ? onode.config : {};

        const taskRef =
          asNonEmptyString(cfg.taskId) ?? asNonEmptyString(cfg.task_id);
        if (taskRef && taskIdSet.has(taskRef)) {
          addEdge(
            orchNodeId,
            makeNodeId("task", taskRef),
            onode.node_type === "sop" ? "invokes_sop" : "chains_to",
            onode.node_key,
          );
        }

        const execRef =
          asNonEmptyString(cfg.executorId) ?? asNonEmptyString(cfg.executor_id);
        if (execRef && executorById.has(execRef)) {
          addEdge(
            orchNodeId,
            makeNodeId("executor", execRef),
            "executes_on",
            onode.node_key,
          );
        }

        for (const credId of extractCredentialIdsFromObject(cfg)) {
          if (credentialIdSet.has(credId)) {
            addEdge(
              orchNodeId,
              makeNodeId("credential", credId),
              "uses_credential",
              onode.node_key,
            );
          }
        }

        for (const topic of extractPublishedTopicsFromObject(cfg)) {
          for (const sub of topicSubs) {
            if (matchesTopicPattern(topic, sub.topic_pattern)) {
              addEdge(
                orchNodeId,
                makeNodeId("topic_sub", String(sub.id)),
                "publishes_to",
                topic,
                { nodeKey: onode.node_key, topic },
              );
            }
          }
        }

        const subGraphRef =
          asNonEmptyString(cfg.subGraphId) ??
          asNonEmptyString(cfg.orchestrationId);
        if (
          subGraphRef &&
          nodeById.has(makeNodeId("orchestration", subGraphRef))
        ) {
          addEdge(
            orchNodeId,
            makeNodeId("orchestration", subGraphRef),
            "chains_to",
            onode.node_key,
          );
        }
      }
    }

    // 2f. Employee credential bindings & grants -> connect orchestrations owned by those employees
    for (const binding of envBindings) {
      const empId = String(binding.employee_id);
      const credId = String(binding.credential_id);
      if (!credentialIdSet.has(credId)) continue;
      for (const og of orchByOwnerEmployee.get(empId) ?? []) {
        addEdge(
          makeNodeId("orchestration", String(og.id)),
          makeNodeId("credential", credId),
          "uses_credential",
          binding.env_key,
          { source: "employee_env_bindings", envKey: binding.env_key },
        );
      }
    }

    for (const grant of grants) {
      if (grant.subjectKind !== "employee") continue;
      const empId = String(grant.subjectId);
      const credId = String(grant.credentialId);
      if (!credentialIdSet.has(credId)) continue;
      for (const og of orchByOwnerEmployee.get(empId) ?? []) {
        addEdge(
          makeNodeId("orchestration", String(og.id)),
          makeNodeId("credential", credId),
          "uses_credential",
          "grant",
          { source: "credential_grants", grantId: grant.id },
        );
      }
    }

    // Deterministic sorting for stable responses
    nodes.sort((a, b) => {
      const kindCmp = a.kind.localeCompare(b.kind);
      if (kindCmp !== 0) return kindCmp;
      return a.id.localeCompare(b.id);
    });

    edges.sort((a, b) => {
      const fromCmp = a.fromId.localeCompare(b.fromId);
      if (fromCmp !== 0) return fromCmp;
      const toCmp = a.toId.localeCompare(b.toId);
      if (toCmp !== 0) return toCmp;
      return a.relation.localeCompare(b.relation);
    });

    return { nodes, edges };
  }
}
