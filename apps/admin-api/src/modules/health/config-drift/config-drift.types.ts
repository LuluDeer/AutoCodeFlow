/**
 * Shared constants and pure domain types for Control-Plane Config Drift &
 * Multi-Replica / Executor Skew Auditor (`acf-config-drift/1`).
 *
 * Design invariants:
 * - Zero DB migration: read-only operational audit over existing tables,
 *   TypeORM migration metadata, BullMQ/Redis state, and normalized non-secret
 *   config shape.
 * - Zero secret exposure: NEVER carry raw secrets, DB passwords, JWT secrets,
 *   API keys, or raw URLs containing credentials/queries in snapshots,
 *   findings, or fingerprints.
 */

export const CONFIG_DRIFT_SCHEMA_VERSION = "acf-config-drift/1" as const;

export const CONFIG_DRIFT_DIMENSION_IDS = [
  "executor_skew",
  "migration_parity",
  "mcp_health_drift",
  "cron_queue_health",
  "security_posture",
  "config_fingerprint",
] as const;

export type ConfigDriftDimensionId =
  (typeof CONFIG_DRIFT_DIMENSION_IDS)[number];

export const CONFIG_DRIFT_SEVERITIES = ["clean", "watch", "drifted"] as const;
export type ConfigDriftSeverity = (typeof CONFIG_DRIFT_SEVERITIES)[number];

export const CONFIG_DRIFT_FINDING_SEVERITIES = [
  "info",
  "warn",
  "critical",
] as const;
export type ConfigDriftFindingSeverity =
  (typeof CONFIG_DRIFT_FINDING_SEVERITIES)[number];

export const CONFIG_DRIFT_REMEDIATION_PRIORITIES = ["p0", "p1", "p2"] as const;
export type ConfigDriftRemediationPriority =
  (typeof CONFIG_DRIFT_REMEDIATION_PRIORITIES)[number];

export const CONFIG_DRIFT_CHANGE_DIRECTIONS = [
  "regressed",
  "improved",
  "modified",
] as const;
export type ConfigDriftChangeDirection =
  (typeof CONFIG_DRIFT_CHANGE_DIRECTIONS)[number];

export const CONFIG_DRIFT_DIMENSION_TITLES: Readonly<
  Record<ConfigDriftDimensionId, string>
> = {
  executor_skew: "Executor Protocol & Version Skew",
  migration_parity: "Migration Ledger Parity",
  mcp_health_drift: "MCP Server Health & Schema Drift",
  cron_queue_health: "Cron Leader & Queue Backlog Health",
  security_posture: "Security Posture Baseline",
  config_fingerprint: "Config Shape Fingerprint",
};

/** Fallback expected executor wire protocol version if protocol.json is absent at runtime. */
export const DEFAULT_EXPECTED_PROTOCOL_VERSION = 9;

/** Default online executor heartbeat staleness threshold (3 × 30s = 90s). */
export const DEFAULT_EXECUTOR_HEARTBEAT_STALE_MS = 90_000;

/** Default MCP server sync/probe staleness threshold (30m; cron probes every 10m). */
export const DEFAULT_MCP_SYNC_STALE_MS = 30 * 60 * 1000;

/** Cron leader lease remaining TTL below this threshold triggers a watch warning. */
export const CRON_LEADER_LOW_TTL_MS = 15_000;

/** Max rows scanned per table to guarantee bounded response & compare payloads. */
export const MAX_DRIFT_EXECUTOR_NODES = 500;
export const MAX_DRIFT_MCP_SERVERS = 500;
export const MAX_DRIFT_MIGRATION_NAMES = 2_000;
export const MAX_DRIFT_SYSTEM_CONFIG_KEYS = 500;

export type ConfigDriftPrimitive = string | number | boolean | null;

export interface ConfigDriftSecurityPosture {
  jwtSecretStrong: boolean;
  metricsAuthEnabled: boolean;
  ssrfStrict: boolean;
  allowPrivateNetworkDisabled: boolean;
  corsRestricted: boolean;
  secretsEncryptionConfigured: boolean;
  dbSynchronizeDisabled: boolean;
}

export interface ConfigDriftExecutorNodeSnapshot {
  id: string;
  appName: string;
  type: string;
  status: string;
  dispatchMode: string;
  executorVersion: string | null;
  protocolVersion: number | null;
  heartbeatAgeMs: number | null;
  consecutiveHeartbeatMisses: number;
  deadLetterCount: number | null;
  taskSandbox: string | null;
}

export interface ConfigDriftExecutorsSnapshot {
  expectedProtocolVersion: number;
  supportedMinProtocolVersion: number;
  minRuntimeVersion: string | null;
  heartbeatStaleThresholdMs: number;
  totalCount: number;
  onlineCount: number;
  offlineCount: number;
  nodes: ConfigDriftExecutorNodeSnapshot[];
}

export interface ConfigDriftMigrationsSnapshot {
  expectedCount: number;
  expectedLatestTimestamp: number | null;
  expectedNames: string[];
  appliedCount: number;
  appliedLatestTimestamp: number | null;
  appliedNames: string[];
}

export interface ConfigDriftMcpServerSnapshot {
  id: string;
  name: string;
  enabled: boolean;
  allowPrivateNetwork: boolean;
  status: string;
  authRequired: boolean;
  toolCount: number;
  previousToolCount: number | null;
  lastConnectedAt: string | null;
  lastProbeAt: string | null;
  lastSyncAgeMs: number | null;
  hasSchemaDrift: boolean;
  removedToolCount: number;
  schemaChangedCount: number;
  hasError: boolean;
}

export interface ConfigDriftMcpServersSnapshot {
  syncStaleThresholdMs: number;
  totalCount: number;
  enabledCount: number;
  servers: ConfigDriftMcpServerSnapshot[];
}

export interface ConfigDriftCronQueueSnapshot {
  cronLeaderWired: boolean;
  isCronLeader: boolean;
  cronLeaderLockPresent: boolean | null;
  cronLeaderLockTtlMs: number | null;
  redisHealthy: boolean;
  schedulerHealthy: boolean;
  queueWaiting: number;
  queueActive: number;
  queueDelayed: number;
  queueFailed: number;
  queueWaitingMax: number;
  queueDelayedMax: number;
  queueFailedMax: number;
  outboxPending: number;
  outboxDeadLetters: number;
  subscriptionDeadLetters: number;
  executorDeadLettersTotal: number;
}

export interface ConfigDriftConfigShape {
  nodeEnv: string;
  logLevel: string;
  trustProxy: boolean;
  dbPoolSize: number | null;
  dbHasReadReplica: boolean;
  dbSynchronize: boolean;
  redisTopology: "standalone" | "sentinel" | "cluster";
  redisTls: boolean;
  throttleEnabled: boolean;
  prometheusEnabled: boolean;
  logStorageDriver: string;
  sodSelfApproval: string;
  corsOriginCount: number;
  securityPosture: ConfigDriftSecurityPosture;
  executorMinVersion: string | null;
  expectedProtocolVersion: number;
  expectedMigrationCount: number;
  expectedLatestMigrationTimestamp: number | null;
  systemConfigKeyCount: number;
  systemConfigKeysSha256: string;
  enabledMcpServerNames: string[];
}

export interface ConfigDriftSnapshot {
  schemaVersion: typeof CONFIG_DRIFT_SCHEMA_VERSION;
  capturedAt: string;
  replicaId: string;
  nodeEnv: string;
  executors: ConfigDriftExecutorsSnapshot;
  migrations: ConfigDriftMigrationsSnapshot;
  mcpServers: ConfigDriftMcpServersSnapshot;
  cronAndQueue: ConfigDriftCronQueueSnapshot;
  securityPosture: ConfigDriftSecurityPosture;
  configShape: ConfigDriftConfigShape;
}

export interface ConfigDriftFinding {
  /** Deterministic stable diff key: `${dimension}:${code}:${target}` */
  key: string;
  dimension: ConfigDriftDimensionId;
  code: string;
  severity: ConfigDriftFindingSeverity;
  target: string;
  title: string;
  detail: string;
  remediation: string;
  metadata: Record<string, ConfigDriftPrimitive>;
}

export interface ConfigDriftDimension {
  id: ConfigDriftDimensionId;
  title: string;
  status: ConfigDriftSeverity;
  score: number;
  degraded: boolean;
  degradedReason: string | null;
  summary: string;
  findingCount: number;
  criticalCount: number;
  warnCount: number;
  metrics: Record<string, unknown>;
}

export interface ConfigDriftRemediationStep {
  id: string;
  order: number;
  priority: ConfigDriftRemediationPriority;
  dimension: ConfigDriftDimensionId;
  severity: ConfigDriftFindingSeverity;
  title: string;
  action: string;
  findingCodes: string[];
  affectedCount: number;
}

export interface ConfigDriftCounts {
  totalFindings: number;
  critical: number;
  warn: number;
  info: number;
  cleanDimensions: number;
  watchDimensions: number;
  driftedDimensions: number;
  degradedDimensions: number;
}

export interface ConfigDriftAnalysisResult {
  schemaVersion: typeof CONFIG_DRIFT_SCHEMA_VERSION;
  generatedAt: string;
  replicaId: string;
  fingerprintSha256: string;
  severity: ConfigDriftSeverity;
  driftScore: number;
  counts: ConfigDriftCounts;
  dimensions: ConfigDriftDimension[];
  findings: ConfigDriftFinding[];
  remediationPlan: ConfigDriftRemediationStep[];
  degradedSources: string[];
  snapshot: ConfigDriftSnapshot;
}

export interface ConfigDriftChangedFinding {
  key: string;
  dimension: ConfigDriftDimensionId;
  code: string;
  target: string;
  previousSeverity: ConfigDriftFindingSeverity;
  currentSeverity: ConfigDriftFindingSeverity;
  direction: ConfigDriftChangeDirection;
  before: ConfigDriftFinding;
  after: ConfigDriftFinding;
  changedFields: string[];
}

export interface ConfigDriftDimensionDelta {
  id: ConfigDriftDimensionId;
  title: string;
  baselineStatus: ConfigDriftSeverity;
  currentStatus: ConfigDriftSeverity;
  baselineScore: number;
  currentScore: number;
  scoreDelta: number;
  addedCount: number;
  removedCount: number;
  changedCount: number;
}

export interface ConfigDriftConfigShapeDiffItem {
  path: string;
  baseline: ConfigDriftPrimitive;
  current: ConfigDriftPrimitive;
}

export interface ConfigDriftCompareSummary {
  addedCount: number;
  removedCount: number;
  changedCount: number;
  unchangedCount: number;
  regressedCount: number;
  improvedCount: number;
  configShapeDiffCount: number;
}

export interface ConfigDriftCompareResult {
  schemaVersion: typeof CONFIG_DRIFT_SCHEMA_VERSION;
  comparedAt: string;
  comparedAgainstLive: boolean;
  baselineLabel: string;
  currentLabel: string;
  baselineGeneratedAt: string | null;
  currentGeneratedAt: string;
  baselineFingerprintSha256: string;
  currentFingerprintSha256: string;
  fingerprintChanged: boolean;
  severity: ConfigDriftSeverity;
  driftScore: number;
  baselineDriftScore: number;
  currentDriftScore: number;
  scoreDelta: number;
  summary: ConfigDriftCompareSummary;
  addedFindings: ConfigDriftFinding[];
  removedFindings: ConfigDriftFinding[];
  changedFindings: ConfigDriftChangedFinding[];
  dimensionDeltas: ConfigDriftDimensionDelta[];
  configShapeDiffs: ConfigDriftConfigShapeDiffItem[];
  remediationPlan: ConfigDriftRemediationStep[];
  degradedSources: string[];
}

export interface AnalyzeDriftOptions {
  /** Map from source key (e.g. "executors", "migrations") to sanitized error message. */
  degradedSources?: Readonly<Record<string, string>>;
  /** Optional override for report timestamp (defaults to snapshot.capturedAt). */
  generatedAt?: string;
}

export interface CompareSnapshotsOptions {
  comparedAt?: string;
  comparedAgainstLive?: boolean;
  baselineLabel?: string;
  currentLabel?: string;
  baselineGeneratedAt?: string | null;
  currentGeneratedAt?: string;
  currentDegradedSources?: Readonly<Record<string, string>>;
}
