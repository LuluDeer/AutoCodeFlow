import { PROTOCOL_CONTROL_PLANE_MIN } from "../../executor/protocol-compat.util";
import { isVersionCompliant } from "../../executor/version-compare.util";
import type {
  ConfigDriftDimension,
  ConfigDriftExecutorsSnapshot,
  ConfigDriftFinding,
  ConfigDriftFindingSeverity,
  ConfigDriftMcpServersSnapshot,
  ConfigDriftMigrationsSnapshot,
} from "./config-drift.types";
import {
  buildDimension,
  firstDegradedReason,
  makeFinding,
  scrubDriftText,
} from "./config-drift-format.util";

export interface DimensionEvaluation {
  dimension: ConfigDriftDimension;
  findings: ConfigDriftFinding[];
}

export function evaluateExecutorSkew(
  executors: ConfigDriftExecutorsSnapshot,
  degradedMap: Readonly<Record<string, string>>,
): DimensionEvaluation {
  const findings: ConfigDriftFinding[] = [];
  const degradedReason = firstDegradedReason("executor_skew", degradedMap);
  const onlineNodes = executors.nodes.filter(
    (n) => (n.status || "").toLowerCase() === "online",
  );

  const distinctProtocolSet = new Set<number>();
  const versionsByType = new Map<string, Set<string>>();
  let protocolSkewCount = 0;
  let versionSkewCount = 0;
  let staleHeartbeatCount = 0;

  if (executors.totalCount > 0 && executors.onlineCount === 0) {
    findings.push(
      makeFinding({
        dimension: "executor_skew",
        code: "EXECUTOR_NO_ONLINE_NODES",
        severity: "critical",
        target: "fleet",
        title: "No online executors available",
        detail: `All ${executors.totalCount} registered executor(s) are offline.`,
        remediation:
          "Inspect executor host connectivity, process health, and authentication tokens to bring at least one executor online.",
        metadata: {
          totalCount: executors.totalCount,
          onlineCount: executors.onlineCount,
          offlineCount: executors.offlineCount,
        },
      }),
    );
  }

  const staleMs = Math.max(10_000, executors.heartbeatStaleThresholdMs);
  for (const node of onlineNodes) {
    const target = scrubDriftText(node.appName || node.id, 80) || "executor";
    const proto = node.protocolVersion;
    if (typeof proto === "number" && Number.isInteger(proto)) {
      distinctProtocolSet.add(proto);
    }

    if (proto === null || proto < executors.expectedProtocolVersion) {
      protocolSkewCount += 1;
      const severity: ConfigDriftFindingSeverity =
        proto !== null &&
        (proto < executors.supportedMinProtocolVersion ||
          proto < PROTOCOL_CONTROL_PLANE_MIN)
          ? "critical"
          : "warn";
      findings.push(
        makeFinding({
          dimension: "executor_skew",
          code: "EXECUTOR_PROTOCOL_OUTDATED",
          severity,
          target,
          title: `Executor protocol behind control plane (${target})`,
          detail:
            proto === null
              ? `Online executor ${target} did not report protocolVersion (expected v${executors.expectedProtocolVersion}).`
              : `Online executor ${target} reports protocol v${proto}, behind expected v${executors.expectedProtocolVersion}.`,
          remediation: `Upgrade executor ${target} to align with protocol v${executors.expectedProtocolVersion}.`,
          metadata: {
            executorId: node.id,
            runtimeType: node.type,
            reportedProtocolVersion: proto,
            expectedProtocolVersion: executors.expectedProtocolVersion,
          },
        }),
      );
    }

    if (
      executors.minRuntimeVersion &&
      !isVersionCompliant(node.executorVersion, executors.minRuntimeVersion)
    ) {
      versionSkewCount += 1;
      findings.push(
        makeFinding({
          dimension: "executor_skew",
          code: "EXECUTOR_VERSION_BELOW_MIN",
          severity: "critical",
          target,
          title: `Executor runtime version below minimum gate (${target})`,
          detail: `Online executor ${target} runs version ${node.executorVersion ?? "unknown"}, below EXECUTOR_MIN_VERSION=${executors.minRuntimeVersion}.`,
          remediation: `Upgrade executor ${target} to >= ${executors.minRuntimeVersion}.`,
          metadata: {
            executorId: node.id,
            runtimeType: node.type,
            executorVersion: node.executorVersion,
            minRuntimeVersion: executors.minRuntimeVersion,
          },
        }),
      );
    }

    if (node.executorVersion) {
      const runtimeType = (node.type || "unknown").toLowerCase();
      const set = versionsByType.get(runtimeType) ?? new Set<string>();
      set.add(node.executorVersion);
      versionsByType.set(runtimeType, set);
    }

    const isAgeStale =
      node.heartbeatAgeMs !== null && node.heartbeatAgeMs > staleMs;
    if (isAgeStale || node.consecutiveHeartbeatMisses >= 1) {
      staleHeartbeatCount += 1;
      const severe =
        (node.heartbeatAgeMs !== null && node.heartbeatAgeMs > staleMs * 2) ||
        node.consecutiveHeartbeatMisses >= 2;
      findings.push(
        makeFinding({
          dimension: "executor_skew",
          code: "EXECUTOR_HEARTBEAT_STALE",
          severity: severe ? "critical" : "warn",
          target,
          title: `Online executor heartbeat stale (${target})`,
          detail: `Executor ${target} has heartbeatAgeMs=${node.heartbeatAgeMs ?? "null"} (threshold ${staleMs}ms, consecutiveMisses=${node.consecutiveHeartbeatMisses}).`,
          remediation: `Check network reachability, host load, and heartbeat loop on ${target}.`,
          metadata: {
            executorId: node.id,
            heartbeatAgeMs: node.heartbeatAgeMs,
            heartbeatStaleThresholdMs: staleMs,
            consecutiveHeartbeatMisses: node.consecutiveHeartbeatMisses,
          },
        }),
      );
    }
  }

  const distinctProtocolVersions = [...distinctProtocolSet].sort(
    (a, b) => a - b,
  );
  if (distinctProtocolVersions.length >= 2) {
    findings.push(
      makeFinding({
        dimension: "executor_skew",
        code: "EXECUTOR_PROTOCOL_MIXED",
        severity: "warn",
        target: "fleet",
        title: "Mixed executor wire protocol versions in active fleet",
        detail: `Online executors span ${distinctProtocolVersions.length} protocol versions: ${distinctProtocolVersions.map((v) => `v${v}`).join(", ")}.`,
        remediation: `Roll out lagging executors to converge on protocol v${executors.expectedProtocolVersion}.`,
        metadata: {
          distinctProtocolCount: distinctProtocolVersions.length,
          minReportedProtocol: distinctProtocolVersions[0],
          maxReportedProtocol:
            distinctProtocolVersions[distinctProtocolVersions.length - 1],
          expectedProtocolVersion: executors.expectedProtocolVersion,
        },
      }),
    );
  }

  const distinctVersionsByType: Record<string, string[]> = {};
  for (const [runtimeType, versionSet] of [...versionsByType.entries()].sort(
    ([a], [b]) => a.localeCompare(b),
  )) {
    const sorted = [...versionSet].sort();
    distinctVersionsByType[runtimeType] = sorted;
    if (sorted.length >= 2) {
      versionSkewCount += 1;
      findings.push(
        makeFinding({
          dimension: "executor_skew",
          code: "EXECUTOR_VERSION_SKEW",
          severity: "warn",
          target: `runtime:${runtimeType}`,
          title: `Runtime version skew among online ${runtimeType} executors`,
          detail: `Online ${runtimeType} executors are running ${sorted.length} versions (${sorted.join(", ")}).`,
          remediation: `Converge online ${runtimeType} executors onto a single target release.`,
          metadata: {
            runtimeType,
            distinctVersionCount: sorted.length,
            versions: sorted.join(","),
          },
        }),
      );
    }
  }

  const summary = degradedReason
    ? `Executor skew audit degraded: ${degradedReason}`
    : findings.length === 0
      ? executors.onlineCount === 0
        ? "No executors registered"
        : `All ${executors.onlineCount} online executor(s) aligned on protocol v${executors.expectedProtocolVersion} with fresh heartbeats`
      : `Detected ${findings.length} executor skew finding(s) across ${executors.onlineCount}/${executors.totalCount} online executor(s)`;

  return {
    dimension: buildDimension(
      "executor_skew",
      findings,
      degradedReason,
      summary,
      {
        expectedProtocolVersion: executors.expectedProtocolVersion,
        supportedMinProtocolVersion: executors.supportedMinProtocolVersion,
        minRuntimeVersion: executors.minRuntimeVersion,
        heartbeatStaleThresholdMs: executors.heartbeatStaleThresholdMs,
        totalCount: executors.totalCount,
        onlineCount: executors.onlineCount,
        offlineCount: executors.offlineCount,
        distinctProtocolVersions,
        distinctVersionsByType,
        protocolSkewCount,
        versionSkewCount,
        staleHeartbeatCount,
      },
    ),
    findings,
  };
}

export function evaluateMigrationParity(
  migrations: ConfigDriftMigrationsSnapshot,
  degradedMap: Readonly<Record<string, string>>,
): DimensionEvaluation {
  const findings: ConfigDriftFinding[] = [];
  const degradedReason = firstDegradedReason("migration_parity", degradedMap);

  const expectedSet = new Set(migrations.expectedNames);
  const appliedSet = new Set(migrations.appliedNames);
  const pendingNames = migrations.expectedNames
    .filter((name) => !appliedSet.has(name))
    .sort();
  const unknownAppliedNames = migrations.appliedNames
    .filter((name) => !expectedSet.has(name))
    .sort();

  const hasNameLists =
    migrations.expectedNames.length > 0 && migrations.appliedNames.length > 0;
  const effectivePendingCount = hasNameLists
    ? pendingNames.length
    : Math.max(0, migrations.expectedCount - migrations.appliedCount);
  const effectiveUnknownCount = hasNameLists
    ? unknownAppliedNames.length
    : Math.max(0, migrations.appliedCount - migrations.expectedCount);

  if (
    !degradedReason &&
    migrations.expectedCount > 0 &&
    migrations.appliedCount === 0
  ) {
    findings.push(
      makeFinding({
        dimension: "migration_parity",
        code: "MIGRATION_LEDGER_EMPTY",
        severity: "critical",
        target: "migrations",
        title: "Migration ledger table has zero applied rows",
        detail: `Application expects ${migrations.expectedCount} migration(s), but DB ledger reports 0 applied rows.`,
        remediation:
          "Run database migrations (`npm run migration:run`) before serving traffic on this replica.",
        metadata: {
          expectedCount: migrations.expectedCount,
          appliedCount: migrations.appliedCount,
          pendingCount: migrations.expectedCount,
        },
      }),
    );
  } else {
    if (effectivePendingCount > 0) {
      const sample = pendingNames.slice(0, 5).join(", ");
      findings.push(
        makeFinding({
          dimension: "migration_parity",
          code: "MIGRATION_PENDING",
          severity: "critical",
          target: "migrations",
          title: `${effectivePendingCount} expected migration(s) not yet applied`,
          detail: sample
            ? `Database is behind application schema by ${effectivePendingCount} pending migration(s): ${sample}${pendingNames.length > 5 ? ", ..." : ""}.`
            : `Database is behind application schema by ${effectivePendingCount} pending migration(s) (expected=${migrations.expectedCount}, applied=${migrations.appliedCount}).`,
          remediation:
            "Execute pending TypeORM migrations with advisory lock coordination before rolling out additional replicas.",
          metadata: {
            expectedCount: migrations.expectedCount,
            appliedCount: migrations.appliedCount,
            pendingCount: effectivePendingCount,
            expectedLatestTimestamp: migrations.expectedLatestTimestamp,
            appliedLatestTimestamp: migrations.appliedLatestTimestamp,
          },
        }),
      );
    }

    if (effectiveUnknownCount > 0) {
      const dbAheadOfApp =
        migrations.expectedLatestTimestamp !== null &&
        migrations.appliedLatestTimestamp !== null &&
        migrations.appliedLatestTimestamp > migrations.expectedLatestTimestamp;
      const sample = unknownAppliedNames.slice(0, 5).join(", ");
      findings.push(
        makeFinding({
          dimension: "migration_parity",
          code: "MIGRATION_UNKNOWN_APPLIED",
          severity: dbAheadOfApp ? "critical" : "warn",
          target: "migrations",
          title: `${effectiveUnknownCount} unknown applied migration row(s) in database`,
          detail: sample
            ? `Database contains ${effectiveUnknownCount} applied migration(s) unknown to this replica build: ${sample}${unknownAppliedNames.length > 5 ? ", ..." : ""}.`
            : `Database has ${effectiveUnknownCount} extra applied migration(s) beyond this replica build.`,
          remediation: dbAheadOfApp
            ? "This replica runs an older image against a newer DB schema. Complete the rolling upgrade across all replicas."
            : "Reconcile extra rows in the `migrations` table against the active release branch.",
          metadata: {
            expectedCount: migrations.expectedCount,
            appliedCount: migrations.appliedCount,
            unknownAppliedCount: effectiveUnknownCount,
            expectedLatestTimestamp: migrations.expectedLatestTimestamp,
            appliedLatestTimestamp: migrations.appliedLatestTimestamp,
            dbAheadOfApp,
          },
        }),
      );
    }

    if (
      effectivePendingCount === 0 &&
      effectiveUnknownCount === 0 &&
      migrations.expectedLatestTimestamp !== null &&
      migrations.appliedLatestTimestamp !== null &&
      migrations.expectedLatestTimestamp !== migrations.appliedLatestTimestamp
    ) {
      findings.push(
        makeFinding({
          dimension: "migration_parity",
          code: "MIGRATION_TIMESTAMP_SKEW",
          severity: "warn",
          target: "migrations",
          title: "Latest migration timestamp differs between app and DB",
          detail: `Expected latest timestamp ${migrations.expectedLatestTimestamp}, DB ledger latest is ${migrations.appliedLatestTimestamp}.`,
          remediation:
            "Compare the compiled migrations directory against rows in `migrations` to verify release parity.",
          metadata: {
            expectedLatestTimestamp: migrations.expectedLatestTimestamp,
            appliedLatestTimestamp: migrations.appliedLatestTimestamp,
          },
        }),
      );
    }
  }

  const summary = degradedReason
    ? `Migration ledger audit degraded: ${degradedReason}`
    : findings.length === 0
      ? `Migration ledger in sync (${migrations.appliedCount}/${migrations.expectedCount} applied)`
      : `Migration parity drift detected (pending=${effectivePendingCount}, unknownApplied=${effectiveUnknownCount})`;

  return {
    dimension: buildDimension(
      "migration_parity",
      findings,
      degradedReason,
      summary,
      {
        expectedCount: migrations.expectedCount,
        appliedCount: migrations.appliedCount,
        pendingCount: effectivePendingCount,
        unknownAppliedCount: effectiveUnknownCount,
        expectedLatestTimestamp: migrations.expectedLatestTimestamp,
        appliedLatestTimestamp: migrations.appliedLatestTimestamp,
        pendingSample: pendingNames.slice(0, 10),
        unknownAppliedSample: unknownAppliedNames.slice(0, 10),
      },
    ),
    findings,
  };
}

export function evaluateMcpHealthDrift(
  mcpServers: ConfigDriftMcpServersSnapshot,
  degradedMap: Readonly<Record<string, string>>,
): DimensionEvaluation {
  const findings: ConfigDriftFinding[] = [];
  const degradedReason = firstDegradedReason("mcp_health_drift", degradedMap);
  const enabled = mcpServers.servers.filter((s) => s.enabled);
  const staleThresholdMs = Math.max(60_000, mcpServers.syncStaleThresholdMs);

  let healthyEnabledCount = 0;
  let errorCount = 0;
  let authRequiredCount = 0;
  let disconnectedCount = 0;
  let staleSyncCount = 0;
  let schemaDriftCount = 0;
  let toolDropCount = 0;
  let totalCachedTools = 0;

  for (const server of enabled) {
    const target = scrubDriftText(server.name || server.id, 80) || "mcp-server";
    const statusLower = (server.status || "").toLowerCase();
    totalCachedTools += Math.max(0, server.toolCount);
    let serverHealthy = true;

    if (statusLower === "error" || server.hasError) {
      errorCount += 1;
      serverHealthy = false;
      findings.push(
        makeFinding({
          dimension: "mcp_health_drift",
          code: "MCP_SERVER_ERROR",
          severity: "critical",
          target,
          title: `Enabled MCP server in error state (${target})`,
          detail: `Enabled MCP server ${target} reports status=${statusLower || "unknown"} with recorded error.`,
          remediation: `Inspect MCP server ${target} connectivity/credentials and re-run health probe.`,
          metadata: {
            serverId: server.id,
            status: statusLower || "unknown",
            toolCount: server.toolCount,
          },
        }),
      );
    }

    if (server.authRequired || statusLower === "auth_required") {
      authRequiredCount += 1;
      serverHealthy = false;
      findings.push(
        makeFinding({
          dimension: "mcp_health_drift",
          code: "MCP_SERVER_AUTH_REQUIRED",
          severity: "critical",
          target,
          title: `MCP server requires re-authentication (${target})`,
          detail: `Enabled MCP server ${target} is flagged authRequired=true.`,
          remediation: `Refresh bound user credential or complete OAuth authorization for ${target}.`,
          metadata: {
            serverId: server.id,
            status: statusLower || "unknown",
            authRequired: true,
          },
        }),
      );
    } else if (statusLower === "disconnected" && !server.hasError) {
      disconnectedCount += 1;
      serverHealthy = false;
      findings.push(
        makeFinding({
          dimension: "mcp_health_drift",
          code: "MCP_SERVER_DISCONNECTED",
          severity: "warn",
          target,
          title: `Enabled MCP server is disconnected (${target})`,
          detail: `Enabled MCP server ${target} has status=disconnected.`,
          remediation: `Trigger a connect/probe handshake on ${target} or disable it if retired.`,
          metadata: {
            serverId: server.id,
            status: statusLower,
            toolCount: server.toolCount,
          },
        }),
      );
    }

    if (
      server.lastSyncAgeMs === null ||
      server.lastSyncAgeMs > staleThresholdMs
    ) {
      staleSyncCount += 1;
      serverHealthy = false;
      const severelyStale =
        server.lastSyncAgeMs !== null &&
        server.lastSyncAgeMs > staleThresholdMs * 3;
      findings.push(
        makeFinding({
          dimension: "mcp_health_drift",
          code: "MCP_SYNC_STALE",
          severity: severelyStale ? "critical" : "warn",
          target,
          title: `MCP server tool catalog sync is stale (${target})`,
          detail:
            server.lastSyncAgeMs === null
              ? `Enabled MCP server ${target} has never completed a recorded probe/sync.`
              : `Enabled MCP server ${target} last synced ${Math.round(server.lastSyncAgeMs / 60_000)}m ago (threshold ${Math.round(staleThresholdMs / 60_000)}m).`,
          remediation: `Verify MCP health probe cron leader and run a manual probe on ${target}.`,
          metadata: {
            serverId: server.id,
            lastSyncAgeMs: server.lastSyncAgeMs,
            syncStaleThresholdMs: staleThresholdMs,
          },
        }),
      );
    }

    const prevCount = server.previousToolCount;
    const dropped =
      (prevCount !== null && prevCount > 0 && server.toolCount < prevCount) ||
      server.removedToolCount > 0;
    if (dropped) {
      toolDropCount += 1;
      serverHealthy = false;
      const baselineCount =
        prevCount !== null && prevCount > 0
          ? prevCount
          : server.toolCount + server.removedToolCount;
      const removedDelta = Math.max(
        server.removedToolCount,
        baselineCount - server.toolCount,
      );
      const severeDrop =
        server.toolCount === 0 ||
        (baselineCount > 0 && removedDelta / baselineCount >= 0.5);
      findings.push(
        makeFinding({
          dimension: "mcp_health_drift",
          code: "MCP_TOOL_COUNT_DROP",
          severity: severeDrop ? "critical" : "warn",
          target,
          title: `Unexpected MCP tool count drop (${target})`,
          detail: `MCP server ${target} cached tools dropped from ${baselineCount} to ${server.toolCount} (${removedDelta} removed).`,
          remediation: `Review upstream MCP server ${target} permissions/deployment and dependent tool bindings.`,
          metadata: {
            serverId: server.id,
            toolCount: server.toolCount,
            previousToolCount: baselineCount,
            removedToolCount: removedDelta,
          },
        }),
      );
    }

    if (server.hasSchemaDrift && server.schemaChangedCount > 0) {
      schemaDriftCount += 1;
      serverHealthy = false;
      findings.push(
        makeFinding({
          dimension: "mcp_health_drift",
          code: "MCP_SCHEMA_DRIFT",
          severity: "warn",
          target,
          title: `MCP tool input schema drift detected (${target})`,
          detail: `MCP server ${target} reported ${server.schemaChangedCount} tool schema change(s) on latest probe.`,
          remediation: `Inspect changed tool schemas on ${target} and verify downstream workflow compatibility.`,
          metadata: {
            serverId: server.id,
            schemaChangedCount: server.schemaChangedCount,
            toolCount: server.toolCount,
          },
        }),
      );
    }

    if (serverHealthy) healthyEnabledCount += 1;
  }

  const summary = degradedReason
    ? `MCP health & schema audit degraded: ${degradedReason}`
    : enabled.length === 0
      ? mcpServers.totalCount === 0
        ? "No external MCP servers configured"
        : `All ${mcpServers.totalCount} registered MCP server(s) are disabled`
      : findings.length === 0
        ? `All ${enabled.length} enabled MCP server(s) healthy and schema-aligned (${totalCachedTools} cached tools)`
        : `${enabled.length - healthyEnabledCount}/${enabled.length} enabled MCP server(s) exhibit health or schema drift`;

  return {
    dimension: buildDimension(
      "mcp_health_drift",
      findings,
      degradedReason,
      summary,
      {
        totalCount: mcpServers.totalCount,
        enabledCount: mcpServers.enabledCount,
        healthyEnabledCount,
        errorCount,
        authRequiredCount,
        disconnectedCount,
        staleSyncCount,
        schemaDriftCount,
        toolDropCount,
        totalCachedTools,
        syncStaleThresholdMs: staleThresholdMs,
      },
    ),
    findings,
  };
}
