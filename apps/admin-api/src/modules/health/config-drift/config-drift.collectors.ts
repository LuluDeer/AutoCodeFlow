import { existsSync, readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import type { Queue } from "bullmq";
import type { DataSource } from "typeorm";
import { CRON_LEADER_LOCK_KEY } from "../../../common/leader-gate/leader-gate.service";
import { PROTOCOL_SUPPORTED_MIN } from "../../executor/protocol-compat.util";
import type { HealthService } from "../health.service";
import {
  DEFAULT_EXPECTED_PROTOCOL_VERSION,
  DEFAULT_MCP_SYNC_STALE_MS,
  MAX_DRIFT_EXECUTOR_NODES,
  MAX_DRIFT_MCP_SERVERS,
  MAX_DRIFT_MIGRATION_NAMES,
  MAX_DRIFT_SYSTEM_CONFIG_KEYS,
  type ConfigDriftExecutorNodeSnapshot,
  type ConfigDriftExecutorsSnapshot,
  type ConfigDriftMcpServerSnapshot,
  type ConfigDriftMcpServersSnapshot,
  type ConfigDriftMigrationsSnapshot,
} from "./config-drift.types";
import { canonicalJson, scrubDriftText, sha256Hex } from "./config-drift.util";

const REDIS_PROBE_TIMEOUT_MS = 1_500;
const MIGRATION_FILE_RE = /^(\d{13})-(.+)\.(ts|js)$/;
const MIGRATION_NAME_TS_RE = /(\d{13})$/;

export type RecordDegradedFn = (source: string, err: unknown) => void;

interface RawExecutorRow {
  id: string;
  appName: string | null;
  type: string | null;
  status: string | null;
  dispatchMode: string | null;
  executorVersion: string | null;
  protocolVersion: number | string | null;
  lastHeartbeat: Date | string | null;
  consecutiveHeartbeatMisses: number | string | null;
  deadLetterCount: number | string | null;
  taskSandbox: string | null;
}

interface RawMigrationRow {
  timestamp: number | string;
  name: string;
}

interface RawMcpDriftSummary {
  added?: unknown[];
  removed?: unknown[];
  schemaChanged?: unknown[];
}

interface RawMcpServerRow {
  id: string;
  name: string | null;
  enabled: boolean;
  allowPrivateNetwork: boolean;
  status: string | null;
  authRequired: boolean | null;
  toolCount: number | string | null;
  lastConnectedAt: Date | string | null;
  lastProbeAt: Date | string | null;
  lastDriftSummary: RawMcpDriftSummary | null;
  hasError: boolean;
}

interface RawSystemConfigKeyRow {
  key: string;
  isSecret: boolean;
  configured: boolean;
}

interface RawCountRow {
  count?: number | string;
  pending?: number | string;
}

let cachedProtocolVersion: number | null = null;
let cachedDiskMigrations: {
  names: string[];
  latestTimestamp: number | null;
} | null = null;

export async function collectExecutorsSnapshot(params: {
  dataSource?: DataSource;
  now: Date;
  expectedProtocolVersion: number;
  minRuntimeVersion: string | null;
  heartbeatStaleThresholdMs: number;
  recordDegraded: RecordDegradedFn;
}): Promise<ConfigDriftExecutorsSnapshot> {
  const empty: ConfigDriftExecutorsSnapshot = {
    expectedProtocolVersion: params.expectedProtocolVersion,
    supportedMinProtocolVersion: PROTOCOL_SUPPORTED_MIN,
    minRuntimeVersion: params.minRuntimeVersion,
    heartbeatStaleThresholdMs: params.heartbeatStaleThresholdMs,
    totalCount: 0,
    onlineCount: 0,
    offlineCount: 0,
    nodes: [],
  };

  if (!params.dataSource) {
    params.recordDegraded("executors", "DataSource not wired");
    return empty;
  }

  try {
    // Strictly non-secret columns: never query tokenHash or raw network address.
    const rows = await params.dataSource.query<RawExecutorRow[]>(
      `SELECT
         "id",
         "appName",
         "type",
         "status",
         "dispatchMode",
         "executorVersion",
         "protocolVersion",
         "lastHeartbeat",
         "consecutiveHeartbeatMisses",
         "deadLetterCount",
         "taskSandbox"
       FROM "executors"
       ORDER BY "status" ASC, "appName" ASC, "id" ASC
       LIMIT $1`,
      [MAX_DRIFT_EXECUTOR_NODES],
    );

    const nowMs = params.now.getTime();
    const nodes: ConfigDriftExecutorNodeSnapshot[] = (rows ?? []).map((row) => {
      const hbMs = parseTimestampMs(row.lastHeartbeat);
      return {
        id: scrubDriftText(String(row.id ?? ""), 64),
        appName: scrubDriftText(String(row.appName ?? row.id ?? ""), 80),
        type: scrubDriftText(String(row.type ?? "unknown"), 32).toLowerCase(),
        status: scrubDriftText(
          String(row.status ?? "offline"),
          32,
        ).toLowerCase(),
        dispatchMode: scrubDriftText(String(row.dispatchMode ?? "push"), 16),
        executorVersion:
          typeof row.executorVersion === "string" && row.executorVersion.trim()
            ? scrubDriftText(row.executorVersion.trim(), 48)
            : null,
        protocolVersion: toNullableInt(row.protocolVersion),
        heartbeatAgeMs: hbMs !== null ? Math.max(0, nowMs - hbMs) : null,
        consecutiveHeartbeatMisses: Math.max(
          0,
          toInt(row.consecutiveHeartbeatMisses, 0),
        ),
        deadLetterCount: toNullableInt(row.deadLetterCount),
        taskSandbox:
          typeof row.taskSandbox === "string"
            ? scrubDriftText(row.taskSandbox, 16)
            : null,
      };
    });

    const onlineCount = nodes.filter((n) => n.status === "online").length;
    return {
      ...empty,
      totalCount: nodes.length,
      onlineCount,
      offlineCount: nodes.length - onlineCount,
      nodes,
    };
  } catch (err: unknown) {
    params.recordDegraded(
      "executors",
      isMissingTableError(err) ? "table executors not migrated" : err,
    );
    return empty;
  }
}

export async function collectMigrationsSnapshot(params: {
  dataSource?: DataSource;
  recordDegraded: RecordDegradedFn;
}): Promise<ConfigDriftMigrationsSnapshot> {
  const expected = resolveExpectedMigrations(params.dataSource);

  if (!params.dataSource) {
    params.recordDegraded("migrations", "DataSource not wired");
    return {
      expectedCount: expected.names.length,
      expectedLatestTimestamp: expected.latestTimestamp,
      expectedNames: expected.names,
      appliedCount: 0,
      appliedLatestTimestamp: null,
      appliedNames: [],
    };
  }

  try {
    const rows = await params.dataSource.query<RawMigrationRow[]>(
      `SELECT "timestamp", "name"
       FROM "migrations"
       ORDER BY "timestamp" ASC, "name" ASC
       LIMIT $1`,
      [MAX_DRIFT_MIGRATION_NAMES],
    );

    const appliedNames: string[] = [];
    let appliedLatestTimestamp: number | null = null;
    for (const row of rows ?? []) {
      const name = scrubDriftText(String(row.name ?? "").trim(), 160);
      if (name) appliedNames.push(name);
      const ts =
        toNullableInt(row.timestamp) ?? extractMigrationTimestamp(name);
      if (
        ts !== null &&
        (appliedLatestTimestamp === null || ts > appliedLatestTimestamp)
      ) {
        appliedLatestTimestamp = ts;
      }
    }

    return {
      expectedCount: expected.names.length,
      expectedLatestTimestamp: expected.latestTimestamp,
      expectedNames: expected.names,
      appliedCount: appliedNames.length,
      appliedLatestTimestamp,
      appliedNames,
    };
  } catch (err: unknown) {
    params.recordDegraded(
      "migrations",
      isMissingTableError(err) ? "table migrations not found" : err,
    );
    return {
      expectedCount: expected.names.length,
      expectedLatestTimestamp: expected.latestTimestamp,
      expectedNames: expected.names,
      appliedCount: 0,
      appliedLatestTimestamp: null,
      appliedNames: [],
    };
  }
}

export async function collectMcpServersSnapshot(params: {
  dataSource?: DataSource;
  now: Date;
  recordDegraded: RecordDegradedFn;
}): Promise<ConfigDriftMcpServersSnapshot> {
  const empty: ConfigDriftMcpServersSnapshot = {
    syncStaleThresholdMs: DEFAULT_MCP_SYNC_STALE_MS,
    totalCount: 0,
    enabledCount: 0,
    servers: [],
  };

  if (!params.dataSource) {
    params.recordDegraded("mcp_servers", "DataSource not wired");
    return empty;
  }

  try {
    // Never query `url`, raw `lastError`, `oauthConfigJson`, or credentials.
    const rows = await params.dataSource.query<RawMcpServerRow[]>(
      `SELECT
         "id",
         "name",
         "enabled",
         "allowPrivateNetwork",
         "status",
         "authRequired",
         "toolCount",
         "lastConnectedAt",
         "lastProbeAt",
         "lastDriftSummary",
         ("lastError" IS NOT NULL AND TRIM("lastError") <> '') AS "hasError"
       FROM "mcp_client_servers"
       ORDER BY "name" ASC, "id" ASC
       LIMIT $1`,
      [MAX_DRIFT_MCP_SERVERS],
    );

    const nowMs = params.now.getTime();
    const servers: ConfigDriftMcpServerSnapshot[] = (rows ?? []).map((row) => {
      const toolCount = Math.max(0, toInt(row.toolCount, 0));
      const drift = row.lastDriftSummary;
      const addedCount = Array.isArray(drift?.added) ? drift.added.length : 0;
      const removedToolCount = Array.isArray(drift?.removed)
        ? drift.removed.length
        : 0;
      const schemaChangedCount = Array.isArray(drift?.schemaChanged)
        ? drift.schemaChanged.length
        : 0;
      const previousToolCount =
        removedToolCount > 0 || addedCount > 0
          ? Math.max(0, toolCount + removedToolCount - addedCount)
          : null;

      const connectedMs = parseTimestampMs(row.lastConnectedAt);
      const probeMs = parseTimestampMs(row.lastProbeAt);
      const latestSyncMs =
        connectedMs !== null && probeMs !== null
          ? Math.max(connectedMs, probeMs)
          : (probeMs ?? connectedMs);

      return {
        id: scrubDriftText(String(row.id ?? ""), 64),
        name: scrubDriftText(String(row.name ?? row.id ?? ""), 80),
        enabled: Boolean(row.enabled),
        allowPrivateNetwork: Boolean(row.allowPrivateNetwork),
        status: scrubDriftText(
          String(row.status ?? "disconnected"),
          32,
        ).toLowerCase(),
        authRequired: Boolean(row.authRequired),
        toolCount,
        previousToolCount,
        lastConnectedAt: toIsoOrNull(row.lastConnectedAt),
        lastProbeAt: toIsoOrNull(row.lastProbeAt),
        lastSyncAgeMs:
          latestSyncMs !== null ? Math.max(0, nowMs - latestSyncMs) : null,
        hasSchemaDrift: removedToolCount > 0 || schemaChangedCount > 0,
        removedToolCount,
        schemaChangedCount,
        hasError: Boolean(row.hasError),
      };
    });

    return {
      syncStaleThresholdMs: DEFAULT_MCP_SYNC_STALE_MS,
      totalCount: servers.length,
      enabledCount: servers.filter((s) => s.enabled).length,
      servers,
    };
  } catch (err: unknown) {
    params.recordDegraded(
      "mcp_servers",
      isMissingTableError(err) ? "table mcp_client_servers not migrated" : err,
    );
    return empty;
  }
}

export async function collectSystemConfigKeyShape(params: {
  dataSource?: DataSource;
  recordDegraded: RecordDegradedFn;
}): Promise<{ keyCount: number; keysSha256: string }> {
  if (!params.dataSource) {
    params.recordDegraded("system_configs", "DataSource not wired");
    return { keyCount: 0, keysSha256: sha256Hex("[]") };
  }

  try {
    // Never select `value`; only hash key name + isSecret + configured boolean.
    const rows = await params.dataSource.query<RawSystemConfigKeyRow[]>(
      `SELECT
         "key",
         "isSecret",
         ("value" IS NOT NULL AND TRIM("value") <> '') AS "configured"
       FROM "system_configs"
       ORDER BY "key" ASC
       LIMIT $1`,
      [MAX_DRIFT_SYSTEM_CONFIG_KEYS],
    );

    const entries = (rows ?? [])
      .map((row) => ({
        key: scrubDriftText(String(row.key ?? "").trim(), 120),
        isSecret: Boolean(row.isSecret),
        configured: Boolean(row.configured),
      }))
      .filter((e) => e.key.length > 0)
      .sort((a, b) => a.key.localeCompare(b.key));

    return {
      keyCount: entries.length,
      keysSha256: sha256Hex(canonicalJson(entries)),
    };
  } catch (err: unknown) {
    params.recordDegraded(
      "system_configs",
      isMissingTableError(err) ? "table system_configs not migrated" : err,
    );
    return { keyCount: 0, keysSha256: sha256Hex("[]") };
  }
}

export async function collectQueueAndProbes(params: {
  healthService?: HealthService;
  taskQueue?: Queue;
  recordDegraded: RecordDegradedFn;
}): Promise<{
  redisHealthy: boolean;
  schedulerHealthy: boolean;
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
}> {
  let redisHealthy = true;
  let schedulerHealthy = true;
  let waiting = 0;
  let active = 0;
  let delayed = 0;
  let failed = 0;

  if (params.healthService) {
    const [redisRes, schedRes] = await Promise.allSettled([
      params.healthService.checkRedis(),
      params.healthService.checkScheduler(),
    ]);
    if (redisRes.status === "fulfilled") {
      redisHealthy = redisRes.value.status === "healthy";
      if (!redisHealthy && redisRes.value.details) {
        params.recordDegraded("redis", redisRes.value.details);
      }
    } else {
      redisHealthy = false;
      params.recordDegraded("redis", redisRes.reason);
    }

    if (schedRes.status === "fulfilled") {
      schedulerHealthy = schedRes.value.status === "healthy";
      if (!schedulerHealthy && schedRes.value.details) {
        params.recordDegraded("scheduler", schedRes.value.details);
      }
    } else {
      schedulerHealthy = false;
      params.recordDegraded("scheduler", schedRes.reason);
    }
  }

  if (params.taskQueue) {
    try {
      const [w, a, d, f] = await withTimeout(
        Promise.all([
          params.taskQueue.getWaitingCount(),
          params.taskQueue.getActiveCount(),
          params.taskQueue.getDelayedCount(),
          params.taskQueue.getFailedCount(),
        ]),
        REDIS_PROBE_TIMEOUT_MS,
        "task-queue counts timed out",
      );
      waiting = Math.max(0, toInt(w, 0));
      active = Math.max(0, toInt(a, 0));
      delayed = Math.max(0, toInt(d, 0));
      failed = Math.max(0, toInt(f, 0));
    } catch (err: unknown) {
      params.recordDegraded("queue", err);
    }
  } else if (params.healthService) {
    try {
      const q = await params.healthService.checkQueue();
      if (q.status === "unhealthy") {
        params.recordDegraded("queue", q.details ?? "queue unhealthy");
      } else if (typeof q.size === "number" && Number.isFinite(q.size)) {
        waiting = Math.max(0, Math.trunc(q.size));
      }
    } catch (err: unknown) {
      params.recordDegraded("queue", err);
    }
  }

  return { redisHealthy, schedulerHealthy, waiting, active, delayed, failed };
}

export async function collectOutboxAndDeadLetters(params: {
  dataSource?: DataSource;
  recordDegraded: RecordDegradedFn;
}): Promise<{
  outboxPending: number;
  outboxDeadLetters: number;
  subscriptionDeadLetters: number;
}> {
  if (!params.dataSource) {
    return {
      outboxPending: 0,
      outboxDeadLetters: 0,
      subscriptionDeadLetters: 0,
    };
  }

  const queryCount = async (
    source: string,
    sql: string,
    field: "count" | "pending",
  ): Promise<number> => {
    try {
      const rows = await params.dataSource!.query<RawCountRow[]>(sql);
      return Math.max(0, toInt(rows?.[0]?.[field], 0));
    } catch (err: unknown) {
      params.recordDegraded(
        source,
        isMissingTableError(err) ? `table for ${source} not migrated` : err,
      );
      return 0;
    }
  };

  const [outboxPending, outboxDeadLetters, subscriptionDeadLetters] =
    await Promise.all([
      queryCount(
        "event_outbox",
        `SELECT COUNT(*) FILTER (WHERE "dispatchedAt" IS NULL AND "deadLettered" = false)::int AS "pending" FROM "event_outbox"`,
        "pending",
      ),
      queryCount(
        "outbox_dead_letters",
        `SELECT COUNT(*)::int AS "count" FROM "event_outbox_dead_letters"`,
        "count",
      ),
      queryCount(
        "subscription_dead_letters",
        `SELECT COUNT(*)::int AS "count" FROM "event_subscription_dead_letters"`,
        "count",
      ),
    ]);

  return { outboxPending, outboxDeadLetters, subscriptionDeadLetters };
}

export async function collectCronLeaderLock(params: {
  taskQueue?: Queue;
  recordDegraded: RecordDegradedFn;
}): Promise<{ present: boolean | null; ttlMs: number | null }> {
  const lockRedisKey = `lock:${CRON_LEADER_LOCK_KEY}`;
  if (!params.taskQueue) return { present: null, ttlMs: null };

  try {
    const queueWithClient = params.taskQueue as unknown as {
      client?: Promise<{ pttl?: (key: string) => Promise<number> }>;
    };
    if (!queueWithClient.client) return { present: null, ttlMs: null };
    const client = await withTimeout(
      Promise.resolve(queueWithClient.client),
      REDIS_PROBE_TIMEOUT_MS,
      "redis client unavailable",
    );
    if (client && typeof client.pttl === "function") {
      const pttl = await withTimeout(
        client.pttl(lockRedisKey),
        REDIS_PROBE_TIMEOUT_MS,
        "redis pttl timed out",
      );
      if (typeof pttl === "number") {
        if (pttl === -2) return { present: false, ttlMs: 0 };
        if (pttl === -1) return { present: true, ttlMs: null };
        return { present: true, ttlMs: Math.max(0, pttl) };
      }
    }
  } catch (err: unknown) {
    params.recordDegraded("redis_leader_lock", err);
  }
  return { present: null, ttlMs: null };
}

export function resolveExpectedProtocolVersion(): number {
  if (cachedProtocolVersion !== null) return cachedProtocolVersion;

  const candidates = [
    path.resolve(
      __dirname,
      "../../../../../../packages/executor-protocol/protocol.json",
    ),
    path.resolve(process.cwd(), "packages/executor-protocol/protocol.json"),
    path.resolve(
      process.cwd(),
      "../../packages/executor-protocol/protocol.json",
    ),
  ];

  for (const filePath of candidates) {
    try {
      if (!existsSync(filePath)) continue;
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as {
        versioning?: { currentProtocolVersion?: unknown };
      };
      const ver = parsed?.versioning?.currentProtocolVersion;
      if (typeof ver === "number" && Number.isInteger(ver) && ver >= 1) {
        cachedProtocolVersion = ver;
        return ver;
      }
    } catch {
      // Fall through to next candidate / fallback.
    }
  }

  cachedProtocolVersion = DEFAULT_EXPECTED_PROTOCOL_VERSION;
  return cachedProtocolVersion;
}

function resolveExpectedMigrations(dataSource?: DataSource): {
  names: string[];
  latestTimestamp: number | null;
} {
  const loaded = dataSource?.migrations;
  if (Array.isArray(loaded) && loaded.length > 0) {
    const names: string[] = [];
    let latestTimestamp: number | null = null;
    for (const item of loaded) {
      const name =
        (typeof item?.name === "string" && item.name.trim()) ||
        item?.constructor?.name ||
        "";
      if (!name) continue;
      names.push(scrubDriftText(name, 160));
      const ts = extractMigrationTimestamp(name);
      if (ts !== null && (latestTimestamp === null || ts > latestTimestamp)) {
        latestTimestamp = ts;
      }
    }
    if (names.length > 0) {
      return { names: [...new Set(names)].sort(), latestTimestamp };
    }
  }

  if (cachedDiskMigrations) return cachedDiskMigrations;

  const migrationsDir = path.resolve(__dirname, "../../../migrations");
  try {
    if (!existsSync(migrationsDir)) return { names: [], latestTimestamp: null };
    const files = readdirSync(migrationsDir);
    const names: string[] = [];
    let latestTimestamp: number | null = null;
    for (const file of files) {
      if (file.endsWith(".d.ts") || file.includes(".spec.")) continue;
      const match = MIGRATION_FILE_RE.exec(file);
      if (!match) continue;
      const ts = Number.parseInt(match[1], 10);
      names.push(`${match[2]}${match[1]}`);
      if (
        Number.isFinite(ts) &&
        (latestTimestamp === null || ts > latestTimestamp)
      ) {
        latestTimestamp = ts;
      }
    }
    cachedDiskMigrations = {
      names: [...new Set(names)].sort(),
      latestTimestamp,
    };
    return cachedDiskMigrations;
  } catch {
    return { names: [], latestTimestamp: null };
  }
}

function extractMigrationTimestamp(name: string): number | null {
  const match = MIGRATION_NAME_TS_RE.exec(name);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseTimestampMs(
  raw: Date | string | null | undefined,
): number | null {
  if (!raw) return null;
  const ms = raw instanceof Date ? raw.getTime() : Date.parse(String(raw));
  return Number.isFinite(ms) ? ms : null;
}

function toIsoOrNull(raw: Date | string | null | undefined): string | null {
  const ms = parseTimestampMs(raw);
  return ms !== null ? new Date(ms).toISOString() : null;
}

function toInt(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === "string" && value.trim()) {
    const n = Number.parseInt(value.trim(), 10);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

export function toNullableInt(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === "string" && value.trim()) {
    const n = Number.parseInt(value.trim(), 10);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function isMissingTableError(err: unknown): boolean {
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? String((err as { code?: unknown }).code)
      : "";
  if (code === "42P01") return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /relation .* does not exist/i.test(msg);
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
    timer.unref();
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
