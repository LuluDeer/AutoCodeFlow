// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 916 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import {
  canViewCapability,
  isAdminViewer,
  type CapabilityViewer,
} from "../../capability/capability-visibility";
import { UserRole } from "../../users/entities/user.entity";
import type {
  HandoverPlanRequestDto,
  HandoverPlanResponseDto,
  SkillMatrixEmployeeStatus,
  SkillMatrixEnvironment,
  SkillMatrixQueryDto,
  SkillMatrixResponseDto,
} from "./dto/skill-matrix.dto";
import {
  buildHandoverPlan,
  buildSkillMatrix,
  isSkillMatrixEnvironment,
  normalizeCapabilityList,
  type HandoverGrantInput,
  type HandoverOwnedGraphInput,
  type SkillMatrixCapabilityInput,
  type SkillMatrixEmployeeInput,
  type SkillMatrixEnvBindingInput,
  type SkillMatrixGraphNodeInput,
  type SkillMatrixTriggerInput,
} from "./skill-matrix.util";

const MAX_EMPLOYEES_SCAN = 1000;
const MAX_AUX_SCAN = 5000;
const TRIGGER_RUNS_WINDOW_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export const SKILL_MATRIX_SOURCES = {
  employee: "employee",
  employeeVersion: "employee_version",
  employeeEnvBindings: "employee_env_bindings",
  capabilities: "capabilities",
  employeeTrigger: "employee_trigger",
  employeeTriggerRuns: "employee_trigger_runs",
  agentTopicSubscriptions: "agent_topic_subscriptions",
  orchestrationNode: "orchestration_node",
  orchestrationGraph: "orchestration_graph",
  employeeGrant: "employee_grant",
} as const;

interface RawEmployeeRow {
  id: string;
  projectId: string | null;
  name: string;
  title: string | null;
  grade: string | null;
  currentVersionId: string | null;
  status: string;
  publishedAt: Date | string | null;
  updatedAt: Date | string | null;
}

interface RawVersionRow {
  id: string;
  employeeId: string;
  version: number | string;
  capabilitySet: unknown;
  status: string;
}

interface RawEnvBindingRow {
  id: string;
  employeeId: string;
  envKey: string;
  valueKind: string;
  credentialId: string | null;
  description: string | null;
  enabled: boolean;
}

interface RawCapabilityRow {
  id: string;
  key: string;
  kind: string | null;
  label: string | null;
  visibility: string | null;
  enabled: boolean;
  createdBy?: string | null;
  owner: string | null;
  backer: string | null;
}

interface RawTriggerRow {
  id: string;
  employeeId: string;
  employeeVersionId: string | null;
  kind: string | null;
  cronExpression: string | null;
  timezone: string | null;
  params: unknown;
  enabled: boolean;
  nextRunAt: Date | string | null;
  lastRunAt: Date | string | null;
  consecutiveFailures: number | string | null;
}

interface RawTriggerRunStatRow {
  triggerId: string;
  employeeId: string;
  runCount: number | string;
  lastStartedAt: Date | string | null;
}

interface RawTopicSubscriptionRow {
  id: string;
  name: string | null;
  description: string | null;
  projectId: string | null;
  topicPattern: string;
  targetKind: string;
  targetId: string;
  enabled: boolean;
  lastMatchedAt: Date | string | null;
  matchCount: number | string | null;
}

interface RawOrchestrationNodeRow {
  id: string;
  graphId: string;
  graphName: string;
  graphVersion: number | string | null;
  graphStatus: string;
  graphOwnerEmployeeId: string | null;
  nodeKey: string;
  nodeType: string;
  config: unknown;
  slaMs: number | string | null;
}

interface RawOwnedGraphRow {
  graphId: string;
  graphName: string;
  graphVersion: number | string | null;
  ownerEmployeeId: string;
}

interface RawGrantRow {
  id: string;
  employeeId: string;
  userId: number | string | null;
  principalKind: string;
  principalRef: string | null;
  capabilitySubset: unknown;
  expiryAt: Date | string | null;
  status: string;
  grantedBy: string | null;
  grantedAt: Date | string | null;
}

function isMissingTableOrColumnError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as {
    code?: unknown;
    message?: unknown;
    driverError?: { code?: unknown; message?: unknown };
  };
  const code =
    typeof rec.code === "string"
      ? rec.code
      : typeof rec.driverError?.code === "string"
        ? rec.driverError.code
        : "";
  if (code === "42P01" || code === "42703") {
    return true;
  }
  const msg =
    typeof rec.message === "string"
      ? rec.message
      : typeof rec.driverError?.message === "string"
        ? rec.driverError.message
        : "";
  return /relation\s+["']?[\w.]+["']?\s+does not exist|no such table|undefined table/i.test(
    msg,
  );
}

function parseJsonRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function parseStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return normalizeCapabilityList(
      raw.filter((v): v is string => typeof v === "string"),
    );
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return normalizeCapabilityList(
          parsed.filter((v): v is string => typeof v === "string"),
        );
      }
    } catch {
      return [];
    }
  }
  return [];
}

function readOptionalString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readOptionalEnv(value: unknown): SkillMatrixEnvironment | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return isSkillMatrixEnvironment(normalized) ? normalized : null;
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function normalizeEmployeeStatus(status: string): SkillMatrixEmployeeStatus {
  if (status === "published" || status === "archived") return status;
  return "draft";
}

function resolveActorContext(actor?: RequestUser | null): {
  isAdmin: boolean;
  userId: number | null;
} {
  if (!actor) {
    return { isAdmin: false, userId: null };
  }
  if (isApiKeyUser(actor)) {
    return { isAdmin: false, userId: actor.userId };
  }
  return {
    isAdmin: actor.role === UserRole.ADMIN,
    userId: typeof actor.id === "number" ? actor.id : null,
  };
}

function toCapabilityViewer(
  actor?: RequestUser | null,
): CapabilityViewer | null {
  if (!actor) return null;
  if (isApiKeyUser(actor)) {
    return { id: actor.userId, role: UserRole.USER };
  }
  return {
    id: typeof actor.id === "number" ? actor.id : undefined,
    username: actor.username || undefined,
    role: actor.role,
  };
}

/**
 * Governed Digital Employee Capability Matrix, SPOF Overlap Analyzer & Safe Handover Service.
 *
 * - Zero DB migration: strictly read-only parameterized SQL via global `DataSource`;
 * - Zero secret leakage: never selects `employee_env_bindings.plain_value` or credential payloads;
 * - Fail-open `42P01`: missing optional tables degrade gracefully into `degradedSources`;
 * - RBAC grant scoping: non-ADMIN `USER` requests to `GET /employees/skill-matrix` are scoped
 *   exclusively to digital employees with an active, non-expired `employee_grant`.
 */
@Injectable()
export class EmployeeSkillMatrixService {
  private readonly logger = new Logger(EmployeeSkillMatrixService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  async getSkillMatrix(
    query: SkillMatrixQueryDto = {},
    actor?: RequestUser | null,
    now: Date = new Date(),
  ): Promise<SkillMatrixResponseDto> {
    const degradedSources: string[] = [];
    const { isAdmin, userId } = resolveActorContext(actor);
    const scopedToGrants = !isAdmin;

    let allowedEmployeeIds: string[] | null = null;
    if (scopedToGrants) {
      if (userId === null) {
        return buildSkillMatrix([], [], [], [], [], {
          environment: query.environment,
          status: query.status,
          capability: query.capability,
          spofOnly: query.spofOnly,
          overlapThresholdPct: query.overlapThresholdPct,
          scopedToGrants: true,
          degradedSources,
          generatedAt: now.toISOString(),
        });
      }
      const granted = await this.loadGrantedEmployeeIds(
        userId,
        now,
        degradedSources,
      );
      allowedEmployeeIds = granted;
      if (allowedEmployeeIds.length === 0) {
        return buildSkillMatrix([], [], [], [], [], {
          environment: query.environment,
          status: query.status,
          capability: query.capability,
          spofOnly: query.spofOnly,
          overlapThresholdPct: query.overlapThresholdPct,
          scopedToGrants: true,
          degradedSources,
          generatedAt: now.toISOString(),
        });
      }
    }

    const rawEmployees = await this.loadEmployees(
      query.projectId ?? null,
      allowedEmployeeIds,
      degradedSources,
    );
    const employeeIds = rawEmployees.map((e) => e.id);

    const [
      versions,
      bindings,
      capabilities,
      triggers,
      triggerRuns,
      topicSubs,
      graphNodes,
      activeGrants,
    ] = await Promise.all([
      employeeIds.length > 0
        ? this.loadEmployeeVersions(employeeIds, degradedSources)
        : Promise.resolve<RawVersionRow[]>([]),
      employeeIds.length > 0
        ? this.loadEnvBindings(employeeIds, degradedSources)
        : Promise.resolve<RawEnvBindingRow[]>([]),
      this.loadCapabilities(actor, degradedSources),
      employeeIds.length > 0
        ? this.loadActiveTriggers(employeeIds, degradedSources)
        : Promise.resolve<RawTriggerRow[]>([]),
      employeeIds.length > 0
        ? this.loadTriggerRunStats(employeeIds, now, degradedSources)
        : Promise.resolve<RawTriggerRunStatRow[]>([]),
      employeeIds.length > 0
        ? this.loadActiveTopicSubscriptions(employeeIds, degradedSources)
        : Promise.resolve<RawTopicSubscriptionRow[]>([]),
      employeeIds.length > 0
        ? this.loadActiveOrchestrationNodes(degradedSources)
        : Promise.resolve<RawOrchestrationNodeRow[]>([]),
      employeeIds.length > 0
        ? this.loadActiveGrants(employeeIds, now, degradedSources)
        : Promise.resolve<RawGrantRow[]>([]),
    ]);

    const employeeIdSet = new Set(employeeIds);
    const grantCountByEmp = new Map<string, number>();
    for (const g of activeGrants) {
      grantCountByEmp.set(
        g.employeeId,
        (grantCountByEmp.get(g.employeeId) ?? 0) + 1,
      );
    }

    const employeeInputs = this.assembleEmployeeInputs(
      rawEmployees,
      versions,
      grantCountByEmp,
    );
    const bindingInputs = this.mapEnvBindings(bindings);
    const capabilityInputs = this.mapCapabilities(capabilities);
    const triggerInputs = this.assembleTriggerInputs(
      triggers,
      triggerRuns,
      topicSubs,
    );
    const graphNodeInputs = this.mapOrchestrationNodes(
      graphNodes,
      employeeIdSet,
    );

    return buildSkillMatrix(
      employeeInputs,
      bindingInputs,
      capabilityInputs,
      triggerInputs,
      graphNodeInputs,
      {
        environment: query.environment,
        status: query.status,
        capability: query.capability,
        spofOnly: query.spofOnly,
        overlapThresholdPct: query.overlapThresholdPct,
        scopedToGrants,
        degradedSources,
        generatedAt: now.toISOString(),
      },
    );
  }

  async getHandoverPlan(
    employeeId: string,
    dto: HandoverPlanRequestDto = {},
    now: Date = new Date(),
  ): Promise<HandoverPlanResponseDto> {
    if (!isUuidShape(employeeId)) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }

    const targetRow = await this.loadSingleEmployee(employeeId);
    if (!targetRow) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
    const normalizedEmployeeId = targetRow.id;

    const degradedSources: string[] = [];

    // Load full non-archived fleet so replacement candidates can be ranked cleanly
    const fleetRows = await this.loadEmployees(null, null, degradedSources);
    const allEmployeesMap = new Map<string, RawEmployeeRow>();
    allEmployeesMap.set(normalizedEmployeeId, targetRow);
    for (const row of fleetRows) {
      allEmployeesMap.set(row.id, row);
    }
    const allEmployeeRows = Array.from(allEmployeesMap.values());
    const allEmployeeIds = allEmployeeRows.map((r) => r.id);

    const [
      versions,
      allBindings,
      allTriggers,
      targetTriggerRuns,
      allTopicSubs,
      allGraphNodes,
      ownedGraphs,
      targetGrants,
    ] = await Promise.all([
      this.loadEmployeeVersions(allEmployeeIds, degradedSources),
      this.loadEnvBindings(allEmployeeIds, degradedSources),
      this.loadActiveTriggers(allEmployeeIds, degradedSources),
      this.loadTriggerRunStats([normalizedEmployeeId], now, degradedSources),
      this.loadActiveTopicSubscriptions(allEmployeeIds, degradedSources),
      this.loadActiveOrchestrationNodes(degradedSources),
      this.loadActiveOwnedGraphs(normalizedEmployeeId, degradedSources),
      this.loadActiveGrants([normalizedEmployeeId], now, degradedSources),
    ]);

    const allEmployeeIdSet = new Set(allEmployeeIds);
    const employeeInputs = this.assembleEmployeeInputs(
      allEmployeeRows,
      versions,
      new Map<string, number>(),
    );
    const targetInput = employeeInputs.find(
      (e) => e.id === normalizedEmployeeId,
    )!;
    const candidateInputs = employeeInputs.filter(
      (e) => e.id !== normalizedEmployeeId,
    );

    const mappedBindings = this.mapEnvBindings(allBindings);
    const candidateBindingsByEmployeeId = new Map<
      string,
      SkillMatrixEnvBindingInput[]
    >();
    const targetBindings: SkillMatrixEnvBindingInput[] = [];
    for (const binding of mappedBindings) {
      if (binding.employeeId === normalizedEmployeeId) {
        targetBindings.push(binding);
      } else {
        const list =
          candidateBindingsByEmployeeId.get(binding.employeeId) ?? [];
        list.push(binding);
        candidateBindingsByEmployeeId.set(binding.employeeId, list);
      }
    }

    const allTriggerInputs = this.assembleTriggerInputs(
      allTriggers,
      targetTriggerRuns,
      allTopicSubs,
    );
    const mappedGraphNodes = this.mapOrchestrationNodes(
      allGraphNodes,
      allEmployeeIdSet,
    );

    // Compute active load per candidate so tie-breaking favors less burdened backups
    const candidateLoadByEmployeeId = new Map<string, number>();
    for (const t of allTriggerInputs) {
      if (!t.enabled || t.employeeId === normalizedEmployeeId) continue;
      candidateLoadByEmployeeId.set(
        t.employeeId,
        (candidateLoadByEmployeeId.get(t.employeeId) ?? 0) + 1,
      );
    }
    for (const node of mappedGraphNodes) {
      if (
        node.graphStatus !== "active" ||
        !node.employeeId ||
        node.employeeId === normalizedEmployeeId
      ) {
        continue;
      }
      candidateLoadByEmployeeId.set(
        node.employeeId,
        (candidateLoadByEmployeeId.get(node.employeeId) ?? 0) + 1,
      );
    }

    const targetTriggers = allTriggerInputs.filter(
      (t) => t.employeeId === normalizedEmployeeId,
    );
    const targetGraphNodes = mappedGraphNodes.filter(
      (n) => n.employeeId === normalizedEmployeeId,
    );
    const mappedOwnedGraphs: HandoverOwnedGraphInput[] = ownedGraphs.map(
      (g) => ({
        graphId: g.graphId,
        graphName: g.graphName,
        graphVersion:
          g.graphVersion === null || g.graphVersion === undefined
            ? null
            : Number(g.graphVersion),
      }),
    );
    const mappedGrants: HandoverGrantInput[] = targetGrants.map((g) => ({
      id: g.id,
      employeeId: g.employeeId,
      principalKind: g.principalKind,
      userId:
        g.userId === null || g.userId === undefined ? null : Number(g.userId),
      principalRef: g.principalRef ?? null,
      capabilitySubset: parseStringArray(g.capabilitySubset),
      expiryAt: toIsoOrNull(g.expiryAt),
      grantedBy: g.grantedBy ?? null,
      grantedAt: toIsoOrNull(g.grantedAt),
    }));

    return buildHandoverPlan(
      targetInput,
      {
        triggers: targetTriggers,
        graphNodes: targetGraphNodes,
        envBindings: targetBindings,
        grants: mappedGrants,
        ownedGraphs: mappedOwnedGraphs,
      },
      candidateInputs,
      {
        targetEnvironment: dto.targetEnvironment,
        action: dto.action,
        reason: dto.reason,
        includeDraftCandidates: dto.includeDraftCandidates,
        minOverlapPct: dto.minOverlapPct,
        candidateLoadByEmployeeId,
        candidateBindingsByEmployeeId,
        degradedSources,
        generatedAt: now.toISOString(),
      },
    );
  }

  // ── Assembly Helpers ──────────────────────────────────────────────────────

  private assembleEmployeeInputs(
    rawEmployees: readonly RawEmployeeRow[],
    rawVersions: readonly RawVersionRow[],
    grantCountByEmp: ReadonlyMap<string, number>,
  ): SkillMatrixEmployeeInput[] {
    const versionsByEmp = new Map<string, RawVersionRow[]>();
    for (const v of rawVersions) {
      const list = versionsByEmp.get(v.employeeId) ?? [];
      list.push(v);
      versionsByEmp.set(v.employeeId, list);
    }

    return rawEmployees.map((emp) => {
      const empVersions = versionsByEmp.get(emp.id) ?? [];
      const chosen =
        (emp.currentVersionId
          ? empVersions.find((v) => v.id === emp.currentVersionId)
          : undefined) ??
        empVersions.find((v) => v.status === "published") ??
        empVersions[0] ??
        null;

      return {
        id: emp.id,
        name: emp.name,
        title: emp.title ?? null,
        grade: emp.grade ?? "L1",
        status: normalizeEmployeeStatus(emp.status),
        projectId: emp.projectId ?? null,
        currentVersionId: emp.currentVersionId ?? chosen?.id ?? null,
        currentVersion: chosen ? Number(chosen.version) : null,
        capabilities: chosen ? parseStringArray(chosen.capabilitySet) : [],
        activeGrantCount: grantCountByEmp.get(emp.id) ?? 0,
      };
    });
  }

  private mapEnvBindings(
    rows: readonly RawEnvBindingRow[],
  ): SkillMatrixEnvBindingInput[] {
    return rows.map((row) => ({
      id: row.id,
      employeeId: row.employeeId,
      envKey: row.envKey,
      valueKind: row.valueKind,
      credentialId: row.credentialId ?? null,
      description: row.description ?? null,
      enabled: Boolean(row.enabled),
    }));
  }

  private mapCapabilities(
    rows: readonly RawCapabilityRow[],
  ): SkillMatrixCapabilityInput[] {
    return rows.map((row) => ({
      key: row.key,
      label: row.label ?? row.key,
      kind: row.kind ?? "skill",
      visibility: row.visibility ?? "private",
      enabled: Boolean(row.enabled),
      owner: row.owner ?? null,
      backer: row.backer ?? null,
    }));
  }

  private assembleTriggerInputs(
    triggers: readonly RawTriggerRow[],
    runStats: readonly RawTriggerRunStatRow[],
    topicSubs: readonly RawTopicSubscriptionRow[],
  ): SkillMatrixTriggerInput[] {
    const runStatByTriggerId = new Map<string, RawTriggerRunStatRow>();
    for (const stat of runStats) {
      runStatByTriggerId.set(stat.triggerId, stat);
    }

    const out: SkillMatrixTriggerInput[] = [];

    for (const row of triggers) {
      const params = parseJsonRecord(row.params);
      const stat = runStatByTriggerId.get(row.id);
      const explicitCaps = parseStringArray(
        params.requiredCapabilities ?? params.capabilities,
      );
      out.push({
        id: row.id,
        kind: "cron_trigger",
        employeeId: row.employeeId,
        name:
          readOptionalString(params.name) ??
          readOptionalString(params.goal) ??
          readOptionalString(params.title),
        cronExpression: row.cronExpression ?? null,
        timezone: row.timezone ?? null,
        slotKey:
          readOptionalString(params.slotKey) ??
          readOptionalString(params.scheduleGroup),
        environment: readOptionalEnv(params.environment ?? params.env),
        requiredCapabilities: explicitCaps,
        enabled: Boolean(row.enabled),
        recentRunCount: stat ? Number(stat.runCount) || 0 : 0,
        consecutiveFailures: Number(row.consecutiveFailures) || 0,
        lastRunAt: toIsoOrNull(row.lastRunAt ?? stat?.lastStartedAt),
        nextRunAt: toIsoOrNull(row.nextRunAt),
      });
    }

    for (const sub of topicSubs) {
      out.push({
        id: sub.id,
        kind: "topic_subscription",
        employeeId: sub.targetId,
        name: readOptionalString(sub.name),
        topicPattern: sub.topicPattern,
        slotKey: sub.topicPattern,
        enabled: Boolean(sub.enabled),
        lastRunAt: toIsoOrNull(sub.lastMatchedAt),
        matchCount: Number(sub.matchCount) || 0,
      });
    }

    return out;
  }

  private mapOrchestrationNodes(
    rows: readonly RawOrchestrationNodeRow[],
    allowedEmployeeIds: ReadonlySet<string>,
  ): SkillMatrixGraphNodeInput[] {
    const out: SkillMatrixGraphNodeInput[] = [];
    for (const row of rows) {
      const cfg = parseJsonRecord(row.config);
      const empId =
        readOptionalString(cfg.employeeId) ??
        readOptionalString(cfg.employee_id);
      if (!empId || !allowedEmployeeIds.has(empId)) continue;

      const fallbacks = parseStringArray(
        cfg.fallbackEmployeeIds ?? cfg.backupEmployeeIds,
      );
      const reqCaps = parseStringArray(
        cfg.requiredCapabilities ?? cfg.capabilities,
      );
      out.push({
        id: row.id,
        graphId: row.graphId,
        graphName: row.graphName,
        graphVersion:
          row.graphVersion === null || row.graphVersion === undefined
            ? null
            : Number(row.graphVersion),
        graphStatus: row.graphStatus,
        graphOwnerEmployeeId: row.graphOwnerEmployeeId ?? null,
        nodeKey: row.nodeKey,
        nodeType: row.nodeType,
        employeeId: empId,
        fallbackEmployeeIds: fallbacks,
        slotRole:
          readOptionalString(cfg.slotRole) ?? readOptionalString(cfg.role),
        environment: readOptionalEnv(cfg.environment ?? cfg.env),
        requiredCapabilities: reqCaps,
        slaMs:
          row.slaMs === null || row.slaMs === undefined
            ? null
            : Number(row.slaMs),
      });
    }
    return out;
  }

  // ── Parameterized Read-Only SQL Queries (Fail-Open on 42P01) ──────────────

  private async safeQueryRows<T>(
    sourceName: string,
    sql: string,
    params: unknown[],
    degradedSources: string[],
  ): Promise<T[]> {
    try {
      const rows = (await this.dataSource.query(sql, params)) as T[];
      return Array.isArray(rows) ? rows : [];
    } catch (err: unknown) {
      const missingTable = isMissingTableOrColumnError(err);
      const reason = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `[skill-matrix] source "${sourceName}" degraded (${
          missingTable ? "42P01/missing-relation" : "query-error"
        }, fail-open): ${reason}`,
      );
      degradedSources.push(sourceName);
      return [];
    }
  }

  private async loadSingleEmployee(
    employeeId: string,
  ): Promise<RawEmployeeRow | null> {
    const rows = (await this.dataSource.query(
      `
      SELECT
        e."id",
        e."project_id" AS "projectId",
        e."name",
        e."title",
        e."grade",
        e."current_version_id" AS "currentVersionId",
        e."status",
        e."published_at" AS "publishedAt",
        e."updated_at" AS "updatedAt"
      FROM "employee" e
      WHERE e."id" = $1
      LIMIT 1
      `,
      [employeeId],
    )) as RawEmployeeRow[];
    return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
  }

  private async loadGrantedEmployeeIds(
    userId: number,
    now: Date,
    degradedSources: string[],
  ): Promise<string[]> {
    const rows = await this.safeQueryRows<{ employeeId: string }>(
      SKILL_MATRIX_SOURCES.employeeGrant,
      `
      SELECT DISTINCT g."employee_id" AS "employeeId"
      FROM "employee_grant" g
      WHERE g."user_id" = $1
        AND g."principal_kind" = 'user'
        AND g."status" = 'active'
        AND (g."expiry_at" IS NULL OR g."expiry_at" > $2)
      LIMIT $3
      `,
      [userId, now.toISOString(), MAX_EMPLOYEES_SCAN],
      degradedSources,
    );
    return rows
      .map((r) => readOptionalString(r.employeeId))
      .filter((id): id is string => id !== null);
  }

  private async loadEmployees(
    projectId: string | null,
    allowedEmployeeIds: readonly string[] | null,
    degradedSources: string[],
  ): Promise<RawEmployeeRow[]> {
    if (allowedEmployeeIds !== null) {
      return this.safeQueryRows<RawEmployeeRow>(
        SKILL_MATRIX_SOURCES.employee,
        `
        SELECT
          e."id",
          e."project_id" AS "projectId",
          e."name",
          e."title",
          e."grade",
          e."current_version_id" AS "currentVersionId",
          e."status",
          e."published_at" AS "publishedAt",
          e."updated_at" AS "updatedAt"
        FROM "employee" e
        WHERE e."id" = ANY($1::uuid[])
          AND ($2::uuid IS NULL OR e."project_id" = $2)
        ORDER BY e."name" ASC, e."id" ASC
        LIMIT $3
        `,
        [allowedEmployeeIds, projectId, MAX_EMPLOYEES_SCAN],
        degradedSources,
      );
    }

    return this.safeQueryRows<RawEmployeeRow>(
      SKILL_MATRIX_SOURCES.employee,
      `
      SELECT
        e."id",
        e."project_id" AS "projectId",
        e."name",
        e."title",
        e."grade",
        e."current_version_id" AS "currentVersionId",
        e."status",
        e."published_at" AS "publishedAt",
        e."updated_at" AS "updatedAt"
      FROM "employee" e
      WHERE ($1::uuid IS NULL OR e."project_id" = $1)
      ORDER BY e."name" ASC, e."id" ASC
      LIMIT $2
      `,
      [projectId, MAX_EMPLOYEES_SCAN],
      degradedSources,
    );
  }

  private async loadEmployeeVersions(
    employeeIds: readonly string[],
    degradedSources: string[],
  ): Promise<RawVersionRow[]> {
    return this.safeQueryRows<RawVersionRow>(
      SKILL_MATRIX_SOURCES.employeeVersion,
      `
      SELECT
        v."id",
        v."employee_id" AS "employeeId",
        v."version",
        v."capability_set" AS "capabilitySet",
        v."status"
      FROM "employee_version" v
      WHERE v."employee_id" = ANY($1::uuid[])
      ORDER BY v."employee_id" ASC, v."version" DESC
      LIMIT $2
      `,
      [employeeIds, MAX_AUX_SCAN],
      degradedSources,
    );
  }

  private async loadEnvBindings(
    employeeIds: readonly string[],
    degradedSources: string[],
  ): Promise<RawEnvBindingRow[]> {
    // SECURITY INVARIANT: never select `plain_value` or secret material.
    return this.safeQueryRows<RawEnvBindingRow>(
      SKILL_MATRIX_SOURCES.employeeEnvBindings,
      `
      SELECT
        b."id",
        b."employee_id" AS "employeeId",
        b."env_key" AS "envKey",
        b."value_kind" AS "valueKind",
        b."credential_id" AS "credentialId",
        b."description",
        b."enabled"
      FROM "employee_env_bindings" b
      WHERE b."employee_id" = ANY($1::uuid[])
      ORDER BY b."employee_id" ASC, b."env_key" ASC
      LIMIT $2
      `,
      [employeeIds, MAX_AUX_SCAN],
      degradedSources,
    );
  }

  private async loadCapabilities(
    actor: RequestUser | null | undefined,
    degradedSources: string[],
  ): Promise<RawCapabilityRow[]> {
    const viewer = toCapabilityViewer(actor);
    const isAdmin = isAdminViewer(viewer);
    const whereClauses: string[] = [`c."enabled" = true`];
    const params: unknown[] = [];

    if (!isAdmin) {
      const ownerOr: string[] = [];
      if (viewer?.id !== undefined) {
        params.push(`user:${viewer.id}|%`);
        const idIdx = params.length;
        ownerOr.push(
          `c."createdBy" LIKE $${idIdx}`,
          `c."owner" LIKE $${idIdx}`,
        );
      }
      if (viewer?.username) {
        params.push(viewer.username);
        const nameIdx = params.length;
        ownerOr.push(`c."createdBy" = $${nameIdx}`, `c."owner" = $${nameIdx}`);
      }
      const privateMatch = ownerOr.length
        ? `(${ownerOr.join(" OR ")})`
        : "FALSE";
      whereClauses.push(
        `(c."visibility" = 'global' OR (c."visibility" = 'private' AND ${privateMatch}))`,
      );
    }

    params.push(MAX_AUX_SCAN);
    const limitParam = `$${params.length}`;

    const rows = await this.safeQueryRows<RawCapabilityRow>(
      SKILL_MATRIX_SOURCES.capabilities,
      `
      SELECT
        c."id",
        c."key",
        c."kind",
        c."label",
        c."visibility",
        c."enabled",
        c."createdBy",
        c."owner",
        c."backer"
      FROM "capabilities" c
      WHERE ${whereClauses.join(" AND ")}
      ORDER BY c."key" ASC
      LIMIT ${limitParam}
      `,
      params,
      degradedSources,
    );

    if (isAdmin) {
      return rows;
    }

    return rows.filter((row) =>
      canViewCapability(
        {
          visibility: row.visibility ?? "",
          createdBy: row.createdBy ?? null,
          owner: row.owner ?? null,
        },
        viewer,
      ),
    );
  }

  private async loadActiveTriggers(
    employeeIds: readonly string[],
    degradedSources: string[],
  ): Promise<RawTriggerRow[]> {
    return this.safeQueryRows<RawTriggerRow>(
      SKILL_MATRIX_SOURCES.employeeTrigger,
      `
      SELECT
        t."id",
        t."employee_id" AS "employeeId",
        t."employee_version_id" AS "employeeVersionId",
        t."kind",
        t."cron_expression" AS "cronExpression",
        t."timezone",
        t."params",
        t."enabled",
        t."next_run_at" AS "nextRunAt",
        t."last_run_at" AS "lastRunAt",
        t."consecutiveFailures" AS "consecutiveFailures"
      FROM "employee_trigger" t
      WHERE t."enabled" = true
        AND t."employee_id" = ANY($1::uuid[])
      ORDER BY t."employee_id" ASC, t."id" ASC
      LIMIT $2
      `,
      [employeeIds, MAX_AUX_SCAN],
      degradedSources,
    );
  }

  private async loadTriggerRunStats(
    employeeIds: readonly string[],
    now: Date,
    degradedSources: string[],
  ): Promise<RawTriggerRunStatRow[]> {
    const since = new Date(now.getTime() - TRIGGER_RUNS_WINDOW_DAYS * DAY_MS);
    return this.safeQueryRows<RawTriggerRunStatRow>(
      SKILL_MATRIX_SOURCES.employeeTriggerRuns,
      `
      SELECT
        r."triggerId" AS "triggerId",
        r."employeeId" AS "employeeId",
        COUNT(*)::int AS "runCount",
        MAX(r."startedAt") AS "lastStartedAt"
      FROM "employee_trigger_runs" r
      WHERE r."employeeId" = ANY($1::uuid[])
        AND r."startedAt" >= $2
      GROUP BY r."triggerId", r."employeeId"
      LIMIT $3
      `,
      [employeeIds, since.toISOString(), MAX_AUX_SCAN],
      degradedSources,
    );
  }

  private async loadActiveTopicSubscriptions(
    employeeIds: readonly string[],
    degradedSources: string[],
  ): Promise<RawTopicSubscriptionRow[]> {
    return this.safeQueryRows<RawTopicSubscriptionRow>(
      SKILL_MATRIX_SOURCES.agentTopicSubscriptions,
      `
      SELECT
        s."id",
        s."name",
        s."description",
        s."project_id" AS "projectId",
        s."topic_pattern" AS "topicPattern",
        s."target_kind" AS "targetKind",
        s."target_id" AS "targetId",
        s."enabled",
        s."last_matched_at" AS "lastMatchedAt",
        s."match_count" AS "matchCount"
      FROM "agent_topic_subscriptions" s
      WHERE s."enabled" = true
        AND s."target_kind" = 'employee'
        AND s."target_id" = ANY($1::uuid[])
      ORDER BY s."topic_pattern" ASC, s."id" ASC
      LIMIT $2
      `,
      [employeeIds, MAX_AUX_SCAN],
      degradedSources,
    );
  }

  private async loadActiveOrchestrationNodes(
    degradedSources: string[],
  ): Promise<RawOrchestrationNodeRow[]> {
    return this.safeQueryRows<RawOrchestrationNodeRow>(
      SKILL_MATRIX_SOURCES.orchestrationNode,
      `
      SELECT
        n."id",
        n."graph_id" AS "graphId",
        g."name" AS "graphName",
        g."version" AS "graphVersion",
        g."status" AS "graphStatus",
        g."owner_employee_id" AS "graphOwnerEmployeeId",
        n."node_key" AS "nodeKey",
        n."node_type" AS "nodeType",
        n."config",
        n."sla_ms" AS "slaMs"
      FROM "orchestration_node" n
      INNER JOIN "orchestration_graph" g ON g."id" = n."graph_id"
      WHERE g."status" = 'active'
        AND n."node_type" = 'employee_node'
      ORDER BY g."name" ASC, n."node_key" ASC
      LIMIT $1
      `,
      [MAX_AUX_SCAN],
      degradedSources,
    );
  }

  private async loadActiveOwnedGraphs(
    employeeId: string,
    degradedSources: string[],
  ): Promise<RawOwnedGraphRow[]> {
    return this.safeQueryRows<RawOwnedGraphRow>(
      SKILL_MATRIX_SOURCES.orchestrationGraph,
      `
      SELECT
        g."id" AS "graphId",
        g."name" AS "graphName",
        g."version" AS "graphVersion",
        g."owner_employee_id" AS "ownerEmployeeId"
      FROM "orchestration_graph" g
      WHERE g."status" = 'active'
        AND g."owner_employee_id" = $1
      ORDER BY g."name" ASC, g."id" ASC
      LIMIT $2
      `,
      [employeeId, MAX_AUX_SCAN],
      degradedSources,
    );
  }

  private async loadActiveGrants(
    employeeIds: readonly string[],
    now: Date,
    degradedSources: string[],
  ): Promise<RawGrantRow[]> {
    return this.safeQueryRows<RawGrantRow>(
      SKILL_MATRIX_SOURCES.employeeGrant,
      `
      SELECT
        g."id",
        g."employee_id" AS "employeeId",
        g."user_id" AS "userId",
        g."principal_kind" AS "principalKind",
        g."principal_ref" AS "principalRef",
        g."capability_subset" AS "capabilitySubset",
        g."expiry_at" AS "expiryAt",
        g."status",
        g."granted_by" AS "grantedBy",
        g."granted_at" AS "grantedAt"
      FROM "employee_grant" g
      WHERE g."status" = 'active'
        AND (g."expiry_at" IS NULL OR g."expiry_at" > $1)
        AND g."employee_id" = ANY($2::uuid[])
      ORDER BY g."employee_id" ASC, g."granted_at" DESC
      LIMIT $3
      `,
      [now.toISOString(), employeeIds, MAX_AUX_SCAN],
      degradedSources,
    );
  }
}
