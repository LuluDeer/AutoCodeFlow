/**
 * Live Runtime Resource Telemetry & Pre-Run Artifact Disk-Budget Guard (Wave 58).
 *
 * Inspired by R13 harness telemetry & enterprise SRE operational visibility:
 *   - `GET /api/telemetry/runtime` — authenticated (`verifyToken`), non-cacheable
 *     (`Cache-Control: no-store`) live snapshot of process memory, event-loop lag
 *     percentiles (`perf_hooks.monitorEventLoopDelay`), active concurrency & drain
 *     posture, `workDir` filesystem headroom (`fs.statfsSync` with safe fallback),
 *     and artifact disk-budget health.
 *   - `evaluateArtifactDiskBudget(...)` — pure, deterministic pre-run / pre-upload
 *     disk-budget guard that rejects artifact writes when requested size exceeds
 *     `maxArtifactBytes` or remaining headroom would fall below `minFreeBytes`.
 *
 * Security & privacy invariants:
 *   - Fail-closed bearer authentication via `verifyToken` (401/503).
 *   - Explicit numeric/boolean allowlist only — never exposes secrets, tokens,
 *     command-line arguments, raw environment variables, or filesystem paths.
 */
import { Router, Request, Response, NextFunction } from 'express';
import * as fs from 'fs';
import { monitorEventLoopDelay } from 'perf_hooks';
import { MAX_ARTIFACT_SIZE } from '../artifacts';
import { config } from '../config';
import { isExecutorDraining } from '../drain-state';
import { verifyToken } from '../middleware/auth';
import { getPullReservedSlots } from '../pull';
import { getRunningCount } from '../scheduler';

// ---------------------------------------------------------------------------
// Constants & Types
// ---------------------------------------------------------------------------

/** Sampling resolution (ms) for Node's `perf_hooks.monitorEventLoopDelay`. */
export const EVENT_LOOP_MONITOR_RESOLUTION_MS = 20;

/** Default per-artifact byte ceiling (aligned with `artifacts.ts` `MAX_ARTIFACT_SIZE`). */
export const DEFAULT_MAX_ARTIFACT_BYTES = MAX_ARTIFACT_SIZE;

/** Default minimum free disk headroom (256 MiB) required in `workDir`. */
export const DEFAULT_MIN_FREE_DISK_BYTES = 256 * 1024 * 1024;

const NON_NEGATIVE_INT_RE = /^\d+$/;

export interface ProcessMemoryTelemetry {
  rssBytes: number;
  heapUsedBytes: number;
  heapTotalBytes: number;
  externalBytes: number;
}

export interface EventLoopTelemetry {
  lagP50Ms: number;
  lagP95Ms: number;
  lagMaxMs: number;
}

export interface ActiveJobsTelemetry {
  count: number;
  maxConcurrency: number;
  utilizationPct: number;
  draining: boolean;
}

export interface WorkDirDiskTelemetry {
  available: boolean;
  totalBytes: number | null;
  freeBytes: number | null;
  usedPct: number | null;
  lowDiskWarning: boolean;
}

export interface ArtifactBudgetTelemetry {
  maxArtifactBytes: number;
  minFreeDiskBytes: number;
  healthy: boolean;
}

export interface RuntimeTelemetryResponse {
  runtime: 'node';
  platform: string;
  nodeVersion: string;
  pid: number;
  uptimeSec: number;
  processMemory: ProcessMemoryTelemetry;
  eventLoop: EventLoopTelemetry;
  activeJobs: ActiveJobsTelemetry;
  workDirDisk: WorkDirDiskTelemetry;
  artifactBudget: ArtifactBudgetTelemetry;
  timestamp: string;
}

export interface ArtifactDiskBudgetInput {
  freeBytes: number | null;
  requestedArtifactBytes: number;
  minFreeBytes?: number;
  maxArtifactBytes?: number;
}

export type ArtifactDiskBudgetReason =
  | 'ok'
  | 'disk_stats_unavailable'
  | 'invalid_requested_bytes'
  | 'invalid_budget_limits'
  | 'exceeds_max_artifact_bytes'
  | 'insufficient_disk_headroom';

export interface ArtifactDiskBudgetVerdict {
  allowed: boolean;
  reason: ArtifactDiskBudgetReason;
  headroomBytes: number | null;
}

export interface EventLoopDelayMonitorLike {
  enable(): boolean;
  disable(): boolean;
  reset(): void;
  percentile(percentile: number): number;
  readonly max: number;
  readonly count?: number;
  unref?: () => void;
}

export interface ManagedEventLoopMonitor {
  read(): EventLoopTelemetry;
  reset(): void;
  stop(): void;
}

export interface StatfsLike {
  bsize: number | bigint;
  blocks: number | bigint;
  bavail: number | bigint;
  bfree?: number | bigint;
}

export interface ProbeWorkDirDiskOptions {
  statfsSync?: ((targetPath: string) => StatfsLike) | null;
  diskWarnPercent?: number;
  minFreeDiskBytes?: number;
}

export interface RuntimeTelemetryDeps {
  authMiddleware?: (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => void | Promise<void>;
  getPlatform?: () => string;
  getNodeVersion?: () => string;
  getPid?: () => number;
  getUptimeSec?: () => number;
  getProcessMemory?: () => ProcessMemoryTelemetry;
  getEventLoopTelemetry?: () => EventLoopTelemetry;
  getActiveJobs?: () => number;
  getMaxConcurrency?: () => number;
  isDraining?: () => boolean;
  getWorkDir?: () => string;
  statfsSync?: ((targetPath: string) => StatfsLike) | null;
  getDiskWarnPercent?: () => number;
  getMaxArtifactBytes?: () => number;
  getMinFreeDiskBytes?: () => number;
  now?: () => number;
}

// ---------------------------------------------------------------------------
// Numeric / Config Helpers
// ---------------------------------------------------------------------------

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function sanitizeNonNegativeInt(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.floor(value);
}

/**
 * Resolve configured per-artifact maximum byte budget from env (falls back to
 * `DEFAULT_MAX_ARTIFACT_BYTES` on missing, non-integer, or non-positive values).
 */
export function resolveMaxArtifactBytes(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = (env.EXECUTOR_ARTIFACT_MAX_BYTES ?? '').trim();
  if (!raw || !NON_NEGATIVE_INT_RE.test(raw)) {
    return DEFAULT_MAX_ARTIFACT_BYTES;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return DEFAULT_MAX_ARTIFACT_BYTES;
  }
  return parsed;
}

/**
 * Resolve configured minimum free disk headroom in bytes for `workDir` (falls
 * back to `DEFAULT_MIN_FREE_DISK_BYTES` on missing or invalid values; explicit
 * `0` is accepted to disable the free-space floor).
 */
export function resolveMinFreeDiskBytes(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = (env.EXECUTOR_ARTIFACT_MIN_FREE_DISK_BYTES ?? '').trim();
  if (!raw || !NON_NEGATIVE_INT_RE.test(raw)) {
    return DEFAULT_MIN_FREE_DISK_BYTES;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return DEFAULT_MIN_FREE_DISK_BYTES;
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Event-Loop Delay Monitor (perf_hooks.monitorEventLoopDelay)
// ---------------------------------------------------------------------------

function normalizeLagMs(rawNs: number, resolutionMs: number): number {
  if (typeof rawNs !== 'number' || !Number.isFinite(rawNs) || rawNs <= 0) {
    return 0;
  }
  const adjustedMs = rawNs / 1e6 - Math.max(0, resolutionMs);
  if (!Number.isFinite(adjustedMs) || adjustedMs <= 0) {
    return 0;
  }
  return round2(adjustedMs);
}

/**
 * Extract bounded, non-negative, monotonic millisecond event-loop lag metrics
 * (`lagP50Ms <= lagP95Ms <= lagMaxMs`) from a `perf_hooks` histogram.
 */
export function snapshotEventLoopHistogram(
  histogram: EventLoopDelayMonitorLike,
  resolutionMs: number = 0,
): EventLoopTelemetry {
  if (typeof histogram.count === 'number' && histogram.count <= 0) {
    return { lagP50Ms: 0, lagP95Ms: 0, lagMaxMs: 0 };
  }
  const lagP50Ms = normalizeLagMs(histogram.percentile(50), resolutionMs);
  const lagP95Ms = Math.max(
    lagP50Ms,
    normalizeLagMs(histogram.percentile(95), resolutionMs),
  );
  const lagMaxMs = Math.max(lagP95Ms, normalizeLagMs(histogram.max, resolutionMs));
  return { lagP50Ms, lagP95Ms, lagMaxMs };
}

/**
 * Create a safely unref'd, stoppable wrapper around Node's
 * `perf_hooks.monitorEventLoopDelay`.
 */
export function createEventLoopMonitor(options: {
  resolutionMs?: number;
  factory?: (opts: { resolution: number }) => EventLoopDelayMonitorLike;
} = {}): ManagedEventLoopMonitor {
  const resolutionMs =
    typeof options.resolutionMs === 'number' &&
    Number.isFinite(options.resolutionMs) &&
    options.resolutionMs >= 1
      ? Math.floor(options.resolutionMs)
      : EVENT_LOOP_MONITOR_RESOLUTION_MS;

  const factory =
    options.factory ??
    ((opts: { resolution: number }) =>
      monitorEventLoopDelay(opts) as unknown as EventLoopDelayMonitorLike);

  let histogram: EventLoopDelayMonitorLike | null = null;
  try {
    histogram = factory({ resolution: resolutionMs });
    if (typeof histogram.unref === 'function') {
      histogram.unref();
    }
    histogram.enable();
  } catch {
    histogram = null;
  }

  return {
    read(): EventLoopTelemetry {
      if (!histogram) {
        return { lagP50Ms: 0, lagP95Ms: 0, lagMaxMs: 0 };
      }
      try {
        return snapshotEventLoopHistogram(histogram, resolutionMs);
      } catch {
        return { lagP50Ms: 0, lagP95Ms: 0, lagMaxMs: 0 };
      }
    },
    reset(): void {
      if (!histogram) return;
      try {
        histogram.reset();
      } catch {
        /* best-effort reset */
      }
    },
    stop(): void {
      if (!histogram) return;
      try {
        histogram.disable();
      } catch {
        /* best-effort disable */
      }
      histogram = null;
    },
  };
}

let defaultEventLoopMonitor: ManagedEventLoopMonitor | null = null;

/** Lazily initialize and read the process-wide default event-loop lag monitor. */
export function readDefaultEventLoopTelemetry(): EventLoopTelemetry {
  if (!defaultEventLoopMonitor) {
    defaultEventLoopMonitor = createEventLoopMonitor({
      resolutionMs: EVENT_LOOP_MONITOR_RESOLUTION_MS,
    });
  }
  return defaultEventLoopMonitor.read();
}

/** Test hook: disable and clear the singleton event-loop monitor. */
export function stopDefaultEventLoopMonitorForTest(): void {
  if (defaultEventLoopMonitor) {
    defaultEventLoopMonitor.stop();
    defaultEventLoopMonitor = null;
  }
}

// ---------------------------------------------------------------------------
// WorkDir Disk Telemetry (`fs.statfsSync` with safe fallback)
// ---------------------------------------------------------------------------

const UNAVAILABLE_WORK_DIR_DISK: WorkDirDiskTelemetry = Object.freeze({
  available: false,
  totalBytes: null,
  freeBytes: null,
  usedPct: null,
  lowDiskWarning: false,
});

/**
 * Probe `workDir` filesystem capacity via `fs.statfsSync` (with safe fallback
 * when `statfsSync` is unavailable, `workDir` does not exist, or values are
 * malformed). Uses `bavail * bsize` for `freeBytes` to reflect usable free
 * space for non-privileged executor processes (matching Python `shutil.disk_usage`).
 */
export function probeWorkDirDisk(
  workDir: string,
  options: ProbeWorkDirDiskOptions = {},
): WorkDirDiskTelemetry {
  const diskWarnPercent =
    typeof options.diskWarnPercent === 'number' &&
    Number.isFinite(options.diskWarnPercent) &&
    options.diskWarnPercent > 0
      ? Math.min(options.diskWarnPercent, 100)
      : config.diskWarnPercent;
  const minFreeDiskBytes =
    typeof options.minFreeDiskBytes === 'number' &&
    Number.isFinite(options.minFreeDiskBytes) &&
    options.minFreeDiskBytes >= 0
      ? options.minFreeDiskBytes
      : resolveMinFreeDiskBytes();

  if (!workDir || typeof workDir !== 'string') {
    return { ...UNAVAILABLE_WORK_DIR_DISK };
  }

  const statfsFn =
    options.statfsSync === undefined
      ? typeof fs.statfsSync === 'function'
        ? (targetPath: string) => fs.statfsSync(targetPath)
        : null
      : options.statfsSync;

  if (!statfsFn) {
    return { ...UNAVAILABLE_WORK_DIR_DISK };
  }

  try {
    const stats = statfsFn(workDir);
    const bsize = Number(stats.bsize);
    const blocks = Number(stats.blocks);
    const bavail = Number(stats.bavail);

    if (
      !Number.isFinite(bsize) ||
      bsize <= 0 ||
      !Number.isFinite(blocks) ||
      blocks <= 0 ||
      !Number.isFinite(bavail) ||
      bavail < 0
    ) {
      return { ...UNAVAILABLE_WORK_DIR_DISK };
    }

    const clampedBavail = Math.min(bavail, blocks);
    const totalBytes = Math.round(blocks * bsize);
    const freeBytes = Math.round(clampedBavail * bsize);
    const usedPct = round2(((blocks - clampedBavail) / blocks) * 100);
    const lowDiskWarning =
      usedPct >= diskWarnPercent || freeBytes < minFreeDiskBytes;

    return {
      available: true,
      totalBytes,
      freeBytes,
      usedPct,
      lowDiskWarning,
    };
  } catch {
    return { ...UNAVAILABLE_WORK_DIR_DISK };
  }
}

// ---------------------------------------------------------------------------
// Pure Pre-Run Artifact Disk-Budget Guard
// ---------------------------------------------------------------------------

/**
 * Pure, deterministic pre-run / pre-upload artifact disk-budget evaluator.
 *
 * Rejects an artifact write/upload whenever:
 *   - budget limits (`minFreeBytes`, `maxArtifactBytes`) are invalid;
 *   - `requestedArtifactBytes` is negative or non-finite;
 *   - `requestedArtifactBytes > maxArtifactBytes`;
 *   - `freeBytes` is unavailable (`null`, negative, or non-finite); or
 *   - post-write disk headroom (`freeBytes - requestedArtifactBytes`) would
 *     fall strictly below `minFreeBytes`.
 */
export function evaluateArtifactDiskBudget(
  input: ArtifactDiskBudgetInput,
): ArtifactDiskBudgetVerdict {
  const minFreeBytes = input.minFreeBytes ?? DEFAULT_MIN_FREE_DISK_BYTES;
  const maxArtifactBytes = input.maxArtifactBytes ?? DEFAULT_MAX_ARTIFACT_BYTES;

  if (
    typeof minFreeBytes !== 'number' ||
    !Number.isFinite(minFreeBytes) ||
    minFreeBytes < 0 ||
    typeof maxArtifactBytes !== 'number' ||
    !Number.isFinite(maxArtifactBytes) ||
    maxArtifactBytes <= 0
  ) {
    return {
      allowed: false,
      reason: 'invalid_budget_limits',
      headroomBytes: null,
    };
  }

  const { freeBytes, requestedArtifactBytes } = input;
  if (
    typeof requestedArtifactBytes !== 'number' ||
    !Number.isFinite(requestedArtifactBytes) ||
    requestedArtifactBytes < 0
  ) {
    return {
      allowed: false,
      reason: 'invalid_requested_bytes',
      headroomBytes: null,
    };
  }

  const hasValidFreeBytes =
    typeof freeBytes === 'number' &&
    Number.isFinite(freeBytes) &&
    freeBytes >= 0;

  if (!hasValidFreeBytes) {
    if (requestedArtifactBytes > maxArtifactBytes) {
      return {
        allowed: false,
        reason: 'exceeds_max_artifact_bytes',
        headroomBytes: null,
      };
    }
    return {
      allowed: false,
      reason: 'disk_stats_unavailable',
      headroomBytes: null,
    };
  }

  const headroomBytes = freeBytes - requestedArtifactBytes;

  if (requestedArtifactBytes > maxArtifactBytes) {
    return {
      allowed: false,
      reason: 'exceeds_max_artifact_bytes',
      headroomBytes,
    };
  }

  if (headroomBytes < minFreeBytes) {
    return {
      allowed: false,
      reason: 'insufficient_disk_headroom',
      headroomBytes,
    };
  }

  return {
    allowed: true,
    reason: 'ok',
    headroomBytes,
  };
}

// ---------------------------------------------------------------------------
// Telemetry Snapshot Collector & Router Factory
// ---------------------------------------------------------------------------

function readDefaultProcessMemory(): ProcessMemoryTelemetry {
  const mem = process.memoryUsage();
  return {
    rssBytes: sanitizeNonNegativeInt(mem.rss),
    heapUsedBytes: sanitizeNonNegativeInt(mem.heapUsed),
    heapTotalBytes: sanitizeNonNegativeInt(mem.heapTotal),
    externalBytes: sanitizeNonNegativeInt(mem.external),
  };
}

/**
 * Assemble the canonical `GET /api/telemetry/runtime` response payload using an
 * explicit allowlist of numeric/boolean telemetry fields.
 */
export function collectRuntimeTelemetry(
  deps: RuntimeTelemetryDeps = {},
): RuntimeTelemetryResponse {
  const now = deps.now ?? Date.now;
  const getPlatform = deps.getPlatform ?? (() => process.platform);
  const getNodeVersion = deps.getNodeVersion ?? (() => process.version);
  const getPid = deps.getPid ?? (() => process.pid);
  const getUptimeSec = deps.getUptimeSec ?? (() => Math.round(process.uptime()));
  const getProcessMemory = deps.getProcessMemory ?? readDefaultProcessMemory;
  const getEventLoopTelemetry =
    deps.getEventLoopTelemetry ?? readDefaultEventLoopTelemetry;
  const getActiveJobs =
    deps.getActiveJobs ??
    (() => Math.max(0, getRunningCount() - getPullReservedSlots()));
  const getMaxConcurrency =
    deps.getMaxConcurrency ?? (() => config.maxConcurrentTasks);
  const isDraining = deps.isDraining ?? isExecutorDraining;
  const getWorkDir = deps.getWorkDir ?? (() => config.workDir);
  const getDiskWarnPercent =
    deps.getDiskWarnPercent ?? (() => config.diskWarnPercent);
  const getMaxArtifactBytes =
    deps.getMaxArtifactBytes ?? (() => resolveMaxArtifactBytes());
  const getMinFreeDiskBytes =
    deps.getMinFreeDiskBytes ?? (() => resolveMinFreeDiskBytes());

  const rawMem = getProcessMemory();
  const processMemory: ProcessMemoryTelemetry = {
    rssBytes: sanitizeNonNegativeInt(rawMem.rssBytes),
    heapUsedBytes: sanitizeNonNegativeInt(rawMem.heapUsedBytes),
    heapTotalBytes: sanitizeNonNegativeInt(rawMem.heapTotalBytes),
    externalBytes: sanitizeNonNegativeInt(rawMem.externalBytes),
  };

  const rawLoop = getEventLoopTelemetry();
  const lagP50Ms =
    typeof rawLoop.lagP50Ms === 'number' &&
    Number.isFinite(rawLoop.lagP50Ms) &&
    rawLoop.lagP50Ms >= 0
      ? round2(rawLoop.lagP50Ms)
      : 0;
  const lagP95Ms = Math.max(
    lagP50Ms,
    typeof rawLoop.lagP95Ms === 'number' &&
      Number.isFinite(rawLoop.lagP95Ms) &&
      rawLoop.lagP95Ms >= 0
      ? round2(rawLoop.lagP95Ms)
      : 0,
  );
  const lagMaxMs = Math.max(
    lagP95Ms,
    typeof rawLoop.lagMaxMs === 'number' &&
      Number.isFinite(rawLoop.lagMaxMs) &&
      rawLoop.lagMaxMs >= 0
      ? round2(rawLoop.lagMaxMs)
      : 0,
  );
  const eventLoop: EventLoopTelemetry = { lagP50Ms, lagP95Ms, lagMaxMs };

  const activeCount = sanitizeNonNegativeInt(getActiveJobs());
  const maxConcurrency = sanitizeNonNegativeInt(getMaxConcurrency());
  const utilizationPct =
    maxConcurrency > 0
      ? Math.min(100, round2((activeCount / maxConcurrency) * 100))
      : 0;
  const activeJobs: ActiveJobsTelemetry = {
    count: activeCount,
    maxConcurrency,
    utilizationPct,
    draining: Boolean(isDraining()),
  };

  const maxArtifactBytes = sanitizeNonNegativeInt(getMaxArtifactBytes()) || DEFAULT_MAX_ARTIFACT_BYTES;
  const minFreeDiskBytes = sanitizeNonNegativeInt(getMinFreeDiskBytes());
  const workDirDisk = probeWorkDirDisk(getWorkDir(), {
    statfsSync: deps.statfsSync,
    diskWarnPercent: getDiskWarnPercent(),
    minFreeDiskBytes,
  });

  const baselineBudget = evaluateArtifactDiskBudget({
    freeBytes: workDirDisk.available ? workDirDisk.freeBytes : null,
    requestedArtifactBytes: 0,
    minFreeBytes: minFreeDiskBytes,
    maxArtifactBytes,
  });

  const artifactBudget: ArtifactBudgetTelemetry = {
    maxArtifactBytes,
    minFreeDiskBytes,
    healthy: workDirDisk.available && baselineBudget.allowed,
  };

  return {
    runtime: 'node',
    platform: String(getPlatform()),
    nodeVersion: String(getNodeVersion()),
    pid: sanitizeNonNegativeInt(getPid()),
    uptimeSec: sanitizeNonNegativeInt(getUptimeSec()),
    processMemory,
    eventLoop,
    activeJobs,
    workDirDisk,
    artifactBudget,
    timestamp: new Date(now()).toISOString(),
  };
}

export function createRuntimeTelemetryRouter(
  deps: RuntimeTelemetryDeps = {},
): Router {
  const authMiddleware = deps.authMiddleware ?? verifyToken;
  const runtimeTelemetryRouter = Router();
  runtimeTelemetryRouter.use(authMiddleware as any);

  runtimeTelemetryRouter.get('/telemetry/runtime', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const payload = collectRuntimeTelemetry(deps);
    res.status(200).json(payload);
  });

  return runtimeTelemetryRouter;
}

export const runtimeTelemetryRouter = createRuntimeTelemetryRouter();
