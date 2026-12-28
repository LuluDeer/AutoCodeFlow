import express from 'express';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import request from 'supertest';

const mockGetCurrentAdminUrl = jest.fn<string | undefined, []>(() => undefined);
const mockAdminPost = jest.fn().mockResolvedValue({ data: {} });
const mockAdminPostLong = jest.fn().mockResolvedValue({ data: {} });
jest.mock('../admin-client', () => ({
  getCurrentAdminUrl: () => mockGetCurrentAdminUrl(),
  post: (...args: unknown[]) => mockAdminPost(...args),
  postLong: (...args: unknown[]) => mockAdminPostLong(...args),
  get: jest.fn().mockResolvedValue({ data: {} }),
  request: jest.fn().mockResolvedValue({ data: {} }),
}));

import { config } from '../config';
import { pushCallback } from '../callback';
import {
  getDrainState,
  getJobOutcomeCounters,
  isExecutorDraining,
  recordJobOutcome,
  resetDrainStateForTest,
  resetJobOutcomeCountersForTest,
} from '../drain-state';
import { HealthStatusSchema } from '../generated/protocol.schemas';
import {
  decrementRunning,
  getRunningCount,
  incrementRunning,
  startHeartbeat,
} from '../scheduler';
import {
  getPullReservedSlots,
  pullOnce,
  resetPullReservedSlotsForTest,
} from '../pull';
import { taskWorkerManager } from '../task-worker';
import {
  resetShutdownStateForTest,
  setExecutorShuttingDown,
} from '../shutdown-state';
import {
  __resetDiagnosticsCacheForTest,
  createDiagnosticsMetricsRouters,
  DiagnosticsMetricsDeps,
  escapePromHelp,
  escapePromLabelValue,
  formatPromMetricFamily,
  probeDiskStatsDefault,
  probeWorkDirWritableDefault,
  PROMETHEUS_CONTENT_TYPE,
  renderExecutorMetrics,
  resolveMetricsAuthMode,
} from './diagnostics-metrics';
import { acceptExecution, listActiveExecutionIds } from './execute';
import { healthRouter, resetCpuSampleForTest } from './health';

const AUTH_ENV_KEYS = [
  'EXECUTOR_SHARED_TOKEN',
  'EXECUTOR_SECRET',
  'EXECUTOR_ALLOW_NO_TOKEN',
  'REQUIRE_TOKEN',
  'EXECUTOR_METRICS_AUTH',
  'EXECUTOR_METRICS_TOKEN',
  'WORK_DIR',
] as const;

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Expected TCP server address');
      }
      resolve(addr.port);
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

function buildApp(deps: DiagnosticsMetricsDeps = {}) {
  const { metricsRouter, diagnosticsRouter } =
    createDiagnosticsMetricsRouters(deps);
  const app = express();
  app.use(express.json());
  app.use('/', healthRouter);
  app.use('/', metricsRouter);
  app.use('/api', diagnosticsRouter);
  return app;
}

describe('Wave 55 EXEC-NODE-1: Prometheus /metrics, /api/diagnostics & /api/drain', () => {
  const savedEnv: Partial<Record<(typeof AUTH_ENV_KEYS)[number], string>> = {};
  let savedConfigSnapshot: {
    token: string;
    adminApiUrl: string;
    adminApiUrlInternal: string;
    adminApiUrlExternal: string;
    adminApiUrls: string[];
    npmRegistryToken: string;
    executionCallbackSecret: string;
  };
  let tempDirs: string[] = [];
  let adminServer: http.Server | null = null;

  beforeEach(() => {
    for (const k of AUTH_ENV_KEYS) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    savedConfigSnapshot = {
      token: config.token,
      adminApiUrl: config.adminApiUrl,
      adminApiUrlInternal: config.adminApiUrlInternal,
      adminApiUrlExternal: config.adminApiUrlExternal,
      adminApiUrls: [...config.adminApiUrls],
      npmRegistryToken: config.npmRegistryToken,
      executionCallbackSecret: config.executionCallbackSecret,
    };
    config.token = '';
    config.adminApiUrl = 'http://127.0.0.1:1';
    config.adminApiUrlInternal = 'http://127.0.0.1:1';
    config.adminApiUrls = ['http://127.0.0.1:1'];
    mockAdminPost.mockClear();
    mockAdminPostLong.mockClear();
    resetDrainStateForTest();
    resetShutdownStateForTest();
    resetJobOutcomeCountersForTest();
    resetCpuSampleForTest();
    resetPullReservedSlotsForTest();
    __resetDiagnosticsCacheForTest();
    mockGetCurrentAdminUrl.mockReturnValue(undefined);
    while (getRunningCount() > 0) {
      decrementRunning();
    }
    tempDirs = [];
  });

  afterEach(async () => {
    if (adminServer) {
      await closeServer(adminServer);
      adminServer = null;
    }
    for (const k of AUTH_ENV_KEYS) {
      if (savedEnv[k] === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = savedEnv[k];
      }
    }
    config.token = savedConfigSnapshot.token;
    config.adminApiUrl = savedConfigSnapshot.adminApiUrl;
    config.adminApiUrlInternal = savedConfigSnapshot.adminApiUrlInternal;
    config.adminApiUrlExternal = savedConfigSnapshot.adminApiUrlExternal;
    config.adminApiUrls = savedConfigSnapshot.adminApiUrls;
    config.npmRegistryToken = savedConfigSnapshot.npmRegistryToken;
    config.executionCallbackSecret = savedConfigSnapshot.executionCallbackSecret;
    resetDrainStateForTest();
    resetShutdownStateForTest();
    resetJobOutcomeCountersForTest();
    resetPullReservedSlotsForTest();
    __resetDiagnosticsCacheForTest();
    while (getRunningCount() > 0) {
      decrementRunning();
    }
    for (const dir of tempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore cleanup errors */
      }
    }
  });

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-diag-test-'));
    tempDirs.push(dir);
    return dir;
  }

  // -------------------------------------------------------------------------
  // 1. Prometheus text exposition serializer
  // -------------------------------------------------------------------------

  describe('Prometheus 0.0.4 serializer', () => {
    it('escapes backslashes, newlines, and quotes in label values and help text', () => {
      expect(escapePromLabelValue('a\\b"c\nd')).toBe('a\\\\b\\"c\\nd');
      expect(escapePromHelp('line1\\path\nline2')).toBe(
        'line1\\\\path\\nline2',
      );

      const formatted = formatPromMetricFamily({
        name: 'acf_test_metric',
        help: 'Help with \\slash\nand newline',
        type: 'gauge',
        samples: [
          {
            labels: { runtime: 'node', detail: 'say "hi"\\ok\nnow' },
            value: 42,
          },
          {
            value: Infinity,
          },
        ],
      });

      expect(formatted).toBe(
        [
          '# HELP acf_test_metric Help with \\\\slash\\nand newline',
          '# TYPE acf_test_metric gauge',
          'acf_test_metric{runtime="node",detail="say \\"hi\\"\\\\ok\\nnow"} 42',
          'acf_test_metric +Inf',
        ].join('\n'),
      );
    });

    it('renders all required executor metric families with runtime="node" and trailing newline', () => {
      const output = renderExecutorMetrics({
        up: true,
        draining: true,
        activeJobs: 3,
        jobsTotal: { succeeded: 12, failed: 2, cancelled: 1 },
        uptimeSeconds: 123.4567,
        memoryRssBytes: 100_000_000,
        heapUsedBytes: 40_000_000,
        eventLoopLagMs: 1.2345,
        cpuUserSecondsTotal: 4.5,
        cpuSystemSecondsTotal: 0.75,
      });

      expect(output.endsWith('\n')).toBe(true);
      expect(output).toContain('# TYPE acf_executor_up gauge\nacf_executor_up{runtime="node"} 1');
      expect(output).toContain('# TYPE acf_executor_draining gauge\nacf_executor_draining{runtime="node"} 1');
      expect(output).toContain('# TYPE acf_executor_active_jobs gauge\nacf_executor_active_jobs{runtime="node"} 3');
      expect(output).toContain('acf_executor_jobs_total{runtime="node",status="succeeded"} 12');
      expect(output).toContain('acf_executor_jobs_total{runtime="node",status="failed"} 2');
      expect(output).toContain('acf_executor_jobs_total{runtime="node",status="cancelled"} 1');
      expect(output).toContain('acf_executor_process_uptime_seconds{runtime="node"} 123.457');
      expect(output).toContain('acf_executor_memory_rss_bytes{runtime="node"} 100000000');
      expect(output).toContain('acf_executor_heap_used_bytes{runtime="node"} 40000000');
      expect(output).toContain('acf_executor_event_loop_lag_ms{runtime="node"} 1.235');
      expect(output).toContain('acf_executor_cpu_user_seconds_total{runtime="node"} 4.5');
      expect(output).toContain('acf_executor_cpu_system_seconds_total{runtime="node"} 0.75');
    });
  });

  // -------------------------------------------------------------------------
  // 2. GET /metrics endpoint & auth policy
  // -------------------------------------------------------------------------

  describe('GET /metrics', () => {
    it('fails closed by default (503 when no token configured, 401 when missing/invalid bearer, 200 with valid bearer)', async () => {
      const app = buildApp();

      // No token configured -> fail-closed 503
      const noTokenRes = await request(app).get('/metrics');
      expect(noTokenRes.status).toBe(503);

      // Token configured -> 401 without header / with wrong token
      process.env.EXECUTOR_SHARED_TOKEN = 'metrics-shared-secret';
      const missingRes = await request(app).get('/metrics');
      expect(missingRes.status).toBe(401);

      const wrongRes = await request(app)
        .get('/metrics')
        .set('Authorization', 'Bearer wrong-token');
      expect(wrongRes.status).toBe(401);

      // Valid bearer -> 200 Prometheus text exposition format
      const okRes = await request(app)
        .get('/metrics')
        .set('Authorization', 'Bearer metrics-shared-secret');
      expect(okRes.status).toBe(200);
      expect(okRes.headers['content-type']).toBe(PROMETHEUS_CONTENT_TYPE);
      expect(okRes.headers['cache-control']).toBe('no-store');
      expect(okRes.text).toContain('acf_executor_up{runtime="node"} 1');
      expect(okRes.text).toContain('acf_executor_draining{runtime="node"} 0');
      expect(okRes.text).toContain('acf_executor_active_jobs{runtime="node"} 0');
      expect(okRes.text).toContain('acf_executor_memory_rss_bytes{runtime="node"} ');
      expect(okRes.text).toContain('acf_executor_heap_used_bytes{runtime="node"} ');
      expect(okRes.text).toContain('acf_executor_event_loop_lag_ms{runtime="node"} ');
      expect(okRes.text).toContain('acf_executor_cpu_user_seconds_total{runtime="node"} ');
    });

    it('honors EXECUTOR_METRICS_AUTH=none for explicit cluster-internal unauthenticated scrapes', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'shared-token';
      process.env.EXECUTOR_METRICS_AUTH = 'none';
      expect(resolveMetricsAuthMode()).toBe('none');

      const app = buildApp();
      const metricsRes = await request(app).get('/metrics');
      expect(metricsRes.status).toBe(200);
      expect(metricsRes.text).toContain('acf_executor_up{runtime="node"} 1');

      // /api/diagnostics and /api/drain MUST still require executor auth!
      const diagRes = await request(app).get('/api/diagnostics');
      expect(diagRes.status).toBe(401);
      const drainRes = await request(app).post('/api/drain').send({});
      expect(drainRes.status).toBe(401);
    });

    it('keeps unrecognized EXECUTOR_METRICS_AUTH values fail-closed', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'shared-token';
      process.env.EXECUTOR_METRICS_AUTH = 'typo-public';
      expect(resolveMetricsAuthMode()).toBe('required');

      const app = buildApp();
      const res = await request(app).get('/metrics');
      expect(res.status).toBe(401);
    });

    it('scopes EXECUTOR_METRICS_TOKEN strictly to GET /metrics (never grants /api/diagnostics or /api/drain)', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'executor-admin-token';
      process.env.EXECUTOR_METRICS_TOKEN = 'scraper-only-token';

      const app = buildApp();
      const metricsRes = await request(app)
        .get('/metrics')
        .set('Authorization', 'Bearer scraper-only-token');
      expect(metricsRes.status).toBe(200);

      const diagRes = await request(app)
        .get('/api/diagnostics')
        .set('Authorization', 'Bearer scraper-only-token');
      expect(diagRes.status).toBe(401);

      const drainRes = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer scraper-only-token')
        .send({});
      expect(drainRes.status).toBe(401);
    });

    it('reflects job outcome counters recorded via pushCallback with executionId deduplication', async () => {
      process.env.EXECUTOR_METRICS_AUTH = 'none';
      process.env.WORK_DIR = makeTempDir();

      pushCallback({ executionId: 'exec-ok-1', status: 'success' });
      // Duplicate callback for same executionId must not double-count
      pushCallback({ executionId: 'exec-ok-1', status: 'success' });
      pushCallback({
        executionId: 'exec-fail-1',
        status: 'failed',
        failureReason: 'script_error',
        errorMessage: 'exit code 1',
      });
      pushCallback({
        executionId: 'exec-kill-1',
        status: 'failed',
        failureReason: 'killed',
        errorMessage: 'killed by request',
      });
      recordJobOutcome('cancelled', 'exec-cancel-2');

      expect(getJobOutcomeCounters()).toEqual({
        succeeded: 1,
        failed: 1,
        cancelled: 2,
      });

      const app = buildApp({ getActiveJobs: () => 2 });
      const res = await request(app).get('/metrics');
      expect(res.status).toBe(200);
      expect(res.text).toContain('acf_executor_active_jobs{runtime="node"} 2');
      expect(res.text).toContain('acf_executor_jobs_total{runtime="node",status="succeeded"} 1');
      expect(res.text).toContain('acf_executor_jobs_total{runtime="node",status="failed"} 1');
      expect(res.text).toContain('acf_executor_jobs_total{runtime="node",status="cancelled"} 2');
    });
  });

  // -------------------------------------------------------------------------
  // 3. GET /api/diagnostics
  // -------------------------------------------------------------------------

  describe('GET /api/diagnostics', () => {
    it('requires executor auth and returns structured pre-flight environment diagnostics', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'diag-secret-token';
      const workDir = makeTempDir();
      process.env.WORK_DIR = workDir;

      const app = buildApp({
        getActiveJobs: () => 4,
        probeBwrap: () => ({ available: true, version: 'bubblewrap 0.9.0' }),
      });

      const unauth = await request(app).get('/api/diagnostics');
      expect(unauth.status).toBe(401);

      const res = await request(app)
        .get('/api/diagnostics')
        .set('Authorization', 'Bearer diag-secret-token');

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        runtime: 'node',
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        pid: process.pid,
        draining: false,
        shuttingDown: false,
        activeJobs: 4,
        sandbox: {
          bwrapAvailable: true,
          bwrapVersion: 'bubblewrap 0.9.0',
          workDir,
          workDirWritable: true,
        },
        config: {
          maxConcurrency: config.maxConcurrentTasks,
          timeoutCapMs:
            config.taskTimeoutSeconds > 0
              ? config.taskTimeoutSeconds * 1000
              : 0,
          metricsAuthMode: 'required',
        },
      });
      expect(typeof res.body.uptimeSec).toBe('number');
      expect(res.body.sandbox.workDirFreeBytes).toBeGreaterThan(0);
      expect(res.body.memory.rssBytes).toBeGreaterThan(0);
      expect(res.body.memory.heapUsedBytes).toBeGreaterThan(0);
      expect(res.body.memory.totalMemBytes).toBeGreaterThan(0);
      expect(res.body.memory.freeMemBytes).toBeGreaterThanOrEqual(0);
      expect(res.body.disk.totalBytes).toBeGreaterThan(0);
      expect(typeof res.body.disk.usedPercent).toBe('number');

      // Probe file must be cleaned up cleanly (zero leftover temp files)
      expect(fs.readdirSync(workDir)).toEqual([]);
    });

    it('reports workDirWritable=false and workDirFreeBytes=null for non-existent workDir', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'diag-token';
      const missingDir = path.join(os.tmpdir(), `acf-nonexistent-${Date.now()}`);
      process.env.WORK_DIR = missingDir;

      expect(probeWorkDirWritableDefault(missingDir)).toBe(false);
      expect(probeDiskStatsDefault(missingDir)).toMatchObject({
        path: missingDir,
        totalBytes: null,
        availableBytes: null,
        usedPercent: null,
      });

      const app = buildApp({
        probeBwrap: () => ({ available: false, version: null }),
      });
      const res = await request(app)
        .get('/api/diagnostics')
        .set('Authorization', 'Bearer diag-token');

      expect(res.status).toBe(200);
      expect(res.body.sandbox).toMatchObject({
        bwrapAvailable: false,
        bwrapVersion: null,
        workDirWritable: false,
        workDirFreeBytes: null,
      });
    });

    it('NEVER leaks tokens, callback secrets, or registry credentials in /api/diagnostics or /metrics', async () => {
      const canaries = [
        'CANARY_SHARED_TOKEN_98765',
        'CANARY_METRICS_TOKEN_54321',
        'CANARY_CALLBACK_SECRET_11111',
        'CANARY_NPM_TOKEN_22222',
        'CANARY_PYPI_PASSWORD_33333',
      ];
      process.env.EXECUTOR_SHARED_TOKEN = canaries[0];
      process.env.EXECUTOR_METRICS_TOKEN = canaries[1];
      config.executionCallbackSecret = canaries[2];
      config.npmRegistryToken = canaries[3];
      process.env.PYPI_REGISTRY_PASSWORD = canaries[4];

      try {
        const app = buildApp({
          probeBwrap: () => ({ available: false, version: null }),
        });

        const diagRes = await request(app)
          .get('/api/diagnostics')
          .set('Authorization', `Bearer ${canaries[0]}`);
        expect(diagRes.status).toBe(200);
        const diagRaw = JSON.stringify(diagRes.body);

        const metricsRes = await request(app)
          .get('/metrics')
          .set('Authorization', `Bearer ${canaries[0]}`);
        expect(metricsRes.status).toBe(200);

        for (const secret of canaries) {
          expect(diagRaw).not.toContain(secret);
          expect(metricsRes.text).not.toContain(secret);
        }
      } finally {
        delete process.env.PYPI_REGISTRY_PASSWORD;
      }
    });
  });

  // -------------------------------------------------------------------------
  // 4. POST /api/drain & cross-route integration
  // -------------------------------------------------------------------------

  describe('POST /api/drain & readiness/acceptance wiring', () => {
    it('requires auth and validates body fields cleanly', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'drain-token';
      const app = buildApp();

      expect((await request(app).post('/api/drain').send({})).status).toBe(401);

      const badTimeout = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-token')
        .send({ timeoutMs: -10 });
      expect(badTimeout.status).toBe(400);

      const badCancel = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-token')
        .send({ cancelDrain: 'yes' });
      expect(badCancel.status).toBe(400);
    });

    it('immediately stamps drainedAt when activeJobs === 0 and preserves it idempotently', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'drain-token';
      const app = buildApp();

      const first = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-token')
        .send({});

      expect(first.status).toBe(200);
      expect(first.body.draining).toBe(true);
      expect(first.body.activeJobs).toBe(0);
      expect(typeof first.body.drainedAt).toBe('string');

      const second = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-token')
        .send({});
      expect(second.status).toBe(200);
      expect(second.body.drainedAt).toBe(first.body.drainedAt);
    });

    it('waits up to timeoutMs for active jobs to finish, or returns timedOut=true when exceeded', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'drain-token';

      // Case 1: finishes within timeoutMs
      let simulatedActive = 2;
      const app = buildApp({
        getActiveJobs: () => simulatedActive,
        drainPollIntervalMs: 10,
      });

      setTimeout(() => {
        simulatedActive = 0;
      }, 30);

      const drainedRes = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-token')
        .send({ timeoutMs: 500 });

      expect(drainedRes.status).toBe(200);
      expect(drainedRes.body.draining).toBe(true);
      expect(drainedRes.body.activeJobs).toBe(0);
      expect(typeof drainedRes.body.drainedAt).toBe('string');
      expect(drainedRes.body.timedOut).toBeUndefined();

      // Reset and test timeout expiry
      resetDrainStateForTest();
      simulatedActive = 1;
      const timeoutRes = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-token')
        .send({ timeoutMs: 40 });

      expect(timeoutRes.status).toBe(200);
      expect(timeoutRes.body).toEqual({
        draining: true,
        activeJobs: 1,
        timedOut: true,
      });
    });

    it('stamps drainedAt when decrementRunning() drops real active job count to zero', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'drain-token';
      const app = buildApp();

      incrementRunning();
      const res = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-token')
        .send({});
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ draining: true, activeJobs: 1 });
      expect(getDrainState(1).drainedAt).toBeNull();

      decrementRunning();
      expect(getDrainState(0).drainedAt).not.toBeNull();
    });

    it('supports cancelDrain=true unless permanent shutdown is already underway (409)', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'drain-token';
      const app = buildApp();

      await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-token')
        .send({});
      expect(isExecutorDraining()).toBe(true);

      const cancelled = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-token')
        .send({ cancelDrain: true });
      expect(cancelled.status).toBe(200);
      expect(cancelled.body).toEqual({ draining: false, activeJobs: 0 });
      expect(isExecutorDraining()).toBe(false);

      // Python-parity aliases: `cancel` and `cancel_drain` booleans
      await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-token')
        .send({});
      expect(isExecutorDraining()).toBe(true);
      const cancelledShort = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-token')
        .send({ cancel: true });
      expect(cancelledShort.status).toBe(200);
      expect(cancelledShort.body).toEqual({ draining: false, activeJobs: 0 });
      expect(isExecutorDraining()).toBe(false);

      await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-token')
        .send({});
      expect(isExecutorDraining()).toBe(true);
      const cancelledSnake = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-token')
        .send({ cancel_drain: true });
      expect(cancelledSnake.status).toBe(200);
      expect(cancelledSnake.body).toEqual({ draining: false, activeJobs: 0 });
      expect(isExecutorDraining()).toBe(false);

      const badCancelShort = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-token')
        .send({ cancel: 'yes' });
      expect(badCancelShort.status).toBe(400);

      const badCancelSnake = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-token')
        .send({ cancel_drain: 1 });
      expect(badCancelSnake.status).toBe(400);

      // Permanent shutdown cannot be un-drained
      setExecutorShuttingDown(true);
      const conflict = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-token')
        .send({ cancelDrain: true });
      expect(conflict.status).toBe(409);
      expect(conflict.body.draining).toBe(true);
    });

    it('wires draining into /ready, /health/ready, /health, /metrics, and acceptExecution', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'wire-token';
      adminServer = http.createServer((_req, res) => {
        res.statusCode = 200;
        res.end('ok');
      });
      const port = await listen(adminServer);
      config.adminApiUrlInternal = `http://127.0.0.1:${port}`;
      config.adminApiUrls = [`http://127.0.0.1:${port}`];
      config.adminApiUrlExternal = '';

      const app = buildApp({
        probeBwrap: () => ({ available: false, version: null }),
      });

      // Before drain: /ready is 200 (assuming system memory < 90%) or non-drain reason,
      // /health reports draining: false, /metrics reports acf_executor_draining 0
      const healthBefore = await request(app).get('/health');
      expect(healthBefore.status).toBe(200);
      expect(healthBefore.body.draining).toBe(false);
      expect(HealthStatusSchema.safeParse(healthBefore.body).success).toBe(true);

      // Enter drain via POST /api/drain
      const drainRes = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer wire-token')
        .send({});
      expect(drainRes.status).toBe(200);
      expect(drainRes.body.draining).toBe(true);

      // /ready, /health/ready, /health/readiness all return 503 not_ready
      for (const probePath of ['/ready', '/health/ready', '/health/readiness']) {
        const probeRes = await request(app).get(probePath);
        expect(probeRes.status).toBe(503);
        expect(probeRes.body).toMatchObject({
          status: 'not_ready',
          reason: '执行器正在排空',
        });
      }

      // /health includes draining: true while still satisfying HealthStatusSchema
      const healthDuring = await request(app).get('/health');
      expect(healthDuring.status).toBe(200);
      expect(healthDuring.body.draining).toBe(true);
      expect(HealthStatusSchema.safeParse(healthDuring.body).success).toBe(true);

      // /metrics exposes acf_executor_draining{runtime="node"} 1
      const metricsDuring = await request(app)
        .get('/metrics')
        .set('Authorization', 'Bearer wire-token');
      expect(metricsDuring.status).toBe(200);
      expect(metricsDuring.text).toContain('acf_executor_draining{runtime="node"} 1');

      // acceptExecution refuses new tasks with 503 and leaves runningCount untouched
      const beforeCount = getRunningCount();
      const accepted = acceptExecution({
        executionId: 'exec-during-drain-1',
        task: { id: 'task-1', runtime: 'shell', command: 'echo hi', requirements: [] },
      });
      expect(accepted.status).toBe(503);
      expect(accepted.payload.error).toMatch(/排空/);
      expect(getRunningCount()).toBe(beforeCount);

      // Cancel drain -> metrics & health flip back to not draining
      const cancelRes = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer wire-token')
        .send({ cancelDrain: true });
      expect(cancelRes.status).toBe(200);
      expect(cancelRes.body.draining).toBe(false);

      const metricsAfter = await request(app)
        .get('/metrics')
        .set('Authorization', 'Bearer wire-token');
      expect(metricsAfter.text).toContain('acf_executor_draining{runtime="node"} 0');

      const healthAfter = await request(app).get('/health');
      expect(healthAfter.body.draining).toBe(false);
    });

    it('wires draining into heartbeat payload and pull freeSlots=0 (stops claiming new jobs)', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'drain-pull-token';
      const app = buildApp();

      // Normal mode: pull reports freeSlots > 0
      await pullOnce();
      expect(mockAdminPostLong).toHaveBeenCalled();
      expect(mockAdminPostLong.mock.calls.at(-1)?.[1]?.freeSlots).toBeGreaterThan(0);

      // Normal mode: heartbeat reports draining=false
      jest.useFakeTimers();
      const hb1 = startHeartbeat({ random: () => 0 });
      try {
        await jest.advanceTimersByTimeAsync(config.heartbeatIntervalSeconds * 1000 + 1_000);
      } finally {
        clearInterval(hb1);
        jest.useRealTimers();
      }
      expect(mockAdminPost).toHaveBeenCalled();
      expect(mockAdminPost.mock.calls.at(-1)?.[1]?.draining).toBe(false);

      // Enter drain mode via POST /api/drain
      const drainRes = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-pull-token')
        .send({});
      expect(drainRes.status).toBe(200);
      expect(drainRes.body.draining).toBe(true);

      // Pull reports freeSlots=0 and leaves runningCount at 0 (does not reserve slots)
      await pullOnce();
      expect(mockAdminPostLong.mock.calls.at(-1)?.[1]?.freeSlots).toBe(0);
      expect(getRunningCount()).toBe(0);

      // Heartbeat reports draining=true
      jest.useFakeTimers();
      const hb2 = startHeartbeat({ random: () => 0 });
      try {
        await jest.advanceTimersByTimeAsync(config.heartbeatIntervalSeconds * 1000 + 1_000);
      } finally {
        clearInterval(hb2);
        jest.useRealTimers();
      }
      expect(mockAdminPost.mock.calls.at(-1)?.[1]?.draining).toBe(true);
    });

    it('P1-6: excludes idle pull long-poll reservation from activeJobs and aborts in-flight pull on drain without false timeout', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'drain-pull-p16-token';
      const app = buildApp();

      let capturedSignal: AbortSignal | undefined;
      let pollStartedResolve: (() => void) | null = null;
      const pollStarted = new Promise<void>((resolve) => {
        pollStartedResolve = resolve;
      });

      mockAdminPostLong.mockImplementationOnce(
        (
          _url: string,
          _body: unknown,
          _timeoutMs: number,
          signal?: AbortSignal,
        ) => {
          capturedSignal = signal;
          pollStartedResolve?.();
          return new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              reject(new Error('pull aborted'));
            });
          });
        },
      );

      // Start an idle pull long-poll: reserves 1 slot while 0 real executions are running
      const inFlightPull = pullOnce();
      await pollStarted;

      expect(getPullReservedSlots()).toBe(1);
      expect(getRunningCount()).toBe(1);
      expect(listActiveExecutionIds()).toEqual([]);

      // /metrics must report acf_executor_active_jobs 0 (NOT inflated to 1)
      const metricsRes = await request(app)
        .get('/metrics')
        .set('Authorization', 'Bearer drain-pull-p16-token');
      expect(metricsRes.status).toBe(200);
      expect(metricsRes.text).toContain('acf_executor_active_jobs{runtime="node"} 0');

      // POST /api/drain { timeoutMs: 200 } must resolve immediately with activeJobs: 0,
      // no timedOut, and must abort the idle in-flight pull long-poll promptly
      const startedAt = Date.now();
      const drainRes = await request(app)
        .post('/api/drain')
        .set('Authorization', 'Bearer drain-pull-p16-token')
        .send({ timeoutMs: 200 });
      const elapsedMs = Date.now() - startedAt;

      expect(drainRes.status).toBe(200);
      expect(drainRes.body.draining).toBe(true);
      expect(drainRes.body.activeJobs).toBe(0);
      expect(drainRes.body.timedOut).toBeUndefined();
      expect(typeof drainRes.body.drainedAt).toBe('string');
      expect(elapsedMs).toBeLessThan(150);
      expect(capturedSignal?.aborted).toBe(true);

      await inFlightPull;
      expect(getPullReservedSlots()).toBe(0);
      expect(getRunningCount()).toBe(0);
    });

    it('P2-2: stamps drainedAt immediately upon real execution release without polling /api/diagnostics', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'drain-release-p22-token';
      process.env.WORK_DIR = makeTempDir();
      const app = buildApp();

      let capturedOnComplete: (() => void) | null = null;
      let executeInvokedResolve: (() => void) | null = null;
      const executeInvoked = new Promise<void>((resolve) => {
        executeInvokedResolve = resolve;
      });
      const executeSpy = jest
        .spyOn(taskWorkerManager, 'execute')
        .mockImplementation(
          async (
            _taskId,
            _executionId,
            _placeholder,
            _params,
            onComplete,
          ) => {
            capturedOnComplete = onComplete ?? null;
            executeInvokedResolve?.();
          },
        );

      try {
        const accepted = acceptExecution({
          executionId: 'exec-p22-release-1',
          task: {
            id: 'task-p22-1',
            runtime: 'shell',
            command: 'echo ok',
            requirements: [],
          },
        });
        expect(accepted.status).toBe(200);
        await executeInvoked;
        expect(capturedOnComplete).not.toBeNull();
        expect(getRunningCount()).toBe(1);
        expect(listActiveExecutionIds()).toContain('exec-p22-release-1');

        // Async drain (no timeoutMs): activeJobs=1 so drainedAt is not stamped yet
        const drainRes = await request(app)
          .post('/api/drain')
          .set('Authorization', 'Bearer drain-release-p22-token')
          .send({});
        expect(drainRes.status).toBe(200);
        expect(drainRes.body).toEqual({ draining: true, activeJobs: 1 });
        // Read state WITHOUT passing activeJobs argument and WITHOUT calling /api/diagnostics
        expect(getDrainState().drainedAt).toBeNull();

        // Trigger real execution completion (`createExecutionEntry().release()`)
        capturedOnComplete!();

        expect(getRunningCount()).toBe(0);
        expect(listActiveExecutionIds()).not.toContain('exec-p22-release-1');
        // drainedAt MUST already be stamped immediately upon release!
        expect(getDrainState().drainedAt).not.toBeNull();
      } finally {
        executeSpy.mockRestore();
      }
    });
  });
});
