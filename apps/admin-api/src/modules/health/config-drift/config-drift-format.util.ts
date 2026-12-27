import { createHash } from "node:crypto";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { PROTOCOL_SUPPORTED_MIN } from "../../executor/protocol-compat.util";
import { redactUrlToOrigin } from "../doctor.util";
import {
  CONFIG_DRIFT_DIMENSION_TITLES,
  CONFIG_DRIFT_SCHEMA_VERSION,
  DEFAULT_EXECUTOR_HEARTBEAT_STALE_MS,
  DEFAULT_EXPECTED_PROTOCOL_VERSION,
  DEFAULT_MCP_SYNC_STALE_MS,
  MAX_DRIFT_EXECUTOR_NODES,
  MAX_DRIFT_MCP_SERVERS,
  MAX_DRIFT_MIGRATION_NAMES,
  type ConfigDriftConfigShape,
  type ConfigDriftCronQueueSnapshot,
  type ConfigDriftDimension,
  type ConfigDriftDimensionId,
  type ConfigDriftExecutorNodeSnapshot,
  type ConfigDriftExecutorsSnapshot,
  type ConfigDriftFinding,
  type ConfigDriftFindingSeverity,
  type ConfigDriftMcpServerSnapshot,
  type ConfigDriftMcpServersSnapshot,
  type ConfigDriftMigrationsSnapshot,
  type ConfigDriftPrimitive,
  type ConfigDriftSecurityPosture,
  type ConfigDriftSeverity,
  type ConfigDriftSnapshot,
} from "./config-drift.types";

const FULL_URL_RE = /\bhttps?:\/\/[^\s"'<>)\]}]+/gi;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

const KNOWN_WEAK_SECRETS: ReadonlySet<string> = new Set([
  "",
  "default-secret-change-in-production",
  "default-refresh-secret-change-in-production",
  "autocodeflow123",
  "change-this-secret-in-production",
  "change-me-in-production",
  "postgres",
  "admin123",
  "password",
  "secret",
  "changeme",
  "change-me-at-least-32-chars-in-production",
  "change-me-refresh-secret-at-least-32-chars",
  "change-me-executor-shared-secret",
  "change_me_to_a_random_secret_32chars",
  "change_me_to_another_random_secret_32chars",
  "change_me_to_a_random_token_16chars",
  "change_me_immediately",
]);

export const FINDING_SEVERITY_RANK: Readonly<
  Record<ConfigDriftFindingSeverity, number>
> = {
  info: 1,
  warn: 2,
  critical: 3,
};

export const DIMENSION_ORDER_INDEX: Readonly<
  Record<ConfigDriftDimensionId, number>
> = {
  executor_skew: 0,
  migration_parity: 1,
  mcp_health_drift: 2,
  cron_queue_health: 3,
  security_posture: 4,
  config_fingerprint: 5,
};

export const DIMENSION_SOURCE_KEYS: Readonly<
  Record<ConfigDriftDimensionId, readonly string[]>
> = {
  executor_skew: ["executors"],
  migration_parity: ["migrations"],
  mcp_health_drift: ["mcp_servers"],
  cron_queue_health: [
    "queue",
    "redis",
    "scheduler",
    "redis_leader_lock",
    "event_outbox",
    "outbox_dead_letters",
    "subscription_dead_letters",
  ],
  security_posture: ["config_service"],
  config_fingerprint: ["system_configs", "migrations", "mcp_servers"],
};

export type ParsedDriftSnapshotInput =
  | {
      ok: true;
      snapshot: ConfigDriftSnapshot;
      generatedAt: string | null;
      error?: undefined;
    }
  | {
      ok: false;
      error: string;
      snapshot?: undefined;
      generatedAt?: undefined;
    };

/** Scrub text before emitting in findings, degraded reasons, or remediation steps. */
export function scrubDriftText(input: string, maxLength = 300): string {
  if (!input) return "";
  const urlRedacted = input.replace(FULL_URL_RE, (matched) => {
    const origin = redactUrlToOrigin(matched);
    return origin && origin !== "invalid-url"
      ? `${origin}/[REDACTED_PATH]`
      : "[REDACTED_URL]";
  });
  return sanitizeSecrets(urlRedacted, { maxLength });
}

/** Deterministic key-sorted JSON serializer for canonical hashing & diffs. */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(",")}}`;
}

/** 64-char lowercase hex SHA-256 digest. */
export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Non-secret replica digest label derived from hostname and PID. */
export function computeReplicaId(hostname: string, pid: number): string {
  const digest = sha256Hex(`${hostname || "unknown"}:${pid}`).slice(0, 12);
  return `replica:${digest}`;
}

/**
 * Boolean-only strength evaluation for JWT secrets.
 * Never returns or logs the secret value or exact character length.
 */
export function evaluateJwtSecretStrength(
  secret: string | null | undefined,
  refreshSecret?: string | null | undefined,
): boolean {
  const isStrong = (raw: string | null | undefined): boolean => {
    const trimmed = (raw ?? "").trim();
    if (trimmed.length < 32) return false;
    if (KNOWN_WEAK_SECRETS.has(trimmed)) return false;
    if (KNOWN_WEAK_SECRETS.has(trimmed.toLowerCase())) return false;
    if (new Set(trimmed).size < 6) return false;
    return true;
  };
  if (!isStrong(secret)) return false;
  if (refreshSecret !== undefined && !isStrong(refreshSecret)) return false;
  return true;
}

/** Normalize non-secret ConfigDriftConfigShape before hashing or diffing. */
export function normalizeConfigShape(
  shape: ConfigDriftConfigShape,
): ConfigDriftConfigShape {
  const rawKeysSha = (shape.systemConfigKeysSha256 || "").trim();
  const safeKeysSha = SHA256_HEX_RE.test(rawKeysSha)
    ? rawKeysSha.toLowerCase()
    : sha256Hex("[]");

  return {
    nodeEnv: (shape.nodeEnv || "unknown").trim().toLowerCase(),
    logLevel: (shape.logLevel || "info").trim().toLowerCase(),
    trustProxy: Boolean(shape.trustProxy),
    dbPoolSize: toNullableInt(shape.dbPoolSize),
    dbHasReadReplica: Boolean(shape.dbHasReadReplica),
    dbSynchronize: Boolean(shape.dbSynchronize),
    redisTopology:
      shape.redisTopology === "cluster" || shape.redisTopology === "sentinel"
        ? shape.redisTopology
        : "standalone",
    redisTls: Boolean(shape.redisTls),
    throttleEnabled: Boolean(shape.throttleEnabled),
    prometheusEnabled: Boolean(shape.prometheusEnabled),
    logStorageDriver: (shape.logStorageDriver || "db").trim().toLowerCase(),
    sodSelfApproval: (shape.sodSelfApproval || "enforce").trim().toLowerCase(),
    corsOriginCount: Math.max(0, toSafeInt(shape.corsOriginCount, 0)),
    securityPosture: {
      jwtSecretStrong: Boolean(shape.securityPosture?.jwtSecretStrong),
      metricsAuthEnabled: Boolean(shape.securityPosture?.metricsAuthEnabled),
      ssrfStrict: Boolean(shape.securityPosture?.ssrfStrict),
      allowPrivateNetworkDisabled: Boolean(
        shape.securityPosture?.allowPrivateNetworkDisabled,
      ),
      corsRestricted: Boolean(shape.securityPosture?.corsRestricted),
      secretsEncryptionConfigured: Boolean(
        shape.securityPosture?.secretsEncryptionConfigured,
      ),
      dbSynchronizeDisabled: Boolean(
        shape.securityPosture?.dbSynchronizeDisabled,
      ),
    },
    executorMinVersion: shape.executorMinVersion?.trim() || null,
    expectedProtocolVersion: Math.max(
      1,
      toSafeInt(
        shape.expectedProtocolVersion,
        DEFAULT_EXPECTED_PROTOCOL_VERSION,
      ),
    ),
    expectedMigrationCount: Math.max(
      0,
      toSafeInt(shape.expectedMigrationCount, 0),
    ),
    expectedLatestMigrationTimestamp: toNullableInt(
      shape.expectedLatestMigrationTimestamp,
    ),
    systemConfigKeyCount: Math.max(0, toSafeInt(shape.systemConfigKeyCount, 0)),
    systemConfigKeysSha256: safeKeysSha,
    enabledMcpServerNames: [
      ...new Set(
        (shape.enabledMcpServerNames ?? [])
          .map((n) => scrubDriftText(String(n), 80))
          .filter(Boolean),
      ),
    ].sort(),
  };
}

/**
 * Canonical 64-hex SHA-256 over normalized non-secret config shape.
 * Two replicas with identical non-secret config produce the exact same hash.
 */
export function computeConfigShapeFingerprint(
  configShape: ConfigDriftConfigShape,
): string {
  const normalized = normalizeConfigShape(configShape);
  return sha256Hex(
    canonicalJson({
      schemaVersion: CONFIG_DRIFT_SCHEMA_VERSION,
      configShape: normalized,
    }),
  );
}

/**
 * Parse and sanitize a pasted/saved config-drift JSON payload.
 * Accepts either a full `ConfigDriftReportDto` (extracting `.snapshot`) or a
 * raw `ConfigDriftSnapshot` object.
 */
export function parseDriftSnapshotInput(
  raw: unknown,
): ParsedDriftSnapshotInput {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "Snapshot payload must be a JSON object" };
  }

  let candidate: Record<string, unknown> = raw;
  let generatedAt: string | null = null;
  if (typeof raw.generatedAt === "string" && raw.generatedAt.trim()) {
    generatedAt = raw.generatedAt.trim().slice(0, 64);
  }
  if (isPlainRecord(raw.snapshot)) {
    candidate = raw.snapshot;
  }

  const sections = [
    "executors",
    "migrations",
    "mcpServers",
    "cronAndQueue",
    "securityPosture",
    "configShape",
  ];
  if (!sections.some((key) => isPlainRecord(candidate[key]))) {
    return {
      ok: false,
      error:
        "Invalid config-drift snapshot: expected at least one section (executors, migrations, mcpServers, cronAndQueue, securityPosture, or configShape)",
    };
  }

  const capturedAt =
    typeof candidate.capturedAt === "string" && candidate.capturedAt.trim()
      ? candidate.capturedAt.trim().slice(0, 64)
      : (generatedAt ?? new Date(0).toISOString());
  const rawShape = isPlainRecord(candidate.configShape)
    ? candidate.configShape
    : undefined;
  const nodeEnv =
    typeof candidate.nodeEnv === "string" && candidate.nodeEnv.trim()
      ? scrubDriftText(candidate.nodeEnv.trim(), 32)
      : typeof rawShape?.nodeEnv === "string" && rawShape.nodeEnv.trim()
        ? scrubDriftText(rawShape.nodeEnv.trim(), 32)
        : "unknown";
  const replicaId =
    typeof candidate.replicaId === "string" && candidate.replicaId.trim()
      ? scrubDriftText(candidate.replicaId.trim(), 64)
      : "replica:external";

  const securityPosture = sanitizeSecurityPosture(
    isPlainRecord(candidate.securityPosture)
      ? candidate.securityPosture
      : isPlainRecord(rawShape?.securityPosture)
        ? rawShape.securityPosture
        : undefined,
  );
  const executors = sanitizeExecutorsSnapshot(
    isPlainRecord(candidate.executors) ? candidate.executors : undefined,
  );
  const migrations = sanitizeMigrationsSnapshot(
    isPlainRecord(candidate.migrations) ? candidate.migrations : undefined,
  );
  const mcpServers = sanitizeMcpServersSnapshot(
    isPlainRecord(candidate.mcpServers) ? candidate.mcpServers : undefined,
  );
  const cronAndQueue = sanitizeCronQueueSnapshot(
    isPlainRecord(candidate.cronAndQueue) ? candidate.cronAndQueue : undefined,
  );
  const configShape = sanitizeConfigShape(rawShape, {
    nodeEnv,
    securityPosture,
    executors,
    migrations,
    mcpServers,
  });

  return {
    ok: true,
    generatedAt: generatedAt ?? capturedAt,
    snapshot: {
      schemaVersion: CONFIG_DRIFT_SCHEMA_VERSION,
      capturedAt,
      replicaId,
      nodeEnv,
      executors,
      migrations,
      mcpServers,
      cronAndQueue,
      securityPosture,
      configShape,
    },
  };
}

export function makeFinding(input: {
  dimension: ConfigDriftDimensionId;
  code: string;
  severity: ConfigDriftFindingSeverity;
  target: string;
  title: string;
  detail: string;
  remediation: string;
  metadata: Record<string, ConfigDriftPrimitive>;
}): ConfigDriftFinding {
  const safeTarget = scrubDriftText(input.target, 120) || "global";
  const safeMetadata: Record<string, ConfigDriftPrimitive> = {};
  for (const key of Object.keys(input.metadata).sort()) {
    const val = input.metadata[key];
    safeMetadata[key] =
      typeof val === "string" ? scrubDriftText(val, 160) : val;
  }
  return {
    key: `${input.dimension}:${input.code}:${safeTarget}`,
    dimension: input.dimension,
    code: input.code,
    severity: input.severity,
    target: safeTarget,
    title: scrubDriftText(input.title, 180),
    detail: scrubDriftText(input.detail, 320),
    remediation: scrubDriftText(input.remediation, 320),
    metadata: safeMetadata,
  };
}

export function buildDimension(
  id: ConfigDriftDimensionId,
  findings: readonly ConfigDriftFinding[],
  degradedReason: string | null,
  summary: string,
  metrics: Record<string, unknown>,
): ConfigDriftDimension {
  const criticalCount = findings.filter(
    (f) => f.severity === "critical",
  ).length;
  const warnCount = findings.filter((f) => f.severity === "warn").length;
  const infoCount = findings.filter((f) => f.severity === "info").length;
  const degraded = degradedReason !== null;

  let score = criticalCount * 35 + warnCount * 15 + infoCount * 5;
  if (degraded) {
    score = Math.max(15, score + 15);
  }
  score = clampScore(score);

  const status: ConfigDriftSeverity =
    criticalCount > 0 || score >= 50
      ? "drifted"
      : warnCount > 0 || degraded || score >= 15
        ? "watch"
        : "clean";

  return {
    id,
    title: CONFIG_DRIFT_DIMENSION_TITLES[id],
    status,
    score,
    degraded,
    degradedReason,
    summary: scrubDriftText(summary, 240),
    findingCount: findings.length,
    criticalCount,
    warnCount,
    metrics,
  };
}

export function sortFindings(
  findings: readonly ConfigDriftFinding[],
): ConfigDriftFinding[] {
  return [...findings].sort((a, b) => {
    const sevDiff =
      FINDING_SEVERITY_RANK[b.severity] - FINDING_SEVERITY_RANK[a.severity];
    if (sevDiff !== 0) return sevDiff;
    const dimDiff =
      DIMENSION_ORDER_INDEX[a.dimension] - DIMENSION_ORDER_INDEX[b.dimension];
    if (dimDiff !== 0) return dimDiff;
    const codeDiff = a.code.localeCompare(b.code);
    if (codeDiff !== 0) return codeDiff;
    return a.target.localeCompare(b.target);
  });
}

export function firstDegradedReason(
  dimension: ConfigDriftDimensionId,
  degradedMap: Readonly<Record<string, string>>,
): string | null {
  const reasons: string[] = [];
  for (const source of DIMENSION_SOURCE_KEYS[dimension]) {
    if (degradedMap[source]) {
      reasons.push(`${source}: ${degradedMap[source]}`);
    }
  }
  return reasons.length > 0 ? scrubDriftText(reasons.join("; "), 240) : null;
}

export function normalizeDegradedMap(
  input?: Readonly<Record<string, string>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input) return out;
  for (const [k, v] of Object.entries(input)) {
    const key = k.trim();
    if (key) {
      out[key] = scrubDriftText(String(v || "source unavailable"), 180);
    }
  }
  return out;
}

export function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toSafeInt(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number.parseInt(value.trim(), 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function toNullableInt(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number.parseInt(value.trim(), 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function sanitizeSecurityPosture(
  raw?: Record<string, unknown>,
): ConfigDriftSecurityPosture {
  return {
    jwtSecretStrong: raw?.jwtSecretStrong === true,
    metricsAuthEnabled: raw?.metricsAuthEnabled === true,
    ssrfStrict: raw?.ssrfStrict === true,
    allowPrivateNetworkDisabled: raw?.allowPrivateNetworkDisabled === true,
    corsRestricted: raw?.corsRestricted === true,
    secretsEncryptionConfigured:
      raw?.secretsEncryptionConfigured === undefined
        ? true
        : raw.secretsEncryptionConfigured === true,
    dbSynchronizeDisabled:
      raw?.dbSynchronizeDisabled === undefined
        ? true
        : raw.dbSynchronizeDisabled === true,
  };
}

function sanitizeExecutorsSnapshot(
  raw?: Record<string, unknown>,
): ConfigDriftExecutorsSnapshot {
  const rawNodes = Array.isArray(raw?.nodes)
    ? raw.nodes.slice(0, MAX_DRIFT_EXECUTOR_NODES)
    : [];
  const nodes: ConfigDriftExecutorNodeSnapshot[] = [];
  for (const entry of rawNodes) {
    if (!isPlainRecord(entry)) continue;
    const fallbackId = `node-${nodes.length + 1}`;
    nodes.push({
      id: scrubDriftText(String(entry.id ?? ""), 64) || fallbackId,
      appName:
        scrubDriftText(String(entry.appName ?? entry.id ?? ""), 80) ||
        fallbackId,
      type: scrubDriftText(String(entry.type ?? "unknown"), 32) || "unknown",
      status:
        scrubDriftText(String(entry.status ?? "offline"), 32).toLowerCase() ||
        "offline",
      dispatchMode:
        scrubDriftText(String(entry.dispatchMode ?? "push"), 16) || "push",
      executorVersion:
        typeof entry.executorVersion === "string" &&
        entry.executorVersion.trim()
          ? scrubDriftText(entry.executorVersion.trim(), 48)
          : null,
      protocolVersion: toNullableInt(entry.protocolVersion),
      heartbeatAgeMs: toNullableInt(entry.heartbeatAgeMs),
      consecutiveHeartbeatMisses: Math.max(
        0,
        toSafeInt(entry.consecutiveHeartbeatMisses, 0),
      ),
      deadLetterCount: toNullableInt(entry.deadLetterCount),
      taskSandbox:
        typeof entry.taskSandbox === "string"
          ? scrubDriftText(entry.taskSandbox, 16)
          : null,
    });
  }

  const onlineFromNodes = nodes.filter((n) => n.status === "online").length;
  const totalCount = Math.max(
    nodes.length,
    toSafeInt(raw?.totalCount, nodes.length),
  );
  const onlineCount = Math.max(
    0,
    Math.min(totalCount, toSafeInt(raw?.onlineCount, onlineFromNodes)),
  );
  return {
    expectedProtocolVersion: Math.max(
      1,
      toSafeInt(
        raw?.expectedProtocolVersion,
        DEFAULT_EXPECTED_PROTOCOL_VERSION,
      ),
    ),
    supportedMinProtocolVersion: Math.max(
      1,
      toSafeInt(raw?.supportedMinProtocolVersion, PROTOCOL_SUPPORTED_MIN),
    ),
    minRuntimeVersion:
      typeof raw?.minRuntimeVersion === "string" && raw.minRuntimeVersion.trim()
        ? scrubDriftText(raw.minRuntimeVersion.trim(), 48)
        : null,
    heartbeatStaleThresholdMs: Math.max(
      10_000,
      toSafeInt(
        raw?.heartbeatStaleThresholdMs,
        DEFAULT_EXECUTOR_HEARTBEAT_STALE_MS,
      ),
    ),
    totalCount,
    onlineCount,
    offlineCount: Math.max(
      0,
      toSafeInt(raw?.offlineCount, totalCount - onlineCount),
    ),
    nodes,
  };
}

function sanitizeMigrationsSnapshot(
  raw?: Record<string, unknown>,
): ConfigDriftMigrationsSnapshot {
  const sanitizeNames = (arr: unknown): string[] => {
    if (!Array.isArray(arr)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of arr) {
      if (out.length >= MAX_DRIFT_MIGRATION_NAMES) break;
      if (typeof item !== "string") continue;
      const clean = scrubDriftText(item.trim(), 160);
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
    return out;
  };
  const expectedNames = sanitizeNames(raw?.expectedNames);
  const appliedNames = sanitizeNames(raw?.appliedNames);
  return {
    expectedCount: Math.max(
      expectedNames.length,
      toSafeInt(raw?.expectedCount, expectedNames.length),
    ),
    expectedLatestTimestamp: toNullableInt(raw?.expectedLatestTimestamp),
    expectedNames,
    appliedCount: Math.max(
      appliedNames.length,
      toSafeInt(raw?.appliedCount, appliedNames.length),
    ),
    appliedLatestTimestamp: toNullableInt(raw?.appliedLatestTimestamp),
    appliedNames,
  };
}

function sanitizeMcpServersSnapshot(
  raw?: Record<string, unknown>,
): ConfigDriftMcpServersSnapshot {
  const rawServers = Array.isArray(raw?.servers)
    ? raw.servers.slice(0, MAX_DRIFT_MCP_SERVERS)
    : [];
  const servers: ConfigDriftMcpServerSnapshot[] = [];
  for (const entry of rawServers) {
    if (!isPlainRecord(entry)) continue;
    const fallbackName = `mcp-${servers.length + 1}`;
    servers.push({
      id: scrubDriftText(String(entry.id ?? ""), 64) || fallbackName,
      name: scrubDriftText(String(entry.name ?? ""), 80) || fallbackName,
      enabled: Boolean(entry.enabled),
      allowPrivateNetwork: Boolean(entry.allowPrivateNetwork),
      status:
        scrubDriftText(
          String(entry.status ?? "disconnected"),
          32,
        ).toLowerCase() || "disconnected",
      authRequired: Boolean(entry.authRequired),
      toolCount: Math.max(0, toSafeInt(entry.toolCount, 0)),
      previousToolCount: toNullableInt(entry.previousToolCount),
      lastConnectedAt:
        typeof entry.lastConnectedAt === "string" &&
        entry.lastConnectedAt.trim()
          ? entry.lastConnectedAt.trim().slice(0, 64)
          : null,
      lastProbeAt:
        typeof entry.lastProbeAt === "string" && entry.lastProbeAt.trim()
          ? entry.lastProbeAt.trim().slice(0, 64)
          : null,
      lastSyncAgeMs: toNullableInt(entry.lastSyncAgeMs),
      hasSchemaDrift: Boolean(entry.hasSchemaDrift),
      removedToolCount: Math.max(0, toSafeInt(entry.removedToolCount, 0)),
      schemaChangedCount: Math.max(0, toSafeInt(entry.schemaChangedCount, 0)),
      hasError: Boolean(entry.hasError),
    });
  }
  const enabledCountFromList = servers.filter((s) => s.enabled).length;
  return {
    syncStaleThresholdMs: Math.max(
      60_000,
      toSafeInt(raw?.syncStaleThresholdMs, DEFAULT_MCP_SYNC_STALE_MS),
    ),
    totalCount: Math.max(
      servers.length,
      toSafeInt(raw?.totalCount, servers.length),
    ),
    enabledCount: Math.max(
      enabledCountFromList,
      toSafeInt(raw?.enabledCount, enabledCountFromList),
    ),
    servers,
  };
}

function sanitizeCronQueueSnapshot(
  raw?: Record<string, unknown>,
): ConfigDriftCronQueueSnapshot {
  return {
    cronLeaderWired: raw?.cronLeaderWired === true,
    isCronLeader: raw?.isCronLeader === true,
    cronLeaderLockPresent:
      typeof raw?.cronLeaderLockPresent === "boolean"
        ? raw.cronLeaderLockPresent
        : null,
    cronLeaderLockTtlMs: toNullableInt(raw?.cronLeaderLockTtlMs),
    redisHealthy: raw?.redisHealthy !== false,
    schedulerHealthy: raw?.schedulerHealthy !== false,
    queueWaiting: Math.max(0, toSafeInt(raw?.queueWaiting, 0)),
    queueActive: Math.max(0, toSafeInt(raw?.queueActive, 0)),
    queueDelayed: Math.max(0, toSafeInt(raw?.queueDelayed, 0)),
    queueFailed: Math.max(0, toSafeInt(raw?.queueFailed, 0)),
    queueWaitingMax: Math.max(1, toSafeInt(raw?.queueWaitingMax, 1_000)),
    queueDelayedMax: Math.max(1, toSafeInt(raw?.queueDelayedMax, 500)),
    queueFailedMax: Math.max(1, toSafeInt(raw?.queueFailedMax, 100)),
    outboxPending: Math.max(0, toSafeInt(raw?.outboxPending, 0)),
    outboxDeadLetters: Math.max(0, toSafeInt(raw?.outboxDeadLetters, 0)),
    subscriptionDeadLetters: Math.max(
      0,
      toSafeInt(raw?.subscriptionDeadLetters, 0),
    ),
    executorDeadLettersTotal: Math.max(
      0,
      toSafeInt(raw?.executorDeadLettersTotal, 0),
    ),
  };
}

function sanitizeConfigShape(
  raw: Record<string, unknown> | undefined,
  defaults: {
    nodeEnv: string;
    securityPosture: ConfigDriftSecurityPosture;
    executors: ConfigDriftExecutorsSnapshot;
    migrations: ConfigDriftMigrationsSnapshot;
    mcpServers: ConfigDriftMcpServersSnapshot;
  },
): ConfigDriftConfigShape {
  const topology = raw?.redisTopology;
  // Preserve valid 64-hex SHA-256 digests directly; reject anything non-hex.
  const rawKeysSha =
    typeof raw?.systemConfigKeysSha256 === "string"
      ? raw.systemConfigKeysSha256.trim()
      : "";
  const safeKeysSha = SHA256_HEX_RE.test(rawKeysSha)
    ? rawKeysSha.toLowerCase()
    : sha256Hex("[]");

  return normalizeConfigShape({
    nodeEnv:
      typeof raw?.nodeEnv === "string" && raw.nodeEnv.trim()
        ? scrubDriftText(raw.nodeEnv.trim(), 32)
        : defaults.nodeEnv,
    logLevel:
      typeof raw?.logLevel === "string" && raw.logLevel.trim()
        ? scrubDriftText(raw.logLevel.trim(), 24)
        : "info",
    trustProxy: Boolean(raw?.trustProxy),
    dbPoolSize: toNullableInt(raw?.dbPoolSize),
    dbHasReadReplica: Boolean(raw?.dbHasReadReplica),
    dbSynchronize: Boolean(raw?.dbSynchronize),
    redisTopology:
      topology === "cluster" || topology === "sentinel"
        ? topology
        : "standalone",
    redisTls: Boolean(raw?.redisTls),
    throttleEnabled: raw?.throttleEnabled !== false,
    prometheusEnabled: raw?.prometheusEnabled !== false,
    logStorageDriver:
      typeof raw?.logStorageDriver === "string" && raw.logStorageDriver.trim()
        ? scrubDriftText(raw.logStorageDriver.trim(), 32)
        : "db",
    sodSelfApproval:
      typeof raw?.sodSelfApproval === "string" && raw.sodSelfApproval.trim()
        ? scrubDriftText(raw.sodSelfApproval.trim(), 32)
        : "enforce",
    corsOriginCount: Math.max(0, toSafeInt(raw?.corsOriginCount, 0)),
    securityPosture: isPlainRecord(raw?.securityPosture)
      ? sanitizeSecurityPosture(raw.securityPosture)
      : defaults.securityPosture,
    executorMinVersion:
      typeof raw?.executorMinVersion === "string" &&
      raw.executorMinVersion.trim()
        ? scrubDriftText(raw.executorMinVersion.trim(), 48)
        : defaults.executors.minRuntimeVersion,
    expectedProtocolVersion: Math.max(
      1,
      toSafeInt(
        raw?.expectedProtocolVersion,
        defaults.executors.expectedProtocolVersion,
      ),
    ),
    expectedMigrationCount: Math.max(
      0,
      toSafeInt(raw?.expectedMigrationCount, defaults.migrations.expectedCount),
    ),
    expectedLatestMigrationTimestamp:
      raw?.expectedLatestMigrationTimestamp !== undefined
        ? toNullableInt(raw.expectedLatestMigrationTimestamp)
        : defaults.migrations.expectedLatestTimestamp,
    systemConfigKeyCount: Math.max(0, toSafeInt(raw?.systemConfigKeyCount, 0)),
    systemConfigKeysSha256: safeKeysSha,
    enabledMcpServerNames: Array.isArray(raw?.enabledMcpServerNames)
      ? raw.enabledMcpServerNames
          .slice(0, MAX_DRIFT_MCP_SERVERS)
          .filter((x): x is string => typeof x === "string")
      : defaults.mcpServers.servers.filter((s) => s.enabled).map((s) => s.name),
  });
}
