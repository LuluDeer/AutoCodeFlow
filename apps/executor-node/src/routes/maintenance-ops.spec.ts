import express from 'express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import request from 'supertest';

const mockGetCurrentAdminUrl = jest.fn<string | undefined, []>(() => undefined);
jest.mock('../admin-client', () => ({
  getCurrentAdminUrl: () => mockGetCurrentAdminUrl(),
  post: jest.fn().mockResolvedValue({ data: {} }),
  postLong: jest.fn().mockResolvedValue({ data: {} }),
  get: jest.fn().mockResolvedValue({ data: {} }),
  request: jest.fn().mockResolvedValue({ data: {} }),
}));

// Keep verifyToken fast and completely offline (no outbound HTTP retries).
jest.mock('../admin-http-agent', () => ({
  sharedAxios: {
    post: jest.fn().mockRejectedValue({ response: { status: 404 } }),
    get: jest.fn().mockRejectedValue({ response: { status: 404 } }),
  },
  DEFAULT_TIMEOUT_MS: 1_000,
  RETRY_BACKOFF_MS: 1,
  MIN_ATTEMPTS: 1,
  httpStatusOf: (err: unknown) =>
    (err as { response?: { status?: number } } | undefined)?.response?.status,
  isTransientServerError: () => false,
}));

import { config, EXECUTOR_VERSION, PROTOCOL_VERSION } from '../config';
import { configRouter } from './config';
import {
  buildEffectiveConfigSnapshot,
  createMaintenanceOpsRouter,
  extractSafeOrigin,
  MaintenanceOpsDeps,
  measureEntryBytesNoFollow,
  PROTECTED_GC_ENTRY_NAMES,
} from './maintenance-ops';

const MANAGED_ENV_KEYS = [
  'EXECUTOR_SHARED_TOKEN',
  'EXECUTOR_SECRET',
  'EXECUTOR_ALLOW_NO_TOKEN',
  'REQUIRE_TOKEN',
  'EXECUTOR_METRICS_AUTH',
  'EXECUTOR_METRICS_TOKEN',
  'ADMIN_API_TOKEN',
  'EXECUTION_CALLBACK_SECRET',
  'ADMIN_API_URL',
  'ADMIN_API_URL_INTERNAL',
  'ADMIN_API_URL_EXTERNAL',
  'ADMIN_API_URLS',
  'WORK_DIR',
  'MAX_CONCURRENT_TASKS',
  'TASK_TIMEOUT_SECONDS',
  'TASK_SANDBOX',
  'EXECUTOR_PULL_MODE',
  'LOG_RETENTION_DAYS',
  'LOG_FLUSH_MAX_ROUNDS',
  'LOG_FLUSH_TIME_BUDGET_MS',
  'LOG_FLUSH_SHUTDOWN_TIMEOUT_MS',
  'NPM_REGISTRY_TOKEN',
  'NPM_REGISTRY_PASS',
  'PYPI_REGISTRY_PASSWORD',
  'OPENAI_API_KEY',
  'SIGNING_SECRET',
  'SUPER_SECRET_CANARY_KEY',
] as const;

function buildApp(deps: MaintenanceOpsDeps = {}) {
  const app = express();
  app.use(express.json());
  app.use('/api', createMaintenanceOpsRouter(deps));
  return app;
}

describe('Wave 56 EXEC-NODE-1: GET /api/config/effective & POST /api/gc-workdir', () => {
  const savedEnv: Partial<Record<(typeof MANAGED_ENV_KEYS)[number], string>> = {};
  let savedConfig: {
    token: string;
    maxConcurrentTasks: number;
    taskTimeoutSeconds: number;
    taskSandbox: string;
    pullMode: boolean;
    logRetentionDays: number;
    logFlushMaxRounds: number;
    logFlushTimeBudgetMs: number;
    logFlushShutdownTimeoutMs: number;
    adminApiUrl: string;
    adminApiUrlInternal: string;
    adminApiUrlExternal: string;
    adminApiUrls: string[];
    executionCallbackSecret: string;
    executorTokenHash: string;
    npmRegistryToken: string;
    npmRegistryPass: string;
  };
  let tempDirs: string[] = [];

  beforeEach(() => {
    for (const key of MANAGED_ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    savedConfig = {
      token: config.token,
      maxConcurrentTasks: config.maxConcurrentTasks,
      taskTimeoutSeconds: config.taskTimeoutSeconds,
      taskSandbox: config.taskSandbox,
      pullMode: config.pullMode,
      logRetentionDays: config.logRetentionDays,
      logFlushMaxRounds: config.logFlushMaxRounds,
      logFlushTimeBudgetMs: config.logFlushTimeBudgetMs,
      logFlushShutdownTimeoutMs: config.logFlushShutdownTimeoutMs,
      adminApiUrl: config.adminApiUrl,
      adminApiUrlInternal: config.adminApiUrlInternal,
      adminApiUrlExternal: config.adminApiUrlExternal,
      adminApiUrls: [...config.adminApiUrls],
      executionCallbackSecret: config.executionCallbackSecret,
      executorTokenHash: config.executorTokenHash,
      npmRegistryToken: config.npmRegistryToken,
      npmRegistryPass: config.npmRegistryPass,
    };

    // Reset config fields to clean defaults for deterministic assertions
    config.token = '';
    config.maxConcurrentTasks = 10;
    config.taskTimeoutSeconds = 300;
    config.taskSandbox = '';
    config.pullMode = false;
    config.logRetentionDays = 7;
    config.logFlushMaxRounds = 8;
    config.logFlushTimeBudgetMs = 2_000;
    config.logFlushShutdownTimeoutMs = 5_000;
    config.adminApiUrl = 'http://admin-api:3105';
    config.adminApiUrlInternal = 'http://admin-api:3105';
    config.adminApiUrlExternal = '';
    config.adminApiUrls = ['http://admin-api:3105'];
    config.executionCallbackSecret = '';
    config.executorTokenHash = '';
    config.npmRegistryToken = '';
    config.npmRegistryPass = '';

    mockGetCurrentAdminUrl.mockReturnValue(undefined);
    tempDirs = [];
  });

  afterEach(() => {
    for (const key of MANAGED_ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    config.token = savedConfig.token;
    config.maxConcurrentTasks = savedConfig.maxConcurrentTasks;
    config.taskTimeoutSeconds = savedConfig.taskTimeoutSeconds;
    config.taskSandbox = savedConfig.taskSandbox;
    config.pullMode = savedConfig.pullMode;
    config.logRetentionDays = savedConfig.logRetentionDays;
    config.logFlushMaxRounds = savedConfig.logFlushMaxRounds;
    config.logFlushTimeBudgetMs = savedConfig.logFlushTimeBudgetMs;
    config.logFlushShutdownTimeoutMs = savedConfig.logFlushShutdownTimeoutMs;
    config.adminApiUrl = savedConfig.adminApiUrl;
    config.adminApiUrlInternal = savedConfig.adminApiUrlInternal;
    config.adminApiUrlExternal = savedConfig.adminApiUrlExternal;
    config.adminApiUrls = savedConfig.adminApiUrls;
    config.executionCallbackSecret = savedConfig.executionCallbackSecret;
    config.executorTokenHash = savedConfig.executorTokenHash;
    config.npmRegistryToken = savedConfig.npmRegistryToken;
    config.npmRegistryPass = savedConfig.npmRegistryPass;

    for (const dir of tempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore cleanup errors */
      }
    }
  });

  function makeTempDir(prefix = 'acf-maint-test-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function backdate(targetPath: string, ageHours: number, nowMs: number): void {
    const ts = new Date(nowMs - ageHours * 3_600_000);
    fs.utimesSync(targetPath, ts, ts);
  }

  // -------------------------------------------------------------------------
  // 1. Origin-only sanitizer helper
  // -------------------------------------------------------------------------

  describe('extractSafeOrigin', () => {
    it('strips userinfo, path, query string, and fragment from http(s) URLs', () => {
      expect(
        extractSafeOrigin(
          'https://svc-user:TOP_SECRET_PASS@admin.corp.example:8443/api/v1/internal?token=SECRET_QS#SECRET_HASH',
        ),
      ).toBe('https://admin.corp.example:8443');
      expect(extractSafeOrigin('http://admin-api:3105/api')).toBe(
        'http://admin-api:3105',
      );
      expect(extractSafeOrigin('https://admin.example.com:443/api')).toBe(
        'https://admin.example.com',
      );
    });

    it('rejects non-http(s) schemes and malformed URLs without echoing raw input', () => {
      expect(extractSafeOrigin('ftp://user:SECRET@files.example.com/dir')).toBeNull();
      expect(extractSafeOrigin('file:///etc/passwd')).toBeNull();
      expect(extractSafeOrigin('not-a-valid-url-CANARY_RAW_SECRET')).toBeNull();
      expect(extractSafeOrigin('   ')).toBeNull();
      expect(extractSafeOrigin(undefined)).toBeNull();
      expect(extractSafeOrigin(null)).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // 2. GET /api/config/effective
  // -------------------------------------------------------------------------

  describe('GET /api/config/effective', () => {
    it('enforces verifyToken authentication (503 fail-closed when unconfigured, 401 on bad/missing token)', async () => {
      const app = buildApp();

      // Fail-closed when no token is configured and EXECUTOR_ALLOW_NO_TOKEN is unset
      const failClosed = await request(app).get('/api/config/effective');
      expect(failClosed.status).toBe(503);

      // With token configured: missing or wrong bearer token -> 401
      process.env.EXECUTOR_SHARED_TOKEN = 'maint-valid-token';
      const missingAuth = await request(app).get('/api/config/effective');
      expect(missingAuth.status).toBe(401);

      const wrongAuth = await request(app)
        .get('/api/config/effective')
        .set('Authorization', 'Bearer wrong-token');
      expect(wrongAuth.status).toBe(401);

      // Valid bearer token -> 200 with no-store cache header
      const ok = await request(app)
        .get('/api/config/effective')
        .set('Authorization', 'Bearer maint-valid-token');
      expect(ok.status).toBe(200);
      expect(ok.headers['cache-control']).toBe('no-store');
    });

    it('returns allowlisted effective runtime config with accurate default, env, and runtime_override provenance', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'provenance-token';
      const workDir = makeTempDir();
      process.env.WORK_DIR = workDir;
      process.env.EXECUTOR_METRICS_AUTH = 'none';
      process.env.MAX_CONCURRENT_TASKS = '25';
      config.maxConcurrentTasks = 25;

      // Simulate hot-reload runtime overrides on timeoutCapMs and adminApiOrigin
      config.taskTimeoutSeconds = 900; // TASK_TIMEOUT_SECONDS unset (default 300) -> runtime_override
      config.taskSandbox = 'bwrap'; // TASK_SANDBOX unset -> runtime_override
      config.pullMode = true; // EXECUTOR_PULL_MODE unset -> runtime_override
      mockGetCurrentAdminUrl.mockReturnValue('https://override-admin.example.com:9443/api/v2');

      const fixedNow = Date.UTC(2026, 11, 27, 4, 0, 0);
      const app = buildApp({ now: () => fixedNow });

      const res = await request(app)
        .get('/api/config/effective')
        .set('Authorization', 'Bearer provenance-token');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        runtime: 'node',
        executorVersion: EXECUTOR_VERSION,
        protocolVersion: PROTOCOL_VERSION,
        workDir,
        maxConcurrency: 25,
        timeoutCapMs: 900_000,
        taskSandbox: 'bwrap',
        pullMode: true,
        metricsAuthMode: 'none',
        logLimits: {
          retentionDays: 7,
          flushMaxRounds: 8,
          flushTimeBudgetMs: 2_000,
          flushShutdownTimeoutMs: 5_000,
          maxPageLines: 2_000,
          maxBufferedBytes: 8 * 1024 * 1024,
        },
        hasExecutorToken: true,
        hasAdminApiToken: false,
        adminApiOrigin: 'https://override-admin.example.com:9443',
        sources: {
          workDir: 'env',
          maxConcurrency: 'env',
          timeoutCapMs: 'runtime_override',
          taskSandbox: 'runtime_override',
          pullMode: 'runtime_override',
          metricsAuthMode: 'env',
          logLimits: {
            retentionDays: 'default',
            flushMaxRounds: 'default',
            flushTimeBudgetMs: 'default',
            flushShutdownTimeoutMs: 'default',
          },
          adminApiOrigin: 'runtime_override',
          hasExecutorToken: 'env',
          hasAdminApiToken: 'default',
        },
        timestamp: new Date(fixedNow).toISOString(),
      });
    });

    it('reports default provenance cleanly when config matches defaults with no env overrides', () => {
      const snapshot = buildEffectiveConfigSnapshot({
        env: {},
        getCurrentAdminUrl: () => undefined,
        now: () => Date.UTC(2026, 11, 27, 5, 0, 0),
      });

      expect(snapshot.runtime).toBe('node');
      expect(snapshot.workDir).toBe('/tmp/autocodeflow/tasks');
      expect(snapshot.maxConcurrency).toBe(10);
      expect(snapshot.timeoutCapMs).toBe(300_000);
      expect(snapshot.taskSandbox).toBe('none');
      expect(snapshot.pullMode).toBe(false);
      expect(snapshot.metricsAuthMode).toBe('required');
      expect(snapshot.hasExecutorToken).toBe(false);
      expect(snapshot.hasAdminApiToken).toBe(false);
      expect(snapshot.adminApiOrigin).toBe('http://admin-api:3105');
      expect(snapshot.sources).toEqual({
        workDir: 'default',
        maxConcurrency: 'default',
        timeoutCapMs: 'default',
        taskSandbox: 'default',
        pullMode: 'default',
        metricsAuthMode: 'default',
        logLimits: {
          retentionDays: 'default',
          flushMaxRounds: 'default',
          flushTimeBudgetMs: 'default',
          flushShutdownTimeoutMs: 'default',
        },
        adminApiOrigin: 'default',
        hasExecutorToken: 'default',
        hasAdminApiToken: 'default',
      });
    });

    it('NEVER echoes any canary token, API key, signing secret, URL userinfo/path/query, or raw process.env dump', async () => {
      const canaries = {
        sharedToken: 'CANARY_SHARED_TOKEN_a1b2c3d4',
        execSecret: 'CANARY_EXECUTOR_SECRET_e5f6g7h8',
        metricsToken: 'CANARY_METRICS_TOKEN_i9j0k1l2',
        adminApiToken: 'CANARY_ADMIN_API_TOKEN_m3n4o5p6',
        callbackSecret: 'CANARY_CALLBACK_HMAC_q7r8s9t0',
        tokenHash: 'CANARY_TOKEN_HASH_u1v2w3x4',
        npmToken: 'CANARY_NPM_TOKEN_y5z6a7b8',
        npmPass: 'CANARY_NPM_PASS_c9d0e1f2',
        pypiPass: 'CANARY_PYPI_PASS_g3h4i5j6',
        openaiKey: 'CANARY_OPENAI_KEY_sk_k7l8m9n0',
        signingSecret: 'CANARY_SIGNING_SECRET_o1p2q3r4',
        randomEnvSecret: 'CANARY_RANDOM_ENV_s5t6u7v8',
        urlUser: 'CANARY_URL_USER_w9x0',
        urlPass: 'CANARY_URL_PASS_y1z2',
        urlPath: 'CANARY_SECRET_PATH_a3b4',
        urlQuery: 'CANARY_QUERY_TOKEN_c5d6',
        urlFragment: 'CANARY_FRAGMENT_e7f8',
      };

      process.env.EXECUTOR_SHARED_TOKEN = canaries.sharedToken;
      process.env.EXECUTOR_SECRET = canaries.execSecret;
      process.env.EXECUTOR_METRICS_TOKEN = canaries.metricsToken;
      process.env.ADMIN_API_TOKEN = canaries.adminApiToken;
      process.env.EXECUTION_CALLBACK_SECRET = canaries.callbackSecret;
      process.env.NPM_REGISTRY_TOKEN = canaries.npmToken;
      process.env.NPM_REGISTRY_PASS = canaries.npmPass;
      process.env.PYPI_REGISTRY_PASSWORD = canaries.pypiPass;
      process.env.OPENAI_API_KEY = canaries.openaiKey;
      process.env.SIGNING_SECRET = canaries.signingSecret;
      process.env.SUPER_SECRET_CANARY_KEY = canaries.randomEnvSecret;

      config.token = canaries.sharedToken;
      config.executionCallbackSecret = canaries.callbackSecret;
      config.executorTokenHash = canaries.tokenHash;
      config.npmRegistryToken = canaries.npmToken;
      config.npmRegistryPass = canaries.npmPass;

      const poisonedAdminUrl = `https://${canaries.urlUser}:${canaries.urlPass}@admin.secure.internal:8443/api/${canaries.urlPath}?access_token=${canaries.urlQuery}#${canaries.urlFragment}`;
      process.env.ADMIN_API_URL = poisonedAdminUrl;
      config.adminApiUrl = poisonedAdminUrl;
      config.adminApiUrls = [poisonedAdminUrl];
      mockGetCurrentAdminUrl.mockReturnValue(poisonedAdminUrl);

      const app = buildApp();
      const res = await request(app)
        .get('/api/config/effective')
        .set('Authorization', `Bearer ${canaries.sharedToken}`);

      expect(res.status).toBe(200);
      expect(res.body.hasExecutorToken).toBe(true);
      expect(res.body.hasAdminApiToken).toBe(true);
      expect(res.body.adminApiOrigin).toBe('https://admin.secure.internal:8443');
      expect(res.body.sources.adminApiOrigin).toBe('env');
      expect(res.body.sources.hasAdminApiToken).toBe('env');

      // Explicit allowlist check: no unexpected top-level keys (e.g. env, secrets, tokens)
      expect(Object.keys(res.body).sort()).toEqual([
        'adminApiOrigin',
        'executorVersion',
        'hasAdminApiToken',
        'hasExecutorToken',
        'logLimits',
        'maxConcurrency',
        'metricsAuthMode',
        'protocolVersion',
        'pullMode',
        'runtime',
        'sources',
        'taskSandbox',
        'timeoutCapMs',
        'timestamp',
        'workDir',
      ]);

      const serialized = JSON.stringify(res.body);
      for (const [label, secret] of Object.entries(canaries)) {
        expect({ label, leaked: serialized.includes(secret) }).toEqual({
          label,
          leaked: false,
        });
      }
      expect(serialized).not.toContain('SUPER_SECRET_CANARY_KEY');
      expect(serialized).not.toContain('OPENAI_API_KEY');
    });

    it('reflects real POST /api/config/reload mutations as runtime_override provenance', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'reload-provenance-token';
      const app = express();
      app.use(express.json());
      app.use('/api', configRouter);
      app.use('/api', createMaintenanceOpsRouter());

      const authHeader = 'Bearer reload-provenance-token';

      const before = await request(app)
        .get('/api/config/effective')
        .set('Authorization', authHeader);
      expect(before.status).toBe(200);
      expect(before.body.maxConcurrency).toBe(10);
      expect(before.body.sources.maxConcurrency).toBe('default');
      expect(before.body.timeoutCapMs).toBe(300_000);
      expect(before.body.sources.timeoutCapMs).toBe('default');

      const reload = await request(app)
        .post('/api/config/reload')
        .set('Authorization', authHeader)
        .send({ maxConcurrentTasks: 32, taskTimeoutSeconds: 600 });
      expect(reload.status).toBe(200);
      expect(reload.body.success).toBe(true);

      const after = await request(app)
        .get('/api/config/effective')
        .set('Authorization', authHeader);
      expect(after.status).toBe(200);
      expect(after.body.maxConcurrency).toBe(32);
      expect(after.body.sources.maxConcurrency).toBe('runtime_override');
      expect(after.body.timeoutCapMs).toBe(600_000);
      expect(after.body.sources.timeoutCapMs).toBe('runtime_override');
    });
  });

  // -------------------------------------------------------------------------
  // 3. POST /api/gc-workdir
  // -------------------------------------------------------------------------

  describe('POST /api/gc-workdir', () => {
    it('enforces verifyToken authentication and validates request parameters', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'gc-auth-token';
      const workDir = makeTempDir();
      process.env.WORK_DIR = workDir;
      const app = buildApp({ getActiveExecutionIds: () => [] });

      expect((await request(app).post('/api/gc-workdir').send({})).status).toBe(
        401,
      );
      expect(
        (
          await request(app)
            .post('/api/gc-workdir')
            .set('Authorization', 'Bearer wrong')
            .send({})
        ).status,
      ).toBe(401);

      const authHeader = 'Bearer gc-auth-token';

      // Invalid parameter types and out-of-range bounds
      expect(
        (
          await request(app)
            .post('/api/gc-workdir')
            .set('Authorization', authHeader)
            .send({ dryRun: 'false' })
        ).status,
      ).toBe(400);

      for (const badAge of [0, 0.5, -1, 721, '24', null]) {
        expect(
          (
            await request(app)
              .post('/api/gc-workdir')
              .set('Authorization', authHeader)
              .send({ maxAgeHours: badAge })
          ).status,
        ).toBe(400);
      }

      for (const badMax of [0, -5, 501, 1.5, '10', null]) {
        expect(
          (
            await request(app)
              .post('/api/gc-workdir')
              .set('Authorization', authHeader)
              .send({ maxDeleteCount: badMax })
          ).status,
        ).toBe(400);
      }

      // Disallowed path-override keys in request body
      for (const key of ['workDir', 'path', 'subdir', 'targetDir']) {
        const res = await request(app)
          .post('/api/gc-workdir')
          .set('Authorization', authHeader)
          .send({ [key]: '../etc' });
        expect(res.status).toBe(400);
      }
    });

    it('defaults to dryRun=true, computes reclaimableBytes without deleting anything', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'gc-token';
      const workDir = makeTempDir();
      process.env.WORK_DIR = workDir;
      const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);

      const staleDir = path.join(workDir, 'exec-stale-dry');
      fs.mkdirSync(staleDir);
      const payload = Buffer.alloc(1024, 'a');
      fs.writeFileSync(path.join(staleDir, 'artifact.bin'), payload);
      backdate(staleDir, 48, nowMs);

      const app = buildApp({
        getActiveExecutionIds: () => [],
        now: () => nowMs,
      });

      // Empty body defaults to dryRun=true, maxAgeHours=24, maxDeleteCount=100
      const res = await request(app)
        .post('/api/gc-workdir')
        .set('Authorization', 'Bearer gc-token')
        .send({});

      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.dryRun).toBe(true);
      expect(res.body.maxAgeHours).toBe(24);
      expect(res.body.maxDeleteCount).toBe(100);
      expect(res.body.deletedCount).toBe(0);
      expect(res.body.reclaimableBytes).toBe(1024);
      expect(res.body.reclaimedBytes).toBe(0);
      expect(res.body.candidates).toHaveLength(1);
      expect(res.body.candidates[0]).toMatchObject({
        name: 'exec-stale-dry',
        kind: 'directory',
        bytes: 1024,
        eligible: true,
        deleted: false,
        skippedReason: null,
      });

      // Nothing deleted in dryRun
      expect(fs.existsSync(staleDir)).toBe(true);
      expect(fs.existsSync(path.join(staleDir, 'artifact.bin'))).toBe(true);
    });

    it('enforces all strict safety invariants: symlinks, live active IDs, meta status=running, meta root dir, protected dirs, and young files', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'gc-safety-token';
      const workDir = makeTempDir('acf-gc-work-');
      const outsideDir = makeTempDir('acf-gc-outside-');
      const outsideNestedTarget = makeTempDir('acf-gc-nested-outside-');
      process.env.WORK_DIR = workDir;
      const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);

      // Outside victim files that MUST NEVER be touched or counted
      const outsideSecretFile = path.join(outsideDir, 'precious.txt');
      fs.writeFileSync(outsideSecretFile, Buffer.alloc(4096, 'x'));
      backdate(outsideDir, 96, nowMs);

      const outsideNestedFile = path.join(outsideNestedTarget, 'untouched.txt');
      fs.writeFileSync(outsideNestedFile, Buffer.alloc(8192, 'y'));

      // 1. Protected infrastructure dirs (backdated 72h -> MUST NEVER be deleted)
      const metaDir = path.join(workDir, 'meta');
      const logsDir = path.join(workDir, 'logs');
      const gitCacheDir = path.join(workDir, '.git_cache');
      const claimLedgerDir = path.join(workDir, '.claim-ledger');
      for (const dir of [metaDir, logsDir, gitCacheDir, claimLedgerDir]) {
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, 'keep.txt'), 'keep');
      }

      // 2. Top-level symlink pointing outside workDir AND a dangling symlink -> MUST skip both with skippedReason='symlink'
      const topSymlink = path.join(workDir, 'exec-evil-symlink');
      fs.symlinkSync(outsideDir, topSymlink);
      const danglingSymlink = path.join(workDir, 'exec-dangling-symlink');
      fs.symlinkSync(path.join(outsideDir, 'does-not-exist'), danglingSymlink);

      // 3. Live active execution (even backdated 72h) -> MUST NEVER delete
      const liveActiveDir = path.join(workDir, 'exec-live-active');
      fs.mkdirSync(liveActiveDir);
      fs.writeFileSync(path.join(liveActiveDir, 'run.log'), 'running');
      backdate(liveActiveDir, 72, nowMs);

      // 4. Execution marked status='running' in meta/<id>.json (even backdated 72h) -> MUST NEVER delete
      const metaRunningDir = path.join(workDir, 'exec-meta-running');
      fs.mkdirSync(metaRunningDir);
      fs.writeFileSync(path.join(metaRunningDir, 'work.dat'), 'in-progress');
      fs.writeFileSync(
        path.join(metaDir, 'exec-meta-running.json'),
        JSON.stringify({ executionId: 'exec-meta-running', status: 'running' }),
      );
      backdate(metaRunningDir, 72, nowMs);

      // 5. Young entry (2h old < 24h) -> MUST NEVER delete
      const youngDir = path.join(workDir, 'exec-young');
      fs.mkdirSync(youngDir);
      fs.writeFileSync(path.join(youngDir, 'fresh.txt'), 'new');
      backdate(youngDir, 2, nowMs);

      // 6. Stale completed entry with meta status='success' AND a nested symlink pointing outside
      const staleCompletedDir = path.join(workDir, 'exec-stale-completed');
      fs.mkdirSync(staleCompletedDir);
      fs.writeFileSync(
        path.join(staleCompletedDir, 'output.txt'),
        Buffer.alloc(512, 'z'),
      );
      fs.symlinkSync(
        outsideNestedTarget,
        path.join(staleCompletedDir, 'nested-escape-link'),
      );
      fs.writeFileSync(
        path.join(metaDir, 'exec-stale-completed.json'),
        JSON.stringify({ executionId: 'exec-stale-completed', status: 'success' }),
      );
      backdate(staleCompletedDir, 48, nowMs);

      // 7. Stale stray regular file + corrupt meta JSON (must not crash GC)
      const staleStrayFile = path.join(workDir, 'exec-stray-file.tmp');
      fs.writeFileSync(staleStrayFile, Buffer.alloc(128, 'f'));
      fs.writeFileSync(
        path.join(metaDir, 'exec-stray-file.tmp.json'),
        '{not-valid-json',
      );
      backdate(staleStrayFile, 48, nowMs);

      // Backdate protected dirs AFTER writing their contents
      for (const dir of [metaDir, logsDir, gitCacheDir, claimLedgerDir]) {
        backdate(dir, 72, nowMs);
      }

      // Verify nested symlink size is NOT counted
      expect(measureEntryBytesNoFollow(staleCompletedDir)).toBe(512);

      const app = buildApp({
        getActiveExecutionIds: () => ['exec-live-active'],
        now: () => nowMs,
      });

      // Execute actual GC (dryRun: false)
      const res = await request(app)
        .post('/api/gc-workdir')
        .set('Authorization', 'Bearer gc-safety-token')
        .send({ dryRun: false, maxAgeHours: 24, maxDeleteCount: 100 });

      expect(res.status).toBe(200);
      expect(res.body.dryRun).toBe(false);
      expect(res.body.deletedCount).toBe(2);
      expect(res.body.reclaimableBytes).toBe(640);
      expect(res.body.reclaimedBytes).toBe(640);
      expect(res.body.skippedActiveCount).toBe(2);
      expect(res.body.skippedSymlinkCount).toBe(2);
      expect(res.body.skippedProtectedCount).toBe(4);
      expect(res.body.skippedTooNewCount).toBe(1);

      const byName = new Map<string, any>(
        (res.body.candidates as Array<{ name: string }>).map((c) => [c.name, c]),
      );

      expect(byName.get('exec-stale-completed')).toMatchObject({
        eligible: true,
        deleted: true,
        bytes: 512,
        metaStatus: 'success',
        skippedReason: null,
      });
      expect(byName.get('exec-stray-file.tmp')).toMatchObject({
        kind: 'file',
        eligible: true,
        deleted: true,
        bytes: 128,
        skippedReason: null,
      });
      expect(byName.get('exec-evil-symlink')).toMatchObject({
        kind: 'symlink',
        bytes: 0,
        eligible: false,
        deleted: false,
        skippedReason: 'symlink',
      });
      expect(byName.get('exec-dangling-symlink')).toMatchObject({
        kind: 'symlink',
        bytes: 0,
        eligible: false,
        deleted: false,
        skippedReason: 'symlink',
      });
      expect(byName.get('exec-live-active')).toMatchObject({
        eligible: false,
        deleted: false,
        activeSource: 'live',
        skippedReason: 'active',
      });
      expect(byName.get('exec-meta-running')).toMatchObject({
        eligible: false,
        deleted: false,
        metaStatus: 'running',
        activeSource: 'meta',
        skippedReason: 'active',
      });

      // Disk state assertions
      expect(fs.existsSync(staleCompletedDir)).toBe(false);
      expect(fs.existsSync(staleStrayFile)).toBe(false);
      expect(fs.lstatSync(topSymlink).isSymbolicLink()).toBe(true);
      expect(fs.lstatSync(danglingSymlink).isSymbolicLink()).toBe(true);
      expect(fs.existsSync(outsideSecretFile)).toBe(true);
      expect(fs.existsSync(outsideNestedFile)).toBe(true);
      expect(fs.existsSync(liveActiveDir)).toBe(true);
      expect(fs.existsSync(metaRunningDir)).toBe(true);
      expect(fs.existsSync(youngDir)).toBe(true);
      expect(fs.existsSync(metaDir)).toBe(true);
      expect(fs.existsSync(logsDir)).toBe(true);
      expect(fs.existsSync(gitCacheDir)).toBe(true);
      expect(fs.existsSync(claimLedgerDir)).toBe(true);
      expect(PROTECTED_GC_ENTRY_NAMES.has('meta')).toBe(true);
    });

    it('respects maxDeleteCount by reclaiming oldest stale entries first', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'gc-cap-token';
      const workDir = makeTempDir();
      process.env.WORK_DIR = workDir;
      const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);

      const mkStale = (name: string, ageHours: number, size: number) => {
        const dir = path.join(workDir, name);
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, 'data.bin'), Buffer.alloc(size, 'b'));
        backdate(dir, ageHours, nowMs);
        return dir;
      };

      const dOldest = mkStale('exec-72h', 72, 300);
      const dMiddle = mkStale('exec-48h', 48, 400);
      const dNewest = mkStale('exec-30h', 30, 500);

      const app = buildApp({
        getActiveExecutionIds: () => [],
        now: () => nowMs,
      });

      const res = await request(app)
        .post('/api/gc-workdir')
        .set('Authorization', 'Bearer gc-cap-token')
        .send({ dryRun: false, maxAgeHours: 24, maxDeleteCount: 2 });

      expect(res.status).toBe(200);
      expect(res.body.deletedCount).toBe(2);
      expect(res.body.reclaimableBytes).toBe(700);
      expect(res.body.reclaimedBytes).toBe(700);
      expect(res.body.truncated).toBe(true);

      expect(fs.existsSync(dOldest)).toBe(false);
      expect(fs.existsSync(dMiddle)).toBe(false);
      expect(fs.existsSync(dNewest)).toBe(true);

      const capped = (res.body.candidates as Array<any>).find(
        (c) => c.name === 'exec-30h',
      );
      expect(capped).toMatchObject({
        eligible: true,
        deleted: false,
        skippedReason: 'max_delete_count',
      });
    });

    it('rejects path-escape workDir (traversal segments, symlink root, filesystem root) and fails safe when active provider throws', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'gc-escape-token';
      const authHeader = 'Bearer gc-escape-token';

      // 1. WORK_DIR containing ".." traversal segment -> 400
      process.env.WORK_DIR = '/tmp/acf-gc/../etc';
      const app = buildApp({ getActiveExecutionIds: () => [] });
      const traversalRes = await request(app)
        .post('/api/gc-workdir')
        .set('Authorization', authHeader)
        .send({ dryRun: false });
      expect(traversalRes.status).toBe(400);

      // 2. WORK_DIR pointing to filesystem root -> 400
      process.env.WORK_DIR = path.parse(os.tmpdir()).root;
      const rootRes = await request(app)
        .post('/api/gc-workdir')
        .set('Authorization', authHeader)
        .send({ dryRun: false });
      expect(rootRes.status).toBe(400);

      // 3. WORK_DIR is itself a symlink -> 400 (never follows or deletes target)
      const realTarget = makeTempDir('acf-gc-real-');
      const parentOfLink = makeTempDir('acf-gc-linkparent-');
      const symlinkRoot = path.join(parentOfLink, 'workdir-link');
      const staleInReal = path.join(realTarget, 'old-exec');
      fs.mkdirSync(staleInReal);
      backdate(staleInReal, 72, Date.now());
      fs.symlinkSync(realTarget, symlinkRoot);

      process.env.WORK_DIR = symlinkRoot;
      const symlinkRootRes = await request(app)
        .post('/api/gc-workdir')
        .set('Authorization', authHeader)
        .send({ dryRun: false });
      expect(symlinkRootRes.status).toBe(400);
      expect(fs.existsSync(staleInReal)).toBe(true);

      // 4. Fail-safe (503) if active execution probe throws -> zero deletions
      process.env.WORK_DIR = realTarget;
      const failSafeApp = buildApp({
        getActiveExecutionIds: () => {
          throw new Error('registry unavailable');
        },
      });
      const failSafeRes = await request(failSafeApp)
        .post('/api/gc-workdir')
        .set('Authorization', authHeader)
        .send({ dryRun: false });
      expect(failSafeRes.status).toBe(503);
      expect(fs.existsSync(staleInReal)).toBe(true);
    });

    it('returns clean empty 200 summary when workDir does not exist yet', async () => {
      process.env.EXECUTOR_SHARED_TOKEN = 'gc-missing-token';
      const missingWorkDir = path.join(
        os.tmpdir(),
        `acf-gc-missing-${process.pid}-${Date.now()}`,
      );
      process.env.WORK_DIR = missingWorkDir;

      const app = buildApp({ getActiveExecutionIds: () => [] });
      const res = await request(app)
        .post('/api/gc-workdir')
        .set('Authorization', 'Bearer gc-missing-token')
        .send({ dryRun: true });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        dryRun: true,
        candidates: [],
        reclaimableBytes: 0,
        reclaimedBytes: 0,
        deletedCount: 0,
        skippedActiveCount: 0,
        skippedSymlinkCount: 0,
        truncated: false,
      });
    });
  });
});
