// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1176 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import {
  filterExecutorCandidates,
  hasAllRequiredTags,
  hasAnyAffinityTag,
  hasNoAntiAffinityTag,
  satisfiesRuntime,
} from "../executor-filters.util";
import { computeExecutorLoadScore } from "../executor-score.util";
import {
  EXECUTOR_CAPACITY_DEFAULT_HIGH_WATERMARK_PCT,
  EXECUTOR_CAPACITY_DEFAULT_OVERLOAD_PCT,
  EXECUTOR_CAPACITY_DEFAULT_STALE_SEC,
  EXECUTOR_CAPACITY_MAX_HIGH_WATERMARK_PCT,
  EXECUTOR_CAPACITY_MAX_OVERLOAD_PCT,
  EXECUTOR_CAPACITY_MAX_STALE_SEC,
  EXECUTOR_CAPACITY_MIN_HIGH_WATERMARK_PCT,
  EXECUTOR_CAPACITY_MIN_OVERLOAD_PCT,
  EXECUTOR_CAPACITY_MIN_STALE_SEC,
  EXECUTOR_CAPACITY_SECTIONS,
  type ExecutorCapacityHealthQueryDto,
  type ExecutorCapacityHealthResponseDto,
  type ExecutorCapacitySummaryDto,
  type ExecutorCapacityThresholdsDto,
  type ExecutorClusterHealthLevel,
  type ExecutorGroupCapacitySummaryDto,
  type ExecutorLivenessState,
  type ExecutorNodeCapacityDto,
  type ExecutorRebalanceTargetDto,
  type ExecutorSpofBoundNodeDto,
  type ExecutorSpofTaskRiskDto,
  type ExecutorWatermarkState,
  type RebalanceMatchQuality,
  type SpofBindingType,
  type SpofRiskReason,
  type SpofSeverity,
} from "./dto/executor-capacity.dto";

const MAX_EXECUTORS_SCAN = 2000;
const MAX_TASKS_SCAN = 5000;
const MAX_SPOF_TASKS_RETURNED = 200;
const MAX_RECOMMENDED_TARGETS_PER_TASK = 3;
const MAX_CLUSTER_REBALANCE_TARGETS = 10;

const CPU_SATURATED_PCT = 95;
const MEM_SATURATED_PCT = 95;
const CPU_OVERLOADED_PCT = 85;
const MEM_OVERLOADED_PCT = 85;
const CPU_ELEVATED_PCT = 70;
const MEM_ELEVATED_PCT = 70;

const UNGROUPED_LABEL = "ungrouped";

interface RawExecutorCapacityRow {
  id: string;
  appName: string;
  address: string;
  status: string;
  offlineReason: string | null;
  consecutiveHeartbeatMisses: number | string | null;
  type: string;
  dispatchMode: string | null;
  capabilities: string | string[] | null;
  lastHeartbeat: Date | string | null;
  runningTaskCount: number | string | null;
  reservedSlots: number | string | null;
  broadcastReservedCount: number | string | null;
  maxConcurrentTasks: number | string | null;
  cpuUsage: number | string | null;
  memUsage: number | string | null;
  diskUsage: number | string | null;
  networkLatency: number | string | null;
  deadLetterCount: number | string | null;
  groupName: string | null;
  tags: string | string[] | null;
}

interface RawTaskCapacityRow {
  id: string;
  name: string;
  status: string;
  triggerType: string;
  runtime: string;
  priority: string | number | null;
  executeMode: string | null;
  executorId: string | null;
  executorAppName: string | null;
  executorGroup: string | null;
  executorTags: string | string[] | null;
  executorAffinityTags: string | string[] | null;
  executorAntiAffinityTags: string | string[] | null;
}

interface NormalizedTask {
  id: string;
  name: string;
  status: string;
  triggerType: string;
  runtime: string;
  priority: "low" | "normal" | "high" | "critical";
  executeMode: string;
  executorId: string | null;
  executorAppName: string | null;
  executorGroup: string | null;
  executorTags: string[];
  executorAffinityTags: string[];
  executorAntiAffinityTags: string[];
}

type ResolvedThresholds = ExecutorCapacityThresholdsDto;

const WATERMARK_RISK_ORDER: Record<ExecutorWatermarkState, number> = {
  offline: 0,
  stale: 1,
  saturated: 2,
  overloaded: 3,
  elevated: 4,
  normal: 5,
};

const SEVERITY_ORDER: Record<SpofSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

const PRIORITY_ORDER: Record<string, number> = {
  critical: 0,
  high: 1,
  normal: 2,
  low: 3,
};

const MATCH_QUALITY_ORDER: Record<RebalanceMatchQuality, number> = {
  exact_match: 0,
  group_match: 1,
  runtime_fallback: 2,
};

function clampInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const rounded = Math.trunc(value);
  return Math.min(Math.max(rounded, min), max);
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function toNonNegInt(value: number | string | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.trunc(parsed);
}

function toNonNegIntOrNull(
  value: number | string | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.trunc(parsed);
}

function toPositiveIntOrNull(
  value: number | string | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.trunc(parsed);
}

function toFiniteNumberOrNull(
  value: number | string | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? roundTo(parsed, 1) : null;
}

function toDateOrNull(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseStringArray(
  value: string | string[] | null | undefined,
): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value
      .map((item) => String(item).trim())
      .filter((item) => item.length > 0);
  }
  if (typeof value === "string") {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return [];
}

function normalizeOptionalText(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizePriority(
  value: string | number | null | undefined,
): "low" | "normal" | "high" | "critical" {
  if (typeof value === "number") {
    if (value === 4) return "critical";
    if (value === 3) return "high";
    if (value === 1) return "low";
    return "normal";
  }
  const normalized = String(value ?? "")
    .trim()
    .toLowerCase();
  if (
    normalized === "low" ||
    normalized === "normal" ||
    normalized === "high" ||
    normalized === "critical"
  ) {
    return normalized;
  }
  if (normalized === "4") return "critical";
  if (normalized === "3") return "high";
  if (normalized === "1") return "low";
  return "normal";
}

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "unknown");
  return raw.replace(/[\r\n\t]+/g, " ").slice(0, 200);
}

function resolveThresholds(
  query?: ExecutorCapacityHealthQueryDto,
): ResolvedThresholds {
  const staleHeartbeatSec = clampInt(
    query?.staleHeartbeatSec,
    EXECUTOR_CAPACITY_DEFAULT_STALE_SEC,
    EXECUTOR_CAPACITY_MIN_STALE_SEC,
    EXECUTOR_CAPACITY_MAX_STALE_SEC,
  );
  const overloadThresholdPct = clampInt(
    query?.overloadThresholdPct,
    EXECUTOR_CAPACITY_DEFAULT_OVERLOAD_PCT,
    EXECUTOR_CAPACITY_MIN_OVERLOAD_PCT,
    EXECUTOR_CAPACITY_MAX_OVERLOAD_PCT,
  );
  const rawHighPct = clampInt(
    query?.highWatermarkPct,
    EXECUTOR_CAPACITY_DEFAULT_HIGH_WATERMARK_PCT,
    EXECUTOR_CAPACITY_MIN_HIGH_WATERMARK_PCT,
    EXECUTOR_CAPACITY_MAX_HIGH_WATERMARK_PCT,
  );
  const highWatermarkPct = Math.min(rawHighPct, overloadThresholdPct - 1);
  const agingWarnSec = Math.max(
    1,
    Math.min(staleHeartbeatSec - 1, Math.floor(staleHeartbeatSec * 0.6)),
  );
  const groupName = normalizeOptionalText(query?.groupName);
  const includePausedTasks = Boolean(query?.includePausedTasks);

  return {
    staleHeartbeatSec,
    agingWarnSec,
    highWatermarkPct,
    overloadThresholdPct,
    groupName,
    includePausedTasks,
  };
}

function toBoundNodeSnapshot(
  node: ExecutorNodeCapacityDto,
): ExecutorSpofBoundNodeDto {
  return {
    executorId: node.executorId,
    appName: node.appName,
    address: node.address,
    groupName: node.groupName,
    livenessState: node.livenessState,
    watermarkState: node.watermarkState,
    occupiedSlots: node.occupiedSlots,
    maxConcurrentTasks: node.maxConcurrentTasks,
    slotUtilizationPct: node.slotUtilizationPct,
    heartbeatAgeSec: node.heartbeatAgeSec,
  };
}

function buildRebalanceReason(
  node: ExecutorNodeCapacityDto,
  matchQuality: RebalanceMatchQuality,
): string {
  const slotDesc =
    node.maxConcurrentTasks !== null && node.slotUtilizationPct !== null
      ? `并发水位 ${node.slotUtilizationPct.toFixed(1)}%（剩余 ${node.availableSlots ?? 0}/${node.maxConcurrentTasks} 槽位）`
      : `当前占用 ${node.occupiedSlots} 槽位（不限并发）`;
  const scoreDesc = `综合负载分 ${node.loadScore.toFixed(3)}`;
  if (matchQuality === "exact_match") {
    return `同分组且标签/运行时完全匹配的健康低负载节点，${slotDesc}，${scoreDesc}`;
  }
  if (matchQuality === "group_match") {
    return `同分组运行时匹配的健康在线节点，${slotDesc}，${scoreDesc}`;
  }
  return `跨分组或标签放宽后的运行时兼容低负载节点（迁移前需核对分组/标签约束），${slotDesc}，${scoreDesc}`;
}

function toRebalanceTargetDto(
  node: ExecutorNodeCapacityDto,
  matchQuality: RebalanceMatchQuality,
): ExecutorRebalanceTargetDto {
  return {
    executorId: node.executorId,
    appName: node.appName,
    address: node.address,
    groupName: node.groupName,
    dispatchMode: node.dispatchMode,
    occupiedSlots: node.occupiedSlots,
    maxConcurrentTasks: node.maxConcurrentTasks,
    availableSlots: node.availableSlots,
    slotUtilizationPct: node.slotUtilizationPct,
    cpuUsage: node.cpuUsage,
    memUsage: node.memUsage,
    loadScore: node.loadScore,
    watermarkState: node.watermarkState,
    capabilities: node.capabilities,
    tags: node.tags,
    matchQuality,
    reason: buildRebalanceReason(node, matchQuality),
  };
}

function compareHealthyNodes(
  a: ExecutorNodeCapacityDto,
  b: ExecutorNodeCapacityDto,
): number {
  const wmDiff =
    (a.watermarkState === "normal" ? 0 : 1) -
    (b.watermarkState === "normal" ? 0 : 1);
  if (wmDiff !== 0) return wmDiff;
  if (a.loadScore !== b.loadScore) return a.loadScore - b.loadScore;
  const utilA = a.slotUtilizationPct ?? 0;
  const utilB = b.slotUtilizationPct ?? 0;
  if (utilA !== utilB) return utilA - utilB;
  if (a.occupiedSlots !== b.occupiedSlots) {
    return a.occupiedSlots - b.occupiedSlots;
  }
  return a.executorId.localeCompare(b.executorId);
}

/**
 * 执行器集群容量水位与单点故障（SPOF）风险诊断只读服务（零迁移）。
 *
 * 通过 `@InjectDataSource()` 执行有界参数化只读 SQL，分别从 `executors` 与 `tasks`
 * 聚合实时节点活性、并发槽位水位、SPOF 高危绑定/单节点路由池任务，并复用平台同源的
 * 过滤与负载评分函数推荐健康低负载再均衡目标节点。
 */
@Injectable()
export class ExecutorCapacityService {
  private readonly logger = new Logger(ExecutorCapacityService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  async getClusterCapacityHealth(
    query?: ExecutorCapacityHealthQueryDto,
    now: Date = new Date(),
  ): Promise<ExecutorCapacityHealthResponseDto> {
    const thresholds = resolveThresholds(query);
    const degradedSections: string[] = [];
    const taskStatuses = thresholds.includePausedTasks
      ? ["active", "paused"]
      : ["active"];

    const [executorsSettled, tasksSettled] = await Promise.allSettled([
      this.queryExecutors(thresholds.groupName),
      this.queryTasks(taskStatuses, thresholds.groupName),
    ]);

    let rawExecutors: RawExecutorCapacityRow[] = [];
    let executorsDegraded = false;
    if (executorsSettled.status === "fulfilled") {
      rawExecutors = executorsSettled.value;
    } else {
      executorsDegraded = true;
      this.recordDegraded(
        EXECUTOR_CAPACITY_SECTIONS.executors,
        executorsSettled.reason,
        degradedSections,
      );
    }

    let rawTasks: RawTaskCapacityRow[] = [];
    let tasksDegraded = false;
    if (tasksSettled.status === "fulfilled") {
      rawTasks = tasksSettled.value;
    } else {
      tasksDegraded = true;
      this.recordDegraded(
        EXECUTOR_CAPACITY_SECTIONS.tasks,
        tasksSettled.reason,
        degradedSections,
      );
    }

    const evaluatedNodes = rawExecutors.map((row) =>
      this.evaluateNode(row, thresholds, now),
    );
    const nodesById = new Map<string, ExecutorNodeCapacityDto>();
    const nodesByAppName = new Map<string, ExecutorNodeCapacityDto[]>();
    for (const node of evaluatedNodes) {
      nodesById.set(node.executorId, node);
      const bucket = nodesByAppName.get(node.appName) ?? [];
      bucket.push(node);
      nodesByAppName.set(node.appName, bucket);
    }

    const normalizedTasks = rawTasks
      .map((row) => this.normalizeTask(row))
      .filter((task) =>
        this.isTaskInScope(
          task,
          thresholds.groupName,
          nodesById,
          nodesByAppName,
        ),
      );

    // 回填每个节点的显式钉定/按名绑定任务数
    for (const task of normalizedTasks) {
      if (task.executorId) {
        const pinnedNode = nodesById.get(task.executorId);
        if (pinnedNode) pinnedNode.pinnedTaskCount += 1;
      } else if (task.executorAppName) {
        const matched = nodesByAppName.get(task.executorAppName) ?? [];
        for (const node of matched) {
          node.appNameBoundTaskCount += 1;
        }
      }
    }

    const healthyCandidates = evaluatedNodes
      .filter((node) => node.isHealthyCandidate)
      .sort(compareHealthyNodes);

    const allSpofTasks: ExecutorSpofTaskRiskDto[] =
      !executorsDegraded && !tasksDegraded
        ? this.detectSpofTasks(
            normalizedTasks,
            evaluatedNodes,
            nodesById,
            nodesByAppName,
            healthyCandidates,
          )
        : [];

    allSpofTasks.sort((a, b) => {
      const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
      if (sevDiff !== 0) return sevDiff;
      const priDiff =
        (PRIORITY_ORDER[a.priority] ?? 2) - (PRIORITY_ORDER[b.priority] ?? 2);
      if (priDiff !== 0) return priDiff;
      return a.taskName.localeCompare(b.taskName);
    });

    const sortedNodes = [...evaluatedNodes].sort((a, b) => {
      const wmDiff =
        WATERMARK_RISK_ORDER[a.watermarkState] -
        WATERMARK_RISK_ORDER[b.watermarkState];
      if (wmDiff !== 0) return wmDiff;
      if (b.loadScore !== a.loadScore) return b.loadScore - a.loadScore;
      return a.appName.localeCompare(b.appName);
    });

    const rebalanceTargets = healthyCandidates
      .slice(0, MAX_CLUSTER_REBALANCE_TARGETS)
      .map((node) =>
        toRebalanceTargetDto(
          node,
          node.watermarkState === "normal" ? "exact_match" : "group_match",
        ),
      );

    const summary = this.buildSummary(
      evaluatedNodes,
      normalizedTasks.length,
      allSpofTasks,
      healthyCandidates.length,
    );
    const groupSummaries = this.buildGroupSummaries(
      evaluatedNodes,
      allSpofTasks,
    );
    const { healthScore, healthLevel } = this.computeClusterHealth(
      summary,
      thresholds,
      degradedSections,
    );

    return {
      generatedAt: now.toISOString(),
      healthScore,
      healthLevel,
      thresholds,
      summary,
      groupSummaries,
      nodes: sortedNodes,
      spofTasks: allSpofTasks.slice(0, MAX_SPOF_TASKS_RETURNED),
      rebalanceTargets,
      degradedSections,
    };
  }

  private async queryExecutors(
    groupName: string | null,
  ): Promise<RawExecutorCapacityRow[]> {
    const rows = await this.dataSource.query(
      `SELECT
         e."id",
         e."appName",
         e."address",
         e."status",
         e."offlineReason",
         e."consecutiveHeartbeatMisses",
         e."type",
         e."dispatchMode",
         e."capabilities",
         e."lastHeartbeat",
         e."runningTaskCount",
         e."reservedSlots",
         e."broadcastReservedCount",
         e."maxConcurrentTasks",
         e."cpuUsage",
         e."memUsage",
         e."diskUsage",
         e."networkLatency",
         e."deadLetterCount",
         e."groupName",
         e."tags"
       FROM "executors" e
       WHERE ($1::text IS NULL OR e."groupName" = $1)
       ORDER BY e."createdAt" ASC, e."id" ASC
       LIMIT $2`,
      [groupName, MAX_EXECUTORS_SCAN],
    );
    return Array.isArray(rows) ? (rows as RawExecutorCapacityRow[]) : [];
  }

  private async queryTasks(
    statuses: string[],
    groupName: string | null,
  ): Promise<RawTaskCapacityRow[]> {
    const rows = await this.dataSource.query(
      `SELECT
         t."id",
         t."name",
         t."status",
         t."triggerType",
         t."runtime",
         t."priority",
         t."executeMode",
         t."executorId",
         t."executorAppName",
         t."executorGroup",
         t."executorTags",
         t."executorAffinityTags",
         t."executorAntiAffinityTags"
       FROM "tasks" t
       WHERE t."deletedAt" IS NULL
         AND t."status"::text = ANY($1::text[])
         AND (
           $2::text IS NULL
           OR t."executorGroup" = $2
           OR t."executorId" IS NOT NULL
           OR t."executorAppName" IS NOT NULL
         )
       ORDER BY t."updatedAt" DESC, t."id" ASC
       LIMIT $3`,
      [statuses, groupName, MAX_TASKS_SCAN],
    );
    return Array.isArray(rows) ? (rows as RawTaskCapacityRow[]) : [];
  }

  private evaluateNode(
    row: RawExecutorCapacityRow,
    thresholds: ResolvedThresholds,
    now: Date,
  ): ExecutorNodeCapacityDto {
    const status: "online" | "offline" =
      String(row.status).toLowerCase() === "online" ? "online" : "offline";
    const lastHeartbeatDate = toDateOrNull(row.lastHeartbeat);
    const heartbeatAgeSec = lastHeartbeatDate
      ? Math.max(
          0,
          Math.floor((now.getTime() - lastHeartbeatDate.getTime()) / 1000),
        )
      : null;
    const consecutiveHeartbeatMisses = toNonNegInt(
      row.consecutiveHeartbeatMisses,
    );

    let livenessState: ExecutorLivenessState;
    if (status === "offline") {
      livenessState = "offline";
    } else if (
      heartbeatAgeSec === null ||
      heartbeatAgeSec >= thresholds.staleHeartbeatSec ||
      consecutiveHeartbeatMisses >= 1
    ) {
      livenessState = "stale_heartbeat";
    } else {
      livenessState = "online";
    }

    const heartbeatAgingWarning =
      livenessState === "stale_heartbeat" ||
      (livenessState === "online" &&
        heartbeatAgeSec !== null &&
        heartbeatAgeSec >= thresholds.agingWarnSec);

    const runningTaskCount = toNonNegInt(row.runningTaskCount);
    const reservedSlots = toNonNegIntOrNull(row.reservedSlots);
    const broadcastReservedCount = toNonNegInt(row.broadcastReservedCount);
    const occupiedSlots = runningTaskCount + broadcastReservedCount;
    const actualRunningTasks =
      reservedSlots !== null
        ? Math.max(0, runningTaskCount - reservedSlots)
        : runningTaskCount;
    const maxConcurrentTasks = toPositiveIntOrNull(row.maxConcurrentTasks);
    const availableSlots =
      maxConcurrentTasks !== null
        ? Math.max(0, maxConcurrentTasks - occupiedSlots)
        : null;
    const slotUtilizationPct =
      maxConcurrentTasks !== null
        ? roundTo((occupiedSlots / maxConcurrentTasks) * 100, 1)
        : null;

    const cpuUsage = toFiniteNumberOrNull(row.cpuUsage);
    const memUsage = toFiniteNumberOrNull(row.memUsage);
    const diskUsage = toFiniteNumberOrNull(row.diskUsage);
    const networkLatency = toFiniteNumberOrNull(row.networkLatency);
    const deadLetterCount = toNonNegIntOrNull(row.deadLetterCount);

    const loadScore = roundTo(
      computeExecutorLoadScore({
        runningTaskCount: occupiedSlots,
        maxConcurrentTasks,
        cpuUsage,
        memUsage,
      }),
      3,
    );

    let watermarkState: ExecutorWatermarkState;
    if (livenessState === "offline") {
      watermarkState = "offline";
    } else if (livenessState === "stale_heartbeat") {
      watermarkState = "stale";
    } else if (
      (maxConcurrentTasks !== null && occupiedSlots >= maxConcurrentTasks) ||
      (cpuUsage !== null && cpuUsage >= CPU_SATURATED_PCT) ||
      (memUsage !== null && memUsage >= MEM_SATURATED_PCT)
    ) {
      watermarkState = "saturated";
    } else if (
      (slotUtilizationPct !== null &&
        slotUtilizationPct >= thresholds.overloadThresholdPct) ||
      (cpuUsage !== null && cpuUsage >= CPU_OVERLOADED_PCT) ||
      (memUsage !== null && memUsage >= MEM_OVERLOADED_PCT)
    ) {
      watermarkState = "overloaded";
    } else if (
      (slotUtilizationPct !== null &&
        slotUtilizationPct >= thresholds.highWatermarkPct) ||
      (cpuUsage !== null && cpuUsage >= CPU_ELEVATED_PCT) ||
      (memUsage !== null && memUsage >= MEM_ELEVATED_PCT) ||
      heartbeatAgingWarning ||
      (deadLetterCount !== null && deadLetterCount > 0)
    ) {
      watermarkState = "elevated";
    } else {
      watermarkState = "normal";
    }

    const isOverloaded =
      watermarkState === "overloaded" || watermarkState === "saturated";
    const isHealthyCandidate =
      livenessState === "online" &&
      !isOverloaded &&
      (availableSlots === null || availableSlots > 0);

    return {
      executorId: String(row.id),
      appName: String(row.appName ?? ""),
      address: String(row.address ?? ""),
      groupName: normalizeOptionalText(row.groupName),
      type: String(row.type ?? "python"),
      dispatchMode: row.dispatchMode === "pull" ? "pull" : "push",
      status,
      offlineReason: normalizeOptionalText(row.offlineReason),
      livenessState,
      watermarkState,
      lastHeartbeat: lastHeartbeatDate ? lastHeartbeatDate.toISOString() : null,
      heartbeatAgeSec,
      heartbeatAgingWarning,
      consecutiveHeartbeatMisses,
      runningTaskCount,
      reservedSlots,
      broadcastReservedCount,
      occupiedSlots,
      actualRunningTasks,
      maxConcurrentTasks,
      availableSlots,
      slotUtilizationPct,
      cpuUsage,
      memUsage,
      diskUsage,
      networkLatency,
      deadLetterCount,
      loadScore,
      capabilities: parseStringArray(row.capabilities),
      tags: parseStringArray(row.tags),
      pinnedTaskCount: 0,
      appNameBoundTaskCount: 0,
      isOverloaded,
      isHealthyCandidate,
    };
  }

  private normalizeTask(row: RawTaskCapacityRow): NormalizedTask {
    return {
      id: String(row.id),
      name: String(row.name ?? ""),
      status: String(row.status ?? "active"),
      triggerType: String(row.triggerType ?? "manual"),
      runtime: String(row.runtime ?? "python"),
      priority: normalizePriority(row.priority),
      executeMode: String(row.executeMode ?? "single"),
      executorId: normalizeOptionalText(row.executorId),
      executorAppName: normalizeOptionalText(row.executorAppName),
      executorGroup: normalizeOptionalText(row.executorGroup),
      executorTags: parseStringArray(row.executorTags),
      executorAffinityTags: parseStringArray(row.executorAffinityTags),
      executorAntiAffinityTags: parseStringArray(row.executorAntiAffinityTags),
    };
  }

  private isTaskInScope(
    task: NormalizedTask,
    groupName: string | null,
    nodesById: Map<string, ExecutorNodeCapacityDto>,
    nodesByAppName: Map<string, ExecutorNodeCapacityDto[]>,
  ): boolean {
    if (!groupName) return true;
    if (task.executorGroup === groupName) return true;
    if (task.executorId && nodesById.has(task.executorId)) return true;
    if (task.executorAppName && nodesByAppName.has(task.executorAppName)) {
      return true;
    }
    return false;
  }

  private detectSpofTasks(
    tasks: NormalizedTask[],
    allNodes: ExecutorNodeCapacityDto[],
    nodesById: Map<string, ExecutorNodeCapacityDto>,
    nodesByAppName: Map<string, ExecutorNodeCapacityDto[]>,
    healthyCandidates: ExecutorNodeCapacityDto[],
  ): ExecutorSpofTaskRiskDto[] {
    const risks: ExecutorSpofTaskRiskDto[] = [];

    for (const task of tasks) {
      const risk = task.executorId
        ? this.evaluatePinnedExecutorIdTask(
            task,
            nodesById.get(task.executorId) ?? null,
            healthyCandidates,
          )
        : task.executorAppName
          ? this.evaluatePinnedAppNameTask(
              task,
              nodesByAppName.get(task.executorAppName) ?? [],
              healthyCandidates,
            )
          : this.evaluateRoutingPoolTask(task, allNodes, healthyCandidates);

      if (risk) {
        risks.push(risk);
      }
    }

    return risks;
  }

  private evaluatePinnedExecutorIdTask(
    task: NormalizedTask,
    target: ExecutorNodeCapacityDto | null,
    healthyCandidates: ExecutorNodeCapacityDto[],
  ): ExecutorSpofTaskRiskDto {
    let severity: SpofSeverity;
    let riskReason: SpofRiskReason;
    let riskSummary: string;

    if (!target) {
      severity = "critical";
      riskReason = "pinned_node_missing";
      riskSummary = `任务钉定的执行器 ${task.executorId} 已不存在，触发将直接失败（无回退节点）`;
    } else if (target.livenessState === "offline") {
      severity = "critical";
      riskReason = "pinned_node_offline";
      riskSummary = `任务钉定在离线单节点 ${target.appName}（${target.address}），触发将立即失败`;
    } else if (target.livenessState === "stale_heartbeat") {
      severity = "high";
      riskReason = "pinned_node_stale";
      riskSummary = `任务钉定的单节点 ${target.appName} 心跳已老化（${target.heartbeatAgeSec ?? "未知"}s / 漏报 ${target.consecutiveHeartbeatMisses} 轮），存在随时失联风险`;
    } else if (target.isOverloaded) {
      severity = "high";
      riskReason = "pinned_node_overloaded";
      riskSummary = `任务钉定的单节点 ${target.appName} 处于 ${target.watermarkState} 高负载状态（占用 ${target.occupiedSlots}/${target.maxConcurrentTasks ?? "∞"} 槽位），极易排队阻塞`;
    } else {
      const isScheduledOrImportant =
        task.triggerType === "cron" ||
        task.triggerType === "fixed_rate" ||
        task.priority === "high" ||
        task.priority === "critical";
      severity = isScheduledOrImportant ? "medium" : "low";
      riskReason = "single_node_pin";
      riskSummary = `任务硬钉定到单节点 ${target.appName}，无故障转移备节点；建议解除钉定或改用分组/标签池`;
    }

    const onlineMatchingNodes = target && target.status === "online" ? 1 : 0;
    const healthyMatchingNodes = target && target.isHealthyCandidate ? 1 : 0;

    return this.buildSpofRiskDto(task, {
      bindingType: "pinned_executor_id",
      severity,
      riskReason,
      riskSummary,
      onlineMatchingNodes,
      healthyMatchingNodes,
      boundNode: target ? toBoundNodeSnapshot(target) : null,
      recommendedTargets: this.recommendTargetsForTask(
        task,
        healthyCandidates,
        target?.executorId ?? null,
        target?.groupName ?? null,
      ),
    });
  }

  private evaluatePinnedAppNameTask(
    task: NormalizedTask,
    matchedNodes: ExecutorNodeCapacityDto[],
    healthyCandidates: ExecutorNodeCapacityDto[],
  ): ExecutorSpofTaskRiskDto | null {
    const onlineNodes = matchedNodes.filter((n) => n.status === "online");
    const freshOnlineNodes = onlineNodes.filter(
      (n) => n.livenessState === "online",
    );
    const healthyOnlineNodes = freshOnlineNodes.filter(
      (n) => n.isHealthyCandidate,
    );

    if (healthyOnlineNodes.length >= 2) {
      return null;
    }

    const primaryNode = onlineNodes[0] ?? matchedNodes[0] ?? null;
    let severity: SpofSeverity;
    let riskReason: SpofRiskReason;
    let riskSummary: string;

    if (matchedNodes.length === 0) {
      severity = "critical";
      riskReason = "app_name_no_target";
      riskSummary = `任务按应用名绑定 "${task.executorAppName}"，但集群中不存在同名执行器`;
    } else if (onlineNodes.length === 0) {
      severity = "critical";
      riskReason = "pinned_node_offline";
      riskSummary = `任务按应用名绑定 "${task.executorAppName}"，对应 ${matchedNodes.length} 台执行器已全部离线`;
    } else if (freshOnlineNodes.length === 0) {
      severity = "high";
      riskReason = "pinned_node_stale";
      riskSummary = `任务按应用名绑定 "${task.executorAppName}"，仅存的在线节点心跳均已老化`;
    } else if (healthyOnlineNodes.length === 0) {
      severity = "high";
      riskReason = "pinned_node_overloaded";
      riskSummary = `任务按应用名绑定 "${task.executorAppName}"，所有在线匹配节点均已过载或饱和`;
    } else {
      severity = "medium";
      riskReason = "single_node_pool";
      riskSummary = `任务按应用名绑定 "${task.executorAppName}"，当前仅 1 台健康在线节点（${healthyOnlineNodes[0].address}），无故障冗余`;
    }

    const excludeId =
      matchedNodes.length === 1 ? matchedNodes[0].executorId : null;
    return this.buildSpofRiskDto(task, {
      bindingType: "pinned_app_name",
      severity,
      riskReason,
      riskSummary,
      onlineMatchingNodes: onlineNodes.length,
      healthyMatchingNodes: healthyOnlineNodes.length,
      boundNode: primaryNode ? toBoundNodeSnapshot(primaryNode) : null,
      recommendedTargets: this.recommendTargetsForTask(
        task,
        healthyCandidates,
        excludeId,
        primaryNode?.groupName ?? null,
      ),
    });
  }

  private evaluateRoutingPoolTask(
    task: NormalizedTask,
    allNodes: ExecutorNodeCapacityDto[],
    healthyCandidates: ExecutorNodeCapacityDto[],
  ): ExecutorSpofTaskRiskDto | null {
    const matchedNodes = filterExecutorCandidates(
      allNodes,
      {
        group: task.executorGroup,
        tags: task.executorTags,
        affinityTags: task.executorAffinityTags,
        antiAffinityTags: task.executorAntiAffinityTags,
        runtime: task.runtime,
      },
      "dispatch",
    );

    const onlineNodes = matchedNodes.filter((n) => n.status === "online");
    const freshOnlineNodes = onlineNodes.filter(
      (n) => n.livenessState === "online",
    );
    const healthyOnlineNodes = freshOnlineNodes.filter(
      (n) => n.isHealthyCandidate,
    );

    if (healthyOnlineNodes.length >= 2) {
      return null;
    }

    const hasExplicitConstraint = Boolean(
      task.executorGroup ||
      task.executorTags.length > 0 ||
      task.executorAffinityTags.length > 0 ||
      task.executorAntiAffinityTags.length > 0,
    );

    let severity: SpofSeverity;
    let riskReason: SpofRiskReason;
    let riskSummary: string;
    let soleNode: ExecutorNodeCapacityDto | null = null;

    if (onlineNodes.length === 0) {
      severity = "critical";
      riskReason = "pool_no_online_nodes";
      riskSummary = hasExplicitConstraint
        ? `任务路由池（分组=${task.executorGroup ?? "任意"}，运行时=${task.runtime}）当前无在线可用执行器`
        : `集群中当前无匹配运行时 ${task.runtime} 的在线执行器`;
      soleNode = matchedNodes.length === 1 ? matchedNodes[0] : null;
    } else if (freshOnlineNodes.length === 0) {
      severity = "high";
      riskReason = "pool_all_nodes_stale";
      riskSummary = `任务匹配的 ${onlineNodes.length} 台在线节点心跳均已老化，存在派发失败风险`;
      soleNode = onlineNodes.length === 1 ? onlineNodes[0] : null;
    } else if (healthyOnlineNodes.length === 0) {
      severity = "high";
      riskReason = "pool_all_nodes_overloaded";
      riskSummary = `任务匹配的 ${freshOnlineNodes.length} 台在线节点已全部处于过载/饱和水位`;
      soleNode = freshOnlineNodes.length === 1 ? freshOnlineNodes[0] : null;
    } else {
      // healthyOnlineNodes.length === 1
      soleNode = healthyOnlineNodes[0];
      severity = "medium";
      riskReason = "single_node_pool";
      riskSummary = hasExplicitConstraint
        ? `任务路由约束仅命中 1 台健康节点 ${soleNode.appName}（${soleNode.address}），该节点宕机将导致任务中断`
        : `集群内匹配运行时 ${task.runtime} 的健康节点仅剩 1 台（${soleNode.appName}），整体处于单点状态`;
    }

    const excludeId =
      soleNode &&
      (!soleNode.isHealthyCandidate || healthyOnlineNodes.length === 1)
        ? soleNode.executorId
        : null;

    return this.buildSpofRiskDto(task, {
      bindingType: "routing_pool",
      severity,
      riskReason,
      riskSummary,
      onlineMatchingNodes: onlineNodes.length,
      healthyMatchingNodes: healthyOnlineNodes.length,
      boundNode: soleNode ? toBoundNodeSnapshot(soleNode) : null,
      recommendedTargets: this.recommendTargetsForTask(
        task,
        healthyCandidates,
        excludeId,
        task.executorGroup ?? soleNode?.groupName ?? null,
      ),
    });
  }

  private buildSpofRiskDto(
    task: NormalizedTask,
    details: {
      bindingType: SpofBindingType;
      severity: SpofSeverity;
      riskReason: SpofRiskReason;
      riskSummary: string;
      onlineMatchingNodes: number;
      healthyMatchingNodes: number;
      boundNode: ExecutorSpofBoundNodeDto | null;
      recommendedTargets: ExecutorRebalanceTargetDto[];
    },
  ): ExecutorSpofTaskRiskDto {
    return {
      taskId: task.id,
      taskName: task.name,
      taskStatus: task.status,
      triggerType: task.triggerType,
      runtime: task.runtime,
      priority: task.priority,
      executeMode: task.executeMode,
      bindingType: details.bindingType,
      severity: details.severity,
      riskReason: details.riskReason,
      riskSummary: details.riskSummary,
      executorId: task.executorId,
      executorAppName: task.executorAppName,
      executorGroup: task.executorGroup,
      executorTags: task.executorTags,
      onlineMatchingNodes: details.onlineMatchingNodes,
      healthyMatchingNodes: details.healthyMatchingNodes,
      boundNode: details.boundNode,
      recommendedTargets: details.recommendedTargets,
    };
  }

  private recommendTargetsForTask(
    task: NormalizedTask,
    healthyCandidates: ExecutorNodeCapacityDto[],
    excludeExecutorId: string | null,
    preferredGroup: string | null,
  ): ExecutorRebalanceTargetDto[] {
    const scored: Array<{
      node: ExecutorNodeCapacityDto;
      quality: RebalanceMatchQuality;
    }> = [];

    for (const node of healthyCandidates) {
      if (excludeExecutorId && node.executorId === excludeExecutorId) continue;
      if (!satisfiesRuntime(node, task.runtime)) continue;
      if (!hasNoAntiAffinityTag(node, task.executorAntiAffinityTags)) continue;

      const groupMatches =
        preferredGroup === null || node.groupName === preferredGroup;
      const tagsMatch = hasAllRequiredTags(node, task.executorTags);
      const affinityMatches = hasAnyAffinityTag(
        node,
        task.executorAffinityTags,
      );

      let quality: RebalanceMatchQuality;
      if (
        groupMatches &&
        tagsMatch &&
        affinityMatches &&
        node.watermarkState === "normal"
      ) {
        quality = "exact_match";
      } else if (groupMatches && tagsMatch) {
        quality = "group_match";
      } else {
        quality = "runtime_fallback";
      }

      scored.push({ node, quality });
    }

    scored.sort((a, b) => {
      const qualDiff =
        MATCH_QUALITY_ORDER[a.quality] - MATCH_QUALITY_ORDER[b.quality];
      if (qualDiff !== 0) return qualDiff;
      return compareHealthyNodes(a.node, b.node);
    });

    return scored
      .slice(0, MAX_RECOMMENDED_TARGETS_PER_TASK)
      .map(({ node, quality }) => toRebalanceTargetDto(node, quality));
  }

  private buildSummary(
    nodes: ExecutorNodeCapacityDto[],
    scannedTasks: number,
    spofTasks: ExecutorSpofTaskRiskDto[],
    rebalanceTargetCount: number,
  ): ExecutorCapacitySummaryDto {
    let onlineNodes = 0;
    let healthyOnlineNodes = 0;
    let staleHeartbeatNodes = 0;
    let offlineNodes = 0;
    let overloadedNodes = 0;
    let saturatedNodes = 0;
    let totalOccupiedSlots = 0;
    let totalCapacitySlots = 0;
    let boundedOccupiedSlots = 0;
    let unlimitedCapacityNodes = 0;

    for (const node of nodes) {
      if (node.status === "online") {
        onlineNodes += 1;
        totalOccupiedSlots += node.occupiedSlots;
        if (node.maxConcurrentTasks !== null) {
          totalCapacitySlots += node.maxConcurrentTasks;
          boundedOccupiedSlots += node.occupiedSlots;
        } else {
          unlimitedCapacityNodes += 1;
        }
      } else {
        offlineNodes += 1;
      }

      if (node.livenessState === "stale_heartbeat") staleHeartbeatNodes += 1;
      if (node.isHealthyCandidate) healthyOnlineNodes += 1;
      if (node.isOverloaded) overloadedNodes += 1;
      if (node.watermarkState === "saturated") saturatedNodes += 1;
    }

    let criticalSpofCount = 0;
    let highSpofCount = 0;
    let mediumSpofCount = 0;
    let lowSpofCount = 0;
    for (const risk of spofTasks) {
      if (risk.severity === "critical") criticalSpofCount += 1;
      else if (risk.severity === "high") highSpofCount += 1;
      else if (risk.severity === "medium") mediumSpofCount += 1;
      else lowSpofCount += 1;
    }

    const clusterUtilizationPct =
      totalCapacitySlots > 0
        ? roundTo((boundedOccupiedSlots / totalCapacitySlots) * 100, 1)
        : null;

    return {
      totalNodes: nodes.length,
      onlineNodes,
      healthyOnlineNodes,
      staleHeartbeatNodes,
      offlineNodes,
      overloadedNodes,
      saturatedNodes,
      totalOccupiedSlots,
      totalCapacitySlots,
      unlimitedCapacityNodes,
      clusterUtilizationPct,
      scannedTasks,
      spofTaskCount: spofTasks.length,
      criticalSpofCount,
      highSpofCount,
      mediumSpofCount,
      lowSpofCount,
      rebalanceTargetCount,
    };
  }

  private buildGroupSummaries(
    nodes: ExecutorNodeCapacityDto[],
    spofTasks: ExecutorSpofTaskRiskDto[],
  ): ExecutorGroupCapacitySummaryDto[] {
    const spofByGroup = new Map<string, number>();
    for (const task of spofTasks) {
      const key =
        task.executorGroup ?? task.boundNode?.groupName ?? UNGROUPED_LABEL;
      spofByGroup.set(key, (spofByGroup.get(key) ?? 0) + 1);
    }

    const groupBuckets = new Map<string, ExecutorNodeCapacityDto[]>();
    for (const node of nodes) {
      const key = node.groupName ?? UNGROUPED_LABEL;
      const list = groupBuckets.get(key) ?? [];
      list.push(node);
      groupBuckets.set(key, list);
    }

    const summaries: ExecutorGroupCapacitySummaryDto[] = [];
    for (const [groupName, members] of groupBuckets.entries()) {
      let onlineNodes = 0;
      let healthyOnlineNodes = 0;
      let staleHeartbeatNodes = 0;
      let offlineNodes = 0;
      let overloadedNodes = 0;
      let totalOccupiedSlots = 0;
      let totalCapacitySlots = 0;
      let boundedOccupied = 0;

      for (const node of members) {
        if (node.status === "online") {
          onlineNodes += 1;
          totalOccupiedSlots += node.occupiedSlots;
          if (node.maxConcurrentTasks !== null) {
            totalCapacitySlots += node.maxConcurrentTasks;
            boundedOccupied += node.occupiedSlots;
          }
        } else {
          offlineNodes += 1;
        }
        if (node.livenessState === "stale_heartbeat") staleHeartbeatNodes += 1;
        if (node.isHealthyCandidate) healthyOnlineNodes += 1;
        if (node.isOverloaded) overloadedNodes += 1;
      }

      summaries.push({
        groupName,
        totalNodes: members.length,
        onlineNodes,
        healthyOnlineNodes,
        staleHeartbeatNodes,
        offlineNodes,
        overloadedNodes,
        totalOccupiedSlots,
        totalCapacitySlots,
        utilizationPct:
          totalCapacitySlots > 0
            ? roundTo((boundedOccupied / totalCapacitySlots) * 100, 1)
            : null,
        spofTaskCount: spofByGroup.get(groupName) ?? 0,
        isSingleNodeGroup: members.length > 0 && onlineNodes <= 1,
      });
    }

    summaries.sort((a, b) => {
      if (b.spofTaskCount !== a.spofTaskCount) {
        return b.spofTaskCount - a.spofTaskCount;
      }
      if (a.isSingleNodeGroup !== b.isSingleNodeGroup) {
        return a.isSingleNodeGroup ? -1 : 1;
      }
      return a.groupName.localeCompare(b.groupName);
    });

    return summaries;
  }

  private computeClusterHealth(
    summary: ExecutorCapacitySummaryDto,
    thresholds: ResolvedThresholds,
    degradedSections: string[],
  ): { healthScore: number; healthLevel: ExecutorClusterHealthLevel } {
    let score = 100;

    if (summary.totalNodes > 0) {
      const offlineRatio = summary.offlineNodes / summary.totalNodes;
      score -= Math.min(25, Math.round(offlineRatio * 25));
    }

    score -= Math.min(25, summary.staleHeartbeatNodes * 10);
    score -= Math.min(24, summary.overloadedNodes * 8);
    score -= Math.min(36, summary.criticalSpofCount * 12);
    score -= Math.min(18, summary.highSpofCount * 6);
    score -= Math.min(10, summary.mediumSpofCount * 2);

    if (
      summary.clusterUtilizationPct !== null &&
      summary.clusterUtilizationPct >= thresholds.overloadThresholdPct
    ) {
      score -= 10;
    }

    if (degradedSections.length > 0) {
      score -= Math.min(20, degradedSections.length * 10);
    }

    if (summary.totalNodes > 0 && summary.healthyOnlineNodes === 0) {
      score = Math.min(score, 20);
    }

    const healthScore = Math.max(0, Math.min(100, Math.round(score)));

    let healthLevel: ExecutorClusterHealthLevel;
    if (
      healthScore < 60 ||
      summary.criticalSpofCount > 0 ||
      (summary.totalNodes > 0 && summary.healthyOnlineNodes === 0)
    ) {
      healthLevel = "critical";
    } else if (
      healthScore < 85 ||
      summary.highSpofCount > 0 ||
      summary.staleHeartbeatNodes > 0 ||
      summary.overloadedNodes > 0 ||
      summary.offlineNodes > 0 ||
      degradedSections.length > 0
    ) {
      healthLevel = "degraded";
    } else {
      healthLevel = "healthy";
    }

    return { healthScore, healthLevel };
  }

  private recordDegraded(
    section: string,
    err: unknown,
    degradedSections: string[],
  ): void {
    this.logger.warn(
      `[executor-capacity] section "${section}" degraded: ${sanitizeErrorMessage(err)}`,
    );
    if (!degradedSections.includes(section)) {
      degradedSections.push(section);
    }
  }
}
