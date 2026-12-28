// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2171 > 900、collectAiProviderImpact@L966 函数体 626 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Logger } from "@nestjs/common";
import type { DataSource } from "typeorm";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../common/errors/app-error";
import {
  AI_PURPOSES,
  LEGACY_DEFAULTS,
  parseProvidersJson,
  type AiProviderEntry,
  type AiPurpose,
} from "../ai/ai-providers";
import {
  estimateCronDailyRuns,
  estimateFixedRateDailyRuns,
  estimateIntervalMinutesDailyRuns,
  sanitizeDegradedReason,
} from "./change-impact-scoring.util";
import type {
  ChangeImpactAffectedItem,
  ChangeImpactDegradedSource,
  ChangeImpactGroupKey,
  ChangeImpactTargetInfo,
} from "./change-impact.types";

/** 单数据源最大采样条数（多取 1 行用于精确判定 truncated）。 */
export const CHANGE_IMPACT_SOURCE_ROW_LIMIT = 100;

export interface CollectedChangeImpact {
  target: ChangeImpactTargetInfo;
  items: ChangeImpactAffectedItem[];
  truncatedGroups: Set<ChangeImpactGroupKey>;
  degradedSources: ChangeImpactDegradedSource[];
  extraDailyRuns: number;
}

type QueryRunnerLike = Pick<DataSource, "query">;

function parseRows<T>(raw: unknown): T[] {
  return Array.isArray(raw) ? (raw as T[]) : [];
}

function asInt(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function asStr(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asNullableStr(value: unknown): string | null {
  const s = asStr(value);
  return s ? s : null;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function sliceLimit<T>(
  rows: T[],
  limit = CHANGE_IMPACT_SOURCE_ROW_LIMIT,
): { rows: T[]; truncated: boolean } {
  if (rows.length > limit) {
    return { rows: rows.slice(0, limit), truncated: true };
  }
  return { rows, truncated: false };
}

async function safeQuerySource<T>(
  source: string,
  fn: () => Promise<T>,
  fallback: T,
  degradedSources: ChangeImpactDegradedSource[],
  logger?: Logger,
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const reason = sanitizeDegradedReason(err);
    degradedSources.push({ source, reason });
    logger?.warn(`ChangeImpact source degraded [${source}]: ${reason}`);
    return fallback;
  }
}

function estimateTaskDailyRuns(row: {
  triggerType: string | null;
  cronExpression: string | null;
  fixedRate: number | null;
  hasWebhook: boolean;
}): number {
  let runs = 0;
  if (row.triggerType === "cron") {
    runs += estimateCronDailyRuns(row.cronExpression);
  } else if (row.triggerType === "fixed_rate") {
    runs += estimateFixedRateDailyRuns(row.fixedRate);
  }
  if (row.hasWebhook) {
    runs += 1;
  }
  return runs;
}

// ═════════════════════════════════════════════════════════════════════════════
// 1. Executor
// ═════════════════════════════════════════════════════════════════════════════

interface ExecutorRow {
  id: string;
  appName: string;
  address: string;
  status: string;
  groupName: string | null;
  dispatchMode: string;
  runningTaskCount: number;
  projectId: string | null;
}

export async function collectExecutorImpact(
  ds: QueryRunnerLike,
  targetId: string,
  logger?: Logger,
): Promise<CollectedChangeImpact> {
  const degradedSources: ChangeImpactDegradedSource[] = [];
  const truncatedGroups = new Set<ChangeImpactGroupKey>();
  const items: ChangeImpactAffectedItem[] = [];

  const lookupByUuid = isUuidShape(targetId);
  const targetRows = parseRows<ExecutorRow>(
    await ds.query(
      lookupByUuid
        ? `SELECT "id", "appName", "address", "status", "groupName", "dispatchMode", "runningTaskCount", "projectId"
           FROM "executors"
           WHERE "id" = $1::uuid
           LIMIT 1`
        : `SELECT "id", "appName", "address", "status", "groupName", "dispatchMode", "runningTaskCount", "projectId"
           FROM "executors"
           WHERE "appName" = $1
           ORDER BY "updatedAt" DESC
           LIMIT 1`,
      [targetId],
    ),
  );

  const executor = targetRows[0];
  if (!executor) {
    throw new AppError("STATUS_NOT_FOUND", {
      detail: `未找到目标执行器：${targetId}`,
    });
  }

  const groupName = asNullableStr(executor.groupName);

  // 同应用名 / 同分组在线冗余节点数（用于判定是否为无备援 SPOF）
  const peerCounts = await safeQuerySource(
    "executors_redundancy",
    async () => {
      const rows = parseRows<{ appPeers: number; groupPeers: number }>(
        await ds.query(
          `SELECT
             COALESCE(SUM(CASE WHEN "appName" = $1 THEN 1 ELSE 0 END), 0)::int AS "appPeers",
             COALESCE(SUM(CASE WHEN $2::text IS NOT NULL AND "groupName" = $2 THEN 1 ELSE 0 END), 0)::int AS "groupPeers"
           FROM "executors"
           WHERE "id" <> $3::uuid
             AND "status" = 'online'`,
          [executor.appName, groupName, executor.id],
        ),
      );
      return {
        appPeers: asInt(rows[0]?.appPeers),
        groupPeers: asInt(rows[0]?.groupPeers),
      };
    },
    { appPeers: 0, groupPeers: 0 },
    degradedSources,
    logger,
  );

  const target: ChangeImpactTargetInfo = {
    kind: "executor",
    id: executor.id,
    name: `${executor.appName} (${executor.address})`,
    status: executor.status,
    route: `/executors/${executor.id}`,
    metadata: {
      appName: executor.appName,
      address: executor.address,
      groupName,
      dispatchMode: executor.dispatchMode,
      runningTaskCount: asInt(executor.runningTaskCount),
      onlinePeersSameApp: peerCounts.appPeers,
      onlinePeersSameGroup: peerCounts.groupPeers,
    },
  };

  // 1a. Active tasks pinned or routed to this executor
  interface BoundTaskRow {
    id: string;
    name: string;
    status: string;
    triggerType: string;
    cronExpression: string | null;
    fixedRate: number | null;
    executorId: string | null;
    executorAppName: string | null;
    executorGroup: string | null;
    executeMode: string;
    priority: string;
    hasWebhook: boolean;
  }

  const boundTasks = await safeQuerySource(
    "tasks",
    async () =>
      parseRows<BoundTaskRow>(
        await ds.query(
          `SELECT "id", "name", "status", "triggerType", "cronExpression", "fixedRate",
                  "executorId", "executorAppName", "executorGroup", "executeMode", "priority",
                  ("webhookSecret" IS NOT NULL) AS "hasWebhook"
           FROM "tasks"
           WHERE "deletedAt" IS NULL
             AND "status" = 'active'
             AND (
               "executorId" = $1
               OR "executorAppName" = $2
               OR ($3::text IS NOT NULL AND "executorGroup" = $3)
             )
           ORDER BY "updatedAt" DESC
           LIMIT $4`,
          [
            executor.id,
            executor.appName,
            groupName,
            CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1,
          ],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedTasks = sliceLimit(boundTasks);
  if (slicedTasks.truncated) truncatedGroups.add("tasks");

  const pinnedTaskIds: string[] = [];
  for (const t of slicedTasks.rows) {
    const isDirectPin = t.executorId === executor.id;
    const isSoleApp =
      !isDirectPin &&
      t.executorAppName === executor.appName &&
      peerCounts.appPeers === 0;
    const isSoleGroup =
      !isDirectPin &&
      !isSoleApp &&
      groupName !== null &&
      t.executorGroup === groupName &&
      peerCounts.groupPeers === 0;
    const isSpof = isDirectPin || isSoleApp || isSoleGroup;
    if (isDirectPin || isSpof) pinnedTaskIds.push(t.id);

    const dailyRuns = estimateTaskDailyRuns({
      triggerType: t.triggerType,
      cronExpression: t.cronExpression,
      fixedRate: t.fixedRate,
      hasWebhook: Boolean(t.hasWebhook),
    });

    const reasonParts: string[] = [];
    if (isDirectPin) {
      reasonParts.push("固定绑定此执行器（executorId，无自动备援）");
    } else if (isSoleApp) {
      reasonParts.push(
        `定向 appName=${executor.appName} 且同应用池无其他在线执行器`,
      );
    } else if (isSoleGroup) {
      reasonParts.push(`定向分组 group=${groupName} 且同组无其他在线执行器`);
    } else if (t.executorAppName === executor.appName) {
      reasonParts.push(
        `定向 appName=${executor.appName}（同池尚有 ${peerCounts.appPeers} 台在线备援）`,
      );
    } else {
      reasonParts.push(
        `定向分组 group=${groupName}（同组尚有 ${peerCounts.groupPeers} 台在线备援）`,
      );
    }
    if (t.hasWebhook) reasonParts.push("已启用 Webhook 触发");

    const severity = isSpof
      ? t.priority === "critical" || dailyRuns >= 24
        ? "critical"
        : "high"
      : dailyRuns >= 24
        ? "medium"
        : "low";

    items.push({
      id: t.id,
      name: t.name,
      assetType: "tasks",
      status: t.status,
      severity,
      isSpof,
      reason: reasonParts.join("；"),
      route: `/tasks/${t.id}`,
      estimatedDailyRuns: dailyRuns,
      metadata: {
        triggerType: t.triggerType,
        cronExpression: t.cronExpression,
        fixedRate: t.fixedRate,
        priority: t.priority,
        hasWebhook: Boolean(t.hasWebhook),
      },
    });
  }

  // 1b. Orchestration nodes referencing this executor or its pinned tasks
  interface OrchNodeRow {
    node_id: string;
    graph_id: string;
    graph_name: string;
    graph_version: number;
    graph_status: string;
    node_key: string;
    node_type: string;
    direct_exec_match: boolean;
  }

  const orchNodes = await safeQuerySource(
    "orchestration_node",
    async () =>
      parseRows<OrchNodeRow>(
        await ds.query(
          `SELECT n."id" AS "node_id", n."graph_id", g."name" AS "graph_name",
                  g."version" AS "graph_version", g."status" AS "graph_status",
                  n."node_key", n."node_type",
                  (
                    n."config"->>'executorId' = $1
                    OR n."config"->>'targetExecutorId' = $1
                  ) AS "direct_exec_match"
           FROM "orchestration_node" n
           JOIN "orchestration_graph" g ON g."id" = n."graph_id"
           WHERE g."status" = 'active'
             AND (
               n."config"->>'executorId' = $1
               OR n."config"->>'targetExecutorId' = $1
               OR n."config"->>'executorAppName' = $2
               OR (cardinality($3::text[]) > 0 AND (n."config"->>'taskId') = ANY($3::text[]))
             )
           ORDER BY g."updated_at" DESC
           LIMIT $4`,
          [
            executor.id,
            executor.appName,
            pinnedTaskIds,
            CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1,
          ],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedOrch = sliceLimit(orchNodes);
  if (slicedOrch.truncated) truncatedGroups.add("orchestrationGraphs");

  for (const node of slicedOrch.rows) {
    const isSpof = Boolean(node.direct_exec_match) || peerCounts.appPeers === 0;
    items.push({
      id: `${node.graph_id}:${node.node_key}`,
      name: `${node.graph_name} v${node.graph_version} / ${node.node_key}`,
      assetType: "orchestrationGraphs",
      status: node.graph_status,
      severity: isSpof ? "critical" : "high",
      isSpof,
      reason: node.direct_exec_match
        ? `编排节点（${node.node_type}）显式指定该执行器`
        : `编排节点（${node.node_type}）引用了绑定此执行器的任务或应用名`,
      route: `/orchestration-graphs/${node.graph_id}`,
      estimatedDailyRuns: 0,
      metadata: {
        graphId: node.graph_id,
        nodeKey: node.node_key,
        nodeType: node.node_type,
      },
    });
  }

  // 1c. Inbound webhook triggers targeting tasks bound to this executor
  interface ExecutorInboundRow {
    id: string;
    name: string;
    source_type: string;
    target_id: string;
    task_name: string;
    pinned_task: boolean;
  }

  const inboundRows = await safeQuerySource(
    "agent_inbound_triggers",
    async () =>
      parseRows<ExecutorInboundRow>(
        await ds.query(
          `SELECT tr."id", tr."name", tr."source_type", tr."target_id",
                  t."name" AS "task_name",
                  (t."executorId" = $1) AS "pinned_task"
           FROM "agent_inbound_triggers" tr
           JOIN "tasks" t ON t."id" = tr."target_id"
           WHERE tr."enabled" = true
             AND tr."target_kind" = 'task'
             AND t."deletedAt" IS NULL
             AND (
               t."executorId" = $1
               OR t."executorAppName" = $2
               OR ($3::text IS NOT NULL AND t."executorGroup" = $3)
             )
           ORDER BY tr."updated_at" DESC
           LIMIT $4`,
          [
            executor.id,
            executor.appName,
            groupName,
            CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1,
          ],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedInbound = sliceLimit(inboundRows);
  if (slicedInbound.truncated) truncatedGroups.add("inboundTriggers");

  for (const tr of slicedInbound.rows) {
    const isSpof = Boolean(tr.pinned_task) || peerCounts.appPeers === 0;
    items.push({
      id: tr.id,
      name: tr.name,
      assetType: "inboundTriggers",
      status: "enabled",
      severity: isSpof ? "critical" : "high",
      isSpof,
      reason: `入站触发器（${tr.source_type}）路由至关联任务「${tr.task_name}」`,
      route: "/inbound-triggers",
      estimatedDailyRuns: 1,
      metadata: {
        sourceType: tr.source_type,
        taskId: tr.target_id,
        taskName: tr.task_name,
      },
    });
  }

  // 1d. Active SOP assignments dispatched to this executor
  interface ExecutorSopAsgRow {
    id: string;
    sopId: string;
    sopVersion: string;
    status: string;
  }

  const sopAssignments = await safeQuerySource(
    "sop_assignments",
    async () =>
      parseRows<ExecutorSopAsgRow>(
        await ds.query(
          `SELECT "id", "sopId", "sopVersion", "status"
           FROM "sop_assignments"
           WHERE "targetExecutorId" = $1::uuid
             AND "status" IN ('assigned', 'in_progress', 'blocked', 'stalled')
           ORDER BY "updatedAt" DESC
           LIMIT $2`,
          [executor.id, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedAsg = sliceLimit(sopAssignments);
  if (slicedAsg.truncated) truncatedGroups.add("sopAssignments");

  for (const asg of slicedAsg.rows) {
    items.push({
      id: asg.id,
      name: `SOP 工单 (${asg.sopVersion})`,
      assetType: "sopAssignments",
      status: asg.status,
      severity: asg.status === "in_progress" ? "high" : "medium",
      isSpof: true,
      reason: `在途 SOP 指派工单已定向分配给此执行器（当前状态：${asg.status}）`,
      route: "/sops",
      estimatedDailyRuns: 0,
      metadata: { sopId: asg.sopId, sopVersion: asg.sopVersion },
    });
  }

  // 1e. Session folders using this executor as defaultExecutorId
  interface FolderExecRow {
    id: string;
    name: string;
    scope: string;
  }

  const folders = await safeQuerySource(
    "agent_session_folders",
    async () =>
      parseRows<FolderExecRow>(
        await ds.query(
          `SELECT "id", "name", "scope"
           FROM "agent_session_folders"
           WHERE "default_executor_id" = $1::uuid
           ORDER BY "updated_at" DESC
           LIMIT $2`,
          [executor.id, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedFolders = sliceLimit(folders);
  if (slicedFolders.truncated) truncatedGroups.add("sessionFolders");

  for (const folder of slicedFolders.rows) {
    items.push({
      id: folder.id,
      name: folder.name,
      assetType: "sessionFolders",
      status: folder.scope,
      severity: folder.scope === "team" ? "medium" : "low",
      isSpof: false,
      reason: `会话工作区文件夹（${folder.scope}）将该执行器设为默认执行环境`,
      route: "/workbench",
      estimatedDailyRuns: 0,
    });
  }

  return {
    target,
    items,
    truncatedGroups,
    degradedSources,
    extraDailyRuns: 0,
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// 2. MCP Server
// ═════════════════════════════════════════════════════════════════════════════

interface McpServerRow {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  status: string;
  toolCount: number;
  toolsCache: Array<{ name?: string }> | null;
}

export async function collectMcpServerImpact(
  ds: QueryRunnerLike,
  targetId: string,
  logger?: Logger,
): Promise<CollectedChangeImpact> {
  const degradedSources: ChangeImpactDegradedSource[] = [];
  const truncatedGroups = new Set<ChangeImpactGroupKey>();
  const items: ChangeImpactAffectedItem[] = [];

  const lookupByUuid = isUuidShape(targetId);
  const serverRows = parseRows<McpServerRow>(
    await ds.query(
      lookupByUuid
        ? `SELECT "id", "name", "url", "enabled", "status", "toolCount", "toolsCache"
           FROM "mcp_client_servers"
           WHERE "id" = $1::uuid
           LIMIT 1`
        : `SELECT "id", "name", "url", "enabled", "status", "toolCount", "toolsCache"
           FROM "mcp_client_servers"
           WHERE "name" = $1
           LIMIT 1`,
      [targetId],
    ),
  );

  const server = serverRows[0];
  if (!server) {
    throw new AppError("STATUS_NOT_FOUND", {
      detail: `未找到目标 MCP 服务器：${targetId}`,
    });
  }

  const cachedTools = Array.isArray(server.toolsCache)
    ? server.toolsCache
        .map((t) => (typeof t?.name === "string" ? t.name.trim() : ""))
        .filter(Boolean)
    : [];

  const target: ChangeImpactTargetInfo = {
    kind: "mcp_server",
    id: server.id,
    name: server.name,
    status: server.enabled ? server.status : "disabled",
    route: "/mcp-servers",
    metadata: {
      url: server.url,
      enabled: Boolean(server.enabled),
      toolCount: asInt(server.toolCount),
      cachedToolSample: cachedTools.slice(0, 10),
    },
  };

  const idLike = `%${escapeLike(server.id)}%`;
  const nameLike = `%${escapeLike(server.name)}%`;

  // 2a. Published employee versions with MCP capabilities / bindings
  interface EmpVersionMcpRow {
    version_id: string;
    employee_id: string;
    version: number;
    employee_name: string;
    employee_status: string;
    direct_ref: boolean;
  }

  const empVersions = await safeQuerySource(
    "employee_version",
    async () =>
      parseRows<EmpVersionMcpRow>(
        await ds.query(
          `SELECT ev."id" AS "version_id", ev."employee_id", ev."version",
                  e."name" AS "employee_name", e."status" AS "employee_status",
                  (
                    ev."capability_set"::text ILIKE $1 ESCAPE '\\'
                    OR ev."capability_set"::text ILIKE $2 ESCAPE '\\'
                    OR ev."approval_policy"::text ILIKE $1 ESCAPE '\\'
                    OR COALESCE(ev."persona_prompt", '') ILIKE $2 ESCAPE '\\'
                  ) AS "direct_ref"
           FROM "employee_version" ev
           JOIN "employee" e ON e."id" = ev."employee_id"
           WHERE e."status" <> 'archived'
             AND ev."status" = 'published'
             AND (
               ev."capability_set"::text ILIKE $1 ESCAPE '\\'
               OR ev."capability_set"::text ILIKE $2 ESCAPE '\\'
               OR ev."capability_set" ? 'call_mcp_tool'
               OR ev."capability_set" ? 'list_mcp_tools'
               OR ev."capability_set" ? 'mcp'
               OR ev."approval_policy"::text ILIKE $1 ESCAPE '\\'
               OR COALESCE(ev."persona_prompt", '') ILIKE $2 ESCAPE '\\'
             )
           ORDER BY e."updated_at" DESC
           LIMIT $3`,
          [idLike, nameLike, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedEmpVer = sliceLimit(empVersions);
  if (slicedEmpVer.truncated) truncatedGroups.add("employeeVersions");

  for (const row of slicedEmpVer.rows) {
    const isDirect = Boolean(row.direct_ref);
    items.push({
      id: row.version_id,
      name: `${row.employee_name} (v${row.version})`,
      assetType: "employeeVersions",
      status: row.employee_status,
      severity: isDirect ? "critical" : "medium",
      isSpof: isDirect,
      reason: isDirect
        ? `发布版本显式引用 MCP 服务器「${server.name}」`
        : "发布版本持有 MCP 桥接能力（call_mcp_tool / list_mcp_tools）",
      route: `/employees/${row.employee_id}`,
      estimatedDailyRuns: 0,
      metadata: { employeeId: row.employee_id, version: row.version },
    });
  }

  // 2b. Active employee grants with scoped MCP server grants
  interface EmpGrantMcpRow {
    id: string;
    employee_id: string;
    employee_name: string;
    principal_kind: string;
    principal_ref: string | null;
    user_id: number | null;
  }

  const empGrants = await safeQuerySource(
    "employee_grant",
    async () =>
      parseRows<EmpGrantMcpRow>(
        await ds.query(
          `SELECT g."id", g."employee_id", e."name" AS "employee_name",
                  g."principal_kind", g."principal_ref", g."user_id"
           FROM "employee_grant" g
           JOIN "employee" e ON e."id" = g."employee_id"
           WHERE g."status" = 'active'
             AND (g."expiry_at" IS NULL OR g."expiry_at" > now())
             AND (
               g."scope_json"::text ILIKE $1 ESCAPE '\\'
               OR g."scope_json"::text ILIKE $2 ESCAPE '\\'
             )
           ORDER BY g."updated_at" DESC
           LIMIT $3`,
          [idLike, nameLike, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedGrants = sliceLimit(empGrants);
  if (slicedGrants.truncated) truncatedGroups.add("employeeGrants");

  for (const g of slicedGrants.rows) {
    const principal =
      g.principal_kind === "system"
        ? (g.principal_ref ?? "system")
        : `user#${g.user_id ?? "?"}`;
    items.push({
      id: g.id,
      name: `${g.employee_name} ← ${principal}`,
      assetType: "employeeGrants",
      status: "active",
      severity: g.principal_kind === "system" ? "critical" : "high",
      isSpof: true,
      reason: `生效授权的 scope_json 显式授予了该 MCP 服务器的工具访问权限`,
      route: `/employees/${g.employee_id}`,
      estimatedDailyRuns: 0,
      metadata: { employeeId: g.employee_id, principalKind: g.principal_kind },
    });
  }

  // 2c. Active agent sessions referencing this MCP server + recent 7d MCP tool calls
  interface ActiveSessionRow {
    id: string;
    title: string | null;
    kind: string;
    status: string;
    recent_calls: number;
  }

  const activeSessions = await safeQuerySource(
    "agent_sessions",
    async () =>
      parseRows<ActiveSessionRow>(
        await ds.query(
          `SELECT s."id", s."title", s."kind", s."status",
                  COALESCE(tc."call_cnt", 0)::int AS "recent_calls"
           FROM "agent_sessions" s
           LEFT JOIN (
             SELECT "sessionId", COUNT(*)::int AS "call_cnt"
             FROM "agent_tool_calls"
             WHERE "toolName" IN ('call_mcp_tool', 'list_mcp_tools', 'describe_mcp_tool')
               AND "argsJson"->>'serverId' = $1
               AND "createdAt" >= now() - interval '7 days'
             GROUP BY "sessionId"
           ) tc ON tc."sessionId" = s."id"
           WHERE (
             s."status" IN ('pending', 'running', 'waiting_input')
             AND (
               COALESCE(s."contextJson"::text, '') ILIKE $2 ESCAPE '\\'
               OR COALESCE(s."contextJson"::text, '') ILIKE $3 ESCAPE '\\'
               OR tc."call_cnt" IS NOT NULL
             )
           )
           ORDER BY s."updatedAt" DESC
           LIMIT $4`,
          [server.id, idLike, nameLike, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedSessions = sliceLimit(activeSessions);
  if (slicedSessions.truncated) truncatedGroups.add("agentSessions");

  for (const s of slicedSessions.rows) {
    items.push({
      id: s.id,
      name: asNullableStr(s.title) ?? `会话 ${s.id.slice(0, 8)}`,
      assetType: "agentSessions",
      status: s.status,
      severity: s.status === "running" ? "high" : "medium",
      isSpof: false,
      reason:
        asInt(s.recent_calls) > 0
          ? `活跃 ${s.kind} 会话近 7 天已调用该 MCP 服务器 ${asInt(s.recent_calls)} 次`
          : `活跃 ${s.kind} 会话上下文显式引用了该 MCP 服务器`,
      route: "/agent-sessions",
      estimatedDailyRuns: 0,
      metadata: { kind: s.kind, recentCalls7d: asInt(s.recent_calls) },
    });
  }

  // 7-day call volume estimation from agent_tool_calls
  const extraDailyRuns = await safeQuerySource(
    "agent_tool_calls",
    async () => {
      const rows = parseRows<{ cnt: number }>(
        await ds.query(
          `SELECT COUNT(*)::int AS "cnt"
           FROM "agent_tool_calls"
           WHERE "toolName" IN ('call_mcp_tool', 'list_mcp_tools', 'describe_mcp_tool')
             AND "argsJson"->>'serverId' = $1
             AND "createdAt" >= now() - interval '7 days'`,
          [server.id],
        ),
      );
      const total7d = asInt(rows[0]?.cnt);
      return total7d > 0 ? Math.max(1, Math.round(total7d / 7)) : 0;
    },
    0,
    degradedSources,
    logger,
  );

  // 2d. Dependent SOPs mentioning server id or name
  interface DependentSopRow {
    id: string;
    slug: string;
    title: string;
    status: string;
    currentVersion: string | null;
  }

  const dependentSops = await safeQuerySource(
    "sops",
    async () =>
      parseRows<DependentSopRow>(
        await ds.query(
          `SELECT "id", "slug", "title", "status", "currentVersion"
           FROM "sops"
           WHERE "status" <> 'deprecated'
             AND (
               COALESCE("frontMatterJson"::text, '') ILIKE $1 ESCAPE '\\'
               OR COALESCE("frontMatterJson"::text, '') ILIKE $2 ESCAPE '\\'
               OR COALESCE("bodyMarkdown", '') ILIKE $1 ESCAPE '\\'
               OR COALESCE("bodyMarkdown", '') ILIKE $2 ESCAPE '\\'
             )
           ORDER BY "updatedAt" DESC
           LIMIT $3`,
          [idLike, nameLike, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedSops = sliceLimit(dependentSops);
  if (slicedSops.truncated) truncatedGroups.add("sops");

  for (const sop of slicedSops.rows) {
    items.push({
      id: sop.id,
      name: `${sop.title} (${sop.slug})`,
      assetType: "sops",
      status: sop.status,
      severity: sop.status === "published" ? "high" : "low",
      isSpof: sop.status === "published",
      reason: `SOP 契约或步骤正文引用了 MCP 服务器「${server.name}」`,
      route: "/sops",
      estimatedDailyRuns: 0,
      metadata: { slug: sop.slug, currentVersion: sop.currentVersion },
    });
  }

  return {
    target,
    items,
    truncatedGroups,
    degradedSources,
    extraDailyRuns,
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// 3. AI Provider / Model
// ═════════════════════════════════════════════════════════════════════════════

interface SystemConfigRow {
  key: string;
  value: string | null;
}

interface ParsedFallbackEntry {
  provider: string;
  model?: string;
  enabled: boolean;
}

function parseFallbackList(
  raw: string | null | undefined,
): ParsedFallbackEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { fallbacks?: unknown };
    if (!Array.isArray(parsed?.fallbacks)) return [];
    const out: ParsedFallbackEntry[] = [];
    for (const entry of parsed.fallbacks) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const provider =
        typeof obj.provider === "string"
          ? obj.provider.trim().toLowerCase()
          : "";
      if (!provider) continue;
      out.push({
        provider,
        model:
          typeof obj.model === "string" && obj.model.trim()
            ? obj.model.trim()
            : undefined,
        enabled: obj.enabled !== false,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function parseAliasMap(
  raw: string | null | undefined,
): Record<string, { providerId: string; model: string }> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, { providerId: string; model: string }> = {};
    for (const [alias, target] of Object.entries(parsed)) {
      if (!target || typeof target !== "object") continue;
      const obj = target as Record<string, unknown>;
      const providerId =
        typeof obj.providerId === "string"
          ? obj.providerId.trim().toLowerCase()
          : "";
      const model = typeof obj.model === "string" ? obj.model.trim() : "";
      if (providerId && model) {
        out[alias] = { providerId, model };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export async function collectAiProviderImpact(
  ds: QueryRunnerLike,
  targetId: string,
  logger?: Logger,
): Promise<CollectedChangeImpact> {
  const degradedSources: ChangeImpactDegradedSource[] = [];
  const truncatedGroups = new Set<ChangeImpactGroupKey>();
  const items: ChangeImpactAffectedItem[] = [];

  // 支持 "providerId" 或 "providerId/modelName"
  const slashIdx = targetId.indexOf("/");
  const providerId = (slashIdx >= 0 ? targetId.slice(0, slashIdx) : targetId)
    .trim()
    .toLowerCase();
  const specificModel =
    slashIdx >= 0 ? targetId.slice(slashIdx + 1).trim() || null : null;

  const configKeys = [
    "ai.providers",
    "ai.provider",
    "ai.routes.analysis.provider",
    "ai.routes.analysis.model",
    "ai.routes.agent.provider",
    "ai.routes.agent.model",
    "ai.routes.video.provider",
    "ai.routes.video.model",
    "ai.fallbacks.analysis",
    "ai.fallbacks.agent",
    "ai.fallbacks.video",
    "llmGateway.aliases",
  ];

  const configRows = await safeQuerySource(
    "system_configs",
    async () =>
      parseRows<SystemConfigRow>(
        await ds.query(
          `SELECT "key", "value"
           FROM "system_configs"
           WHERE "isSecret" = false
             AND "key" = ANY($1::text[])`,
          [configKeys],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const cfgMap = new Map<string, string>();
  for (const row of configRows) {
    if (typeof row.value === "string") cfgMap.set(row.key, row.value);
  }

  const parsedProviders = parseProvidersJson(cfgMap.get("ai.providers") ?? "");
  const registeredEntries: AiProviderEntry[] =
    parsedProviders.configured && parsedProviders.entries.length > 0
      ? parsedProviders.entries
      : (["openai", "qwen", "ollama"] as const).map((id) => ({
          id,
          ...LEGACY_DEFAULTS[id],
        }));

  const matchedEntry = registeredEntries.find(
    (entry) => entry.id.toLowerCase() === providerId,
  );
  const candidateModels = new Set<string>();
  if (specificModel) {
    candidateModels.add(specificModel);
  } else if (matchedEntry) {
    if (matchedEntry.model) candidateModels.add(matchedEntry.model);
    for (const m of matchedEntry.allowedModels ?? []) {
      if (m) candidateModels.add(m);
    }
  }

  // 3a. Platform AI purpose routes + fallback coverage
  const globalProvider = (cfgMap.get("ai.provider") ?? "").trim().toLowerCase();
  let routedPurposeCount = 0;
  let coveredPurposeCount = 0;

  for (const purpose of AI_PURPOSES) {
    const explicitProvider = (cfgMap.get(`ai.routes.${purpose}.provider`) ?? "")
      .trim()
      .toLowerCase();
    const effectiveProvider = explicitProvider || globalProvider;
    const effectiveModel = (
      cfgMap.get(`ai.routes.${purpose}.model`) ??
      matchedEntry?.model ??
      ""
    ).trim();

    if (effectiveProvider !== providerId) continue;
    if (specificModel && effectiveModel && effectiveModel !== specificModel) {
      continue;
    }

    routedPurposeCount += 1;
    const fallbacks = parseFallbackList(cfgMap.get(`ai.fallbacks.${purpose}`));
    const alternativeFallbacks = fallbacks.filter(
      (f) =>
        f.enabled &&
        (f.provider !== providerId ||
          (specificModel !== null && f.model !== specificModel)),
    );
    const hasFallback = alternativeFallbacks.length > 0;
    if (hasFallback) coveredPurposeCount += 1;

    items.push({
      id: `ai-route:${purpose}`,
      name: `平台 AI 用途路由：${purpose}`,
      assetType: "aiRoutes",
      status: hasFallback ? "fallback_ready" : "no_fallback",
      severity: hasFallback ? "medium" : "critical",
      isSpof: !hasFallback,
      reason: hasFallback
        ? `用途 ${purpose} 主路由指向 ${providerId}${effectiveModel ? `/${effectiveModel}` : ""}（已有 ${alternativeFallbacks.length} 个启用备选 Provider）`
        : `用途 ${purpose} 主路由指向 ${providerId}${effectiveModel ? `/${effectiveModel}` : ""} 且无可用备选链（SPOF）`,
      route: "/settings",
      estimatedDailyRuns: 0,
      metadata: {
        purpose: purpose as AiPurpose,
        model: effectiveModel || null,
        alternativeFallbacks: alternativeFallbacks.map((f) => f.provider),
      },
    });
  }

  // 3b. LLM Gateway aliases
  const aliasMap = parseAliasMap(cfgMap.get("llmGateway.aliases"));
  const affectedAliases: string[] = [];
  for (const [alias, mapping] of Object.entries(aliasMap)) {
    if (mapping.providerId !== providerId) continue;
    if (specificModel && mapping.model !== specificModel) continue;
    affectedAliases.push(alias);
    candidateModels.add(mapping.model);
  }

  // 3c. LLM Gateway routing variants (checks whether affected aliases have alternative variants)
  interface RoutingVariantRow {
    id: string;
    alias: string;
    model: string;
    weight: number;
    enabled: boolean;
  }

  const allEnabledVariants = await safeQuerySource(
    "llm_gateway_routing_variants",
    async () =>
      parseRows<RoutingVariantRow>(
        await ds.query(
          `SELECT "id", "alias", "model", "weight", "enabled"
           FROM "llm_gateway_routing_variants"
           WHERE "enabled" = true
             AND "weight" > 0
           ORDER BY "alias" ASC, "weight" DESC
           LIMIT $1`,
          [CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const modelArray = Array.from(candidateModels);
  const variantsByAlias = new Map<string, RoutingVariantRow[]>();
  for (const v of allEnabledVariants) {
    const list = variantsByAlias.get(v.alias) ?? [];
    list.push(v);
    variantsByAlias.set(v.alias, list);
  }

  // Emit affected alias items with fallback-variant awareness
  for (const alias of affectedAliases) {
    const mapping = aliasMap[alias];
    const variants = variantsByAlias.get(alias) ?? [];
    const altVariants = variants.filter(
      (v) =>
        !candidateModels.has(v.model) && !v.model.startsWith(`${providerId}/`),
    );
    const hasVariantFallback = altVariants.length > 0;
    items.push({
      id: `gateway-alias:${alias}`,
      name: `网关别名：${alias} → ${mapping.providerId}/${mapping.model}`,
      assetType: "llmGatewayAliases",
      status: hasVariantFallback ? "partial_fallback" : "no_fallback",
      severity: hasVariantFallback ? "high" : "critical",
      isSpof: !hasVariantFallback,
      reason: hasVariantFallback
        ? `稳定别名 ${alias} 默认指向该 Provider（存在 ${altVariants.length} 个其他变体可承接部分流量）`
        : `稳定别名 ${alias} 独占指向该 Provider 且无其他启用路由变体（SPOF）`,
      route: "/settings/llm-gateway",
      estimatedDailyRuns: 0,
      metadata: { alias, model: mapping.model },
    });
  }

  // Emit routing variants directly referencing target models
  const matchedVariants = allEnabledVariants.filter(
    (v) =>
      candidateModels.has(v.model) ||
      v.model.toLowerCase().startsWith(`${providerId}/`),
  );
  const slicedVariants = sliceLimit(matchedVariants);
  if (slicedVariants.truncated) {
    truncatedGroups.add("llmGatewayRoutingVariants");
  }
  for (const v of slicedVariants.rows) {
    const peers = (variantsByAlias.get(v.alias) ?? []).filter(
      (p) => p.id !== v.id && !candidateModels.has(p.model),
    );
    const isSpof = peers.length === 0;
    items.push({
      id: v.id,
      name: `路由变体 ${v.alias} → ${v.model} (${v.weight}%)`,
      assetType: "llmGatewayRoutingVariants",
      status: "enabled",
      severity: isSpof ? "high" : "medium",
      isSpof,
      reason: isSpof
        ? `A/B 路由变体占权重 ${v.weight}% 且同别名无其他替代变体`
        : `A/B 路由变体占权重 ${v.weight}%（同别名尚有 ${peers.length} 个替代变体）`,
      route: "/llm-gateway/routing-variants",
      estimatedDailyRuns: 0,
      metadata: { alias: v.alias, model: v.model, weight: v.weight },
    });
  }

  // 3d. LLM Gateway Key Policies pinning affected models/aliases
  interface GatewayPolicyRow {
    id: string;
    apiKeyId: number;
    allowedModels: string[] | null;
    requestsPerMinute: number | null;
  }

  const gatewayPolicies = await safeQuerySource(
    "llm_gateway_key_policies",
    async () =>
      parseRows<GatewayPolicyRow>(
        await ds.query(
          `SELECT "id", "apiKeyId", "allowedModels", "requestsPerMinute"
           FROM "llm_gateway_key_policies"
           WHERE "enabled" = true
             AND "allowedModels" IS NOT NULL
             AND jsonb_array_length("allowedModels") > 0
           ORDER BY "updatedAt" DESC
           LIMIT $1`,
          [CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const affectedModelAndAliases = new Set<string>([
    ...modelArray,
    ...affectedAliases,
    providerId,
    ...(specificModel ? [`${providerId}/${specificModel}`] : []),
  ]);

  const matchedPolicies = gatewayPolicies.filter((p) => {
    const allowed = Array.isArray(p.allowedModels) ? p.allowedModels : [];
    return allowed.some(
      (m) =>
        affectedModelAndAliases.has(m) ||
        m.toLowerCase().startsWith(`${providerId}/`),
    );
  });
  const slicedPolicies = sliceLimit(matchedPolicies);
  if (slicedPolicies.truncated) truncatedGroups.add("llmGatewayKeyPolicies");

  for (const p of slicedPolicies.rows) {
    const allowed = Array.isArray(p.allowedModels) ? p.allowedModels : [];
    const remainingAllowed = allowed.filter(
      (m) =>
        !affectedModelAndAliases.has(m) &&
        !m.toLowerCase().startsWith(`${providerId}/`),
    );
    const isSpof = remainingAllowed.length === 0;
    items.push({
      id: p.id,
      name: `网关 Key 策略 #${p.apiKeyId}`,
      assetType: "llmGatewayKeyPolicies",
      status: "enabled",
      severity: isSpof ? "critical" : "medium",
      isSpof,
      reason: isSpof
        ? `API Key 白名单仅允许受影响模型/别名，变更后该 Key 将无可用模型（SPOF）`
        : `API Key 白名单包含受影响模型（仍有 ${remainingAllowed.length} 个其他可用模型）`,
      route: "/settings/llm-gateway",
      estimatedDailyRuns: 0,
      metadata: {
        apiKeyId: p.apiKeyId,
        allowedModels: allowed,
        requestsPerMinute: p.requestsPerMinute,
      },
    });
  }

  // 3e. Agent session model preferences
  interface SessionModelPrefRow {
    session_id: string;
    alias: string | null;
    provider: string | null;
    model: string | null;
    session_title: string | null;
    session_status: string | null;
  }

  const sessionPrefs = await safeQuerySource(
    "agent_session_model_preferences",
    async () =>
      parseRows<SessionModelPrefRow>(
        await ds.query(
          `SELECT p."session_id", p."alias", p."provider", p."model",
                  s."title" AS "session_title", s."status" AS "session_status"
           FROM "agent_session_model_preferences" p
           LEFT JOIN "agent_sessions" s ON s."id" = p."session_id"
           WHERE (
             LOWER(COALESCE(p."provider", '')) = $1
             OR (cardinality($2::text[]) > 0 AND p."alias" = ANY($2::text[]))
             OR ($3::text IS NOT NULL AND p."model" = $3)
           )
           ORDER BY p."updated_at" DESC
           LIMIT $4`,
          [
            providerId,
            affectedAliases,
            specificModel,
            CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1,
          ],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedPrefs = sliceLimit(sessionPrefs);
  if (slicedPrefs.truncated) truncatedGroups.add("sessionModelPreferences");

  for (const pref of slicedPrefs.rows) {
    const active =
      pref.session_status === "running" ||
      pref.session_status === "pending" ||
      pref.session_status === "waiting_input";
    items.push({
      id: pref.session_id,
      name:
        asNullableStr(pref.session_title) ??
        `会话 ${pref.session_id.slice(0, 8)}`,
      assetType: "sessionModelPreferences",
      status: pref.session_status ?? "unknown",
      severity: active ? "high" : "low",
      isSpof: false,
      reason: pref.alias
        ? `会话偏好绑定网关别名「${pref.alias}」`
        : `会话偏好显式指定 Provider=${pref.provider ?? providerId}${pref.model ? ` / ${pref.model}` : ""}`,
      route: "/agent-sessions",
      estimatedDailyRuns: 0,
      metadata: {
        alias: pref.alias,
        provider: pref.provider,
        model: pref.model,
      },
    });
  }

  // 3f. Model presets & session folders referencing this provider/model/alias
  interface ModelPresetRefRow {
    id: string;
    slug: string;
    display_name: string;
    base_model_ref: string;
  }

  const providerPrefixLike = `${escapeLike(providerId)}/%`;
  const modelPresets = await safeQuerySource(
    "model_presets",
    async () =>
      parseRows<ModelPresetRefRow>(
        await ds.query(
          `SELECT "id", "slug", "display_name", "base_model_ref"
           FROM "model_presets"
           WHERE "enabled" = true
             AND (
               LOWER("base_model_ref") = $1
               OR LOWER("base_model_ref") LIKE $2 ESCAPE '\\'
               OR (cardinality($3::text[]) > 0 AND "base_model_ref" = ANY($3::text[]))
               OR (cardinality($4::text[]) > 0 AND "base_model_ref" = ANY($4::text[]))
             )
           ORDER BY "updated_at" DESC
           LIMIT $5`,
          [
            providerId,
            providerPrefixLike,
            affectedAliases,
            modelArray,
            CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1,
          ],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedPresets = sliceLimit(modelPresets);
  if (slicedPresets.truncated) truncatedGroups.add("modelPresets");

  for (const preset of slicedPresets.rows) {
    items.push({
      id: preset.id,
      name: `${preset.display_name} (${preset.slug})`,
      assetType: "modelPresets",
      status: "enabled",
      severity: "high",
      isSpof: false,
      reason: `启用中的模型预设使用 base_model_ref=${preset.base_model_ref}`,
      route: "/settings",
      estimatedDailyRuns: 0,
      metadata: { slug: preset.slug, baseModelRef: preset.base_model_ref },
    });
  }

  interface FolderModelRow {
    id: string;
    name: string;
    scope: string;
    default_model_ref: string;
  }

  const folderModels = await safeQuerySource(
    "agent_session_folders",
    async () =>
      parseRows<FolderModelRow>(
        await ds.query(
          `SELECT "id", "name", "scope", "default_model_ref"
           FROM "agent_session_folders"
           WHERE "default_model_ref" IS NOT NULL
             AND (
               LOWER("default_model_ref") = $1
               OR LOWER("default_model_ref") LIKE $2 ESCAPE '\\'
               OR (cardinality($3::text[]) > 0 AND "default_model_ref" = ANY($3::text[]))
               OR (cardinality($4::text[]) > 0 AND "default_model_ref" = ANY($4::text[]))
             )
           ORDER BY "updated_at" DESC
           LIMIT $5`,
          [
            providerId,
            providerPrefixLike,
            affectedAliases,
            modelArray,
            CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1,
          ],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedFolders = sliceLimit(folderModels);
  if (slicedFolders.truncated) truncatedGroups.add("sessionFolders");

  for (const folder of slicedFolders.rows) {
    items.push({
      id: folder.id,
      name: folder.name,
      assetType: "sessionFolders",
      status: folder.scope,
      severity: folder.scope === "team" ? "medium" : "low",
      isSpof: false,
      reason: `工作区文件夹设置默认模型引用为 ${folder.default_model_ref}`,
      route: "/workbench",
      estimatedDailyRuns: 0,
    });
  }

  // 3g. Employee versions referencing this provider/model in policies/triggers
  interface EmpVersionModelRow {
    version_id: string;
    employee_id: string;
    version: number;
    employee_name: string;
    employee_status: string;
  }

  const empModelLike = `%${escapeLike(specificModel ?? providerId)}%`;
  const empModelVersions = await safeQuerySource(
    "employee_version",
    async () =>
      parseRows<EmpVersionModelRow>(
        await ds.query(
          `SELECT ev."id" AS "version_id", ev."employee_id", ev."version",
                  e."name" AS "employee_name", e."status" AS "employee_status"
           FROM "employee_version" ev
           JOIN "employee" e ON e."id" = ev."employee_id"
           WHERE e."status" <> 'archived'
             AND ev."status" = 'published'
             AND (
               ev."memory_policy"::text ILIKE $1 ESCAPE '\\'
               OR ev."approval_policy"::text ILIKE $1 ESCAPE '\\'
               OR ev."trigger_config"::text ILIKE $1 ESCAPE '\\'
             )
           ORDER BY e."updated_at" DESC
           LIMIT $2`,
          [empModelLike, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedEmpModel = sliceLimit(empModelVersions);
  if (slicedEmpModel.truncated) truncatedGroups.add("employeeVersions");

  for (const row of slicedEmpModel.rows) {
    items.push({
      id: row.version_id,
      name: `${row.employee_name} (v${row.version})`,
      assetType: "employeeVersions",
      status: row.employee_status,
      severity: "medium",
      isSpof: false,
      reason: `员工发布版本策略配置中引用了 ${specificModel ?? providerId}`,
      route: `/employees/${row.employee_id}`,
      estimatedDailyRuns: 0,
      metadata: { employeeId: row.employee_id, version: row.version },
    });
  }

  // 3h. Daily LLM call volume (last 7 days from ai_usage_ledger + llm_gateway_call_logs)
  const ledger7d = await safeQuerySource(
    "ai_usage_ledger",
    async () => {
      const rows = parseRows<{ totalCalls: number }>(
        await ds.query(
          `SELECT COALESCE(SUM("callCount"), 0)::int AS "totalCalls"
           FROM "ai_usage_ledger"
           WHERE LOWER("providerId") = $1
             AND ($2::text IS NULL OR "model" = $2)
             AND "createdAt" >= now() - interval '7 days'`,
          [providerId, specificModel],
        ),
      );
      return asInt(rows[0]?.totalCalls);
    },
    0,
    degradedSources,
    logger,
  );

  const gateway7d = await safeQuerySource(
    "llm_gateway_call_logs",
    async () => {
      const rows = parseRows<{ totalCalls: number }>(
        await ds.query(
          `SELECT COUNT(*)::int AS "totalCalls"
           FROM "llm_gateway_call_logs"
           WHERE (
             LOWER(COALESCE("providerId", '')) = $1
             OR (cardinality($2::text[]) > 0 AND ("modelRequested" = ANY($2::text[]) OR "modelResolved" = ANY($2::text[])))
           )
             AND ($3::text IS NULL OR "modelResolved" = $3 OR "modelRequested" = $3)
             AND "createdAt" >= now() - interval '7 days'`,
          [providerId, affectedAliases, specificModel],
        ),
      );
      return asInt(rows[0]?.totalCalls);
    },
    0,
    degradedSources,
    logger,
  );

  const total7dCalls = ledger7d + gateway7d;
  const estimatedDailyLlmCalls =
    total7dCalls > 0 ? Math.max(1, Math.round(total7dCalls / 7)) : 0;

  if (!matchedEntry && items.length === 0 && total7dCalls === 0) {
    throw new AppError("STATUS_NOT_FOUND", {
      detail: `未找到目标 AI Provider 或关联引用：${targetId}`,
    });
  }

  const fallbackCoveragePct =
    routedPurposeCount > 0
      ? Math.round((coveredPurposeCount / routedPurposeCount) * 100)
      : 100;

  const target: ChangeImpactTargetInfo = {
    kind: "ai_provider",
    id: specificModel ? `${providerId}/${specificModel}` : providerId,
    name: matchedEntry?.label
      ? `${matchedEntry.label} (${specificModel ? `${providerId}/${specificModel}` : providerId})`
      : specificModel
        ? `${providerId}/${specificModel}`
        : providerId,
    status: matchedEntry
      ? matchedEntry.enabled
        ? "enabled"
        : "disabled"
      : "referenced",
    route: "/settings",
    metadata: {
      providerId,
      model: specificModel ?? matchedEntry?.model ?? null,
      routedPurposeCount,
      fallbackCoveredPurposes: coveredPurposeCount,
      fallbackCoveragePct,
      callsLast7Days: total7dCalls,
      estimatedDailyLlmCalls,
    },
  };

  return {
    target,
    items,
    truncatedGroups,
    degradedSources,
    extraDailyRuns: estimatedDailyLlmCalls,
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// 4. Knowledge Base Document
// ═════════════════════════════════════════════════════════════════════════════

interface KbDocRow {
  id: string;
  title: string;
  folder: string;
  visibility: string;
  sensitivity: string | null;
  projectId: string | null;
  version: number;
  archivedAt: Date | null;
}

export async function collectKbDocImpact(
  ds: QueryRunnerLike,
  targetId: string,
  logger?: Logger,
): Promise<CollectedChangeImpact> {
  if (!isUuidShape(targetId)) {
    throw new AppError("STATUS_NOT_FOUND", {
      detail: `未找到目标知识库文档（非法 UUID）：${targetId}`,
    });
  }

  const degradedSources: ChangeImpactDegradedSource[] = [];
  const truncatedGroups = new Set<ChangeImpactGroupKey>();
  const items: ChangeImpactAffectedItem[] = [];

  const docRows = parseRows<KbDocRow>(
    await ds.query(
      `SELECT "id", "title", "folder", "visibility", "sensitivity", "projectId", "version", "archivedAt"
       FROM "kb_docs"
       WHERE "id" = $1::uuid
       LIMIT 1`,
      [targetId],
    ),
  );

  const doc = docRows[0];
  if (!doc) {
    throw new AppError("STATUS_NOT_FOUND", {
      detail: `未找到目标知识库文档：${targetId}`,
    });
  }

  const docFolder = asNullableStr(doc.folder);
  const target: ChangeImpactTargetInfo = {
    kind: "kb_doc",
    id: doc.id,
    name: doc.title,
    status: doc.archivedAt ? "archived" : "active",
    route: "/knowledge-base",
    metadata: {
      folder: docFolder,
      visibility: doc.visibility,
      sensitivity: doc.sensitivity ?? "internal",
      projectId: doc.projectId,
      version: asInt(doc.version),
    },
  };

  const docIdJson = JSON.stringify([doc.id]);

  // 4a. Session folders binding this KB doc (explicit bound_kb_doc_ids or kb_folder_prefix)
  interface FolderKbRow {
    id: string;
    name: string;
    scope: string;
    explicit_bind: boolean;
    kb_folder_prefix: string | null;
  }

  const folders = await safeQuerySource(
    "agent_session_folders",
    async () =>
      parseRows<FolderKbRow>(
        await ds.query(
          `SELECT "id", "name", "scope",
                  ("bound_kb_doc_ids" @> $1::jsonb) AS "explicit_bind",
                  "kb_folder_prefix"
           FROM "agent_session_folders"
           WHERE "bound_kb_doc_ids" @> $1::jsonb
              OR (
                $2::text IS NOT NULL
                AND "kb_folder_prefix" IS NOT NULL
                AND "kb_folder_prefix" <> ''
                AND $2 LIKE "kb_folder_prefix" || '%'
              )
           ORDER BY "updated_at" DESC
           LIMIT $3`,
          [docIdJson, docFolder, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedFolders = sliceLimit(folders);
  if (slicedFolders.truncated) truncatedGroups.add("sessionFolders");

  for (const f of slicedFolders.rows) {
    const isExplicit = Boolean(f.explicit_bind);
    items.push({
      id: f.id,
      name: f.name,
      assetType: "sessionFolders",
      status: f.scope,
      severity: isExplicit ? (f.scope === "team" ? "high" : "medium") : "low",
      isSpof: isExplicit && f.scope === "team",
      reason: isExplicit
        ? `工作区文件夹（${f.scope}）在 bound_kb_doc_ids 中显式绑定此文档`
        : `工作区文件夹通过目录前缀「${f.kb_folder_prefix}」自动包含此文档`,
      route: "/workbench",
      estimatedDailyRuns: 0,
    });
  }

  // 4b. Model presets binding this KB doc
  interface PresetKbRow {
    id: string;
    slug: string;
    display_name: string;
    base_model_ref: string;
  }

  const presets = await safeQuerySource(
    "model_presets",
    async () =>
      parseRows<PresetKbRow>(
        await ds.query(
          `SELECT "id", "slug", "display_name", "base_model_ref"
           FROM "model_presets"
           WHERE "enabled" = true
             AND "bound_kb_doc_ids" @> $1::jsonb
           ORDER BY "updated_at" DESC
           LIMIT $2`,
          [docIdJson, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedPresets = sliceLimit(presets);
  if (slicedPresets.truncated) truncatedGroups.add("modelPresets");

  for (const p of slicedPresets.rows) {
    items.push({
      id: p.id,
      name: `${p.display_name} (${p.slug})`,
      assetType: "modelPresets",
      status: "enabled",
      severity: "high",
      isSpof: true,
      reason: `启用中的模型预设通过 bound_kb_doc_ids 显式绑定此知识库文档`,
      route: "/settings",
      estimatedDailyRuns: 0,
      metadata: { slug: p.slug, baseModelRef: p.base_model_ref },
    });
  }

  // 4c. Active external KB share links
  interface KbShareRow {
    id: string;
    titleSnapshot: string;
    expiresAt: Date;
    createdByUserId: string | null;
  }

  const shareLinks = await safeQuerySource(
    "kb_share_links",
    async () =>
      parseRows<KbShareRow>(
        await ds.query(
          `SELECT "id", "titleSnapshot", "expiresAt", "createdByUserId"
           FROM "kb_share_links"
           WHERE "docId" = $1::uuid
             AND "revokedAt" IS NULL
             AND "expiresAt" > now()
           ORDER BY "createdAt" DESC
           LIMIT $2`,
          [doc.id, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedShares = sliceLimit(shareLinks);
  if (slicedShares.truncated) truncatedGroups.add("kbShareLinks");

  for (const s of slicedShares.rows) {
    items.push({
      id: s.id,
      name: s.titleSnapshot,
      assetType: "kbShareLinks",
      status: "active",
      severity: "medium",
      isSpof: false,
      reason: `存在尚未过期的外部分享链接（到期：${new Date(s.expiresAt).toISOString()}）`,
      route: "/kb-shares",
      estimatedDailyRuns: 0,
    });
  }

  // 4d. Employees referencing this doc directly or scoped to the same project
  interface EmpKbRow {
    version_id: string;
    employee_id: string;
    version: number;
    employee_name: string;
    employee_status: string;
    direct_ref: boolean;
  }

  const docIdLike = `%${escapeLike(doc.id)}%`;
  const docTitleLike =
    doc.title.trim().length >= 4 ? `%${escapeLike(doc.title.trim())}%` : null;

  const empRefs = await safeQuerySource(
    "employee",
    async () =>
      parseRows<EmpKbRow>(
        await ds.query(
          `SELECT ev."id" AS "version_id", ev."employee_id", ev."version",
                  e."name" AS "employee_name", e."status" AS "employee_status",
                  (
                    COALESCE(ev."persona_prompt", '') ILIKE $1 ESCAPE '\\'
                    OR ev."memory_policy"::text ILIKE $1 ESCAPE '\\'
                    OR ($2::text IS NOT NULL AND COALESCE(ev."persona_prompt", '') ILIKE $2 ESCAPE '\\')
                  ) AS "direct_ref"
           FROM "employee" e
           JOIN "employee_version" ev ON ev."id" = e."current_version_id"
           WHERE e."status" = 'published'
             AND (
               COALESCE(ev."persona_prompt", '') ILIKE $1 ESCAPE '\\'
               OR ev."memory_policy"::text ILIKE $1 ESCAPE '\\'
               OR ($2::text IS NOT NULL AND COALESCE(ev."persona_prompt", '') ILIKE $2 ESCAPE '\\')
               OR ($3::uuid IS NOT NULL AND e."project_id" = $3::uuid)
             )
           ORDER BY e."updated_at" DESC
           LIMIT $4`,
          [
            docIdLike,
            docTitleLike,
            doc.projectId,
            CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1,
          ],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedEmp = sliceLimit(empRefs);
  if (slicedEmp.truncated) truncatedGroups.add("employeeVersions");

  for (const row of slicedEmp.rows) {
    const isDirect = Boolean(row.direct_ref);
    items.push({
      id: row.version_id,
      name: `${row.employee_name} (v${row.version})`,
      assetType: "employeeVersions",
      status: row.employee_status,
      severity: isDirect ? "high" : "low",
      isSpof: isDirect,
      reason: isDirect
        ? "数字员工发布版本的岗位提示词或记忆策略直接引用了该知识库文档"
        : "与该知识库文档归属同一项目空间的在岗数字员工（RAG 检索可见）",
      route: `/employees/${row.employee_id}`,
      estimatedDailyRuns: 0,
      metadata: { employeeId: row.employee_id, version: row.version },
    });
  }

  // 4e. SOPs referencing this doc
  interface SopKbRow {
    id: string;
    slug: string;
    title: string;
    status: string;
  }

  const sopRefs = await safeQuerySource(
    "sops",
    async () =>
      parseRows<SopKbRow>(
        await ds.query(
          `SELECT "id", "slug", "title", "status"
           FROM "sops"
           WHERE "status" <> 'deprecated'
             AND (
               COALESCE("frontMatterJson"::text, '') ILIKE $1 ESCAPE '\\'
               OR COALESCE("bodyMarkdown", '') ILIKE $1 ESCAPE '\\'
             )
           ORDER BY "updatedAt" DESC
           LIMIT $2`,
          [docIdLike, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedSops = sliceLimit(sopRefs);
  if (slicedSops.truncated) truncatedGroups.add("sops");

  for (const sop of slicedSops.rows) {
    items.push({
      id: sop.id,
      name: `${sop.title} (${sop.slug})`,
      assetType: "sops",
      status: sop.status,
      severity: sop.status === "published" ? "medium" : "low",
      isSpof: false,
      reason: "SOP 正文或 front-matter 显式引用了该知识库文档 ID",
      route: "/sops",
      estimatedDailyRuns: 0,
    });
  }

  return {
    target,
    items,
    truncatedGroups,
    degradedSources,
    extraDailyRuns: 0,
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// 5. Digital Employee
// ═════════════════════════════════════════════════════════════════════════════

interface EmployeeRow {
  id: string;
  name: string;
  title: string | null;
  status: string;
  grade: string;
  project_id: string | null;
  current_version_id: string | null;
}

export async function collectEmployeeImpact(
  ds: QueryRunnerLike,
  targetId: string,
  logger?: Logger,
): Promise<CollectedChangeImpact> {
  if (!isUuidShape(targetId)) {
    throw new AppError("STATUS_NOT_FOUND", {
      detail: `未找到目标数字员工（非法 UUID）：${targetId}`,
    });
  }

  const degradedSources: ChangeImpactDegradedSource[] = [];
  const truncatedGroups = new Set<ChangeImpactGroupKey>();
  const items: ChangeImpactAffectedItem[] = [];

  const empRows = parseRows<EmployeeRow>(
    await ds.query(
      `SELECT "id", "name", "title", "status", "grade", "project_id", "current_version_id"
       FROM "employee"
       WHERE "id" = $1::uuid
       LIMIT 1`,
      [targetId],
    ),
  );

  const emp = empRows[0];
  if (!emp) {
    throw new AppError("STATUS_NOT_FOUND", {
      detail: `未找到目标数字员工：${targetId}`,
    });
  }

  const target: ChangeImpactTargetInfo = {
    kind: "employee",
    id: emp.id,
    name: emp.title ? `${emp.name} · ${emp.title}` : emp.name,
    status: emp.status,
    route: `/employees/${emp.id}`,
    metadata: {
      grade: emp.grade,
      projectId: emp.project_id,
      currentVersionId: emp.current_version_id,
    },
  };

  // 5a. Active employee_grant
  interface EmpGrantRow {
    id: string;
    principal_kind: string;
    principal_ref: string | null;
    user_id: number | null;
    expiry_at: Date | null;
  }

  const grants = await safeQuerySource(
    "employee_grant",
    async () =>
      parseRows<EmpGrantRow>(
        await ds.query(
          `SELECT "id", "principal_kind", "principal_ref", "user_id", "expiry_at"
           FROM "employee_grant"
           WHERE "employee_id" = $1::uuid
             AND "status" = 'active'
             AND ("expiry_at" IS NULL OR "expiry_at" > now())
           ORDER BY "updated_at" DESC
           LIMIT $2`,
          [emp.id, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedGrants = sliceLimit(grants);
  if (slicedGrants.truncated) truncatedGroups.add("employeeGrants");

  for (const g of slicedGrants.rows) {
    const isSystem = g.principal_kind === "system";
    const principalLabel = isSystem
      ? (g.principal_ref ?? "system")
      : `用户 #${g.user_id ?? "?"}`;
    items.push({
      id: g.id,
      name: `授权主体：${principalLabel}`,
      assetType: "employeeGrants",
      status: "active",
      severity: isSystem ? "high" : "medium",
      isSpof: false,
      reason: isSystem
        ? "系统无人值守调度主体持有该员工的有效授权"
        : "业务用户当前持有该数字员工的有效使用授权",
      route: `/employees/${emp.id}`,
      estimatedDailyRuns: 0,
      metadata: {
        principalKind: g.principal_kind,
        principalRef: g.principal_ref,
        userId: g.user_id,
      },
    });
  }

  // 5b. Active employee_duty_charters
  interface DutyCharterRow {
    id: string;
    name: string;
    scopeType: string;
    scopeRef: string | null;
    intervalMinutes: number;
  }

  const charters = await safeQuerySource(
    "employee_duty_charters",
    async () =>
      parseRows<DutyCharterRow>(
        await ds.query(
          `SELECT "id", "name", "scopeType", "scopeRef", "intervalMinutes"
           FROM "employee_duty_charters"
           WHERE "employeeId" = $1::uuid
             AND "enabled" = true
           ORDER BY "updatedAt" DESC
           LIMIT $2`,
          [emp.id, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedCharters = sliceLimit(charters);
  if (slicedCharters.truncated) truncatedGroups.add("dutyCharters");

  for (const c of slicedCharters.rows) {
    const dailyRuns = estimateIntervalMinutesDailyRuns(c.intervalMinutes);
    items.push({
      id: c.id,
      name: c.name,
      assetType: "dutyCharters",
      status: "enabled",
      severity:
        c.scopeType === "global_readonly" || dailyRuns >= 24
          ? "critical"
          : "high",
      isSpof: true,
      reason: `启用中的值守巡检章程（范围：${c.scopeType}${c.scopeRef ? `:${c.scopeRef}` : ""}，每 ${c.intervalMinutes} 分钟巡检）`,
      route: "/employee-duty",
      estimatedDailyRuns: dailyRuns,
      metadata: {
        scopeType: c.scopeType,
        scopeRef: c.scopeRef,
        intervalMinutes: c.intervalMinutes,
      },
    });
  }

  // 5c. Active employee_trigger
  interface EmpTriggerRow {
    id: string;
    kind: string;
    cron_expression: string;
    timezone: string;
  }

  const empTriggers = await safeQuerySource(
    "employee_trigger",
    async () =>
      parseRows<EmpTriggerRow>(
        await ds.query(
          `SELECT "id", "kind", "cron_expression", "timezone"
           FROM "employee_trigger"
           WHERE "employee_id" = $1::uuid
             AND "enabled" = true
           ORDER BY "updated_at" DESC
           LIMIT $2`,
          [emp.id, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedTriggers = sliceLimit(empTriggers);
  if (slicedTriggers.truncated) truncatedGroups.add("employeeTriggers");

  for (const tr of slicedTriggers.rows) {
    const dailyRuns = estimateCronDailyRuns(tr.cron_expression);
    items.push({
      id: tr.id,
      name: `定时触发 (${tr.cron_expression})`,
      assetType: "employeeTriggers",
      status: "enabled",
      severity: dailyRuns >= 24 ? "critical" : "high",
      isSpof: true,
      reason: `启用中的员工定时触发器（${tr.kind} / ${tr.timezone}）`,
      route: `/employees/${emp.id}`,
      estimatedDailyRuns: dailyRuns,
      metadata: {
        kind: tr.kind,
        cronExpression: tr.cron_expression,
        timezone: tr.timezone,
      },
    });
  }

  // 5d. Enabled agent_inbound_triggers targeting this employee
  interface EmpInboundRow {
    id: string;
    name: string;
    source_type: string;
    session_strategy: string;
  }

  const inbound = await safeQuerySource(
    "agent_inbound_triggers",
    async () =>
      parseRows<EmpInboundRow>(
        await ds.query(
          `SELECT "id", "name", "source_type", "session_strategy"
           FROM "agent_inbound_triggers"
           WHERE "enabled" = true
             AND "target_kind" = 'employee'
             AND "target_id" = $1::uuid
           ORDER BY "updated_at" DESC
           LIMIT $2`,
          [emp.id, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedInbound = sliceLimit(inbound);
  if (slicedInbound.truncated) truncatedGroups.add("inboundTriggers");

  for (const tr of slicedInbound.rows) {
    items.push({
      id: tr.id,
      name: tr.name,
      assetType: "inboundTriggers",
      status: "enabled",
      severity: "critical",
      isSpof: true,
      reason: `入站 Webhook 触发器（${tr.source_type}）直接路由给该数字员工（无自动改派）`,
      route: "/inbound-triggers",
      estimatedDailyRuns: 1,
      metadata: {
        sourceType: tr.source_type,
        sessionStrategy: tr.session_strategy,
      },
    });
  }

  // 5e. Enabled channel_route_rules targeting this employee
  interface ChannelRouteRow {
    id: string;
    platform: string;
    external_chat_id: string;
    name: string;
    mode: string;
  }

  const channelRoutes = await safeQuerySource(
    "channel_route_rules",
    async () =>
      parseRows<ChannelRouteRow>(
        await ds.query(
          `SELECT "id", "platform", "external_chat_id", "name", "mode"
           FROM "channel_route_rules"
           WHERE "employee_id" = $1::uuid
             AND "enabled" = true
           ORDER BY "updated_at" DESC
           LIMIT $2`,
          [emp.id, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedChannels = sliceLimit(channelRoutes);
  if (slicedChannels.truncated) truncatedGroups.add("channelRoutes");

  for (const ch of slicedChannels.rows) {
    const isWildcard = ch.external_chat_id === "*";
    items.push({
      id: ch.id,
      name: `${ch.name} (${ch.platform}:${ch.external_chat_id})`,
      assetType: "channelRoutes",
      status: "enabled",
      severity: isWildcard ? "critical" : "high",
      isSpof: true,
      reason: isWildcard
        ? `IM 平台 ${ch.platform} 全局默认兜底路由（*）指向该员工（SPOF）`
        : `IM 群聊/私聊路由规则（${ch.mode}）指向该员工`,
      route: "/settings",
      estimatedDailyRuns: 1,
      metadata: {
        platform: ch.platform,
        externalChatId: ch.external_chat_id,
        mode: ch.mode,
      },
    });
  }

  // 5f. Active orchestration graphs owned by this employee OR employee_node bindings
  interface EmpOrchRow {
    graph_id: string;
    graph_name: string;
    graph_version: number;
    node_key: string | null;
    binding_role: string;
  }

  const orchBindings = await safeQuerySource(
    "orchestration_node",
    async () =>
      parseRows<EmpOrchRow>(
        await ds.query(
          `SELECT g."id" AS "graph_id", g."name" AS "graph_name", g."version" AS "graph_version",
                  NULL::text AS "node_key", 'owner' AS "binding_role"
           FROM "orchestration_graph" g
           WHERE g."status" = 'active'
             AND g."owner_employee_id" = $1::uuid
           UNION ALL
           SELECT g."id" AS "graph_id", g."name" AS "graph_name", g."version" AS "graph_version",
                  n."node_key",
                  CASE WHEN en."employee_id" = $1::uuid THEN 'node_executor' ELSE 'node_manager' END AS "binding_role"
           FROM "employee_node" en
           JOIN "orchestration_node" n ON n."id" = en."node_id"
           JOIN "orchestration_graph" g ON g."id" = n."graph_id"
           WHERE g."status" = 'active'
             AND (en."employee_id" = $1::uuid OR en."manager_employee_id" = $1::uuid)
           LIMIT $2`,
          [emp.id, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedOrch = sliceLimit(orchBindings);
  if (slicedOrch.truncated) truncatedGroups.add("orchestrationGraphs");

  for (const row of slicedOrch.rows) {
    const isOwner = row.binding_role === "owner";
    items.push({
      id: `${row.graph_id}:${row.node_key ?? "owner"}:${row.binding_role}`,
      name: row.node_key
        ? `${row.graph_name} v${row.graph_version} / ${row.node_key}`
        : `${row.graph_name} v${row.graph_version}（图归属人）`,
      assetType: "orchestrationGraphs",
      status: "active",
      severity: "critical",
      isSpof: true,
      reason: isOwner
        ? "活跃编排图的归属数字员工（owner_employee_id）"
        : row.binding_role === "node_executor"
          ? "活跃编排图节点（employee_node）直接绑定该数字员工执行"
          : "活跃编排图节点将该数字员工设为升级审批主管（manager_employee_id）",
      route: `/orchestration-graphs/${row.graph_id}`,
      estimatedDailyRuns: 0,
      metadata: {
        graphId: row.graph_id,
        nodeKey: row.node_key,
        bindingRole: row.binding_role,
      },
    });
  }

  // 5g. Open employee_delegations (pending / accepted)
  interface EmpDelegationRow {
    id: string;
    title: string;
    status: string;
    dispatch_status: string;
    from_employee_id: string;
    to_employee_id: string;
  }

  const delegations = await safeQuerySource(
    "employee_delegations",
    async () =>
      parseRows<EmpDelegationRow>(
        await ds.query(
          `SELECT "id", "title", "status", "dispatch_status", "from_employee_id", "to_employee_id"
           FROM "employee_delegations"
           WHERE "status" IN ('pending', 'accepted')
             AND ("from_employee_id" = $1::uuid OR "to_employee_id" = $1::uuid)
           ORDER BY "updated_at" DESC
           LIMIT $2`,
          [emp.id, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedDeleg = sliceLimit(delegations);
  if (slicedDeleg.truncated) truncatedGroups.add("employeeDelegations");

  for (const d of slicedDeleg.rows) {
    const isReceiver = d.to_employee_id === emp.id;
    items.push({
      id: d.id,
      name: d.title,
      assetType: "employeeDelegations",
      status: d.status,
      severity: isReceiver ? "high" : "medium",
      isSpof: isReceiver && d.status === "accepted",
      reason: isReceiver
        ? `在办委派单的接收执行员工（状态：${d.status} / ${d.dispatch_status}）`
        : `在办委派单的发起委派员工（状态：${d.status}）`,
      route: "/employee-delegations",
      estimatedDailyRuns: 0,
    });
  }

  // 5h. Subordinate employees reporting to this manager
  interface SubEmpRow {
    id: string;
    name: string;
    status: string;
    grade: string;
  }

  const subordinates = await safeQuerySource(
    "employee_subordinates",
    async () =>
      parseRows<SubEmpRow>(
        await ds.query(
          `SELECT "id", "name", "status", "grade"
           FROM "employee"
           WHERE "manager_id" = $1::uuid
             AND "status" <> 'archived'
           ORDER BY "updated_at" DESC
           LIMIT $2`,
          [emp.id, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedSubs = sliceLimit(subordinates);
  if (slicedSubs.truncated) truncatedGroups.add("subordinateEmployees");

  for (const sub of slicedSubs.rows) {
    items.push({
      id: sub.id,
      name: `${sub.name} (${sub.grade})`,
      assetType: "subordinateEmployees",
      status: sub.status,
      severity: "medium",
      isSpof: false,
      reason: "该在岗数字员工以目标员工为直属汇报主管（manager_id）",
      route: `/employees/${sub.id}`,
      estimatedDailyRuns: 0,
    });
  }

  // 5i. Session folders setting this employee as default_employee_id
  interface FolderEmpRow {
    id: string;
    name: string;
    scope: string;
  }

  const empFolders = await safeQuerySource(
    "agent_session_folders",
    async () =>
      parseRows<FolderEmpRow>(
        await ds.query(
          `SELECT "id", "name", "scope"
           FROM "agent_session_folders"
           WHERE "default_employee_id" = $1::uuid
           ORDER BY "updated_at" DESC
           LIMIT $2`,
          [emp.id, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedFolders = sliceLimit(empFolders);
  if (slicedFolders.truncated) truncatedGroups.add("sessionFolders");

  for (const folder of slicedFolders.rows) {
    items.push({
      id: folder.id,
      name: folder.name,
      assetType: "sessionFolders",
      status: folder.scope,
      severity: folder.scope === "team" ? "medium" : "low",
      isSpof: false,
      reason: `工作区文件夹（${folder.scope}）将该数字员工设为默认助手`,
      route: "/workbench",
      estimatedDailyRuns: 0,
    });
  }

  return {
    target,
    items,
    truncatedGroups,
    degradedSources,
    extraDailyRuns: 0,
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// 6. SOP
// ═════════════════════════════════════════════════════════════════════════════

interface SopRow {
  id: string;
  slug: string;
  title: string;
  status: string;
  currentVersion: string | null;
  applicationId: string | null;
}

export async function collectSopImpact(
  ds: QueryRunnerLike,
  targetId: string,
  logger?: Logger,
): Promise<CollectedChangeImpact> {
  const degradedSources: ChangeImpactDegradedSource[] = [];
  const truncatedGroups = new Set<ChangeImpactGroupKey>();
  const items: ChangeImpactAffectedItem[] = [];

  const lookupByUuid = isUuidShape(targetId);
  const sopRows = parseRows<SopRow>(
    await ds.query(
      lookupByUuid
        ? `SELECT "id", "slug", "title", "status", "currentVersion", "applicationId"
           FROM "sops"
           WHERE "id" = $1::uuid
           LIMIT 1`
        : `SELECT "id", "slug", "title", "status", "currentVersion", "applicationId"
           FROM "sops"
           WHERE "slug" = $1
           LIMIT 1`,
      [targetId],
    ),
  );

  const sop = sopRows[0];
  if (!sop) {
    throw new AppError("STATUS_NOT_FOUND", {
      detail: `未找到目标 SOP：${targetId}`,
    });
  }

  const target: ChangeImpactTargetInfo = {
    kind: "sop",
    id: sop.id,
    name: `${sop.title} (${sop.slug})`,
    status: sop.status,
    route: "/sops",
    metadata: {
      slug: sop.slug,
      currentVersion: sop.currentVersion,
      applicationId: sop.applicationId,
    },
  };

  const idLike = `%${escapeLike(sop.id)}%`;
  const slugLike = `%${escapeLike(sop.slug)}%`;

  // 6a. Active tasks referencing this SOP in params/runbook/description
  interface SopTaskRow {
    id: string;
    name: string;
    status: string;
    triggerType: string;
    cronExpression: string | null;
    fixedRate: number | null;
    priority: string;
    hasWebhook: boolean;
    direct_param_match: boolean;
  }

  const sopTasks = await safeQuerySource(
    "tasks",
    async () =>
      parseRows<SopTaskRow>(
        await ds.query(
          `SELECT "id", "name", "status", "triggerType", "cronExpression", "fixedRate",
                  "priority", ("webhookSecret" IS NOT NULL) AS "hasWebhook",
                  (
                    COALESCE("params"->>'sopId', '') = $1
                    OR COALESCE("params"->>'sopSlug', '') = $2
                    OR COALESCE("params"->>'sop', '') = $2
                  ) AS "direct_param_match"
           FROM "tasks"
           WHERE "deletedAt" IS NULL
             AND "status" = 'active'
             AND (
               COALESCE("params"->>'sopId', '') = $1
               OR COALESCE("params"->>'sopSlug', '') = $2
               OR COALESCE("params"->>'sop', '') = $2
               OR COALESCE("params"::text, '') ILIKE $3 ESCAPE '\\'
               OR COALESCE("runbook", '') ILIKE $3 ESCAPE '\\'
               OR COALESCE("runbook", '') ILIKE $4 ESCAPE '\\'
             )
           ORDER BY "updatedAt" DESC
           LIMIT $5`,
          [
            sop.id,
            sop.slug,
            idLike,
            slugLike,
            CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1,
          ],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedTasks = sliceLimit(sopTasks);
  if (slicedTasks.truncated) truncatedGroups.add("tasks");

  for (const t of slicedTasks.rows) {
    const isDirect = Boolean(t.direct_param_match);
    const dailyRuns = estimateTaskDailyRuns({
      triggerType: t.triggerType,
      cronExpression: t.cronExpression,
      fixedRate: t.fixedRate,
      hasWebhook: Boolean(t.hasWebhook),
    });
    items.push({
      id: t.id,
      name: t.name,
      assetType: "tasks",
      status: t.status,
      severity: isDirect
        ? dailyRuns >= 12 || t.priority === "critical"
          ? "critical"
          : "high"
        : "medium",
      isSpof: isDirect,
      reason: isDirect
        ? `活跃自动化任务参数直接绑定该 SOP（${sop.slug}）`
        : "活跃自动化任务的运行参数或排障手册引用了该 SOP",
      route: `/tasks/${t.id}`,
      estimatedDailyRuns: dailyRuns,
      metadata: { triggerType: t.triggerType, priority: t.priority },
    });
  }

  // 6b. Orchestration nodes bound to this SOP
  interface SopOrchRow {
    graph_id: string;
    graph_name: string;
    graph_version: number;
    node_key: string;
    node_type: string;
  }

  const sopNodes = await safeQuerySource(
    "orchestration_node",
    async () =>
      parseRows<SopOrchRow>(
        await ds.query(
          `SELECT n."graph_id", g."name" AS "graph_name", g."version" AS "graph_version",
                  n."node_key", n."node_type"
           FROM "orchestration_node" n
           JOIN "orchestration_graph" g ON g."id" = n."graph_id"
           WHERE g."status" = 'active'
             AND (
               n."config"->>'sopId' = $1
               OR n."config"->>'sopSlug' = $2
               OR n."config"->>'sop' = $2
               OR (n."node_type" = 'sop' AND n."config"::text ILIKE $3 ESCAPE '\\')
             )
           ORDER BY g."updated_at" DESC
           LIMIT $4`,
          [sop.id, sop.slug, slugLike, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedOrch = sliceLimit(sopNodes);
  if (slicedOrch.truncated) truncatedGroups.add("orchestrationGraphs");

  for (const node of slicedOrch.rows) {
    items.push({
      id: `${node.graph_id}:${node.node_key}`,
      name: `${node.graph_name} v${node.graph_version} / ${node.node_key}`,
      assetType: "orchestrationGraphs",
      status: "active",
      severity: "critical",
      isSpof: true,
      reason: `活跃编排图节点（${node.node_type}）显式依赖该 SOP`,
      route: `/orchestration-graphs/${node.graph_id}`,
      estimatedDailyRuns: 0,
      metadata: {
        graphId: node.graph_id,
        nodeKey: node.node_key,
        nodeType: node.node_type,
      },
    });
  }

  // 6c. Enabled employee triggers referencing this SOP
  interface SopEmpTriggerRow {
    id: string;
    employee_id: string;
    employee_name: string;
    cron_expression: string;
    timezone: string;
  }

  const empTriggers = await safeQuerySource(
    "employee_trigger",
    async () =>
      parseRows<SopEmpTriggerRow>(
        await ds.query(
          `SELECT tr."id", tr."employee_id", e."name" AS "employee_name",
                  tr."cron_expression", tr."timezone"
           FROM "employee_trigger" tr
           JOIN "employee" e ON e."id" = tr."employee_id"
           WHERE tr."enabled" = true
             AND e."status" <> 'archived'
             AND (
               tr."params"->>'sopId' = $1
               OR tr."params"->>'sopSlug' = $2
               OR tr."params"::text ILIKE $3 ESCAPE '\\'
               OR tr."params"::text ILIKE $4 ESCAPE '\\'
             )
           ORDER BY tr."updated_at" DESC
           LIMIT $5`,
          [
            sop.id,
            sop.slug,
            idLike,
            slugLike,
            CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1,
          ],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedTriggers = sliceLimit(empTriggers);
  if (slicedTriggers.truncated) truncatedGroups.add("employeeTriggers");

  for (const tr of slicedTriggers.rows) {
    const dailyRuns = estimateCronDailyRuns(tr.cron_expression);
    items.push({
      id: tr.id,
      name: `${tr.employee_name} (${tr.cron_expression})`,
      assetType: "employeeTriggers",
      status: "enabled",
      severity: dailyRuns >= 12 ? "critical" : "high",
      isSpof: true,
      reason: `数字员工定时触发器参数引用了 SOP「${sop.slug}」`,
      route: `/employees/${tr.employee_id}`,
      estimatedDailyRuns: dailyRuns,
      metadata: {
        employeeId: tr.employee_id,
        cronExpression: tr.cron_expression,
        timezone: tr.timezone,
      },
    });
  }

  // 6d. In-flight SOP assignments
  interface SopAsgRow {
    id: string;
    sopVersion: string;
    status: string;
    targetExecutorId: string | null;
  }

  const assignments = await safeQuerySource(
    "sop_assignments",
    async () =>
      parseRows<SopAsgRow>(
        await ds.query(
          `SELECT "id", "sopVersion", "status", "targetExecutorId"
           FROM "sop_assignments"
           WHERE "sopId" = $1::uuid
             AND "status" IN ('assigned', 'in_progress', 'blocked', 'stalled')
           ORDER BY "updatedAt" DESC
           LIMIT $2`,
          [sop.id, CHANGE_IMPACT_SOURCE_ROW_LIMIT + 1],
        ),
      ),
    [],
    degradedSources,
    logger,
  );

  const slicedAsg = sliceLimit(assignments);
  if (slicedAsg.truncated) truncatedGroups.add("sopAssignments");

  for (const asg of slicedAsg.rows) {
    items.push({
      id: asg.id,
      name: `指派工单 v${asg.sopVersion}`,
      assetType: "sopAssignments",
      status: asg.status,
      severity: asg.status === "in_progress" ? "high" : "medium",
      isSpof: false,
      reason: `该 SOP 仍有在途指派工单（状态：${asg.status}）`,
      route: "/sops",
      estimatedDailyRuns: 0,
      metadata: {
        sopVersion: asg.sopVersion,
        targetExecutorId: asg.targetExecutorId,
      },
    });
  }

  return {
    target,
    items,
    truncatedGroups,
    degradedSources,
    extraDailyRuns: 0,
  };
}
