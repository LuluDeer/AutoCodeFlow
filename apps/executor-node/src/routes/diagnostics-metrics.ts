/**
 * Native Prometheus `/metrics`, pre-flight `/api/diagnostics`, and
 * authenticated `/api/drain` routes for executor-node.
 *
 * Designed for Kubernetes / systemd SRE operations:
 * - Zero new npm dependencies (spec-compliant Prometheus 0.0.4 text serializer).
 * - Fail-closed authentication by default: `/api/diagnostics` and `/api/drain`
 *   reuse `verifyToken`; `/metrics` defaults to `verifyToken` unless
 *   `EXECUTOR_METRICS_AUTH=none` (explicit cluster-internal opt-out) or a
 *   matching `EXECUTOR_METRICS_TOKEN` scraper credential is supplied.
 * - Strict allowlist for sanitized config flags on `/api/diagnostics` so tokens
 *   and registry secrets can never leak.
 */
import { Router, Request, Response, NextFunction } from 'express';
import { spawnSync } from 'child_process';
import { randomBytes, timingSafeEqual } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { config, EXECUTOR_VERSION, PROTOCOL_VERSION } from '../config';
import { logger } from '../logger';
import { verifyToken } from '../middleware/auth';
import { getRunningCount } from '../scheduler';
import { getPullReservedSlots } from '../pull';
import { isExecutorShuttingDown } from '../shutdown-state';
import {
  getDrainState,
  getJobOutcomeCounters,
  isExecutorDraining,
  JobOutcomeStatus,
  setExecutorDraining,
} from '../drain-state';
import { resolveBwrapPath } from './execute-process-run';

export const PROMETHEUS_CONTENT_TYPE =
  'text/plain; version=0.0.4; charset=utf-8';

const MAX_DRAIN_WAIT_MS = 300_000;
const DRAIN_POLL_INTERVAL_MS = 25;

// ---------------------------------------------------------------------------
// Prometheus text exposition format 0.0.4 serializer (zero dependencies)
// ---------------------------------------------------------------------------

export type PromMetricType = 'gauge' | 'counter';

export interface PromMetricSample {
  labels?: Record<string, string>;
  value: number;
}

export interface PromMetricFamily {
  name: string;
  help: string;
  type: PromMetricType;
  samples: PromMetricSample[];
}

/** Escape a Prometheus `# HELP` string (`\` -> `\\`, newline -> `\n`). */
export function escapePromHelp(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n');
}

/** Escape a Prometheus label value (`\` -> `\\`, newline -> `\n`, `"` -> `\"`). */
export function escapePromLabelValue(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/"/g, '\\"');
}

export function formatPromLabels(labels?: Record<string, string>): string {
  if (!labels) return '';
  const entries = Object.entries(labels);
  if (entries.length === 0) return '';
  const rendered = entries
    .map(([k, v]) => `${k}="${escapePromLabelValue(v)}"`)
    .join(',');
  return `{${rendered}}`;
}

function formatPromValue(value: number): string {
  if (Number.isNaN(value)) return 'NaN';
  if (value === Infinity) return '+Inf';
  if (value === -Infinity) return '-Inf';
  return String(value);
}

export function formatPromMetricFamily(family: PromMetricFamily): string {
  const lines: string[] = [
    `# HELP ${family.name} ${escapePromHelp(family.help)}`,
    `# TYPE ${family.name} ${family.type}`,
  ];
  for (const sample of family.samples) {
    lines.push(
      `${family.name}${formatPromLabels(sample.labels)} ${formatPromValue(sample.value)}`,
    );
  }
  return lines.join('\n');
}

export interface ExecutorMetricsSnapshot {
  up: boolean;
  draining: boolean;
  activeJobs: number;
  jobsTotal: Record<JobOutcomeStatus, number>;
  uptimeSeconds: number;
  memoryRssBytes: number;
  heapUsedBytes: number;
  eventLoopLagMs: number;
  cpuUserSecondsTotal: number;
  cpuSystemSecondsTotal: number;
}

export function renderExecutorMetrics(snapshot: ExecutorMetricsSnapshot): string {
  const baseLabels = { runtime: 'node' };
  const families: PromMetricFamily[] = [
    {
      name: 'acf_executor_up',
      help: 'Whether the AutoCodeFlow executor process is up (1 = up).',
      type: 'gauge',
      samples: [{ labels: baseLabels, value: snapshot.up ? 1 : 0 }],
    },
    {
      name: 'acf_executor_draining',
      help: 'Whether the executor is draining and refusing new jobs (1 = draining, 0 = accepting).',
      type: 'gauge',
      samples: [{ labels: baseLabels, value: snapshot.draining ? 1 : 0 }],
    },
    {
      name: 'acf_executor_active_jobs',
      help: 'Current number of active jobs running on this executor.',
      type: 'gauge',
      samples: [
        { labels: baseLabels, value: Math.max(0, snapshot.activeJobs) },
      ],
    },
    {
      name: 'acf_executor_jobs_total',
      help: 'Total number of completed jobs reported by this executor, partitioned by outcome status.',
      type: 'counter',
      samples: [
        {
          labels: { runtime: 'node', status: 'succeeded' },
          value: Math.max(0, snapshot.jobsTotal.succeeded),
        },
        {
          labels: { runtime: 'node', status: 'failed' },
          value: Math.max(0, snapshot.jobsTotal.failed),
        },
        {
          labels: { runtime: 'node', status: 'cancelled' },
          value: Math.max(0, snapshot.jobsTotal.cancelled),
        },
      ],
    },
    {
      name: 'acf_executor_process_uptime_seconds',
      help: 'Executor process uptime in seconds.',
      type: 'gauge',
      samples: [
        {
          labels: baseLabels,
          value: Math.max(0, Math.round(snapshot.uptimeSeconds * 1000) / 1000),
        },
      ],
    },
    {
      name: 'acf_executor_memory_rss_bytes',
      help: 'Resident set size (RSS) of the executor process in bytes.',
      type: 'gauge',
      samples: [
        { labels: baseLabels, value: Math.max(0, snapshot.memoryRssBytes) },
      ],
    },
    {
      name: 'acf_executor_heap_used_bytes',
      help: 'V8 heap memory currently used by the executor process in bytes.',
      type: 'gauge',
      samples: [
        { labels: baseLabels, value: Math.max(0, snapshot.heapUsedBytes) },
      ],
    },
    {
      name: 'acf_executor_event_loop_lag_ms',
      help: 'Instantaneous Node.js event loop turn lag in milliseconds.',
      type: 'gauge',
      samples: [
        {
          labels: baseLabels,
          value: Math.max(0, Math.round(snapshot.eventLoopLagMs * 1000) / 1000),
        },
      ],
    },
    {
      name: 'acf_executor_cpu_user_seconds_total',
      help: 'Total user CPU time consumed by the executor process in seconds.',
      type: 'counter',
      samples: [
        {
          labels: baseLabels,
          value: Math.max(
            0,
            Math.round(snapshot.cpuUserSecondsTotal * 1_000_000) / 1_000_000,
          ),
        },
      ],
    },
    {
      name: 'acf_executor_cpu_system_seconds_total',
      help: 'Total system CPU time consumed by the executor process in seconds.',
      type: 'counter',
      samples: [
        {
          labels: baseLabels,
          value: Math.max(
            0,
            Math.round(snapshot.cpuSystemSecondsTotal * 1_000_000) / 1_000_000,
          ),
        },
      ],
    },
  ];

  return `${families.map(formatPromMetricFamily).join('\n\n')}\n`;
}

// ---------------------------------------------------------------------------
// Metrics authentication policy
// ---------------------------------------------------------------------------

export type MetricsAuthMode = 'required' | 'none';

const METRICS_AUTH_NONE_VALUES = new Set([
  'none',
  'off',
  'false',
  '0',
  'disabled',
]);

/**
 * Resolve `EXECUTOR_METRICS_AUTH` mode.
 *
 * Defaults to `'required'` (fail-closed, reusing `verifyToken`) so metrics are
 * never accidentally exposed unauthenticated when the executor requires auth.
 * Set `EXECUTOR_METRICS_AUTH=none` (or `off`/`false`/`0`/`disabled`) only when
 * `/metrics` is restricted to a private cluster scrape network or loopback.
 */
export function resolveMetricsAuthMode(
  env: NodeJS.ProcessEnv = process.env,
): MetricsAuthMode {
  const raw = (env.EXECUTOR_METRICS_AUTH || '').trim().toLowerCase();
  if (raw && METRICS_AUTH_NONE_VALUES.has(raw)) {
    return 'none';
  }
  return 'required';
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization || '';
  const parts = header.split(' ');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') {
    return null;
  }
  return parts[1] || null;
}

function matchesDedicatedMetricsToken(
  candidate: string | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const configured = (env.EXECUTOR_METRICS_TOKEN || '').trim();
  if (!configured || !candidate) return false;
  const candidateBuf = Buffer.from(candidate);
  const configuredBuf = Buffer.from(configured);
  return (
    candidateBuf.length === configuredBuf.length &&
    timingSafeEqual(candidateBuf, configuredBuf)
  );
}

export function createMetricsAuthMiddleware(
  authGuard: (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => void | Promise<void> = verifyToken,
) {
  return function metricsAuthMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    if (resolveMetricsAuthMode() === 'none') {
      next();
      return;
    }
    if (matchesDedicatedMetricsToken(extractBearerToken(req))) {
      next();
      return;
    }
    void authGuard(req, res, next);
  };
}

// ---------------------------------------------------------------------------
// Pre-flight environment probes
// ---------------------------------------------------------------------------

export interface SandboxDiagnostics {
  mode: string;
  bwrapAvailable: boolean;
  bwrapVersion: string | null;
  workDir: string;
  workDirWritable: boolean;
  workDirFreeBytes: number | null;
}

export interface DiskDiagnostics {
  path: string;
  totalBytes: number | null;
  freeBytes: number | null;
  availableBytes: number | null;
  usedPercent: number | null;
}

interface BwrapProbeResult {
  available: boolean;
  version: string | null;
}

let cachedBwrapProbe: { path: string; result: BwrapProbeResult } | null = null;

/** Test hook: clear cached `bwrap --version` probe result. */
export function __resetDiagnosticsCacheForTest(): void {
  cachedBwrapProbe = null;
}

export function probeBwrapDefault(): BwrapProbeResult {
  if (process.platform === 'win32') {
    return { available: false, version: null };
  }
  const bwrapPath = resolveBwrapPath();
  if (!bwrapPath) {
    return { available: false, version: null };
  }
  if (cachedBwrapProbe && cachedBwrapProbe.path === bwrapPath) {
    return cachedBwrapProbe.result;
  }
  let version: string | null = null;
  try {
    const res = spawnSync(bwrapPath, ['--version'], {
      encoding: 'utf8',
      timeout: 2_000,
    });
    if (res.status === 0 && res.stdout) {
      const firstLine = res.stdout.trim().split(/\r?\n/)[0]?.trim();
      if (firstLine) {
        version = firstLine;
      }
    }
  } catch {
    version = null;
  }
  const result: BwrapProbeResult = { available: true, version };
  cachedBwrapProbe = { path: bwrapPath, result };
  return result;
}

export function probeWorkDirWritableDefault(workDir: string): boolean {
  if (!workDir) return false;
  let probePath: string | null = null;
  try {
    const st = fs.statSync(workDir);
    if (!st.isDirectory()) return false;
    const suffix = randomBytes(6).toString('hex');
    probePath = path.join(
      workDir,
      `.acf-diag-probe-${process.pid}-${Date.now()}-${suffix}`,
    );
    const fd = fs.openSync(probePath, 'wx', 0o600);
    fs.closeSync(fd);
    return true;
  } catch {
    return false;
  } finally {
    if (probePath) {
      try {
        fs.unlinkSync(probePath);
      } catch {
        /* best-effort cleanup */
      }
    }
  }
}

export function probeDiskStatsDefault(targetPath: string): DiskDiagnostics {
  try {
    const stats = fs.statfsSync(targetPath);
    const bsize = Number(stats.bsize);
    const blocks = Number(stats.blocks);
    const bfree = Number(stats.bfree);
    const bavail = Number(stats.bavail);
    if (
      !Number.isFinite(bsize) ||
      bsize <= 0 ||
      !Number.isFinite(blocks) ||
      blocks <= 0
    ) {
      return {
        path: targetPath,
        totalBytes: null,
        freeBytes: null,
        availableBytes: null,
        usedPercent: null,
      };
    }
    const totalBytes = blocks * bsize;
    const freeBytes = bfree * bsize;
    const availableBytes = bavail * bsize;
    const usedPercent =
      Math.round(((blocks - bavail) / blocks) * 10_000) / 100;
    return {
      path: targetPath,
      totalBytes,
      freeBytes,
      availableBytes,
      usedPercent,
    };
  } catch {
    return {
      path: targetPath,
      totalBytes: null,
      freeBytes: null,
      availableBytes: null,
      usedPercent: null,
    };
  }
}

export function measureEventLoopLagMsDefault(): Promise<number> {
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    setImmediate(() => {
      const elapsedNs = Number(process.hrtime.bigint() - start);
      resolve(Math.max(0, elapsedNs / 1e6));
    });
  });
}

function defaultRootDiskPath(): string {
  if (process.platform === 'win32') {
    return process.cwd().split(path.sep)[0] + path.sep;
  }
  return '/';
}

/**
 * Explicit allowlist of non-secret executor config flags exposed on
 * `GET /api/diagnostics`. Never spread `config` or `process.env` here.
 */
export function buildSanitizedConfigFlags(): Record<string, unknown> {
  const timeoutSec = config.taskTimeoutSeconds;
  return {
    appName: config.appName,
    groupName: config.groupName,
    bindAddress: config.bindAddress,
    port: config.port,
    maxConcurrency: config.maxConcurrentTasks,
    timeoutCapMs: timeoutSec > 0 ? timeoutSec * 1000 : 0,
    taskTimeoutSeconds: timeoutSec,
    heartbeatIntervalSeconds: config.heartbeatIntervalSeconds,
    logRetentionDays: config.logRetentionDays,
    pullMode: Boolean(config.pullMode),
    taskSandbox: config.taskSandbox || 'none',
    allowPrivateNetwork: Boolean(config.allowPrivateNetwork),
    taskMemoryLimitMb: config.taskMemoryLimitMb,
    taskCpuLimitSeconds: config.taskCpuLimitSeconds,
    taskNofileLimit: config.taskNofileLimit,
    taskFsizeLimitMb: config.taskFsizeLimitMb,
    diskWarnPercent: config.diskWarnPercent,
    diskCriticalPercent: config.diskCriticalPercent,
    metricsAuthMode: resolveMetricsAuthMode(),
  };
}

// ---------------------------------------------------------------------------
// Router factory & default instances
// ---------------------------------------------------------------------------

export interface DiagnosticsMetricsDeps {
  getActiveJobs?: () => number;
  probeBwrap?: () => BwrapProbeResult;
  probeWorkDirWritable?: (workDir: string) => boolean;
  probeDiskStats?: (targetPath: string) => DiskDiagnostics;
  measureEventLoopLagMs?: () => Promise<number>;
  authMiddleware?: (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => void | Promise<void>;
  drainPollIntervalMs?: number;
}

export function createDiagnosticsMetricsRouters(
  deps: DiagnosticsMetricsDeps = {},
): { metricsRouter: Router; diagnosticsRouter: Router } {
  const getActiveJobs =
    deps.getActiveJobs ??
    (() => Math.max(0, getRunningCount() - getPullReservedSlots()));
  const probeBwrap = deps.probeBwrap ?? probeBwrapDefault;
  const probeWorkDirWritable =
    deps.probeWorkDirWritable ?? probeWorkDirWritableDefault;
  const probeDiskStats = deps.probeDiskStats ?? probeDiskStatsDefault;
  const measureEventLoopLagMs =
    deps.measureEventLoopLagMs ?? measureEventLoopLagMsDefault;
  const authMiddleware = deps.authMiddleware ?? verifyToken;
  const drainPollIntervalMs =
    deps.drainPollIntervalMs ?? DRAIN_POLL_INTERVAL_MS;

  const metricsRouter = Router();
  const metricsAuth = createMetricsAuthMiddleware(authMiddleware);

  metricsRouter.get('/metrics', metricsAuth, async (_req: Request, res: Response) => {
    const activeJobs = Math.max(0, getActiveJobs());
    const mem = process.memoryUsage();
    const cpu = process.cpuUsage();
    const eventLoopLagMs = await measureEventLoopLagMs();

    const body = renderExecutorMetrics({
      up: true,
      draining: isExecutorDraining(),
      activeJobs,
      jobsTotal: getJobOutcomeCounters(),
      uptimeSeconds: process.uptime(),
      memoryRssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      eventLoopLagMs,
      cpuUserSecondsTotal: cpu.user / 1e6,
      cpuSystemSecondsTotal: cpu.system / 1e6,
    });

    res.setHeader('Content-Type', PROMETHEUS_CONTENT_TYPE);
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(body);
  });

  const diagnosticsRouter = Router();
  diagnosticsRouter.use(authMiddleware as any);

  diagnosticsRouter.get('/diagnostics', (_req: Request, res: Response) => {
    const activeJobs = Math.max(0, getActiveJobs());
    const drainState = getDrainState(activeJobs);
    const workDir = config.workDir;
    const bwrap = probeBwrap();
    const workDirWritable = probeWorkDirWritable(workDir);
    const workDirDisk = probeDiskStats(workDir);
    const rootDisk = probeDiskStats(defaultRootDiskPath());
    const mem = process.memoryUsage();

    const sandbox: SandboxDiagnostics = {
      mode: config.taskSandbox || 'none',
      bwrapAvailable: bwrap.available,
      bwrapVersion: bwrap.version,
      workDir,
      workDirWritable,
      workDirFreeBytes: workDirDisk.availableBytes,
    };

    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      runtime: 'node',
      executorVersion: EXECUTOR_VERSION,
      protocolVersion: PROTOCOL_VERSION,
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      pid: process.pid,
      uptimeSec: Math.round(process.uptime()),
      draining: drainState.draining,
      shuttingDown: drainState.shuttingDown,
      drainStartedAt: drainState.drainStartedAt,
      drainedAt: drainState.drainedAt,
      activeJobs,
      jobsTotal: getJobOutcomeCounters(),
      sandbox,
      memory: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
        externalBytes: mem.external,
        totalMemBytes: os.totalmem(),
        freeMemBytes: os.freemem(),
      },
      disk: rootDisk,
      config: buildSanitizedConfigFlags(),
      timestamp: new Date().toISOString(),
    });
  });

  diagnosticsRouter.post('/drain', async (req: Request, res: Response) => {
    const rawBody =
      req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};

    const { timeoutMs, cancel, cancelDrain, cancel_drain } = rawBody;

    for (const [key, value] of [
      ['cancel', cancel],
      ['cancelDrain', cancelDrain],
      ['cancel_drain', cancel_drain],
    ] as const) {
      if (value !== undefined && typeof value !== 'boolean') {
        res.status(400).json({ error: `${key} 必须为布尔值` });
        return;
      }
    }
    const shouldCancel =
      (cancel as boolean | undefined) ??
      (cancelDrain as boolean | undefined) ??
      (cancel_drain as boolean | undefined) ??
      false;

    if (
      timeoutMs !== undefined &&
      (typeof timeoutMs !== 'number' ||
        !Number.isFinite(timeoutMs) ||
        timeoutMs < 0)
    ) {
      res.status(400).json({ error: 'timeoutMs 必须为非负有限数字（毫秒）' });
      return;
    }

    if (shouldCancel) {
      const activeJobs = Math.max(0, getActiveJobs());
      if (isExecutorShuttingDown()) {
        res.status(409).json({
          error: '执行器正在停机，无法取消排空',
          draining: true,
          activeJobs,
        });
        return;
      }
      setExecutorDraining(false, activeJobs);
      logger.info('Executor drain mode cancelled — resuming job acceptance');
      res.status(200).json({
        draining: false,
        activeJobs,
      });
      return;
    }

    const wasDraining = isExecutorDraining();
    const initialActiveJobs = Math.max(0, getActiveJobs());
    setExecutorDraining(true, initialActiveJobs);
    if (!wasDraining) {
      logger.info(
        `Executor entered drain mode (activeJobs=${initialActiveJobs}) — refusing new jobs`,
      );
    }

    let waited = false;
    if (
      typeof timeoutMs === 'number' &&
      timeoutMs > 0 &&
      initialActiveJobs > 0
    ) {
      waited = true;
      const boundedTimeoutMs = Math.min(timeoutMs, MAX_DRAIN_WAIT_MS);
      const deadline = Date.now() + boundedTimeoutMs;
      while (
        getActiveJobs() > 0 &&
        isExecutorDraining() &&
        Date.now() < deadline
      ) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(drainPollIntervalMs, remaining)),
        );
      }
    }

    const finalActiveJobs = Math.max(0, getActiveJobs());
    const finalState = getDrainState(finalActiveJobs);

    res.status(200).json({
      draining: finalState.draining,
      activeJobs: finalActiveJobs,
      ...(finalState.drainedAt ? { drainedAt: finalState.drainedAt } : {}),
      ...(waited && finalState.draining && finalActiveJobs > 0
        ? { timedOut: true }
        : {}),
    });
  });

  return { metricsRouter, diagnosticsRouter };
}

const defaultRouters = createDiagnosticsMetricsRouters();
export const metricsRouter = defaultRouters.metricsRouter;
export const diagnosticsRouter = defaultRouters.diagnosticsRouter;
