import express from 'express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import request from 'supertest';

jest.mock('../admin-client', () => ({
  getCurrentAdminUrl: () => undefined,
  post: jest.fn().mockRejectedValue(new Error('admin-api mocked unreachable')),
  postLong: jest.fn().mockRejectedValue(new Error('admin-api mocked unreachable')),
  get: jest.fn().mockRejectedValue(new Error('admin-api mocked unreachable')),
  request: jest.fn().mockRejectedValue(new Error('admin-api mocked unreachable')),
}));

// verifyToken 首步会 await refreshTokenIfNeeded()：未配静态令牌时会 POST
// /api/executors/token。真实 sharedAxios 默认 20s 超时，在 Windows CI 上连
// localhost:3000 会被挂起超过 jest 5s 超时（macOS 上是立即 ECONNREFUSED）。
// 这里让 token 端点确定性 4xx 失败（不触发 500ms 重试退避），503 fail-closed
// 判据只依赖鉴权路由本身，不依赖宿主端口可达性。
jest.mock('../admin-http-agent', () => {
  const actual = jest.requireActual('../admin-http-agent');
  const rejectAuth = () =>
    jest.fn().mockRejectedValue(
      Object.assign(new Error('admin-api mocked unreachable'), {
        response: { status: 401 },
      }),
    );
  return {
    ...actual,
    sharedAxios: {
      ...actual.sharedAxios,
      post: rejectAuth(),
      get: rejectAuth(),
    },
  };
});

import {
  resetDrainStateForTest,
  setExecutorDraining,
} from '../drain-state';
import {
  decrementRunning,
  getRunningCount,
  incrementRunning,
} from '../scheduler';
import { resetPullReservedSlotsForTest } from '../pull';
import { resetShutdownStateForTest } from '../shutdown-state';
import {
  collectRuntimeTelemetry,
  createEventLoopMonitor,
  createRuntimeTelemetryRouter,
  DEFAULT_MAX_ARTIFACT_BYTES,
  DEFAULT_MIN_FREE_DISK_BYTES,
  evaluateArtifactDiskBudget,
  probeWorkDirDisk,
  resolveMaxArtifactBytes,
  resolveMinFreeDiskBytes,
  RuntimeTelemetryDeps,
  snapshotEventLoopHistogram,
  stopDefaultEventLoopMonitorForTest,
} from './runtime-telemetry';

const MANAGED_ENV_KEYS = [
  'EXECUTOR_SHARED_TOKEN',
  'EXECUTOR_SECRET',
  'EXECUTION_CALLBACK_SECRET',
  'NPM_REGISTRY_TOKEN',
  'EXECUTOR_ALLOW_NO_TOKEN',
  'REQUIRE_TOKEN',
  'WORK_DIR',
  'DISK_WARN_PERCENT',
  'DISK_CRITICAL_PERCENT',
  'EXECUTOR_ARTIFACT_MAX_BYTES',
  'EXECUTOR_ARTIFACT_MIN_FREE_DISK_BYTES',
] as const;

function buildApp(deps: RuntimeTelemetryDeps = {}) {
  const app = express();
  app.use(express.json());
  app.use('/api', createRuntimeTelemetryRouter(deps));
  return app;
}

describe('runtime-telemetry route & artifact disk-budget guard', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of MANAGED_ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    resetShutdownStateForTest();
    resetDrainStateForTest();
    resetPullReservedSlotsForTest();
    stopDefaultEventLoopMonitorForTest();
  });

  afterEach(() => {
    stopDefaultEventLoopMonitorForTest();
    resetShutdownStateForTest();
    resetDrainStateForTest();
    resetPullReservedSlotsForTest();
    while (getRunningCount() > 0) {
      decrementRunning();
    }
    for (const key of MANAGED_ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  // -------------------------------------------------------------------------
  // Auth & Cache-Control invariants
  // -------------------------------------------------------------------------

  describe('GET /api/telemetry/runtime auth & headers', () => {
    it('fails closed with 503 when no executor token is configured', async () => {
      const app = buildApp({
        getEventLoopTelemetry: () => ({ lagP50Ms: 0.5, lagP95Ms: 1.2, lagMaxMs: 3.4 }),
      });
      const res = await request(app).get('/api/telemetry/runtime');
      expect(res.status).toBe(503);
    });

    it('rejects unauthenticated or invalid bearer requests with 401', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'telemetry-test-token-123';
      const app = buildApp({
        getEventLoopTelemetry: () => ({ lagP50Ms: 0.5, lagP95Ms: 1.2, lagMaxMs: 3.4 }),
      });

      const missing = await request(app).get('/api/telemetry/runtime');
      expect(missing.status).toBe(401);

      const wrong = await request(app)
        .get('/api/telemetry/runtime')
        .set('Authorization', 'Bearer wrong-token');
      expect(wrong.status).toBe(401);
    });

    it('returns 200 with Cache-Control: no-store and canonical schema when authenticated', async () => {
      const token = 'telemetry-secret-token-xyz-999';
      process.env.EXECUTOR_SHARED_TOKEN = token;
      process.env.EXECUTOR_SECRET = 'canary-executor-secret-do-not-leak';
      process.env.EXECUTION_CALLBACK_SECRET = 'canary-callback-secret-do-not-leak';
      process.env.NPM_REGISTRY_TOKEN = 'canary-npm-token-do-not-leak';

      const fakeWorkDir = '/tmp/canary-workdir-path-must-not-leak';
      const fixedNow = Date.UTC(2026, 11, 27, 6, 0, 0);

      const app = buildApp({
        getPlatform: () => 'linux',
        getNodeVersion: () => 'v24.10.0',
        getPid: () => 4242,
        getUptimeSec: () => 1800,
        getProcessMemory: () => ({
          rssBytes: 120_000_000,
          heapUsedBytes: 45_000_000,
          heapTotalBytes: 64_000_000,
          externalBytes: 3_500_000,
        }),
        getEventLoopTelemetry: () => ({
          lagP50Ms: 0.42,
          lagP95Ms: 2.15,
          lagMaxMs: 8.75,
        }),
        getActiveJobs: () => 3,
        getMaxConcurrency: () => 8,
        isDraining: () => false,
        getWorkDir: () => fakeWorkDir,
        statfsSync: () => ({
          bsize: 4096,
          blocks: 1_000_000, // 4,096,000,000 bytes (~3.81 GiB)
          bavail: 600_000, // 2,457,600,000 bytes free (40% used)
        }),
        getDiskWarnPercent: () => 90,
        getMaxArtifactBytes: () => 100 * 1024 * 1024,
        getMinFreeDiskBytes: () => 256 * 1024 * 1024,
        now: () => fixedNow,
      });

      const res = await request(app)
        .get('/api/telemetry/runtime')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toEqual({
        runtime: 'node',
        platform: 'linux',
        nodeVersion: 'v24.10.0',
        pid: 4242,
        uptimeSec: 1800,
        processMemory: {
          rssBytes: 120_000_000,
          heapUsedBytes: 45_000_000,
          heapTotalBytes: 64_000_000,
          externalBytes: 3_500_000,
        },
        eventLoop: {
          lagP50Ms: 0.42,
          lagP95Ms: 2.15,
          lagMaxMs: 8.75,
        },
        activeJobs: {
          count: 3,
          maxConcurrency: 8,
          utilizationPct: 37.5,
          draining: false,
        },
        workDirDisk: {
          available: true,
          totalBytes: 4_096_000_000,
          freeBytes: 2_457_600_000,
          usedPct: 40,
          lowDiskWarning: false,
        },
        artifactBudget: {
          maxArtifactBytes: 100 * 1024 * 1024,
          minFreeDiskBytes: 256 * 1024 * 1024,
          healthy: true,
        },
        timestamp: '2026-12-27T06:00:00.000Z',
      });

      // Security hygiene: zero secrets, env names, raw paths, or argv leak
      const rawJson = JSON.stringify(res.body);
      expect(rawJson).not.toContain(token);
      expect(rawJson).not.toContain('canary-executor-secret');
      expect(rawJson).not.toContain('canary-callback-secret');
      expect(rawJson).not.toContain('canary-npm-token');
      expect(rawJson).not.toContain('EXECUTOR_SHARED_TOKEN');
      expect(rawJson).not.toContain(fakeWorkDir);
      expect(Object.keys(res.body).sort()).toEqual([
        'activeJobs',
        'artifactBudget',
        'eventLoop',
        'nodeVersion',
        'pid',
        'platform',
        'processMemory',
        'runtime',
        'timestamp',
        'uptimeSec',
        'workDirDisk',
      ]);
    });

    it('reads real runtime state (perf_hooks, fs.statfsSync, scheduler, drain-state)', async () => {
      const tmpWorkDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'acf-telemetry-real-'),
      );
      try {
        process.env.EXECUTOR_SHARED_TOKEN = 'real-runtime-token';
        process.env.WORK_DIR = tmpWorkDir;
        incrementRunning();
        incrementRunning();
        setExecutorDraining(true, 2);

        const app = buildApp();
        const res = await request(app)
          .get('/api/telemetry/runtime')
          .set('Authorization', 'Bearer real-runtime-token');

        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body.runtime).toBe('node');
        expect(res.body.platform).toBe(process.platform);
        expect(res.body.nodeVersion).toBe(process.version);
        expect(res.body.pid).toBe(process.pid);
        expect(res.body.uptimeSec).toBeGreaterThanOrEqual(0);
        expect(res.body.processMemory.rssBytes).toBeGreaterThan(0);
        expect(res.body.processMemory.heapUsedBytes).toBeGreaterThan(0);
        expect(res.body.processMemory.heapTotalBytes).toBeGreaterThan(0);
        expect(res.body.eventLoop.lagP50Ms).toBeGreaterThanOrEqual(0);
        expect(res.body.eventLoop.lagP95Ms).toBeGreaterThanOrEqual(
          res.body.eventLoop.lagP50Ms,
        );
        expect(res.body.eventLoop.lagMaxMs).toBeGreaterThanOrEqual(
          res.body.eventLoop.lagP95Ms,
        );
        expect(res.body.activeJobs.count).toBe(2);
        expect(res.body.activeJobs.draining).toBe(true);
        expect(res.body.activeJobs.utilizationPct).toBeGreaterThan(0);
        expect(res.body.workDirDisk.available).toBe(true);
        expect(res.body.workDirDisk.totalBytes).toBeGreaterThan(0);
        expect(res.body.workDirDisk.freeBytes).toBeGreaterThanOrEqual(0);
        expect(res.body.workDirDisk.usedPct).toBeGreaterThanOrEqual(0);
        expect(res.body.workDirDisk.usedPct).toBeLessThanOrEqual(100);
        expect(res.body.artifactBudget.maxArtifactBytes).toBe(
          DEFAULT_MAX_ARTIFACT_BYTES,
        );
        expect(res.body.artifactBudget.minFreeDiskBytes).toBe(
          DEFAULT_MIN_FREE_DISK_BYTES,
        );
        expect(typeof res.body.artifactBudget.healthy).toBe('boolean');
        expect(Number.isNaN(Date.parse(res.body.timestamp))).toBe(false);
      } finally {
        fs.rmSync(tmpWorkDir, { recursive: true, force: true });
      }
    });
  });

  // -------------------------------------------------------------------------
  // Event-loop lag monitor
  // -------------------------------------------------------------------------

  describe('event-loop lag telemetry', () => {
    it('invokes unref(), enable(), reset(), and disable() on injected monitor', () => {
      const enable = jest.fn(() => true);
      const disable = jest.fn(() => true);
      const reset = jest.fn();
      const unref = jest.fn();
      const percentile = jest.fn((p: number) =>
        p === 50 ? 21_250_000 : 28_500_000,
      );

      const monitor = createEventLoopMonitor({
        resolutionMs: 20,
        factory: () => ({
          enable,
          disable,
          reset,
          unref,
          percentile,
          max: 45_750_000,
          count: 12,
        }),
      });

      expect(unref).toHaveBeenCalledTimes(1);
      expect(enable).toHaveBeenCalledTimes(1);

      expect(monitor.read()).toEqual({
        lagP50Ms: 1.25,
        lagP95Ms: 8.5,
        lagMaxMs: 25.75,
      });

      monitor.reset();
      expect(reset).toHaveBeenCalledTimes(1);

      monitor.stop();
      expect(disable).toHaveBeenCalledTimes(1);
      // Reading after stop returns safe zeroed metrics
      expect(monitor.read()).toEqual({
        lagP50Ms: 0,
        lagP95Ms: 0,
        lagMaxMs: 0,
      });
    });

    it('returns zeros when histogram has zero samples or invalid values', () => {
      expect(
        snapshotEventLoopHistogram(
          {
            enable: () => true,
            disable: () => true,
            reset: () => {},
            percentile: () => 50_000_000,
            max: 90_000_000,
            count: 0,
          },
          20,
        ),
      ).toEqual({ lagP50Ms: 0, lagP95Ms: 0, lagMaxMs: 0 });

      expect(
        snapshotEventLoopHistogram(
          {
            enable: () => true,
            disable: () => true,
            reset: () => {},
            percentile: () => Number.NaN,
            max: -100,
            count: 5,
          },
          20,
        ),
      ).toEqual({ lagP50Ms: 0, lagP95Ms: 0, lagMaxMs: 0 });
    });

    it('gracefully degrades to zeros when monitorEventLoopDelay factory throws', () => {
      const monitor = createEventLoopMonitor({
        factory: () => {
          throw new Error('unsupported perf_hooks');
        },
      });
      expect(monitor.read()).toEqual({ lagP50Ms: 0, lagP95Ms: 0, lagMaxMs: 0 });
      expect(() => monitor.reset()).not.toThrow();
      expect(() => monitor.stop()).not.toThrow();
    });

    it('samples real Node perf_hooks.monitorEventLoopDelay cleanly and stops without leak', async () => {
      const monitor = createEventLoopMonitor({ resolutionMs: 10 });
      try {
        await new Promise((resolve) => setTimeout(resolve, 45));
        const snap = monitor.read();
        expect(Number.isFinite(snap.lagP50Ms)).toBe(true);
        expect(Number.isFinite(snap.lagP95Ms)).toBe(true);
        expect(Number.isFinite(snap.lagMaxMs)).toBe(true);
        expect(snap.lagP50Ms).toBeGreaterThanOrEqual(0);
        expect(snap.lagP95Ms).toBeGreaterThanOrEqual(snap.lagP50Ms);
        expect(snap.lagMaxMs).toBeGreaterThanOrEqual(snap.lagP95Ms);
      } finally {
        monitor.stop();
      }
    });
  });

  // -------------------------------------------------------------------------
  // WorkDir disk probe & fallback
  // -------------------------------------------------------------------------

  describe('probeWorkDirDisk', () => {
    it('flags lowDiskWarning when usedPct meets diskWarnPercent', () => {
      const disk = probeWorkDirDisk('/var/work', {
        diskWarnPercent: 85,
        minFreeDiskBytes: 1024,
        statfsSync: () => ({
          bsize: 4096,
          blocks: 100_000,
          bavail: 10_000, // 90% used >= 85%
        }),
      });
      expect(disk).toEqual({
        available: true,
        totalBytes: 409_600_000,
        freeBytes: 40_960_000,
        usedPct: 90,
        lowDiskWarning: true,
      });
    });

    it('flags lowDiskWarning when freeBytes falls below minFreeDiskBytes despite low usedPct', () => {
      const disk = probeWorkDirDisk('/var/work', {
        diskWarnPercent: 90,
        minFreeDiskBytes: 256 * 1024 * 1024,
        statfsSync: () => ({
          bsize: 1024,
          blocks: 400_000, // ~390 MiB total
          bavail: 200_000, // ~195 MiB free (< 256 MiB), 50% used
        }),
      });
      expect(disk.available).toBe(true);
      expect(disk.usedPct).toBe(50);
      expect(disk.lowDiskWarning).toBe(true);
    });

    it('falls back safely when statfsSync is null, throws, or returns invalid stats', () => {
      const unavailable = {
        available: false,
        totalBytes: null,
        freeBytes: null,
        usedPct: null,
        lowDiskWarning: false,
      };

      expect(probeWorkDirDisk('/var/work', { statfsSync: null })).toEqual(
        unavailable,
      );
      expect(
        probeWorkDirDisk('/var/work', {
          statfsSync: () => {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
          },
        }),
      ).toEqual(unavailable);
      expect(
        probeWorkDirDisk('/var/work', {
          statfsSync: () => ({ bsize: 0, blocks: 1000, bavail: 500 }),
        }),
      ).toEqual(unavailable);
      expect(probeWorkDirDisk('')).toEqual(unavailable);
    });

    it('supports bigint statfs results and clamps bavail > blocks cleanly', () => {
      const disk = probeWorkDirDisk('/var/work', {
        diskWarnPercent: 90,
        minFreeDiskBytes: 1024,
        statfsSync: () => ({
          bsize: BigInt(4096),
          blocks: BigInt(1000),
          bavail: BigInt(1200),
        }),
      });
      expect(disk).toEqual({
        available: true,
        totalBytes: 4_096_000,
        freeBytes: 4_096_000,
        usedPct: 0,
        lowDiskWarning: false,
      });
    });

    it('marks artifactBudget.healthy=false when workDir disk probe is unavailable or below floor', () => {
      const unavailableTelemetry = collectRuntimeTelemetry({
        getEventLoopTelemetry: () => ({ lagP50Ms: 0, lagP95Ms: 0, lagMaxMs: 0 }),
        getWorkDir: () => '/nonexistent',
        statfsSync: null,
      });
      expect(unavailableTelemetry.workDirDisk.available).toBe(false);
      expect(unavailableTelemetry.artifactBudget.healthy).toBe(false);

      const lowSpaceTelemetry = collectRuntimeTelemetry({
        getEventLoopTelemetry: () => ({ lagP50Ms: 0, lagP95Ms: 0, lagMaxMs: 0 }),
        getWorkDir: () => '/var/work',
        getMinFreeDiskBytes: () => 500_000_000,
        statfsSync: () => ({
          bsize: 1000,
          blocks: 1_000_000,
          bavail: 100_000, // 100 MB < 500 MB floor
        }),
      });
      expect(lowSpaceTelemetry.workDirDisk.available).toBe(true);
      expect(lowSpaceTelemetry.workDirDisk.lowDiskWarning).toBe(true);
      expect(lowSpaceTelemetry.artifactBudget.healthy).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Active jobs & utilization edge cases
  // -------------------------------------------------------------------------

  describe('activeJobs utilization calculation', () => {
    it('computes rounded utilizationPct and clamps at 100% / handles zero maxConcurrency', () => {
      const third = collectRuntimeTelemetry({
        getEventLoopTelemetry: () => ({ lagP50Ms: 0, lagP95Ms: 0, lagMaxMs: 0 }),
        getActiveJobs: () => 1,
        getMaxConcurrency: () => 3,
        isDraining: () => false,
        statfsSync: null,
      });
      expect(third.activeJobs).toEqual({
        count: 1,
        maxConcurrency: 3,
        utilizationPct: 33.33,
        draining: false,
      });

      const overCap = collectRuntimeTelemetry({
        getEventLoopTelemetry: () => ({ lagP50Ms: 0, lagP95Ms: 0, lagMaxMs: 0 }),
        getActiveJobs: () => 12,
        getMaxConcurrency: () => 10,
        isDraining: () => true,
        statfsSync: null,
      });
      expect(overCap.activeJobs).toEqual({
        count: 12,
        maxConcurrency: 10,
        utilizationPct: 100,
        draining: true,
      });

      const zeroMax = collectRuntimeTelemetry({
        getEventLoopTelemetry: () => ({ lagP50Ms: 0, lagP95Ms: 0, lagMaxMs: 0 }),
        getActiveJobs: () => 2,
        getMaxConcurrency: () => 0,
        isDraining: () => false,
        statfsSync: null,
      });
      expect(zeroMax.activeJobs.utilizationPct).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // Pure evaluateArtifactDiskBudget guard
  // -------------------------------------------------------------------------

  describe('evaluateArtifactDiskBudget', () => {
    it('allows writes within maxArtifactBytes when post-write headroom >= minFreeBytes', () => {
      expect(
        evaluateArtifactDiskBudget({
          freeBytes: 1_000_000_000,
          requestedArtifactBytes: 50_000_000,
          minFreeBytes: 256_000_000,
          maxArtifactBytes: 100_000_000,
        }),
      ).toEqual({
        allowed: true,
        reason: 'ok',
        headroomBytes: 950_000_000,
      });
    });

    it('allows exact inclusive boundary on both maxArtifactBytes and minFreeBytes', () => {
      expect(
        evaluateArtifactDiskBudget({
          freeBytes: 356_000_000,
          requestedArtifactBytes: 100_000_000,
          minFreeBytes: 256_000_000,
          maxArtifactBytes: 100_000_000,
        }),
      ).toEqual({
        allowed: true,
        reason: 'ok',
        headroomBytes: 256_000_000,
      });
    });

    it('rejects when requestedArtifactBytes exceeds maxArtifactBytes', () => {
      expect(
        evaluateArtifactDiskBudget({
          freeBytes: 10_000_000_000,
          requestedArtifactBytes: 100_000_001,
          minFreeBytes: 256_000_000,
          maxArtifactBytes: 100_000_000,
        }),
      ).toEqual({
        allowed: false,
        reason: 'exceeds_max_artifact_bytes',
        headroomBytes: 9_899_999_999,
      });

      // Still rejects maxArtifactBytes violation deterministically even when freeBytes is null
      expect(
        evaluateArtifactDiskBudget({
          freeBytes: null,
          requestedArtifactBytes: 200_000_000,
          minFreeBytes: 256_000_000,
          maxArtifactBytes: 100_000_000,
        }),
      ).toEqual({
        allowed: false,
        reason: 'exceeds_max_artifact_bytes',
        headroomBytes: null,
      });
    });

    it('rejects when remaining disk headroom falls below minFreeBytes (including negative overcommit)', () => {
      expect(
        evaluateArtifactDiskBudget({
          freeBytes: 300_000_000,
          requestedArtifactBytes: 44_000_001,
          minFreeBytes: 256_000_000,
          maxArtifactBytes: 100_000_000,
        }),
      ).toEqual({
        allowed: false,
        reason: 'insufficient_disk_headroom',
        headroomBytes: 255_999_999,
      });

      expect(
        evaluateArtifactDiskBudget({
          freeBytes: 10_000_000,
          requestedArtifactBytes: 50_000_000,
          minFreeBytes: 0,
          maxArtifactBytes: 100_000_000,
        }),
      ).toEqual({
        allowed: false,
        reason: 'insufficient_disk_headroom',
        headroomBytes: -40_000_000,
      });
    });

    it('rejects when disk stats are unavailable or inputs/limits are invalid', () => {
      expect(
        evaluateArtifactDiskBudget({
          freeBytes: null,
          requestedArtifactBytes: 1024,
          minFreeBytes: 256_000_000,
          maxArtifactBytes: 100_000_000,
        }),
      ).toEqual({
        allowed: false,
        reason: 'disk_stats_unavailable',
        headroomBytes: null,
      });

      expect(
        evaluateArtifactDiskBudget({
          freeBytes: Number.NaN,
          requestedArtifactBytes: 1024,
        }),
      ).toEqual({
        allowed: false,
        reason: 'disk_stats_unavailable',
        headroomBytes: null,
      });

      expect(
        evaluateArtifactDiskBudget({
          freeBytes: 1_000_000_000,
          requestedArtifactBytes: -1,
        }),
      ).toEqual({
        allowed: false,
        reason: 'invalid_requested_bytes',
        headroomBytes: null,
      });

      expect(
        evaluateArtifactDiskBudget({
          freeBytes: 1_000_000_000,
          requestedArtifactBytes: Number.POSITIVE_INFINITY,
        }),
      ).toEqual({
        allowed: false,
        reason: 'invalid_requested_bytes',
        headroomBytes: null,
      });

      expect(
        evaluateArtifactDiskBudget({
          freeBytes: 1_000_000_000,
          requestedArtifactBytes: 1024,
          minFreeBytes: -10,
        }),
      ).toEqual({
        allowed: false,
        reason: 'invalid_budget_limits',
        headroomBytes: null,
      });

      expect(
        evaluateArtifactDiskBudget({
          freeBytes: 1_000_000_000,
          requestedArtifactBytes: 1024,
          maxArtifactBytes: 0,
        }),
      ).toEqual({
        allowed: false,
        reason: 'invalid_budget_limits',
        headroomBytes: null,
      });
    });

    it('uses canonical defaults when optional limits are omitted', () => {
      const verdict = evaluateArtifactDiskBudget({
        freeBytes: DEFAULT_MIN_FREE_DISK_BYTES + 1024,
        requestedArtifactBytes: 1024,
      });
      expect(verdict).toEqual({
        allowed: true,
        reason: 'ok',
        headroomBytes: DEFAULT_MIN_FREE_DISK_BYTES,
      });
    });
  });

  // -------------------------------------------------------------------------
  // Env resolvers
  // -------------------------------------------------------------------------

  describe('artifact budget env resolvers', () => {
    it('parses valid integer overrides and falls back safely on invalid inputs', () => {
      expect(resolveMaxArtifactBytes({})).toBe(DEFAULT_MAX_ARTIFACT_BYTES);
      expect(
        resolveMaxArtifactBytes({ EXECUTOR_ARTIFACT_MAX_BYTES: '52428800' }),
      ).toBe(52_428_800);
      expect(
        resolveMaxArtifactBytes({ EXECUTOR_ARTIFACT_MAX_BYTES: '0' }),
      ).toBe(DEFAULT_MAX_ARTIFACT_BYTES);
      expect(
        resolveMaxArtifactBytes({ EXECUTOR_ARTIFACT_MAX_BYTES: '-5' }),
      ).toBe(DEFAULT_MAX_ARTIFACT_BYTES);
      expect(
        resolveMaxArtifactBytes({ EXECUTOR_ARTIFACT_MAX_BYTES: '123mb' }),
      ).toBe(DEFAULT_MAX_ARTIFACT_BYTES);

      expect(resolveMinFreeDiskBytes({})).toBe(DEFAULT_MIN_FREE_DISK_BYTES);
      expect(
        resolveMinFreeDiskBytes({ EXECUTOR_ARTIFACT_MIN_FREE_DISK_BYTES: '0' }),
      ).toBe(0);
      expect(
        resolveMinFreeDiskBytes({
          EXECUTOR_ARTIFACT_MIN_FREE_DISK_BYTES: '536870912',
        }),
      ).toBe(536_870_912);
      expect(
        resolveMinFreeDiskBytes({ EXECUTOR_ARTIFACT_MIN_FREE_DISK_BYTES: '-1' }),
      ).toBe(DEFAULT_MIN_FREE_DISK_BYTES);
      expect(
        resolveMinFreeDiskBytes({
          EXECUTOR_ARTIFACT_MIN_FREE_DISK_BYTES: '1.5',
        }),
      ).toBe(DEFAULT_MIN_FREE_DISK_BYTES);
    });
  });
});
