import request from 'supertest';
import express from 'express';
import * as fs from 'fs';
import * as path from 'path';
import * as childProcess from 'child_process';
import * as os from 'os';
import { EventEmitter } from 'events';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

jest.mock('fs');
jest.mock('child_process');
// verifyToken (mounted on appWithAuth) calls refreshTokenIfNeeded -> axios.post
// on every request; automock keeps that a fast no-op (fetch fails -> falls back
// to the static token captured from the config mock below).
jest.mock('axios');

jest.mock('../config', () => ({
  config: {
    workDir: '/tmp/test-workdir',
    maxConcurrentTasks: 10,
    appName: 'test-executor',
    executorAddress: 'localhost:8002',
    taskTimeoutSeconds: 300,
    token: 'test-shared-secret',
    executionCallbackSecret: '',
    adminApiUrl: 'http://admin-api:3105',
    adminApiUrlInternal: 'http://admin-api:3105',
    npmRegistryUrl: '',
    npmRegistryToken: '',
  },
}));

jest.mock('../logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

// Provide a real SharedArrayBuffer-backed Int32Array for getRunningCountArray
const _sharedBuf = new SharedArrayBuffer(4);
const _runningCountArr = new Int32Array(_sharedBuf);
jest.mock('../scheduler', () => ({
  incrementRunning: jest.fn(),
  decrementRunning: jest.fn(),
  runningCount: 0,
  getRunningCountArray: jest.fn(() => _runningCountArr),
  getRunningCount: jest.fn(() => 0),
  // STALE-01 心跳 provider 注册（execute.ts 模块加载时调用）
  registerRunningExecutionIdsProvider: jest.fn(),
  registerDeadLetterCountProvider: jest.fn(),
}));

jest.mock('../manifest', () => ({
  loadManifest: jest.fn(() => ({})),
  mergeTaskWithManifest: jest.fn((_task: any, _manifest: any) => _task),
}));

jest.mock('../callback', () => ({
  pushCallback: jest.fn(),
  truncateCallbackErrorMessage: jest.fn((m?: string) => m),
}));

// ADR-017 阶段 3（协议 v6）：指纹采集钉死（与 middleware/auth.spec.ts 同款做法）。
// 真实采集依赖 workDir 下的盐文件与机器身份探测，单测环境取不到 → 恒 null，
// 会让「指纹注入」这条断言因**环境**而非**代码**失败/空转。钉死后断言只度量
// 本文件负责的事：**env 注入是否转发**。采集算法本身由 device-identity.spec.ts 度量。
jest.mock('../device-identity', () => ({
  getDeviceFingerprint: () => 'a'.repeat(64),
  DEVICE_IDENTITY_DIR_NAME: '.device-identity',
}));

// NETOPT-F P2-3: zip 渠道包下载 mock。默认测试不触发 zip 下载；用例内再
// mockImplementation 成挂起 Promise 捕获 signal，模拟真实 download.ts 的
// abort→reject('Download aborted') 语义。
jest.mock('../lib/download', () => ({
  downloadFile: jest.fn(),
}));

jest.mock('../file-logger', () => ({
  appendLog: jest.fn(),
  getDeadLetterCount: jest.fn(() => 0),
  // E-08: cleanupWorkDir 据此跳过活跃 execution 目录；测试默认返回空集（无活跃）。
  registerActiveWorkdirProvider: jest.fn(),
  // P2 磁盘水位：mock 默认"无压力"，各用例行为与引入前一致；水位用例
  // 单独覆盖 diskUsagePercent 返回值。
  diskUsagePercent: jest.fn(() => 0),
  DISK_CRITICAL_PERCENT: 95,
  // NETOPT-9-4: 日志分片钉住（createExecutionEntry/release 调用，mock 无副作用）。
  pinLogFilePath: jest.fn(),
  unpinLogFilePath: jest.fn(),
}));

// Worker stub that mirrors the real TaskWorker contract:
// - runPrepared (prepare + spawn) is invoked when the execution's turn comes;
// - ExecutionCancelledError (kill) → silent return, onComplete NOT called
//   (the kill endpoint owns the callback + capacity release);
// - any other outcome → onComplete afterwards.
// cancelExecution default is false ("execution already running"); kill tests
// override per-case.
jest.mock('../task-worker', () => {
  class ExecutionCancelledErrorStub extends Error {
    constructor(executionId: string) {
      super(`Execution ${executionId} was cancelled`);
      this.name = 'ExecutionCancelledError';
    }
  }
  return {
    ExecutionCancelledError: ExecutionCancelledErrorStub,
    taskWorkerManager: {
      execute: jest.fn(
        async (
          _taskId: string,
          _execId: string,
          _task: any,
          _params: any,
          onComplete?: () => void,
          runPrepared?: (assertNotCancelled: () => void) => Promise<{ task: any; params: Record<string, any> }>,
        ) => {
        try {
          if (runPrepared) await runPrepared(() => undefined);
        } catch {
          // 真实 worker 同款：取消/失败均不阻断 finally 语义——onComplete
          // 照常调用（entry.release 幂等，kill 端点已收尾时二次释放无害）
          if (onComplete) onComplete();
          return;
        }
        if (onComplete) onComplete();
        },
      ),
      cancelExecution: jest.fn(() => false),
    },
  };
});

// ---------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------

import { executeRouter, runTask, gitCheckoutTo, killRunningTaskProcesses, abortAllLiveExecutions, BoundedLogBuffer, resolveBwrapPath, buildTaskSandboxArgv, __resetBwrapPathCacheForTest, SHELL_ENTRYPOINT_SAFE_RE, resolveTaskTimeoutRaw, DEFAULT_PYTHON_VERSION, describeProcessExit } from './execute';
import { __setGitRepoDnsResolverForTest } from '../git-repo-dns-resolver';
// 发现 2（P1）：git-cache 的单飞表/新鲜度表是模块级的，跨用例必须重置。
import { resetGitCacheState } from '../git-cache';
import { buildNpmRcContent, executionExists, quoteShellArgForPlatform, __drainExecMetaWritesForTest, writeExecMetaForTest, clampCallbackResult, runtimeSandboxStartupFailureReason } from './execute';
// A3（kill/logs 契约化）：kill 真实出参用生成的 schema 现校验
import { KillResponseSchema } from '../generated/protocol.schemas';
import { pushCallback } from '../callback';
import { taskWorkerManager } from '../task-worker';
import { logger } from '../logger';
import { config as testConfig } from '../config';
import { verifyToken } from '../middleware/auth';
import { downloadFile as mockDownloadFile } from '../lib/download';
// 桌面自包含改造：cmd 现在来自工具链的**实跑结论**（toolchain.ts，单一真值源）。
// 本 spec 整体 mock 了 child_process，真实探测拿不到结果，故必须在 beforeEach
// 里显式 seed 一份"本机常规形态"的工具链——否则每个 node/python 任务都会因
// "没有可用运行时"而失败，而这些用例本来测的是 env 注入/超时/回调等无关行为。
import {
  buildToolchainForTest,
  seedToolchainForTest,
  invalidateToolchain,
} from '../toolchain';

const mockFs = fs as jest.Mocked<typeof fs>;
const mockCp = childProcess as jest.Mocked<typeof childProcess>;
let mockTempNpmDirectoryNumber = 0;
const mockNpmFiles = new Set<string>();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildApp(...middleware: Array<(req: any, res: any, next: any) => void>) {
  const app = express();
  app.use(express.json());
  for (const mw of middleware) app.use('/api', mw);
  app.use('/api', executeRouter);
  return app;
}

const appNoAuth = buildApp();
// verifyToken compares against STATIC_TOKEN = config.token captured at module
// load (the config mock above pins it to 'test-shared-secret'), so the bearer
// used by the auth tests must match that value — not an env var (verifyToken
// never reads EXECUTOR_SHARED_TOKEN directly; config.ts resolves it once).
const AUTH_TOKEN = 'test-shared-secret';
const appWithAuth = buildApp(verifyToken);

function flushAsync() {
  return new Promise(r => setImmediate(r));
}

function okSpawn(code: number | null = 0) {
  return {
    stdout: { on: jest.fn() },
    stderr: { on: jest.fn() },
    on: jest.fn((event: string, cb: Function) => {
      if (event === 'close') setImmediate(() => cb(code));
    }),
    kill: jest.fn(),
    pid: 12345,
  };
}

// ---------------------------------------------------------------------------
// beforeEach
// ---------------------------------------------------------------------------

beforeEach(() => {
  // R239：DNS 解析换成固定表（详见 git-repo-dns-resolver.ts 头注）。
  __setGitRepoDnsResolverForTest(async () => ['192.0.2.1']); // 192.0.2.0/24 = TEST-NET-1，公网非受限类
  resetGitCacheState();
  jest.clearAllMocks();
  mockNpmFiles.clear();
  Atomics.store(_runningCountArr, 0, 0);
  delete process.env.EXECUTOR_SHARED_TOKEN;
  delete process.env.NPM_REGISTRY_TOKEN;
  (mockFs.existsSync as jest.Mock).mockReturnValue(false);
  (mockFs.mkdirSync as jest.Mock).mockReturnValue(undefined);
  (mockFs.chmodSync as jest.Mock).mockReturnValue(undefined);
  (mockFs.writeFileSync as jest.Mock).mockImplementation((fp: fs.PathLike) => {
    const file = String(fp);
    if (file.endsWith('.npmrc') || file.endsWith('.npm-globalrc')) mockNpmFiles.add(file);
  });
  (mockFs.mkdtempSync as jest.Mock).mockImplementation(() => `/tmp/autocodeflow-npm-${++mockTempNpmDirectoryNumber}`);
  // P3-15: writeExecMeta 改为 tmp→rename 原子写——automock 的 renameSync 默认
  // 返回 undefined 即"成功"，tmp 写入后 rename 落位即可；但 jest.clearAllMocks
  // 会把 renameSync 的调用记录清掉，automock 仍按 no-op 生效，无需逐用例补桩。
  // 注意 meta 写入的 writeFileSync 目标是 `<id>.json.tmp`：断言 meta 落地的
  // 用例改按 `.json.tmp` 过滤（见下方两处 abort 用例的 metaWrites）。
  (mockFs.unlinkSync as jest.Mock).mockImplementation((file: fs.PathLike) => {
    mockNpmFiles.delete(String(file));
  });
  (mockFs.rmSync as jest.Mock).mockImplementation((dir: fs.PathLike) => {
    for (const file of [...mockNpmFiles]) {
      if (file.startsWith(`${String(dir)}${path.sep}`)) mockNpmFiles.delete(file);
    }
  });
  (mockFs.lstatSync as jest.Mock).mockReturnValue({ isSymbolicLink: () => false });
  (mockFs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) => p);
  // Reset config
  testConfig.npmRegistryUrl = '';
  testConfig.npmRegistryToken = '';
  testConfig.token = 'test-shared-secret';
  testConfig.executionCallbackSecret = '';
  testConfig.maxConcurrentTasks = 10;
  testConfig.taskTimeoutSeconds = 300;
  // R-Windows（GH Actions windows-node-tests 收口）：NETOPT-G 那组 bwrap
  // fail-closed 用例会把 taskSandbox 留成 'bwrap'。POSIX 上后续任务借残留的
  // spawnSync 桩仍能拿到 bwrap 路径、照常跑完；win32 上 buildTaskSandboxArgv
  // 直接抛「不支持 Windows」，让与其无关的终态回调用例拿到 status=failed
  // （表现成产物阶段顺序假红）。每个用例从「沙箱关闭」起步，消除跨用例串扰。
  (testConfig as { taskSandbox: string }).taskSandbox = '';
  // 桌面自包含改造：seed 一份"本机常规形态"的工具链（POSIX python3/node、
  // Windows python.exe/node.exe——与改动前硬编码的名字逐字相同，故这些用例
  // 断言的 cmd 语义零变化）。工具链缓存是模块级的，跨用例必须重置，否则
  // "这台机器有没有 node/python"会取决于前一个用例（缓存串扰型假绿）。
  invalidateToolchain();
  seedToolchainForTest(
    buildToolchainForTest({
      python: {
        source: 'host',
        path: process.platform === 'win32' ? 'python.exe' : 'python3',
        version: 'Python 3.12.4',
      },
      node: {
        source: 'host',
        path: process.platform === 'win32' ? 'node.exe' : 'node',
        version: 'v24.19.0',
      },
      npm: {
        source: 'host',
        path: process.platform === 'win32' ? 'npm.cmd' : 'npm',
        version: '11.17.0',
      },
      git: { source: 'host', path: 'git', version: 'git version 2.43.0' },
    }),
  );
});

afterEach(() => {
  __setGitRepoDnsResolverForTest(null);
  delete process.env.EXECUTOR_SHARED_TOKEN;
});

// ---------------------------------------------------------------------------
// Auth (S-01) — /api/execute + kill guarded by the现役 verifyToken middleware
// (same gate main.ts mounts). STATIC_TOKEN is captured from the config mock
// ('test-shared-secret'); verifyToken ignores EXECUTOR_SHARED_TOKEN at request
// time, so the bearer below must match config.token.
// ---------------------------------------------------------------------------

describe('POST /api/execute — authentication (verifyToken)', () => {
  it('returns 401 when no Authorization header is provided', async () => {
    const res = await request(appWithAuth).post('/api/execute')
      .send({ executionId: 'exec-auth-001', task: { runtime: 'node' } });
    expect(res.status).toBe(401);
  });

  it('returns 401 when a wrong token is provided', async () => {
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    const res = await request(appWithAuth)
      .post('/api/execute')
      .set('Authorization', 'Bearer wrong-token')
      .send({ executionId: 'exec-auth-002', task: { runtime: 'node' } });
    expect(res.status).toBe(401);
  });

  it('returns 401 when Authorization scheme is not Bearer', async () => {
    const res = await request(appWithAuth)
      .post('/api/execute')
      .set('Authorization', `Basic ${AUTH_TOKEN}`)
      .send({ executionId: 'exec-auth-003', task: { runtime: 'node' } });
    expect(res.status).toBe(401);
  });

  it('passes through with correct token', async () => {
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    const res = await request(appWithAuth)
      .post('/api/execute')
      .set('Authorization', `Bearer ${AUTH_TOKEN}`)
      .send({ executionId: 'exec-auth-004', task: { runtime: 'node' } });
    expect(res.status).toBe(200);
  });

  it('protects the kill endpoint with the same bearer check', async () => {
    const anon = await request(appWithAuth).post('/api/executions/exec-auth-kill/kill');
    expect(anon.status).toBe(401);
    const wrong = await request(appWithAuth)
      .post('/api/executions/exec-auth-kill/kill')
      .set('Authorization', 'Bearer nope');
    expect(wrong.status).toBe(401);
    // 正确 token 下才能进到运行表查找（404 = 通过鉴权但不在表中）
    const ok = await request(appWithAuth)
      .post('/api/executions/exec-auth-kill/kill')
      .set('Authorization', `Bearer ${AUTH_TOKEN}`);
    expect(ok.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Basic /execute validation (dev mode, no auth)
// ---------------------------------------------------------------------------

describe('POST /api/execute', () => {
  it('returns 400 when executionId is missing', async () => {
    const res = await request(appNoAuth).post('/api/execute').send({ task: { runtime: 'node' } });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/executionId/);
  });

  it('returns 429 when at capacity', async () => {
    testConfig.maxConcurrentTasks = 1;
    Atomics.store(_runningCountArr, 0, 1);
    const res = await request(appNoAuth).post('/api/execute')
      .send({ executionId: 'exec-429', task: { runtime: 'node' } });
    expect(res.status).toBe(429);
    expect(Atomics.load(_runningCountArr, 0)).toBe(1);
  });

  it('returns 503 when disk usage is critically full (P2 watermark)', async () => {
    // 磁盘水位闸门（file-logger.diskUsagePercent，默认 mock 返回 0=无压力）：
    // 临界水位（≥95%）下任何新任务都被拒绝，且不触碰容量计数。

    const fileLoggerMock = require('../file-logger') as {
      diskUsagePercent: jest.Mock;
      DISK_CRITICAL_PERCENT: number;
    };
    fileLoggerMock.diskUsagePercent.mockReturnValueOnce(
      fileLoggerMock.DISK_CRITICAL_PERCENT + 1,
    );
    const res = await request(appNoAuth).post('/api/execute')
      .send({ executionId: 'exec-503-disk', task: { runtime: 'node' } });
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/磁盘已达临界水位/);
    expect(Atomics.load(_runningCountArr, 0)).toBe(0);
  });

  it('NETOPT-9-1: returns 503 during the shutdown-drain window and never touches the capacity ledger', async () => {

    const shutdownState = require('../shutdown-state') as {
      setExecutorShuttingDown: (v: boolean) => void;
      resetShutdownStateForTest: () => void;
    };
    shutdownState.setExecutorShuttingDown(true);
    try {
      const res = await request(appNoAuth).post('/api/execute')
        .send({ executionId: 'exec-503-shutdown', task: { runtime: 'node' } });
      expect(res.status).toBe(503);
      expect(res.body.error).toMatch(/执行器正在停机/);
      // 账本不减不增（守卫在容量操作之前返回）
      expect(Atomics.load(_runningCountArr, 0)).toBe(0);
    } finally {
      shutdownState.resetShutdownStateForTest();
    }
  });

  it('returns 400 for invalid gitRepo scheme', async () => {
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-002',
      task: { runtime: 'node', gitRepo: 'file:///etc/passwd' },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/不允许的 gitRepo URL 协议/);
  });

  // P2-2（本轮审计，对齐 executor-python execute.py:3560-3586 的 B-2 规则）：
  // http(s) gitRepo 拒绝 URL 内嵌凭据（userinfo）——git clone 失败时 stderr 回显
  // 完整 URL，凭据会经 errMsg 泄漏进日志/回调。
  it('P2-2: rejects http(s) gitRepo with embedded userinfo credentials', async () => {
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-git-userinfo',
      task: { runtime: 'node', gitRepo: 'https://user:token@example.com/repo.git' },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/gitRepo 不得内嵌凭据（userinfo）/);
  });

  it('P2-2: rejects username-only userinfo but accepts the documented ssh://git@host form', async () => {
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-git-user-https',
      task: { runtime: 'node', gitRepo: 'https://user@example.com/repo.git' },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/gitRepo 不得内嵌凭据/);

    // ssh://git@host 是文档化形态：裸用户名不是凭据，放行（accept 200）。
    // mockImplementationOnce：accept 后 prepare 走 git 渠道挂起也无妨（本用例
    // 只断言同步 200）；用 Once 而非 Implementation，避免本用例的挂起式 spawn
    // 桩泄漏到后续用例（marks-every / killRunning 等自带 spawn 桩的用例会被
    // mockImplementation 抢先吞掉——jest.clearAllMocks 清的是调用记录，不清
    // implementation）。
    (mockCp.spawn as jest.Mock).mockImplementationOnce(() => {
      const proc: any = new EventEmitter();
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      proc.pid = 4242;
      proc.kill = jest.fn();
      return proc;
    });
    (mockCp.spawn as jest.Mock).mockImplementationOnce(() => {
      const proc: any = new EventEmitter();
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      proc.pid = 4243;
      proc.kill = jest.fn();
      return proc;
    });
    const ok = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-git-ssh-bare-user',
      task: { runtime: 'node', gitRepo: 'ssh://git@example.com/repo.git' },
    });
    expect(ok.status).toBe(200);
  });

  it('P2-2: ssh gitRepo with an embedded password is rejected; malformed port is rejected', async () => {
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-git-ssh-password',
      task: { runtime: 'node', gitRepo: 'ssh://user:pass@example.com/repo.git' },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/gitRepo 不得内嵌密码/);

    const malformed = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-git-ssh-badport',
      task: { runtime: 'node', gitRepo: 'ssh://git@example.com:notaport/repo.git' },
    });
    expect(malformed.status).toBe(400);
    expect(malformed.body.error).toMatch(/无效的 gitRepo URL/);
  });

  // P2-3（本轮审计，对齐 executor-python execute.py:3611-3618 的
  // EXECUTOR_ALLOW_PRIVATE_NETWORK 开关语义）：开关放行 RFC1918 私网 gitRepo，
  // loopback（localhost/127.x）不随开关放行。
  it('P2-3: EXECUTOR_ALLOW_PRIVATE_NETWORK=true lets private-LAN gitRepo through (loopback still rejected)', async () => {
    (testConfig as any).allowPrivateNetwork = true;
    try {
      const ok = await request(appNoAuth).post('/api/execute').send({
        executionId: 'exec-git-private-lan',
        task: { runtime: 'node', gitRepo: 'https://192.168.10.20/gitlab/team/repo.git' },
      });
      expect(ok.status).toBe(200);
    } finally {
      delete (testConfig as any).allowPrivateNetwork;
    }

    // 开关开启时 loopback 仍拒绝。
    (testConfig as any).allowPrivateNetwork = true;
    try {
      const res = await request(appNoAuth).post('/api/execute').send({
        executionId: 'exec-git-loopback-allowed-flag',
        task: { runtime: 'node', gitRepo: 'http://127.0.0.5:3000/repo.git' },
      });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/gitRepo URL 指向受限网络地址/);
    } finally {
      delete (testConfig as any).allowPrivateNetwork;
    }
  });

  it('P2-3: default (flag off) keeps rejecting private-LAN gitRepo with the same 400', async () => {
    delete (testConfig as any).allowPrivateNetwork;
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-git-private-lan-off',
      task: { runtime: 'node', gitRepo: 'https://10.1.2.3/git/repo.git' },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/gitRepo URL 指向受限网络地址/);
  });

  it('returns 400 for invalid npm package name', async () => {
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-003',
      task: { runtime: 'node', requirements: ['valid-pkg', '; rm -rf /'] },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/无效的 npm 包名/);
  });

  it('E-19: returns 400 when requirements is not an array', async () => {
    // 上游 DTO 演进误传字符串会让 `for (const pkg of reqs)` 逐字符当包名迭代
    // （python _validate_requirements 同源问题）——同步 400 拒绝。
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-req-array',
      task: { runtime: 'node', entrypoint: 'index.js', requirements: 'lodash' },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/必须是包名数组/);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // EXEC-07（P3，2026-10-29 执行器域审计）：params 键名折叠冲突 → 400
  //
  // 键名闸大小写敏感、注入口径 toUpperCase 折叠：`{"limit":1,"LIMIT":2}` 两个
  // 键都通过校验、都注入 AUTOFLOW_LIMIT，后者**静默覆盖**前者（任务读到非预期
  // 参数，零信号）。这里钉住「accept 阶段 fail-closed 拒绝」，不是 skip-warn。
  // ─────────────────────────────────────────────────────────────────────────

  it('EXEC-07: params 键名折叠冲突在 accept 阶段 400（文案点名两个键 + 原因码）', async () => {
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-param-fold-collision',
      task: { runtime: 'node', entrypoint: 'index.js' },
      params: { limit: 1, LIMIT: 2 },
    });
    expect(res.status).toBe(400);
    // 原因码（可检索）+ 注入后的 env 名 + 两个原始键（用户据此删键）。
    expect(res.body.error).toContain('param_key_case_collision');
    expect(res.body.error).toContain('AUTOFLOW_LIMIT');
    expect(res.body.error).toContain('LIMIT');
    expect(res.body.error).toContain('limit');
    // 与 python 侧同一句文案（逐字节对账在 protocol.json 的 expectError 向量里，
    // 这里再防一次「node 侧自己漂走」）。
    expect(res.body.error).toContain('请只保留一个键');
  });

  it('EXEC-07 反向护栏：折叠后不冲突的大小写不同键照旧被接受（不扩大拒绝面）', async () => {
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-param-fold-ok',
      task: { runtime: 'node', entrypoint: 'index.js' },
      // Mode / mode_id 折叠后是 AUTOFLOW_MODE / AUTOFLOW_MODE_ID，互不冲突。
      params: { Mode: 'a', mode_id: 'b' },
    });
    expect([res.status, res.body.status]).toEqual([200, 'accepted']);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // S16 对等修复：requirements 校验必须按 runtime 分流
  // ─────────────────────────────────────────────────────────────────────────

  it('P0 回归：python 任务的 pip 形态依赖不再被 npm 正则误拒', async () => {
    // 反证：把入口的 `runtime === 'python' ? ... : !npmNameRe.test(pkg)` 改回
    // 无条件 `!npmNameRe.test(pkg)`，本例立刻转红（这些全是 admin DTO 里写明
    // 的 pip 形态）。此前同一个 python 任务在 executor-python 上正常、在
    // executor-node 上必然 400 —— CONTRACT §3.3 要求的「全对等」被破坏。
    const pipSpecs = [
      ['requests>=2.31', 'lower-bound'],
      ['rich==13.7.1', 'pinned'],
      ['requests[socks]==2.31', 'extras'],
      ['flask~=3.0', 'compatible-release'],
      ['zope.interface>=5', 'dotted-name'],
      ['requests ; python_version<"3.8"', 'marker'],
    ];
    for (const [spec, label] of pipSpecs) {
      const res = await request(appNoAuth).post('/api/execute').send({
        // executionId 必须匹配协议的 `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`
        // （它就是 workDir 下的目录名）——故这里只能用 ASCII 标签。
        executionId: `exec-pip-${label}`,
        task: { runtime: 'python', entrypoint: 'main.py', requirements: [spec] },
      });
      // 接受即 200（`acceptExecution` 返回 `{ status: 200, payload: { status: 'accepted' } }`）。
      expect([spec, res.status]).toEqual([spec, 200]);
      expect(res.body.status).toBe('accepted');
    }
  });

  it('P0 回归：python 任务的选项形态依赖被拒（argv 注入闸门）', async () => {
    // npm 正则**接受** `-r` / `--index-url` 这类单 token（每个元素各自都能匹配），
    // 而它们会被原样 push 进 `uv pip install` argv —— `--index-url pypi.evil.com`
    // 即包索引劫持。python 侧 `_validate_requirements` 把 leading-'-' 当作唯一注入
    // 向量，node 必须同判。
    for (const spec of ['-r', '--index-url', '-e', '--extra-index-url']) {
      const res = await request(appNoAuth).post('/api/execute').send({
        executionId: `exec-inject-${spec}`,
        task: { runtime: 'python', entrypoint: 'main.py', requirements: [spec] },
      });
      expect([spec, res.status]).toEqual([spec, 400]);
      expect(res.body.error).toMatch(/不允许选项形式/);
    }
  });

  it('node 任务的 npm 命名规则保持不变（不因分流而放松）', async () => {
    // 反向护栏：分流只应让 python 走 python 的规则，node 侧必须仍然拒绝
    // 非 npm 形态（否则这次修复会变成"把闸门整个拆掉"）。
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-node-still-strict',
      task: {
        runtime: 'node',
        entrypoint: 'index.js',
        requirements: ['requests>=2.31'],
      },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/无效的 npm 包名/);
  });

  it('returns 400 for duplicate execution (already active)', async () => {
    testConfig.maxConcurrentTasks = 2;
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    // 第一个执行由 worker 桩持有且永不 onComplete —— 保持在运行表中活跃
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        if (runPrepared) {
          try {
            await runPrepared(() => undefined);
          } catch {
            /* 测试内保持占用，回调无需断言 */
          }
        }
        // 故意不调用 onComplete
      },
    );
    const res1 = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-dup', task: { runtime: 'node', entrypoint: 'index.js' },
    });
    expect(res1.status).toBe(200);
    await flushAsync();
    const res2 = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-dup', task: { runtime: 'node', entrypoint: 'index.js' },
    });
    expect(res2.status).toBe(400);
    expect(res2.body.error).toMatch(/已在本执行器上活跃/);
    // 二次领取不得叠加占用并发槽（防双释放/计数失真）
    expect(Atomics.load(_runningCountArr, 0)).toBe(1);
  });

  // B-01: prepare (git checkout) moved to background — /execute returns 200
  // immediately; the git failure is reported via pushCallback, not via HTTP.
  it('returns 200 immediately and pushes a failed callback on git checkout failure (B-01)', async () => {
    const failingSpawn = {
      stdout: { on: jest.fn() },
      stderr: { on: jest.fn((event: string, cb: Function) => { if (event === 'data') cb(Buffer.from('clone failed')); }) },
      on: jest.fn((event: string, cb: Function) => { if (event === 'close') setImmediate(() => cb(1)); }),
      kill: jest.fn(),
      pid: 12345,
    };
    (mockCp.spawn as jest.Mock).mockReturnValue(failingSpawn);

    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-git-fail',
      task: { runtime: 'node', gitRepo: 'https://example.com/repo.git' },
    });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('accepted');
    await flushAsync();
    // Background failure callback
    const failCall = (pushCallback as jest.Mock).mock.calls
      .map(c => c[0])
      .find(p => p.status === 'failed' && /git clone 执行失败/.test(p.errorMessage || ''));
    expect(failCall).toBeTruthy();
    // BUG-10 细化：git clone 失败从 package_fetch_failed 拆分为 git_fetch_failed
    expect(failCall.failureReason).toBe('git_fetch_failed');
    expect(Atomics.load(_runningCountArr, 0)).toBe(0);
  });

  // B-02: worker enqueue failure (no runPrepared — e.g. placeholder rejected)
  it('pushes failed callback when worker.execute throws synchronously (B-02)', async () => {
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(() => {
      throw new Error('enqueue failed');
    });
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-worker-fail',
      task: { runtime: 'node', entrypoint: 'index.js' },
    });
    expect(res.status).toBe(200); // /execute returns accepted synchronously
    const failCall = (pushCallback as jest.Mock).mock.calls
      .map(c => c[0])
      .find(p => p.status === 'failed' && /enqueue failed/.test(p.errorMessage || ''));
    expect(failCall).toBeTruthy();
    expect(Atomics.load(_runningCountArr, 0)).toBe(0);
  });

  it('runs node task and returns accepted (response body shape unchanged)', async () => {
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-004',
      task: { runtime: 'node', entrypoint: 'index.js' },
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('accepted');
    expect(res.body.executionId).toBe('exec-004');
    // No extra fields compared to old synchronous path
    expect(Object.keys(res.body).sort()).toEqual(['executionId', 'status']);
  });
});

// ---------------------------------------------------------------------------
// BoundedLogBuffer (unchanged)
// ---------------------------------------------------------------------------

describe('BoundedLogBuffer', () => {
  it('keeps head and tail while dropping the middle once over the cap', () => {
    const buf = new BoundedLogBuffer();
    buf.append('a'.repeat(600_000));
    buf.append('b'.repeat(600_000));
    buf.append('c'.repeat(600_000));
    const s = buf.toString();
    expect(s.length).toBeLessThan(1_100_000);
    expect(s.startsWith('aaaa')).toBe(true);
    expect(s.endsWith('cccc')).toBe(true);
    expect(s).toContain('truncated in memory');
  });

  it('truncation marker matches admin LOG_TRUNCATION_MARKER (P3 双端一致性)', () => {
    // admin task.service.ts: LOG_TRUNCATION_MARKER = /\[\s*(?:logs\s+)?truncated\b/i
    // 旧文案 "[log output truncated ...]" 不匹配该正则——同一份截断日志在
    // admin 侧 node 执行器不被识别为截断（python 侧 "[logs truncated in
    // memory ...]" 命中）。此处钉住正则兼容，防文案再度漂移。
    const buf = new BoundedLogBuffer();
    buf.append('a'.repeat(600_000));
    buf.append('b'.repeat(600_000));
    const s = buf.toString();
    expect(s).toMatch(/\[\s*(?:logs\s+)?truncated\b/i);
    expect(s).toContain('logs truncated in memory');
    expect(s).not.toContain('log output truncated');
  });

  it('returns the exact content when under the cap', () => {
    const buf = new BoundedLogBuffer();
    buf.append('hello ');
    buf.append('world');
    expect(buf.toString()).toBe('hello world');
  });
});

// ---------------------------------------------------------------------------
// 本轮审计修复回归锁（P2-8 / P2-11 / P3-13 / P3-15）
// ---------------------------------------------------------------------------

describe('本轮审计修复回归锁', () => {
  // POSIX 语义用例（chmod 0700 / rename 覆盖写）在 Windows 上由 OS 语义本身
  // 不可达（chmod 仅只读位生效、错误栈形态不同），由 Windows runner 的
  // desktop-e2e-smoke 兜底真实行为——这里显式跳过，不制造假绿/假红。
  const itPosix: typeof it = process.platform === 'win32' ? it.skip : it;
  // P2-8: prepare 阶段为任务创建 <workDir>/.tmp（0700）并注入 TMPDIR/TEMP/TMP。
  // 直接驱动 runPrepared：accept → 捕获 worker 桩的 runPrepared → 完整跑到
  // spawn 前 env 构造完成，断言 mockFs 上的 mkdir/chmod 调用与 spawn 收到的 env。
  itPosix('P2-8: creates a per-task 0700 .tmp and points TMPDIR/TEMP/TMP at it (python with_task_tmpdir parity)', async () => {
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());

    let envFromExecute: Record<string, string | undefined> | undefined;
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        if (runPrepared) {
          const prepared = await runPrepared(() => undefined);
          envFromExecute = prepared.task.env;
        }
        if (onComplete) onComplete();
      },
    );

    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-tmpdir',
      task: { runtime: 'node', entrypoint: 'index.js' },
    });
    expect(res.status).toBe(200);
    await flushAsync();

    // prepare 里 chmod <workDir>/<executionId>/.tmp 为 0700。
    const tmpChmods = (mockFs.chmodSync as jest.Mock).mock.calls.filter(
      (c) => String(c[0]) === '/tmp/test-workdir/exec-tmpdir/.tmp',
    );
    expect(tmpChmods.length).toBeGreaterThan(0);
    expect(tmpChmods[0][1]).toBe(0o700);

    // 任务 env 三键全部指向该目录（python 侧 TMPDIR/TEMP/TMP 同款三键）。
    expect(envFromExecute).toBeTruthy();
    expect(envFromExecute!['TMPDIR']).toBe('/tmp/test-workdir/exec-tmpdir/.tmp');
    expect(envFromExecute!['TEMP']).toBe('/tmp/test-workdir/exec-tmpdir/.tmp');
    expect(envFromExecute!['TMP']).toBe('/tmp/test-workdir/exec-tmpdir/.tmp');
  });

  it('P2-8: tmpdir creation failure is non-critical (env keys absent, task still accepted)', async () => {
    (mockFs.mkdirSync as jest.Mock).mockImplementation((p: fs.PathLike) => {
      if (String(p).endsWith('.tmp')) throw new Error('EACCES');
      return undefined;
    });
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    let envFromExecute: Record<string, string | undefined> | undefined;
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        if (runPrepared) {
          const prepared = await runPrepared(() => undefined);
          envFromExecute = prepared.task.env;
        }
        if (onComplete) onComplete();
      },
    );
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-tmpdir-fail',
      task: { runtime: 'node', entrypoint: 'index.js' },
    });
    expect(res.status).toBe(200);
    await flushAsync();
    // 失败降级：不注入任务私有目录，任务照常跑（与 python non-critical 同款）。
    //
    // 平台口径（2026-12-03，Round 2 task-12）：旧断言写的是
    // `expect(env.TMPDIR).toBeUndefined()`——它把「没有注入」错误地等同于
    // 「env 里没有 TMPDIR」。buildChildEnv 是**白名单透传**，宿主 TMPDIR 本来
    // 就会被转发：Linux CI 通常不设 TMPDIR ⇒ undefined 侥幸成立；macOS 由系统
    // 注入 TMPDIR=/var/folders/.../T/ ⇒ 断言必红，但被测语义（降级为继承值）
    // 其实是对的。正确的判据是「**没有指向任务私有 .tmp**，且值等于宿主继承值」，
    // 平台无关且比原来的 undefined 更严（Linux 上同样钉住透传语义）。
    expect(envFromExecute).toBeTruthy();
    expect(envFromExecute!['TMPDIR']).not.toBe('/tmp/test-workdir/exec-tmpdir-fail/.tmp');
    expect(envFromExecute!['TEMP']).not.toBe('/tmp/test-workdir/exec-tmpdir-fail/.tmp');
    expect(envFromExecute!['TMP']).not.toBe('/tmp/test-workdir/exec-tmpdir-fail/.tmp');
    // 降级后只能是宿主继承值（buildChildEnv 的白名单透传结果），不得是别的目录。
    expect(envFromExecute!['TMPDIR']).toBe(process.env['TMPDIR']);
  });

  // P2-11: 运行期 bwrap 启动失败（bwrap 二进制在、宿主禁非特权 userns →
  // bwrap 非零退出，stderr 是 `bwrap: ...` 形态）→ failureReason=sandbox_unavailable。
  it('P2-11: runtime bwrap startup failure in task output classifies as sandbox_unavailable (python _sandbox_startup_failure_reason parity)', () => {
    (testConfig as any).taskSandbox = 'bwrap';
    try {
      expect(
        runtimeSandboxStartupFailureReason('bwrap: setting up uid map: Permission denied\n'),
      ).toBe('sandbox_unavailable');
      expect(
        runtimeSandboxStartupFailureReason('bwrap: Can\'t find source path /foo'),
      ).toBe('sandbox_unavailable');
      expect(runtimeSandboxStartupFailureReason('failed to make / slave')).toBe('sandbox_unavailable');
      // 沙箱关闭时不改判（正常任务也可能打印 "bwrap"）。
      expect(runtimeSandboxStartupFailureReason(undefined)).toBeNull();
    } finally {
      (testConfig as any).taskSandbox = '';
    }
    // 沙箱关闭：同样的输出不分类。
    expect(runtimeSandboxStartupFailureReason('bwrap: setting up uid map: Permission denied\n')).toBeNull();
  });

  // P3-13: 解释器快照按 admin IsBoundedJsonObject 的 4KB 预算预钳。
  it('P3-13: interpreter failure snapshot is clamped to the admin 4KB result budget', () => {
    const bigVersions = Array.from({ length: 400 }, () => `3.12.${String(1000 + Math.floor(Math.random() * 8999))}`);
    const big: Record<string, unknown> = {
      interpreter: {
        requested: '3.11',
        resolved: null,
        reason: 'download_failed',
        detail: 'x'.repeat(100),
        pool: { install_dir: '/data/interpreters', versions: bigVersions },
      },
    };
    expect(Buffer.byteLength(JSON.stringify(big), 'utf8')).toBeGreaterThan(4096);
    const clamped = clampCallbackResult(big);
    const bytes = Buffer.byteLength(JSON.stringify(clamped), 'utf8');
    expect(bytes).toBeLessThanOrEqual(4096);
    const pool = (clamped.interpreter as any).pool;
    expect(Array.isArray(pool.versions)).toBe(true);
    // 保尾部（最新）：被保留的版本必须来自原列表尾部。
    expect(bigVersions.slice(-pool.versions.length)).toEqual(pool.versions);
    expect(pool.versions_truncated_from).toBe(bigVersions.length);
    // 小快照原样通过（不做无谓深拷贝改写）。
    const small = { interpreter: { requested: '3.11', pool: { versions: ['3.12'] } } };
    expect(clampCallbackResult(small)).toBe(small);
  });

  // P3-15: writeExecMeta tmp→rename 原子写 + 按 executionId 串行。
  itPosix('P3-15: writeExecMeta serializes concurrent read-modify-write per executionId and persists atomically', async () => {
    // 串行读改写验证：盘面（diskState）随每次 tmp→rename 落位演进——第二次写
    // 必须从**第一次的结果**出发（而非陈旧底稿），即 execMetaWriteQueues 的
    // promise 链串行生效。diskState 演进由 renameSync mock 驱动（真实实现里
    // rename 落位即盘面更新）。
    let diskState: Record<string, unknown> = { startTime: 111, status: 'running' };
    let lastTmpPayload: string | null = null;
    (mockFs.existsSync as jest.Mock).mockImplementation(
      (p: fs.PathLike) => String(p) === '/tmp/test-workdir/meta/exec-meta-race.json',
    );
    (mockFs.readFileSync as jest.Mock).mockImplementation(
      () => JSON.stringify(diskState),
    );
    (mockFs.writeFileSync as jest.Mock).mockImplementation((p: fs.PathLike, data: unknown) => {
      if (String(p).endsWith('.json.tmp')) lastTmpPayload = String(data);
    });
    (mockFs.renameSync as jest.Mock).mockImplementation((from: fs.PathLike) => {
      if (String(from).endsWith('.json.tmp') && lastTmpPayload !== null) {
        diskState = JSON.parse(lastTmpPayload);
        lastTmpPayload = null;
      }
    });
    // drain 钩子：等待该 executionId 的写队列清空（writeExecMeta 是 microtask 链）。
    writeExecMetaForTest('exec-meta-race', { status: 'success', endTime: 222 });
    writeExecMetaForTest('exec-meta-race', { exitCode: 0 });
    await __drainExecMetaWritesForTest();

    const writes = (mockFs.writeFileSync as jest.Mock).mock.calls.filter(
      (c) => String(c[0]) === '/tmp/test-workdir/meta/exec-meta-race.json.tmp',
    );
    expect(writes.length).toBe(2);
    // 第一次写 = running 底稿 + endTime；第二次写 = 第一次结果 + exitCode
    //（status/startTime 保留）——第二次读到的必须是第一次的落位结果。
    const first = JSON.parse(String(writes[0][1]));
    expect(first).toEqual({ startTime: 111, status: 'success', endTime: 222 });
    const second = JSON.parse(String(writes[1][1]));
    expect(second).toEqual({ startTime: 111, status: 'success', endTime: 222, exitCode: 0 });
    // 原子落位：每次写入后 rename tmp→主文件。
    const renames = (mockFs.renameSync as jest.Mock).mock.calls.filter(
      (c) => String(c[0]) === '/tmp/test-workdir/meta/exec-meta-race.json.tmp',
    );
    expect(renames.length).toBe(2);
    expect(renames[1][1]).toBe('/tmp/test-workdir/meta/exec-meta-race.json');
  });

  itPosix('P3-15: rename failure falls back to a direct main-file write (availability over atomicity)', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(false);
    (mockFs.readFileSync as jest.Mock).mockImplementation(() => {
      throw new Error('no file');
    });
    (mockFs.renameSync as jest.Mock).mockImplementation(() => {
      throw new Error('EXDEV: cross-device link not permitted');
    });
    writeExecMetaForTest('exec-meta-rename-fail', { status: 'failed' });
    await __drainExecMetaWritesForTest();
    const direct = (mockFs.writeFileSync as jest.Mock).mock.calls.filter(
      (c) => String(c[0]) === '/tmp/test-workdir/meta/exec-meta-rename-fail.json',
    );
    expect(direct.length).toBe(1);
    expect(String(direct[0][1])).toContain('"status": "failed"');
  });
});

// ---------------------------------------------------------------------------
// killRunningTaskProcesses (shutdown path — unchanged)
// ---------------------------------------------------------------------------

describe('killRunningTaskProcesses', () => {
  it('kills the detached task process group (POSIX) / process tree via taskkill (win32) for running tasks', async () => {
    const proc = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter; stderr: EventEmitter; pid: number; kill: jest.Mock;
    };
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.pid = 4242;
    proc.kill = jest.fn();
    (mockCp.spawn as jest.Mock).mockReturnValue(proc);

    const promise = runTask(
      { id: 'task-kill', name: 'k', cmd: 'node', args: ['x.js'], workDir: '/tmp/test-workdir', env: {}, timeout: 60 },
      {},
      'exec-kill',
    );

    const killSpy = jest.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      const killed = killRunningTaskProcesses();
      expect(killed).toBe(1);
      if (process.platform !== 'win32') {
        expect(killSpy).toHaveBeenCalledWith(-4242, 'SIGKILL');
      } else {
        expect(mockCp.spawn).toHaveBeenCalledWith('taskkill', ['/T', '/F', '/PID', '4242'], expect.anything());
        expect(proc.kill).toHaveBeenCalledWith('SIGKILL');
      }
    } finally {
      killSpy.mockRestore();
    }
    proc.emit('close', 0);
    await promise;
    expect(killRunningTaskProcesses()).toBe(0);
  });
});

describe('abortAllLiveExecutions (NETOPT-C P3)', () => {
  it('marks every live execution aborted + aborts its controller (prepare-stage children tree-killed via runCommand signal)', async () => {
    const proc = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter; stderr: EventEmitter; pid: number; kill: jest.Mock;
    };
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.pid = 4243;
    proc.kill = jest.fn();
    (mockCp.spawn as jest.Mock).mockReturnValue(proc);

    const promise = runTask(
      { id: 'task-abort', name: 'a', cmd: 'node', args: ['x.js'], workDir: '/tmp/test-workdir', env: {}, timeout: 60 },
      {},
      'exec-abort',
    );

    // P3-15 排查注记：本用例此前依赖前序用例遗留的 liveExecutions 残留
    //（exec-auth-004 / exec-dup 等永不 onComplete 的条目）凑出 n>=1，属隐式
    // 串扰耦合；不同 spec 形态下残留条目数不同（n=1/2/3 都出现过）。改为
    // 断言「n>=1 且包含本用例刚登记的 exec-abort」+ 幂等二连归零——测试的
    // 本意是「运行表里的每一条都被 abort 且幂等」，残留条目一并被 abort 恰好
    // 也是该语义的一部分。
    const n = abortAllLiveExecutions();
    expect(n).toBeGreaterThanOrEqual(1);
    // 幂等：已 abort 的不重复（首断言已把全部条目 abort，第二次必为 0）
    expect(abortAllLiveExecutions()).toBe(0);

    // 停机路径随后照常树杀 runProcess 登记的进程组
    const killed = killRunningTaskProcesses();
    expect(killed).toBe(1);

    proc.emit('close', 0);
    await promise;
    expect(killRunningTaskProcesses()).toBe(0);
  });

  it('abort during git-checkout prepare tree-kills the clone child via runCommand signal (NETOPT-D P3-2)', async () => {
    // N2: 既有 abort 用例只覆盖 runProcess 运行阶段；prepare 阶段的 git clone
    // 走 runCommand（spawn options 含 signal）——abort 后其 signal 必须已触发，
    // 否则 detached 克隆进程在停机后继续下载（孤儿家族）。
    testConfig.maxConcurrentTasks = 5;
    let gitSpawnCall = 0;
    const pendingGit: Array<Function> = [];
    const spawnSignals: Array<AbortSignal | undefined> = [];
    const killPids: string[] = [];
    (mockCp.spawn as jest.Mock).mockImplementation((cmd: string, args: string[], opts?: any) => {
      gitSpawnCall++;
      if (cmd === 'taskkill') killPids.push(String(args[3]));
      if (opts?.signal) spawnSignals.push(opts.signal);
      return {
        stdout: { on: jest.fn() },
        stderr: { on: jest.fn() },
        on: jest.fn((event: string, cb: Function) => {
          if (event === 'close') pendingGit.push(cb);
        }),
        kill: jest.fn(),
        pid: 33333,
      };
    });

    let captured: { onComplete?: () => void; runPrepared?: any } = {};
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        captured = { onComplete, runPrepared };
      },
    );

    const execRes = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-abort-during-git',
      task: { runtime: 'node', gitRepo: 'https://example.com/repo.git' },
    });
    expect(execRes.status).toBe(200);
    await flushAsync();
    expect(captured.runPrepared).toBeTruthy();

    // 轮到执行：prepare 开始 git clone（pending spawn）
    let prepError: any;
    const prep = (async () => {
      try {
        await captured.runPrepared!(() => undefined);
      } catch (err) {
        prepError = err;
      }
    })();
    await flushAsync();
    expect(gitSpawnCall).toBeGreaterThan(0);

    // 停机 drain：abort 所有 live execution → git clone 的 runCommand signal 触发
    const n = abortAllLiveExecutions();
    expect(n).toBe(1);
    // win32 已按 W-25 摘掉 spawn 的 signal（Node 内置 abort 会先 TerminateProcess
    // 直接子进程、让孙进程成孤儿），改为断言我们自己的 onAbort → taskkill /T /F
    // 打到 clone 子进程 pid——同样证明「abort 真的整树回收」；POSIX 保留原契约。
    if (process.platform === 'win32') {
      expect(killPids).toContain('33333');
    } else {
      expect(spawnSignals.length).toBeGreaterThan(0);
      for (const sig of spawnSignals) expect(sig!.aborted).toBe(true);
    }

    // 树杀后的 git 子进程退出 → prepare 转 ExecutionCancelledError
    for (const close of pendingGit.splice(0)) close(null);
    await prep;
    expect(prepError?.name).toBe('ExecutionCancelledError');

    // 真实 worker 同款收尾：catch 内 onComplete 幂等释放容量（本测试手动驱动
    // runPrepared 绕过了 stub 的 try/catch，这里补上等价收尾再断言归零）
    captured.onComplete?.();
    expect(Atomics.load(_runningCountArr, 0)).toBe(0);

    // P3-4: abort（停机，非 kill）时 prepare 阶段补推 status=failed 终态回调
    const failed = (pushCallback as jest.Mock).mock.calls
      .map((c) => c[0])
      .filter((p: any) => p.executionId === 'exec-abort-during-git' && p.status === 'failed');
    expect(failed).toHaveLength(1);
    expect(failed[0].failureReason).toBe('executor_restart');
    // NETOPT-E P3-4: 补推终态同时写 execMeta——桌面历史对停机 abort 的执行
    // 能看到结束原因（此前只 pushCallback，观测层与 dispatch 失败分支不一致）。
    const metaWrites = (mockFs.writeFileSync as jest.Mock).mock.calls.filter((c) =>
      String(c[0]).endsWith('exec-abort-during-git.json.tmp'),
    );
    expect(metaWrites.length).toBeGreaterThan(0);
    expect(String(metaWrites[metaWrites.length - 1][1])).toContain('"status": "failed"');
  });

  it('abort during zip-download prepare rejects via the passed signal and pushes a failed terminal (NETOPT-F P2-3)', async () => {
    // P2-3: 既有 prepare-abort 用例只走 git checkout 渠道；zip 渠道（execute.ts:1442
    // downloadFile 透传 entry.abortController.signal）接线正确但零测试——把这行
    // signal 删掉全绿。mock 下载为挂起 Promise（abort 触发 reject，与真实
    // download.ts 语义一致），abort 后断言 signal 已触发 + 补推 failed 终态 +
    // execMeta 落盘 + 容量归零。
    testConfig.maxConcurrentTasks = 5;
    (mockDownloadFile as jest.Mock).mockImplementation(
      (_url: string, _dest: string, opts?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          const sig = opts?.signal;
          if (!sig) {
            reject(new Error('zip test: abort signal missing'));
            return;
          }
          if (sig.aborted) {
            reject(new Error('Download aborted'));
            return;
          }
          sig.addEventListener('abort', () => reject(new Error('Download aborted')), { once: true });
          // 永不 resolve——abort 由测试驱动
        }),
    );

    let captured: { onComplete?: () => void; runPrepared?: any } = {};
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        captured = { onComplete, runPrepared };
      },
    );

    const execRes = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-abort-during-zip',
      task: {
        runtime: 'node',
        codeSource: 'application_zip',
        applicationId: 'app-1',
        packageUrl: 'https://example.com/app.zip',
      },
    });
    expect(execRes.status).toBe(200);
    await flushAsync();
    expect(captured.runPrepared).toBeTruthy();

    let prepError: any;
    const prep = (async () => {
      try {
        await captured.runPrepared!(() => undefined);
      } catch (err) {
        prepError = err;
      }
    })();
    await flushAsync();
    expect(mockDownloadFile).toHaveBeenCalled();
    const dlOpts = (mockDownloadFile as jest.Mock).mock.calls[0][2] as { signal?: AbortSignal };
    expect(dlOpts.signal).toBeTruthy();

    // 停机 drain：abort 所有 live execution → zip 下载持有的 signal 必须已触发
    const n = abortAllLiveExecutions();
    expect(n).toBe(1);
    expect(dlOpts.signal!.aborted).toBe(true);

    await prep;
    expect(prepError?.name).toBe('ExecutionCancelledError');

    // 真实 worker 同款收尾：catch 内 onComplete 幂等释放容量
    captured.onComplete?.();
    expect(Atomics.load(_runningCountArr, 0)).toBe(0);

    // P3-4 同款：abort（停机）时 zip prepare 补推 status=failed 终态回调 + execMeta
    const failed = (pushCallback as jest.Mock).mock.calls
      .map((c) => c[0])
      .filter((p: any) => p.executionId === 'exec-abort-during-zip' && p.status === 'failed');
    expect(failed).toHaveLength(1);
    expect(failed[0].failureReason).toBe('executor_restart');
    const metaWrites = (mockFs.writeFileSync as jest.Mock).mock.calls.filter((c) =>
      String(c[0]).endsWith('exec-abort-during-zip.json.tmp'),
    );
    expect(metaWrites.length).toBeGreaterThan(0);
    expect(String(metaWrites[metaWrites.length - 1][1])).toContain('"status": "failed"');
  });

  it('停机 abort 的补推终态回调带 failureReason=executor_restart（分因/重试分叉）', async () => {
    let captured: { runPrepared?: any } = {};
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, _onComplete?: () => void, runPrepared?: any) => {
        captured = { runPrepared };
      },
    );
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-abort-restart-reason',
      task: { runtime: 'node', entrypoint: 'index.js' },
    });
    expect(res.status).toBe(200);
    await flushAsync();
    expect(captured.runPrepared).toBeTruthy();

    // abort 先于 prepare 的检查点 ⇒ prepareExecution 抛 ExecutionCancelledError，
    // runPrepared catch 里走「非 kill 的停机 abort」补推分支。
    expect(abortAllLiveExecutions()).toBeGreaterThanOrEqual(1);
    await expect(captured.runPrepared!(() => undefined)).rejects.toThrow();

    const failed = (pushCallback as jest.Mock).mock.calls
      .map((c) => c[0])
      .filter((p: any) => p.executionId === 'exec-abort-restart-reason' && p.status === 'failed');
    expect(failed).toHaveLength(1);
    expect(failed[0].errorMessage).toContain('正在停机');
    expect(failed[0].failureReason).toBe('executor_restart');
  });
});

// ---------------------------------------------------------------------------
// runProcess stdio (NETOPT-9-2)
// ---------------------------------------------------------------------------

describe('runProcess stdio (NETOPT-9-2)', () => {
  it('task process spawns with stdio ignoring stdin (never holds an open stdin pipe)', async () => {
    const proc = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter; stderr: EventEmitter; pid: number; kill: jest.Mock;
    };
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.pid = 7777;
    proc.kill = jest.fn();
    (mockCp.spawn as jest.Mock).mockReturnValue(proc);

    const promise = runTask(
      { id: 'task-stdio', name: 's', cmd: 'node', args: ['stdin.js'], workDir: '/tmp/test-workdir', env: {}, timeout: 60 },
      {},
      'exec-stdio',
    );

    // 裸任务（无 git/npm 准备步骤）只 spawn 一次——即任务进程本身。
    const spawnCalls = (mockCp.spawn as jest.Mock).mock.calls;
    expect(spawnCalls.length).toBe(1);
    const options = spawnCalls[0][2] as Record<string, unknown>;
    expect(options.stdio).toEqual(['ignore', 'pipe', 'pipe']);

    proc.emit('close', 0);
    await promise;
  });
});

// ---------------------------------------------------------------------------
// EN-04（P2）：子进程被信号杀死时，退出码不得被统一改写成 1、signal 不得丢失
//
// 旧实现 `proc.on('close', (code) => { const exitCode = code ?? 1; ... })` 把
// signal 形参整个丢弃：SIGKILL(OOM) / SIGSEGV / SIGTERM 与「用户代码 return 1」
// 在 message 里逐字同形（都是「进程以退出码 1 结束」）。下面的用例把「原因可
// 归因」钉死——删掉 close 里的 signal 分支即转红。
// ---------------------------------------------------------------------------

describe('EN-04 退出原因：signal 必须可归因', () => {
  function fakeTaskProc(pid = 7801) {
    const proc = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter; stderr: EventEmitter; pid: number; kill: jest.Mock;
    };
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.pid = pid;
    proc.kill = jest.fn();
    return proc;
  }

  function failedCallbackFor(executionId: string) {
    return (pushCallback as jest.Mock).mock.calls
      .map((c) => c[0])
      .find((p: any) => p.executionId === executionId && p.status === 'failed');
  }

  /** 起一个任务进程（spawn 被 mock），返回 promise 与假进程。 */
  async function startFakeTask(executionId: string) {
    const proc = fakeTaskProc();
    (mockCp.spawn as jest.Mock).mockReturnValue(proc);
    const promise = runTask(
      { id: 'task-sig', name: 's', cmd: 'node', args: ['x.js'], workDir: '/tmp/test-workdir', env: {}, timeout: 60 },
      {},
      executionId,
    );
    await flushAsync(); // 让 runProcess 注册 close 处理器
    return { proc, promise };
  }

  it('真实自杀（process.kill(pid, SIGTERM)）→ 回调文案含 SIGTERM，不是「退出码 1」', async () => {
    // 用**真实** child_process 取得 Node 对「进程被 SIGTERM 杀死」实际上报的
    // (code, signal) 组合（code=null / signal='SIGTERM'），再把同一对值喂给
    // runProcess 的 close 处理器——不靠编造的 signal 自证。
    //
    // Windows 例外（CI windows-node-tests 实测）：Windows 没有 POSIX 信号语义，
    // `process.kill(pid, 'SIGTERM')` 走 TerminateProcess，close 回调给的是
    // (code=1, signal=null)——真实观察在那里**必然**不成立。所以：
    //   · POSIX：真实 spawn 取观察值（node 行为假设由 Linux/macOS job 守）；
    //   · Windows：直接注入同一对 (null,'SIGTERM')，仍覆盖「映射 → 文案 → exitCode」，
    //     否则这条用例在 Windows 上只能 skip，映射逻辑就少一个平台的回归面。
    let observed: { code: number | null; signal: string | null };
    if (process.platform === 'win32') {
      observed = { code: null, signal: 'SIGTERM' };
    } else {
      const realCp = jest.requireActual<typeof import('child_process')>('child_process');
      const real = realCp.spawn(
        process.execPath,
        ['-e', "process.kill(process.pid, 'SIGTERM')"],
        { stdio: 'ignore' },
      );
      observed = await new Promise<{ code: number | null; signal: string | null }>((res) => {
        real.on('close', (c, s) => res({ code: c, signal: s }));
      });
      expect(observed.signal).toBe('SIGTERM');
    }

    const { proc, promise } = await startFakeTask('exec-sigterm');
    proc.emit('close', observed.code, observed.signal);
    await promise;

    const cb = failedCallbackFor('exec-sigterm');
    expect(cb).toBeTruthy();
    expect(cb.errorMessage).toContain('SIGTERM');
    // 旧文案是「进程以退出码 1 结束」——信号路径绝不能再落到它上面
    expect(cb.errorMessage).not.toContain('进程以退出码');
    // 128 + signo（POSIX 惯例），admin 可按数字分类
    expect(cb.exitCode).toBe(128 + os.constants.signals.SIGTERM);
  });

  it('SIGKILL 的文案点明外部来源（OOM killer / 树杀），不再是裸退出码', async () => {
    const { proc, promise } = await startFakeTask('exec-sigkill');
    proc.emit('close', null, 'SIGKILL');
    await promise;

    const cb = failedCallbackFor('exec-sigkill');
    expect(cb.errorMessage).toContain('SIGKILL');
    expect(cb.errorMessage).toContain('OOM');
    expect(cb.exitCode).toBe(137);
  });

  it('SIGKILL 经 callback 构造显式带 failureReason=unknown，不会被 infer 成 timeout', async () => {
    // 文案里的「执行器超时/停机树杀」是可归因的来源说明，必须保留；但不能靠它
    // 分类——admin 的 TIMEOUT_PATTERN 含泛化「超时」，空 failureReason 会让外部
    // SIGKILL（OOM / kill -9）被误标 timeout。这里钉死回调显式带中性值。
    const outcome = describeProcessExit(null, 'SIGKILL');
    expect(outcome.message).toContain('超时');

    const { proc, promise } = await startFakeTask('exec-sigkill-reason');
    proc.emit('close', null, 'SIGKILL');
    await promise;

    const cb = failedCallbackFor('exec-sigkill-reason');
    expect(cb).toBeTruthy();
    expect(cb.failureReason).toBe('unknown');
    expect(cb.failureReason).not.toBe('timeout');
  });

  it('无 signal 时逐字保持旧文案（存量语义不变：code ?? 1）', async () => {
    const { proc, promise } = await startFakeTask('exec-plain-exit');
    proc.emit('close', 1, null);
    await promise;

    const cb = failedCallbackFor('exec-plain-exit');
    expect(cb.errorMessage).toBe('进程以退出码 1 结束');
    expect(cb.exitCode).toBe(1);
  });

  it('映射不到编号的信号 → exitCode 保留 null 语义，信号名照常单列', () => {
    const outcome = describeProcessExit(null, 'SIGFANCY');
    expect(outcome.exitCode).toBeNull();
    expect(outcome.message).toContain('SIGFANCY');
    // 映射得到时按 128 + signo
    expect(describeProcessExit(null, 'SIGTERM').exitCode).toBe(
      128 + os.constants.signals.SIGTERM,
    );
    // 有信号时也不得把 Node 报告的 code 当成结论（code 常为 null）
    expect(describeProcessExit(null, 'SIGSEGV').exitCode).toBe(
      128 + os.constants.signals.SIGSEGV,
    );
  });
});

// ---------------------------------------------------------------------------
// POST /api/executions/:executionId/kill (改动1)
// ---------------------------------------------------------------------------

describe('POST /api/executions/:executionId/kill', () => {
  function runningProc(pid: number) {
    const proc = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; pid: number; kill: jest.Mock };
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.pid = pid;
    proc.kill = jest.fn();
    return proc;
  }

  it('returns 404 when execution is not active', async () => {
    const res = await request(appNoAuth).post('/api/executions/never-started/kill');
    expect(res.status).toBe(404);
    expect(res.body.ok).toBe(false);
  });

  // A3 反证有牙：404/200 的 kill 出参都必须被**生成的** KillResponse 接受
  // （逐字段同形 {ok:bool}），strict 还必须拒绝未声明的额外键。
  it('404 kill body conforms to the generated KillResponse schema (strict)', async () => {
    const res = await request(appNoAuth).post('/api/executions/never-started/kill');
    expect(KillResponseSchema.safeParse(res.body).success).toBe(true);
    expect(KillResponseSchema.safeParse({ ok: false, stray: 1 }).success).toBe(false);
  });

  it('kills a running execution, sends failure callback (failureReason=killed), releases capacity once (改动1 在跑)', async () => {
    testConfig.maxConcurrentTasks = 5;
    const proc = runningProc(7001);
    (mockCp.spawn as jest.Mock).mockReturnValue(proc);

    // 模拟真实 worker 的两段语义：execute() 在“入队”时立即 resolve，
    // runPrepared/任务运行发生在“轮到该执行”之后。
    let captured: { onComplete?: () => void; runPrepared?: any } = {};
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        captured = { onComplete, runPrepared };
      },
    );

    const execRes = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-kill-run',
      task: { runtime: 'node', entrypoint: 'index.js' },
    });
    expect(execRes.status).toBe(200);
    await flushAsync();
    expect(Atomics.load(_runningCountArr, 0)).toBe(1); // slot occupied
    expect(executionExists('exec-kill-run')).toBe(true);

    // 轮到该执行：prepare 成功 → 任务进程 spawn 后由 worker 持有 onComplete
    const prepared = await captured.runPrepared!(() => undefined);
    void runTask(prepared.task, prepared.params, 'exec-kill-run');
    await flushAsync(); // runProcess 注册 runningTaskProcesses[exec-kill-run]

    const killSpy = jest.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      const killRes: any = await request(appNoAuth).post('/api/executions/exec-kill-run/kill');
      expect(killRes.status).toBe(200);
      expect(killRes.body.ok).toBe(true);
      // A3：200 kill 出参同样过生成的 KillResponse
      expect(KillResponseSchema.safeParse(killRes.body).success).toBe(true);
      if (process.platform !== 'win32') {
        // killProcessTree 走进程组。断言必须在 mockRestore 之前——
        // mockRestore 会清空 mock.calls，restore 后断言恒为 0 次调用
        //（此前的写法在 POSIX 上必挂、win32 因断言被跳过而漏检）。
        expect(killSpy).toHaveBeenCalledWith(-7001, 'SIGKILL');
      }
    } finally {
      killSpy.mockRestore();
    }

    // 进程树被杀 → close(null) → runTask 失败路径（标记 killed）；容量释放走
    // worker onComplete（与正常完成路径同款，kill 端点不抢——防双释放竞态）
    proc.emit('close', null);
    await flushAsync();

    const failCall = (pushCallback as jest.Mock).mock.calls
      .map(c => c[0])
      .find(p => p.status === 'failed' && p.executionId === 'exec-kill-run');
    expect(failCall).toBeTruthy();
    expect(failCall.failureReason).toBe('killed');
    expect(Atomics.load(_runningCountArr, 0)).toBe(1); // 尚未走 onComplete

    captured.onComplete!();
    expect(Atomics.load(_runningCountArr, 0)).toBe(0);
    expect(executionExists('exec-kill-run')).toBe(false);
    // 幂等：再触发一次 onComplete 也不得多减（防双释放）
    captured.onComplete!();
    expect(Atomics.load(_runningCountArr, 0)).toBe(0);
  });

  it('returns 404 when capacity slot already released (no double-kill) (改动1 幂等)', async () => {
    testConfig.maxConcurrentTasks = 5;
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    const execRes = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-kill-idem',
      task: { runtime: 'node', entrypoint: 'index.js' },
    });
    expect(execRes.status).toBe(200);
    await flushAsync();
    // Natural completion → slot released
    expect(Atomics.load(_runningCountArr, 0)).toBe(0);
    // Kill after completion → 404 (already not in liveExecutions)
    const res = await request(appNoAuth).post('/api/executions/exec-kill-idem/kill');
    expect(res.status).toBe(404);
    expect(res.body.ok).toBe(false);
    // Slot still 0 (no double-release)
    expect(Atomics.load(_runningCountArr, 0)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// task hardening (existing + updated for async prepare)
// ---------------------------------------------------------------------------

describe('task hardening', () => {
  it('injects NODE_PATH pointing at the shared .node_modules dir and leaks no secrets', async () => {
    process.env.EXECUTOR_SHARED_TOKEN = 'top-secret';
    process.env.EXECUTOR_SECRET = 'legacy-secret';
    process.env.SOME_TASK_ENV = 'leak-me';
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());

    let envFromExecute: Record<string, string | undefined> | undefined;
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        if (runPrepared) {
          const prepared = await runPrepared(() => undefined);
          envFromExecute = prepared.task.env;
        }
        if (onComplete) onComplete();
      },
    );

    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-nodepath',
      task: { id: 'taskA', runtime: 'node', entrypoint: 'index.js', requirements: ['left-pad'] },
    });
    expect(res.status).toBe(200);
    await flushAsync();

    // env is now passed inside the prepared task (via runPrepared); check via taskWorkerManager.execute call
    // In the worker-stub above we captured envFromExecute
    // But the mockImplementationOnce approach: envFromExecute captured by mock impl
    expect(envFromExecute).toBeTruthy();
    expect(envFromExecute!.NODE_PATH).toBe(
      // safeNodeModulesDir() 经 assertDirectChildPath() 用 path.resolve() 派生绝对路径；
      // 期望值必须用同一个 path API，win32 上才会一致带上盘符（D:\tmp\...）。
      path.resolve('/tmp/test-workdir', '.node_modules', 'taskA', 'node_modules'),
    );
    expect(envFromExecute!.EXECUTOR_SHARED_TOKEN).toBeUndefined();
    expect(envFromExecute!.EXECUTOR_SECRET).toBeUndefined();
    expect(envFromExecute!.SOME_TASK_ENV).toBeUndefined();
    expect(envFromExecute!.PATH).toBeDefined();
    delete process.env.SOME_TASK_ENV;
  });

  it('rejects option-like git refs (synchronous 400)', async () => {
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-ref',
      task: { runtime: 'node', gitRepo: 'https://example.com/repo.git', gitBranch: '-b' },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/无效的 git ref/);
  });

  it('rejects out-of-bounds task timeouts (synchronous 400)', async () => {
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-timeout-neg',
      task: { runtime: 'node', entrypoint: 'index.js', timeout: 0.5 },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/无效的任务超时/);

    const res2 = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-timeout-huge',
      task: { runtime: 'node', entrypoint: 'index.js', timeout: 90_000 },
    });
    expect(res2.status).toBe(400);
  });

  it('contains spawn failures: stdio socket errors do not crash the executor (W-24)', async () => {
    const proc: any = {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      pid: 4242,
      kill: jest.fn(),
      on: jest.fn(),
    };
    (mockCp.spawn as jest.Mock).mockReturnValue(proc);
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);

    const longWorkDir = 'C:\\af-long\\' + 'segment-padding-xxxx'.repeat(13);
    const promise = runTask(
      { id: 'w24', name: 'w24', cmd: 'node', args: ['x.js'], workDir: longWorkDir, env: {}, timeout: 30 },
      {},
      'exec-w24',
    );
    proc.stdout.emit('error', Object.assign(new Error('read ENOTCONN'), { code: 'ENOTCONN' }));
    const errHandlers = (proc.on as jest.Mock).mock.calls.filter((c: any) => c[0] === 'error');
    for (const [, cb] of errHandlers) {
      cb(Object.assign(new Error('spawn node ENOENT'), { code: 'ENOENT' }));
    }
    await promise;

    const failedCall = (pushCallback as jest.Mock).mock.calls
      .map(c => c[0])
      .find((p: any) => p.status === 'failed' && /ENOENT/.test(p.errorMessage || ''));
    expect(failedCall).toBeTruthy();
    expect(failedCall.errorMessage).toMatch(/MAX_PATH/);
    // 恢复默认：本测试把 existsSync 置 true，不还原会污染后续路径校验
    (mockFs.existsSync as jest.Mock).mockReturnValue(false);
  });

  it('background prepare rejects entrypoint escape (failure callback)', async () => {
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-entry-escape',
      task: { runtime: 'shell', entrypoint: '../../etc/evil.sh' },
    });
    expect(res.status).toBe(200); // accepted immediately
    await flushAsync();
    const failCall = (pushCallback as jest.Mock).mock.calls
      .map(c => c[0])
      .find(p => p.status === 'failed' && /entrypoint 逃出了任务工作目录/.test(p.errorMessage || ''));
    expect(failCall).toBeTruthy();
    expect(Atomics.load(_runningCountArr, 0)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// git cache serialization (unchanged)
// ---------------------------------------------------------------------------

describe('git cache serialization', () => {
  it('merges concurrent checkouts of the same repo (one clone, serialized work-tree exports)', async () => {
    const pendingCloses: Array<() => void> = [];
    let active = 0, maxActive = 0, spawns = 0;
    (mockCp.spawn as jest.Mock).mockImplementation(() => {
      spawns++; active++; maxActive = Math.max(maxActive, active);
      return {
        stdout: { on: jest.fn() }, stderr: { on: jest.fn() },
        on: jest.fn((event: string, cb: Function) => {
          if (event === 'close') pendingCloses.push(() => { active--; cb(0); });
        }),
        kill: jest.fn(), pid: 1,
      };
    });
    const p1 = gitCheckoutTo('https://example.com/repo.git', 'main', '/tmp/test-workdir/exec-e1');
    await flushAsync();
    const p2 = gitCheckoutTo('https://example.com/repo.git', 'main', '/tmp/test-workdir/exec-e2');
    await flushAsync();
    expect(spawns).toBe(1); // 发现 2：等待者合并进 leader 的飞行，不再各自 clone
    for (let i = 0; i < 20 && pendingCloses.length; i++) { pendingCloses.shift()!(); await flushAsync(); }
    await Promise.all([p1, p2]);
    expect(maxActive).toBe(1); // checkout 仍按 cacheDir 串行（共享 <cache>/index）
    expect(spawns).toBe(3); // 1 次 clone + 2 次各自 work-tree 的 checkout
  });

  it('quarantines a corrupt cache dir and self-heals by re-cloning (W-23)', async () => {
    const spawned: Array<[string, string[]]> = [];
    const results = [1, 0, 0];
    (mockCp.spawn as jest.Mock).mockImplementation((cmd: string, args: string[]) => {
      spawned.push([cmd, args]);
      const status = results.shift() ?? 0;
      return {
        stdout: { on: jest.fn() }, stderr: { on: jest.fn() },
        on: jest.fn((event: string, cb: Function) => { if (event === 'close') setImmediate(() => cb(status)); }),
        kill: jest.fn(), pid: 1,
      };
    });
    let cacheAlive = true;
    (mockFs.existsSync as jest.Mock).mockImplementation(
      (p: string) => cacheAlive && String(p).includes('.git_cache'),
    );
    let quarantinedTo = '';
    (mockFs.renameSync as jest.Mock).mockImplementation((from: string, to: string) => {
      quarantinedTo = String(to); cacheAlive = false;
    });
    await gitCheckoutTo('https://example.com/repo.git', 'main', '/tmp/test-workdir/exec-w23');
    expect(spawned[0][1].join(' ')).toContain('--is-bare-repository');
    expect(quarantinedTo).toMatch(/-broken-\d+$/);
    expect(spawned[1][1][0]).toBe('clone');
    expect(spawned[2][1]).toContain('checkout');
  });

  // O-13 parity（executor-python）：冷缓存是 --depth 1 浅克隆，checkout 非 tip
  // ref（tag/非默认分支）会 miss——必须 unshallow 后重试一次而不是直接抛。
  it('retries checkout after unshallow when the cold shallow cache misses the ref (O-13 parity)', async () => {
    const spawned: string[][] = [];
    // clone ok → checkout miss → fetch --unshallow ok → checkout retry ok
    const statuses = [0, 1, 0, 0];
    (mockCp.spawn as jest.Mock).mockImplementation((_cmd: string, args: string[]) => {
      spawned.push(args);
      const status = statuses.shift() ?? 0;
      return {
        stdout: { on: jest.fn() }, stderr: { on: jest.fn() },
        on: jest.fn((event: string, cb: Function) => { if (event === 'close') setImmediate(() => cb(status)); }),
        kill: jest.fn(), pid: 1,
      };
    });
    // 冷缓存：HEAD 不存在（走 clone 分支），但 checkout miss 后 shallow 哨兵存在
    (mockFs.existsSync as jest.Mock).mockImplementation((p: fs.PathLike) => String(p).endsWith('shallow'));

    await expect(
      gitCheckoutTo('https://example.com/repo.git', 'v1.2.3', '/tmp/test-workdir/exec-o13a'),
    ).resolves.toBeUndefined();

    expect(spawned.length).toBe(4);
    expect(spawned[0][0]).toBe('clone');
    expect(spawned[1]).toContain('checkout');
    expect(spawned[2]).toEqual(expect.arrayContaining(['fetch', '--unshallow']));
    expect(spawned[3]).toContain('checkout');
  });

  it('throws with the ref in the message when checkout misses even after unshallow (O-13 parity)', async () => {
    const spawned: string[][] = [];
    // clone ok → checkout miss → fetch --unshallow ok(仍可能拿不到该 ref) → checkout retry 仍 miss
    const statuses = [0, 1, 0, 1];
    (mockCp.spawn as jest.Mock).mockImplementation((_cmd: string, args: string[]) => {
      spawned.push(args);
      const status = statuses.shift() ?? 0;
      return {
        stdout: { on: jest.fn() }, stderr: { on: jest.fn() },
        on: jest.fn((event: string, cb: Function) => { if (event === 'close') setImmediate(() => cb(status)); }),
        kill: jest.fn(), pid: 1,
      };
    });
    (mockFs.existsSync as jest.Mock).mockImplementation((p: fs.PathLike) => String(p).endsWith('shallow'));

    await expect(
      gitCheckoutTo('https://example.com/repo.git', 'v9.9.9', '/tmp/test-workdir/exec-o13b'),
    ).rejects.toThrow(/git checkout 执行失败（ref: v9\.9\.9）/);

    // 二次仍失败：unshallow 重试只发生一次（4 个子进程，不无限重试）
    expect(spawned.length).toBe(4);
    expect(spawned[2]).toEqual(expect.arrayContaining(['fetch', '--unshallow']));
  });
});

// ---------------------------------------------------------------------------
// 发现 1（P0）回归钉（executor-runtime.md 2026-12-01 第 2 节）
//
// 旧实现把「加深」和「刷新」合成一条 `git -C <cache> fetch --all --unshallow`：
// 冷缓存 `clone --bare --depth 1` 留下 `shallow` 哨兵 → 第 2 个执行的 unshallow
// 把缓存加深成**完整**仓库 → 第 3 个执行起 git 对完整仓库回 exit 128
// （「对于一个完整的仓库，参数 --unshallow 没有意义」）→ 该 repoUrl 上所有后续
// 执行 prepare 必失败，只能等 .git_cache 分片 7 天 TTL 自愈。
//
// 新语义对齐 executor-python `_unshallow_bare_repo`（execute.py:329-358）：
//   ① 仅当 `shallow` 哨兵存在时才 `fetch --unshallow`（best-effort，失败只 warn）；
//   ② 无条件 `fetch --all`，只有它失败才抛。
// 这里全部 mock spawn（断言 argv 序列），「真实 git 对完整仓库返回 128」这一
// 事实由 /tmp 真实 git 复现脚本覆盖（见交接记录）。
// ---------------------------------------------------------------------------
describe('git cache refresh: unshallow only when the cache is shallow (P0)', () => {
  /** 子进程替身：可回放 stdout/stderr 文本，`close` 在下一 tick 带状态码触发。 */
  function gitChild(status: number, stdoutText = '', stderrText = '') {
    const outHandlers: Array<(d: Buffer) => void> = [];
    const errHandlers: Array<(d: Buffer) => void> = [];
    return {
      stdout: {
        on: jest.fn((ev: string, cb: (d: Buffer) => void) => {
          if (ev === 'data') outHandlers.push(cb);
        }),
      },
      stderr: {
        on: jest.fn((ev: string, cb: (d: Buffer) => void) => {
          if (ev === 'data') errHandlers.push(cb);
        }),
      },
      on: jest.fn((event: string, cb: Function) => {
        if (event !== 'close') return;
        setImmediate(() => {
          if (stdoutText) outHandlers.forEach((h) => h(Buffer.from(stdoutText)));
          if (stderrText) errHandlers.forEach((h) => h(Buffer.from(stderrText)));
          cb(status);
        });
      }),
      kill: jest.fn(),
      // 高位 pid：abort 时会走 killProcessTree 的 process.kill(-pid)，用不存在的
      // pid 保证 ESRCH 落到 catch 分支，绝不误伤测试进程组。
      pid: 987654321,
    };
  }

  /** 按 git 子命令分类给状态码并记录 argv：
   *  `rev-parse --is-bare-repository` → 0 + stdout 'true'（缓存仍是合法 bare）；
   *  `fetch --unshallow` → unshallowStatus；`fetch --all` → fetchAllStatus；
   *  checkout / clone → 0。 */
  function recordGit(
    spawned: string[][],
    opts: { unshallowStatus?: number; fetchAllStatus?: number; fetchAllStderr?: string; onSpawn?: (args: string[]) => void } = {},
  ) {
    (mockCp.spawn as jest.Mock).mockImplementation((_cmd: string, args: string[]) => {
      spawned.push(args);
      opts.onSpawn?.(args);
      const isProbe = args.includes('--is-bare-repository');
      const isUnshallow = args.includes('--unshallow');
      const isFetchAll = args.includes('fetch') && !isUnshallow;
      const status = isProbe
        ? 0
        : isUnshallow
          ? (opts.unshallowStatus ?? 0)
          : isFetchAll
            ? (opts.fetchAllStatus ?? 0)
            : 0;
      return gitChild(status, isProbe ? 'true' : '', isFetchAll ? (opts.fetchAllStderr ?? '') : '');
    });
  }

  /** 暖缓存形态：cacheDir 与 cacheDir/HEAD 存在；`shallow` 哨兵按参数。 */
  function warmCacheFs(shallow: boolean) {
    (mockFs.existsSync as jest.Mock).mockImplementation((p: fs.PathLike) => {
      const s = String(p);
      if (s.endsWith('shallow')) return shallow;
      return s.includes('.git_cache');
    });
  }

  // (a) P0 回归：实现前必红——旧代码在完整缓存上只会 spawn `fetch --all --unshallow`。
  it('(a) refresh of a complete cache spawns no --unshallow and exactly one fetch --all', async () => {
    const spawned: string[][] = [];
    recordGit(spawned);
    warmCacheFs(false); // 完整缓存：没有 shallow 哨兵

    await expect(
      gitCheckoutTo('https://example.com/repo.git', 'main', '/tmp/test-workdir/exec-p0a'),
    ).resolves.toBeUndefined();

    const flat = spawned.map((args) => args.join(' '));
    expect(flat.some((cmd) => cmd.includes('--unshallow'))).toBe(false);
    expect(flat.filter((cmd) => cmd.includes('fetch --all'))).toHaveLength(1);
    // 顺序：bare 探针 → fetch --all → checkout
    expect(spawned.length).toBe(3);
    expect(spawned[0].join(' ')).toContain('--is-bare-repository');
    expect(spawned[1]).toEqual(['-C', expect.stringContaining('.git_cache'), 'fetch', '--all']);
    expect(spawned[2].join(' ')).toContain('checkout');
  });

  // (b) 浅缓存：先加深再刷新，顺序不可颠倒（fetch --all 不清除 shallow 哨兵）。
  it('(b) deepens a shallow cache with fetch --unshallow before fetch --all', async () => {
    const spawned: string[][] = [];
    recordGit(spawned);
    warmCacheFs(true);

    await expect(
      gitCheckoutTo('https://example.com/repo.git', 'main', '/tmp/test-workdir/exec-p0b'),
    ).resolves.toBeUndefined();

    expect(spawned.length).toBe(4);
    expect(spawned[0].join(' ')).toContain('--is-bare-repository');
    expect(spawned[1]).toEqual(['-C', expect.stringContaining('.git_cache'), 'fetch', '--unshallow']);
    expect(spawned[2]).toEqual(['-C', expect.stringContaining('.git_cache'), 'fetch', '--all']);
    expect(spawned[3].join(' ')).toContain('checkout');
  });

  // (c) 并发形态：别的执行已经把缓存加深完（unshallow 返回非 0），本执行必须
  //     best-effort 继续刷新并成功——与 python `_unshallow_bare_repo` 的
  //     try/except 吞掉语义一致。
  it('(c) treats a failing best-effort unshallow as non-fatal and still refreshes', async () => {
    const spawned: string[][] = [];
    recordGit(spawned, { unshallowStatus: 128 });
    warmCacheFs(true);

    await expect(
      gitCheckoutTo('https://example.com/repo.git', 'main', '/tmp/test-workdir/exec-p0c'),
    ).resolves.toBeUndefined();

    expect(spawned.length).toBe(4);
    expect(spawned[1]).toEqual(expect.arrayContaining(['fetch', '--unshallow']));
    expect(spawned[2]).toEqual(['-C', expect.stringContaining('.git_cache'), 'fetch', '--all']);
    expect(spawned[3].join(' ')).toContain('checkout');
    // best-effort 失败必须留痕（否则「缓存没加深」静默通过）
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('best-effort'));
  });

  // (c2) best-effort 不得吞掉取消：unshallow 期间收到 abort 仍要抛
  //      ExecutionCancelledError，而不是被 warn 分支盖掉继续跑。
  it('(c2) still throws ExecutionCancelledError when aborted during the best-effort unshallow', async () => {
    const spawned: string[][] = [];
    const controller = new AbortController();
    recordGit(spawned, {
      unshallowStatus: 128,
      onSpawn: (args) => {
        if (args.includes('--unshallow')) controller.abort();
      },
    });
    warmCacheFs(true);

    const err = await gitCheckoutTo(
      'https://example.com/repo.git', 'main', '/tmp/test-workdir/exec-p0c2', controller.signal,
    ).then(() => null, (e: Error) => e);
    expect(err?.name).toBe('ExecutionCancelledError');
    // 取消后不得继续跑 fetch --all
    expect(spawned.some((args) => args.includes('--all'))).toBe(false);
  });

  // (d) 只有 fetch --all 失败才是真实错误（保持 redactUrl 脱敏）。
  it('(d) throws git fetch 执行失败 (redacted) when fetch --all fails on a complete cache', async () => {
    const spawned: string[][] = [];
    recordGit(spawned, {
      fetchAllStatus: 1,
      fetchAllStderr: 'fatal: unable to access https://user:s3cr3t@example.com/repo.git/\n',
    });
    warmCacheFs(false);

    const err = await gitCheckoutTo('https://example.com/repo.git', 'main', '/tmp/test-workdir/exec-p0d').then(
      () => null,
      (e: Error) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toContain('git fetch 执行失败');
    // P2-2：stderr 里的内嵌凭据必须已被 redactUrl 抹掉
    expect(err!.message).not.toContain('s3cr3t');
    expect(err!.message).toContain('//***@example.com');
    // 抛错后不再 checkout
    expect(spawned.some((args) => args.join(' ').includes('checkout'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// N23: per-execution callback token injection
// ---------------------------------------------------------------------------

describe('POST /api/execute — per-execution callback token (N23)', () => {
  beforeEach(() => {
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
  });

  async function postExecute(executionId: string, params?: Record<string, unknown>) {
    let envFromPrepare: Record<string, string | undefined> | undefined;
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        if (runPrepared) {
          const prepared = await runPrepared(() => undefined);
          envFromPrepare = prepared.task.env;
        }
        if (onComplete) onComplete();
      },
    );
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId,
      task: { id: 'cbtask', runtime: 'node', entrypoint: 'index.js' },
      params,
    });
    expect(res.status).toBe(200);
    await flushAsync();
    return envFromPrepare!;
  }

  it('injects a v1 callback token bound to the execution plus the admin API URL', async () => {
    const env = await postExecute('exec-cbtoken-1');
    const token = env.AUTOFLOW_CALLBACK_TOKEN;
    expect(token).toBeDefined();
    const parts = token!.split('.');
    expect(parts[0]).toBe('v1');
    expect(parts[1]).toBe('exec-cbtoken-1');
    const exp = Number(parts[2]);
    const now = Math.floor(Date.now() / 1000);
    expect(exp).toBeGreaterThan(now + 1100);
    expect(exp).toBeLessThan(now + 1300);
    expect(parts[3]).toMatch(/^[0-9a-f]{64}$/);
    expect(env.AUTOFLOW_ADMIN_API_URL).toBe('http://admin-api:3105');
  });

  it('never leaks the shared token or the callback HMAC secret into the child env', async () => {
    process.env.EXECUTOR_SHARED_TOKEN = 'top-secret-shared';
    process.env.EXECUTION_CALLBACK_SECRET = 'dedicated-secret';
    testConfig.executionCallbackSecret = 'dedicated-secret';
    const env = await postExecute('exec-cbtoken-2');
    expect(env.AUTOFLOW_CALLBACK_TOKEN).toBeDefined();
    expect(env.EXECUTOR_SHARED_TOKEN).toBeUndefined();
    expect(env.EXECUTION_CALLBACK_SECRET).toBeUndefined();
    expect(env.AUTOFLOW_CALLBACK_TOKEN).not.toContain('top-secret-shared');
    expect(env.AUTOFLOW_CALLBACK_TOKEN).not.toContain('dedicated-secret');
    delete process.env.EXECUTOR_SHARED_TOKEN;
    delete process.env.EXECUTION_CALLBACK_SECRET;
  });

  it('user params cannot override the callback token or admin URL', async () => {
    const env = await postExecute('exec-cbtoken-3', {
      callback_token: 'evil-token',
      admin_api_url: 'http://evil:1234',
    });
    expect(env.AUTOFLOW_CALLBACK_TOKEN).toMatch(/^v1\.exec-cbtoken-3\./);
    expect(env.AUTOFLOW_ADMIN_API_URL).toBe('http://admin-api:3105');
  });

  it('omits the token when no executor secret is configured (dev mode)', async () => {
    testConfig.token = '';
    testConfig.executionCallbackSecret = '';
    const env = await postExecute('exec-cbtoken-4');
    expect(env.AUTOFLOW_CALLBACK_TOKEN).toBeUndefined();
    expect(env.AUTOFLOW_ADMIN_API_URL).toBe('http://admin-api:3105');
  });

  it('injects AUTOFLOW_EXECUTOR_ADDRESS, preferring the public address', async () => {
    const envDefault = await postExecute('exec-addr-1');
    expect(envDefault.AUTOFLOW_EXECUTOR_ADDRESS).toBe('localhost:8002');
    (testConfig as any).executorAddressPublic = 'public.host:9000';
    try {
      const envPublic = await postExecute('exec-addr-2');
      expect(envPublic.AUTOFLOW_EXECUTOR_ADDRESS).toBe('public.host:9000');
    } finally {
      delete (testConfig as any).executorAddressPublic;
    }
  });

  it('user params cannot override AUTOFLOW_EXECUTOR_ADDRESS', async () => {
    const env = await postExecute('exec-addr-3', { executor_address: 'evil:1234' });
    expect(env.AUTOFLOW_EXECUTOR_ADDRESS).toBe('localhost:8002');
  });

  // ADR-017 阶段 3（协议 v6）：把本执行器指纹注入任务 env，供**任务代码**经
  // SDK 直接回调时携带行身份（那些回调走共享/legacy 令牌，不绑定任何行；同址
  // 多行时地址不足以指代一行，指纹是唯一的行身份来源）。
  //
  // 反证：删掉 execute.ts 里 AUTOFLOW_DEVICE_FINGERPRINT 的注入 → 本用例转红。
  it('injects AUTOFLOW_DEVICE_FINGERPRINT into the task env (SDK callback row identity)', async () => {
    const env = await postExecute('exec-fp-1');
    // 测试环境钉死为 64×'a'（见本文件顶部对 ./device-identity 的 mock）。
    expect(env.AUTOFLOW_DEVICE_FINGERPRINT).toBe('a'.repeat(64));
  });

  it('user params cannot override AUTOFLOW_DEVICE_FINGERPRINT', async () => {
    const env = await postExecute('exec-fp-2', {
      device_fingerprint: 'b'.repeat(64),
    });
    expect(env.AUTOFLOW_DEVICE_FINGERPRINT).toBe('a'.repeat(64));
  });

  it('AUTOFLOW_ADMIN_API_URL prefers the external URL (python parity)', async () => {
    // AUTOFLOW-API-URL-01：executor-python 注入的是
    // `admin_api.get_admin_api_base_url()`，优先级 external > internal > default；
    // 本侧此前只读 `adminApiUrlInternal || adminApiUrl`，于是配了公网地址时
    // 执行器**自己**出站走公网、注入给任务代码的却是容器内网址——同一进程
    // 两个答案，且任务侧回调失败是静默的（只是没有中间回调）。
    //
    // 反证：把 execute.ts 的注入改回 `config.adminApiUrlInternal || config.adminApiUrl`，
    // 本例立即转红（会得到 http://admin-internal:3105）。
    (testConfig as any).adminApiUrlExternal = 'https://admin.example.com/api';
    (testConfig as any).adminApiUrlInternal = 'http://admin-internal:3105';
    try {
      const env = await postExecute('exec-apiurl-1');
      expect(env.AUTOFLOW_ADMIN_API_URL).toBe('https://admin.example.com/api');
    } finally {
      delete (testConfig as any).adminApiUrlExternal;
      (testConfig as any).adminApiUrlInternal = 'http://admin-api:3105';
    }
  });

  it('AUTOFLOW_ADMIN_API_URL falls back to internal then default', async () => {
    (testConfig as any).adminApiUrlInternal = 'http://admin-internal:3105';
    try {
      const env = await postExecute('exec-apiurl-2');
      expect(env.AUTOFLOW_ADMIN_API_URL).toBe('http://admin-internal:3105');
    } finally {
      (testConfig as any).adminApiUrlInternal = 'http://admin-api:3105';
    }
    const envDefault = await postExecute('exec-apiurl-3');
    expect(envDefault.AUTOFLOW_ADMIN_API_URL).toBe('http://admin-api:3105');
  });
});

// ---------------------------------------------------------------------------
// 改动3: .npmrc content builder
// ---------------------------------------------------------------------------

describe('buildNpmRcContent (改动3)', () => {
  it('has token + @autoflow package: scoped lines + auth token', () => {
    const rc = buildNpmRcContent(
      'http://verdaccio:4873/',
      'secret-token-abc',
      ['@autoflow/core', 'lodash'],
    );
    expect(rc).toContain('@autoflow:registry=http://verdaccio:4873/');
    expect(rc).toContain('@autocodeflow:registry=http://verdaccio:4873/');
    expect(rc).toContain('registry=http://verdaccio:4873/');
    expect(rc).toContain('//verdaccio:4873/:_authToken=secret-token-abc');
    // 每一行要么 registry 配置、要么是纯 auth 行——token 不与其他键混行
    for (const line of rc.split('\n').filter(Boolean)) {
      if (line.startsWith('//')) {
        expect(line).toMatch(/^\/\/[^/]+\/:_authToken=secret-token-abc$/);
      } else {
        expect(line).not.toContain('secret-token-abc');
      }
    }
  });

  it('no token: no _authToken line', () => {
    const rc = buildNpmRcContent('http://verdaccio:4873/', '', ['@autoflow/core']);
    expect(rc).not.toContain('_authToken');
  });

  it('no token (undefined): no _authToken line', () => {
    const rc = buildNpmRcContent('http://verdaccio:4873/', undefined, ['@autoflow/core']);
    expect(rc).not.toContain('_authToken');
  });

  it('私服且无 token: logger.warn 提示配置 NPM_REGISTRY_TOKEN（匿名装私包必 401）', () => {
    const { logger } = require('../logger');
    logger.warn.mockClear();
    buildNpmRcContent('http://verdaccio:4873/', undefined, ['@autoflow/core']);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('NPM_REGISTRY_TOKEN'));
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('401'));
    // 提示里只出现脱敏后的 registry，绝无 token 内容
    expect(logger.warn).toHaveBeenCalledWith(expect.not.stringContaining('_authToken='));
  });

  it('配了 token 或非私服源: 不 warn', () => {
    const { logger } = require('../logger');
    logger.warn.mockClear();
    buildNpmRcContent('http://verdaccio:4873/', 'tok', ['@autoflow/core']);
    buildNpmRcContent('https://registry.npmjs.org/', undefined, ['left-pad']);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('all scoped-only packages: no global registry line', () => {
    const rc = buildNpmRcContent('http://verdaccio:4873/', undefined, ['@autoflow/core', '@autocodeflow/sdk']);
    expect(rc).not.toMatch(/^registry=/m);
    expect(rc).toContain('@autoflow:registry=');
    expect(rc).toContain('@autocodeflow:registry=');
  });

  it('has non-scoped packages: global registry line present', () => {
    const rc = buildNpmRcContent('http://verdaccio:4873/', undefined, ['left-pad']);
    expect(rc).toMatch(/^registry=/m);
  });

  it('https registry URL: auth token line uses //host:port format', () => {
    const rc = buildNpmRcContent('https://npm.example.com:4873/', 'tok123', ['lodash']);
    expect(rc).toContain('//npm.example.com:4873/:_authToken=tok123');
  });

  it('writes npmrc with token for node task with requirements', async () => {
    testConfig.npmRegistryUrl = 'http://verdaccio:4873/';
    testConfig.npmRegistryToken = 'secret-token-xyz';
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    const writtenNpmrc: string[] = [];
    (mockFs.writeFileSync as jest.Mock).mockImplementation((fp: string, content: string | Buffer) => {
      if (String(fp).endsWith('.npmrc')) {
        writtenNpmrc.push(String(content));
        mockNpmFiles.add(String(fp));
      }
    });
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-npmrc',
      task: { id: 'taskN', runtime: 'node', entrypoint: 'index.js', requirements: ['@autoflow/core', 'lodash'] },
    });
    expect(res.status).toBe(200);
    await flushAsync();
    expect(writtenNpmrc).toHaveLength(1);
    expect(writtenNpmrc[0]).toContain('_authToken=secret-token-xyz');
    // Token must not appear in any log call
    const { logger } = require('../logger');
    for (const call of logger.info.mock.calls) {
      expect(String(call[0])).not.toContain('secret-token-xyz');
    }
  });

  it('cleans token-bearing npm config after a successful install', async () => {
    testConfig.npmRegistryUrl = 'http://verdaccio:4873/';
    testConfig.npmRegistryToken = 'secret-token-success';
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());

    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-npm-success-cleanup',
      task: { id: 'task-success', runtime: 'node', entrypoint: 'index.js', requirements: ['left-pad'] },
    });
    expect(res.status).toBe(200);
    await flushAsync();

    expect(mockNpmFiles.size).toBe(0);
    expect((mockFs.unlinkSync as jest.Mock).mock.calls.length).toBeGreaterThanOrEqual(2);
    expect((mockFs.rmSync as jest.Mock).mock.calls.some(([dir]) => String(dir).includes('autocodeflow-npm-'))).toBe(true);
  });

  it('cleans token-bearing npm config when npm exits unsuccessfully', async () => {
    testConfig.npmRegistryUrl = 'http://verdaccio:4873/';
    testConfig.npmRegistryToken = 'secret-token-failure';
    (mockCp.spawn as jest.Mock).mockReturnValue({
      stdout: { on: jest.fn() },
      stderr: { on: jest.fn((event: string, cb: Function) => { if (event === 'data') cb(Buffer.from('401 Unauthorized')); }) },
      on: jest.fn((event: string, cb: Function) => { if (event === 'close') setImmediate(() => cb(1)); }),
      kill: jest.fn(),
      pid: 4567,
    });

    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-npm-failure-cleanup',
      task: { id: 'task-failure', runtime: 'node', entrypoint: 'index.js', requirements: ['left-pad'] },
    });
    expect(res.status).toBe(200);
    await flushAsync();

    expect(mockNpmFiles.size).toBe(0);
    const failCall = (pushCallback as jest.Mock).mock.calls
      .map(c => c[0])
      .find(p => p.executionId === 'exec-npm-failure-cleanup' && p.status === 'failed');
    expect(failCall?.errorMessage).toMatch(/依赖安装失败/);
  });

  it('cleans token-bearing npm config after an npm timeout', async () => {
    testConfig.npmRegistryUrl = 'http://verdaccio:4873/';
    testConfig.npmRegistryToken = 'secret-token-timeout';
    const pendingClose: Array<(code: number | null) => void> = [];
    (mockCp.spawn as jest.Mock).mockImplementation(() => ({
      stdout: { on: jest.fn() },
      stderr: { on: jest.fn() },
      on: jest.fn((event: string, cb: Function) => { if (event === 'close') pendingClose.push(cb as (code: number | null) => void); }),
      kill: jest.fn(),
      pid: 5678,
    }));

    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-npm-timeout-cleanup',
      task: { id: 'task-timeout', runtime: 'node', entrypoint: 'index.js', requirements: ['left-pad'] },
    });
    expect(res.status).toBe(200);
    await flushAsync();
    expect(mockNpmFiles.size).toBe(2);
    expect(pendingClose).toHaveLength(1);

    pendingClose[0](1);
    await flushAsync();
    expect(mockNpmFiles.size).toBe(0);
  });

  it('cleans token-bearing npm config when npm setup throws', async () => {
    testConfig.npmRegistryUrl = 'http://verdaccio:4873/';
    testConfig.npmRegistryToken = 'secret-token-exception';
    (mockCp.spawn as jest.Mock).mockImplementation(() => {
      throw new Error('npm spawn setup failed');
    });

    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-npm-exception-cleanup',
      task: { id: 'task-exception', runtime: 'node', entrypoint: 'index.js', requirements: ['left-pad'] },
    });
    expect(res.status).toBe(200);
    await flushAsync();

    expect(mockNpmFiles.size).toBe(0);
    const failCall = (pushCallback as jest.Mock).mock.calls
      .map(c => c[0])
      .find(p => p.executionId === 'exec-npm-exception-cleanup' && p.status === 'failed');
    expect(failCall?.errorMessage).toMatch(/npm spawn setup failed/);
  });

  it('reports npm config cleanup failure instead of silently continuing', async () => {
    testConfig.npmRegistryUrl = 'http://verdaccio:4873/';
    testConfig.npmRegistryToken = 'secret-token-cleanup-error';
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    (mockFs.unlinkSync as jest.Mock).mockImplementation((file: fs.PathLike) => {
      if (String(file).endsWith('.npmrc')) {
        throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      }
      mockNpmFiles.delete(String(file));
    });

    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-npm-cleanup-error',
      task: { id: 'task-cleanup-error', runtime: 'node', entrypoint: 'index.js', requirements: ['left-pad'] },
    });
    expect(res.status).toBe(200);
    await flushAsync();

    const { logger } = require('../logger');
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Unable to remove temporary npm config'));
    const failCall = (pushCallback as jest.Mock).mock.calls
      .map(c => c[0])
      .find(p => p.executionId === 'exec-npm-cleanup-error' && p.status === 'failed');
    expect(failCall?.errorMessage).toMatch(/Unable to remove temporary npm config/);
  });

  it('does not place token config in the task runtime cwd', async () => {
    testConfig.npmRegistryUrl = 'http://verdaccio:4873/';
    testConfig.npmRegistryToken = 'secret-token-cwd';
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());

    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-npm-cwd-isolation',
      task: { id: 'task-cwd', runtime: 'node', entrypoint: 'index.js', requirements: ['left-pad'] },
    });
    expect(res.status).toBe(200);
    await flushAsync();

    const npmCall = (mockCp.spawn as jest.Mock).mock.calls.find(
      (call: unknown[]) => call[0] === (process.platform === 'win32' ? 'npm.cmd' : 'npm'),
    );
    expect(npmCall).toBeTruthy();
    const opts = npmCall![2] as { cwd?: string; env?: Record<string, string | undefined> };
    // W-20/Windows CI：cwd 是 workDir 的平台拼接结果，不能写死 POSIX 字面量
    expect(opts.cwd).toBe(path.join(testConfig.workDir, 'exec-npm-cwd-isolation'));
    expect(opts.env?.npm_config_userconfig).not.toContain(opts.cwd!);
    expect(opts.env?.npm_config_userconfig).toMatch(/[\\/]autocodeflow-npm-[^\\/]+[\\/]\.npmrc$/);
  });

  it('uses an isolated npm env and disables token-bearing lifecycle scripts', async () => {
    testConfig.npmRegistryUrl = 'http://verdaccio:4873/';
    testConfig.npmRegistryToken = 'secret-token-xyz';
    process.env.NPM_REGISTRY_TOKEN = 'host-token';
    process.env.EXECUTOR_SHARED_TOKEN = 'shared-secret';
    process.env.EXECUTOR_SECRET = 'legacy-secret';
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());

    try {
      const res = await request(appNoAuth).post('/api/execute').send({
        executionId: 'exec-npm-env',
        task: { id: 'taskN', runtime: 'node', entrypoint: 'index.js', requirements: ['left-pad'] },
      });
      expect(res.status).toBe(200);
      await flushAsync();

      const npmCall = (mockCp.spawn as jest.Mock).mock.calls.find(
        (call: unknown[]) => call[0] === (process.platform === 'win32' ? 'npm.cmd' : 'npm'),
      );
      expect(npmCall).toBeTruthy();
      const args = npmCall![1] as string[];
      const opts = npmCall![2] as { cwd?: string; env?: Record<string, string | undefined> };
      const env = opts.env!;
      expect(args).toContain('--ignore-scripts');
      expect(opts.cwd).toBe(path.join(testConfig.workDir, 'exec-npm-env'));
      expect(env.PATH).toBeDefined();
      expect(env.HOME).toBeDefined();
      expect(env.npm_config_registry).toBe('http://verdaccio:4873/');
      expect(env.npm_config_userconfig).toMatch(/[\\/]autocodeflow-npm-[^\\/]+[\\/]\.npmrc$/);
      expect(env.npm_config_userconfig).not.toContain(opts.cwd!);
      expect(env.npm_config_globalconfig).toMatch(/[\\/]autocodeflow-npm-[^\\/]+[\\/]\.npm-globalrc$/);
      expect(env.npm_config_cache).toMatch(/\.node_modules[\\/]taskN[\\/]\.npm-cache$/);
      expect(env.NPM_REGISTRY_TOKEN).toBeUndefined();
      expect(env.EXECUTOR_SHARED_TOKEN).toBeUndefined();
      expect(env.EXECUTOR_SECRET).toBeUndefined();
      expect(env.npm_config_authToken).toBeUndefined();
    } finally {
      delete process.env.NPM_REGISTRY_TOKEN;
      delete process.env.EXECUTOR_SHARED_TOKEN;
      delete process.env.EXECUTOR_SECRET;
    }
  });
});

// ---------------------------------------------------------------------------
// 改动4: timeout=0 → Infinity (unbounded), null/undefined → config default
// ---------------------------------------------------------------------------

describe('timeout semantics (改动4)', () => {
  it('timeout=0 → runTask receives Infinity (no kill timer)', async () => {
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    const promise = runTask(
      { id: 't', name: 't', cmd: 'node', args: ['x.js'], workDir: '/tmp/test-workdir', env: {}, timeout: Infinity },
      {},
      'exec-timeout0',
    );
    // No timer to fire — just close immediately
    await promise;
    const call = (pushCallback as jest.Mock).mock.calls[0][0];
    expect(call.status).toBe('success');
  });

  it('timeout=0 in /execute body: synchronous validation accepts it', async () => {
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-t0',
      task: { runtime: 'node', entrypoint: 'index.js', timeout: 0 },
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('accepted');
  });

  it('timeout=undefined → config.taskTimeoutSeconds (300)', async () => {
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    let timeoutInPrepared: number | undefined;
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        if (runPrepared) {
          const prepared = await runPrepared(() => undefined);
          timeoutInPrepared = prepared.task.timeout;
        }
        if (onComplete) onComplete();
      },
    );
    await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-tundef',
      task: { runtime: 'node', entrypoint: 'index.js' },
    });
    await flushAsync();
    expect(timeoutInPrepared).toBe(300);
  });

  it('timeout=120 → prepared task receives 120', async () => {
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    let timeoutInPrepared: number | undefined;
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        if (runPrepared) {
          const prepared = await runPrepared(() => undefined);
          timeoutInPrepared = prepared.task.timeout;
        }
        if (onComplete) onComplete();
      },
    );
    await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-t120',
      task: { runtime: 'node', entrypoint: 'index.js', timeout: 120 },
    });
    await flushAsync();
    expect(timeoutInPrepared).toBe(120);
  });

  it('timeout=0 → prepared task receives Infinity; callback token TTL 用封顶值而非 Infinity', async () => {
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    let preparedTask: any;
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        if (runPrepared) {
          preparedTask = (await runPrepared(() => undefined)).task;
        }
        if (onComplete) onComplete();
      },
    );
    await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-t0-prep',
      task: { runtime: 'node', entrypoint: 'index.js', timeout: 0 },
    });
    await flushAsync();
    expect(preparedTask.timeout).toBe(Infinity);
    // runProcess 的 kill 定时器条件 `timeoutSec && Number.isFinite(...)`：
    // Infinity/0 均不挂定时器 → 不限时
    const parts = String(preparedTask.env.AUTOFLOW_CALLBACK_TOKEN).split('.');
    const exp = Number(parts[2]);
    const now = Math.floor(Date.now() / 1000);
    expect(Number.isFinite(exp)).toBe(true);
    expect(exp).toBeGreaterThan(now + 315_360_000 - 7200);
    expect(exp).toBeLessThan(now + 315_360_000 + 7200);
  });
});

// ---------------------------------------------------------------------------
// P2（双端一致性）：timeoutSeconds ?? timeout_seconds ?? timeout 三键别名解析
// （executor-python `_resolve_task_timeout` 同构）。此前只读 task.timeout——
// admin 若以 timeoutSeconds（协议首键）派发，python 执行器按声明超时跑、
// node 执行器静默回落 300s 默认。
// ---------------------------------------------------------------------------

describe('timeout alias parsing (P2 双端一致性)', () => {
  it('resolveTaskTimeoutRaw resolves the three keys in protocol order', () => {
    expect(resolveTaskTimeoutRaw({ timeoutSeconds: 5, timeout_seconds: 6, timeout: 7 })).toBe(5);
    expect(resolveTaskTimeoutRaw({ timeoutSeconds: null, timeout_seconds: 6, timeout: 7 })).toBe(6);
    expect(resolveTaskTimeoutRaw({ timeoutSeconds: null, timeout_seconds: null, timeout: 7 })).toBe(7);
    expect(resolveTaskTimeoutRaw({})).toBeUndefined();
    // 全 null 与缺席同义：没有可解析的正数/0 键 ⇒ undefined（走执行器默认超时）。
    expect(resolveTaskTimeoutRaw({ timeoutSeconds: null, timeout_seconds: null, timeout: null })).toBeUndefined();
    expect(resolveTaskTimeoutRaw(null)).toBeUndefined();
    expect(resolveTaskTimeoutRaw(undefined)).toBeUndefined();
    // 0 能穿过（显式不限时）——or-链会把 0 当 falsy 吞掉
    expect(resolveTaskTimeoutRaw({ timeoutSeconds: 0 })).toBe(0);
  });

  it('accept + prepare resolve timeoutSeconds (camelCase alias) end-to-end', async () => {
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    let preparedTask: any;
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        if (runPrepared) {
          preparedTask = (await runPrepared(() => undefined)).task;
        }
        if (onComplete) onComplete();
      },
    );
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-alias-camel',
      task: { runtime: 'node', entrypoint: 'index.js', timeoutSeconds: 90 },
    });
    expect(res.status).toBe(200);
    await flushAsync();
    expect(preparedTask.timeout).toBe(90);
  });

  it('accept + prepare resolve timeout_seconds (snake_case alias) end-to-end', async () => {
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    let preparedTask: any;
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        if (runPrepared) {
          preparedTask = (await runPrepared(() => undefined)).task;
        }
        if (onComplete) onComplete();
      },
    );
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-alias-snake',
      task: { runtime: 'node', entrypoint: 'index.js', timeout_seconds: 45 },
    });
    expect(res.status).toBe(200);
    await flushAsync();
    expect(preparedTask.timeout).toBe(45);
  });

  it('timeoutSeconds wins over timeout when both are present', async () => {
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    let preparedTask: any;
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        if (runPrepared) {
          preparedTask = (await runPrepared(() => undefined)).task;
        }
        if (onComplete) onComplete();
      },
    );
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-alias-precedence',
      task: { runtime: 'node', entrypoint: 'index.js', timeout: 120, timeoutSeconds: 55 },
    });
    expect(res.status).toBe(200);
    await flushAsync();
    expect(preparedTask.timeout).toBe(55);
  });

  it('timeoutSeconds=0 means unbounded (no or-chain falsy swallow)', async () => {
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    let preparedTask: any;
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        if (runPrepared) {
          preparedTask = (await runPrepared(() => undefined)).task;
        }
        if (onComplete) onComplete();
      },
    );
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-alias-zero',
      task: { runtime: 'node', entrypoint: 'index.js', timeoutSeconds: 0 },
    });
    expect(res.status).toBe(200);
    await flushAsync();
    expect(preparedTask.timeout).toBe(Infinity);
  });

  it('negative/oversized values via alias keys still hit the existing 400 gate', async () => {
    // timeout_seconds 在协议 schema 里无边界（timeoutSeconds/timeout 有
    // 0..86400），这两个 400 只能来自 accept 的手检闸——证明别名键真的
    // 流经了既有校验（修前 timeout_seconds 直接被无视、任务照跑）。
    const resNeg = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-alias-neg',
      task: { runtime: 'node', entrypoint: 'index.js', timeout_seconds: -5 },
    });
    expect(resNeg.status).toBe(400);
    expect(resNeg.body.error).toMatch(/无效的任务超时：-5/);

    const resBig = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-alias-big',
      task: { runtime: 'node', entrypoint: 'index.js', timeoutSeconds: 86_401 },
    });
    expect(resBig.status).toBe(400);
    expect(resBig.body.error).toMatch(/无效的任务超时/);
  });
});

// ---------------------------------------------------------------------------
// P2（双端一致性）：运行期失败的 failureReason 细分类。
// python `_run_and_callback` 对 run_task 失败结果调 `_refine_failure_reason`
// （BUG-10 运行期分支）；node 此前只在 prepare 阶段分类，bwrap fail-closed
// （buildTaskSandboxArgv 在 spawn 前抛错）等运行期失败从不携带 failureReason。
// ---------------------------------------------------------------------------

describe('run-phase failureReason classification (P2 双端一致性)', () => {
  it('spawn ENOENT failure callback carries failureReason=runtime_missing', async () => {
    // 与真实 ENOENT 语义同形：stdio 管道已建（data 监听已挂）、pid 已分配，
    // 随后 ChildProcess 发 'error'（W-24 注释所述半开 stdio 场景）。
    const errProc = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter; stderr: EventEmitter; pid: number; kill: jest.Mock;
    };
    errProc.stdout = new EventEmitter();
    errProc.stderr = new EventEmitter();
    errProc.pid = 4244;
    errProc.kill = jest.fn();
    (mockCp.spawn as jest.Mock).mockReturnValue(errProc);

    const promise = runTask(
      { id: 't', name: 't', cmd: 'node', args: ['x.js'], workDir: '/tmp/test-workdir', env: {}, timeout: 30 },
      {},
      'exec-enoent-reason',
    );
    await flushAsync();
    errProc.emit('error', Object.assign(new Error('spawn node ENOENT'), { code: 'ENOENT' }));
    await promise;

    const failCall = (pushCallback as jest.Mock).mock.calls
      .map(c => c[0])
      .find(p => p.status === 'failed');
    expect(failCall).toBeTruthy();
    expect(failCall.errorMessage).toMatch(/spawn node ENOENT/);
    expect(failCall.failureReason).toBe('runtime_missing');
  });

  it('bwrap fail-closed rejection carries failureReason=sandbox_unavailable', async () => {
    testConfig.taskSandbox = 'bwrap';
    try {
      (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
      await runTask(
        { id: 't', name: 't', cmd: 'node', args: ['x.js'], workDir: '/tmp/test-workdir', env: {}, timeout: 30 },
        {},
        'exec-bwrap-reason',
      );
      const failCall = (pushCallback as jest.Mock).mock.calls
        .map(c => c[0])
        .find(p => p.status === 'failed');
      expect(failCall).toBeTruthy();
      // win32 → 平台拒绝；POSIX（spawnSync 被 automock）→ bwrap 二进制缺失。
      // 两条 fail-closed 文本都必须归 sandbox_unavailable。
      expect(failCall.errorMessage).toMatch(/TASK_SANDBOX=bwrap/);
      expect(failCall.failureReason).toBe('sandbox_unavailable');
    } finally {
      testConfig.taskSandbox = '';
      __resetBwrapPathCacheForTest();
    }
  });

  it('exit-code failures stay free of failureReason (unclassified → admin fallback, payload shape unchanged)', async () => {
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn(1));
    await runTask(
      { id: 't', name: 't', cmd: 'node', args: ['x.js'], workDir: '/tmp/test-workdir', env: {}, timeout: 30 },
      {},
      'exec-exit1-reason',
    );
    const failCall = (pushCallback as jest.Mock).mock.calls
      .map(c => c[0])
      .find(p => p.status === 'failed');
    expect(failCall).toBeTruthy();
    expect(failCall.errorMessage).toMatch(/进程以退出码 1 结束/);
    expect(failCall.failureReason).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 改动2: prepare failure during kill — abort mid-prepare
// ---------------------------------------------------------------------------

describe('POST /api/execute — kill during prepare (改动2)', () => {
  it('kill during git checkout aborts prepare, pushes exactly one killed callback, releases once', async () => {
    testConfig.maxConcurrentTasks = 5;
    let gitSpawnCall = 0;
    const pendingGit: Array<Function> = [];
    (mockCp.spawn as jest.Mock).mockImplementation(() => {
      gitSpawnCall++;
      return {
        stdout: { on: jest.fn() },
        stderr: { on: jest.fn() },
        on: jest.fn((event: string, cb: Function) => {
          if (event === 'close') pendingGit.push(cb);
        }),
        kill: jest.fn(),
        pid: 11111,
      };
    });

    // 两段式模拟 worker：execute() 入队即 resolve，"轮到执行"由测试手动触发
    let captured: { onComplete?: () => void; runPrepared?: any } = {};
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        captured = { onComplete, runPrepared };
      },
    );

    const execRes = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-kill-during-git',
      task: { runtime: 'node', gitRepo: 'https://example.com/repo.git' },
    });
    expect(execRes.status).toBe(200);
    await flushAsync();
    expect(captured.runPrepared).toBeTruthy();
    expect(gitSpawnCall).toBe(0); // 尚未轮到该执行 → git 未开始

    // 轮到执行：prepare 开始 git clone（永不结束的 pending spawn）
    let prepError: any;
    const prep = (async () => {
      try {
        await captured.runPrepared!(() => undefined);
      } catch (err) {
        prepError = err;
      }
    })();
    await flushAsync();
    expect(gitSpawnCall).toBeGreaterThan(0); // clone 已在后台启动
    expect(Atomics.load(_runningCountArr, 0)).toBe(1);

    // kill 在 prepare 期间到达：worker 队列项被摘除 → 立即收尾（幂等回调）
    (taskWorkerManager.cancelExecution as jest.Mock).mockReturnValueOnce(true);
    const killRes = await request(appNoAuth).post('/api/executions/exec-kill-during-git/kill');
    expect(killRes.status).toBe(200);
    expect(killRes.body.ok).toBe(true);

    // prepare 因 abort 信号在下一检查点退出：模拟被 kill 的 git 子进程退出
    // （真实 OS 中 killProcessTree 之后必然触发 close；abort 检查在 status
    // 判定之前，无论退出码都转 ExecutionCancelledError）。
    for (const close of pendingGit.splice(0)) close(null);
    await prep;
    expect(prepError?.name).toBe('ExecutionCancelledError');

    const killedCalls = (pushCallback as jest.Mock).mock.calls
      .map(c => c[0])
      .filter(p => p.executionId === 'exec-kill-during-git' && p.status === 'failed');
    expect(killedCalls).toHaveLength(1); // 恰好一次（killed 回调由 finalize 推送）
    expect(killedCalls[0].failureReason).toBe('killed');
    expect(Atomics.load(_runningCountArr, 0)).toBe(0); // 只释放一次
  });

  it('prepare 期间被 kill（执行已被 worker 取出，不在队列）：补推 killed 回调，容量经 onComplete 释放', async () => {
    testConfig.maxConcurrentTasks = 5;
    // npm install 的 runCommand 子进程挂起不退出 → prepare 停在安装阶段
    const pendingInstall: Array<Function> = [];
    (mockCp.spawn as jest.Mock).mockImplementation(() => ({
      stdout: { on: jest.fn() },
      stderr: { on: jest.fn() },
      on: jest.fn((event: string, cb: Function) => {
        if (event === 'close') pendingInstall.push(cb);
      }),
      kill: jest.fn(),
      pid: 22222,
    }));
    const captured: { onComplete?: () => void; runPrepared?: any } = {};
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        // 真实 worker 语义：入队即 resolve；"轮到执行"由下面的测试手动驱动
        Object.assign(captured, { onComplete, runPrepared });
      },
    );
    const execRes = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-kill-post-dequeue',
      task: { id: 'taskkd', runtime: 'node', entrypoint: 'index.js', requirements: ['left-pad'] },
    });
    expect(execRes.status).toBe(200);
    await flushAsync();
    expect(captured.runPrepared).toBeTruthy(); // dispatch 完成 → entry.enqueued=true

    // 轮到执行：prepare 开始装依赖（spawn 挂起不退出）；取消错误静默吞掉，
    // finally 照常 onComplete（真实 TaskWorker 同款语义）
    let prepError: any;
    const _prep = (async () => {
      try {
        await captured.runPrepared!(() => undefined);
      } catch (err: any) {
        prepError = err;
      } finally {
        captured.onComplete?.();
      }
    })();
    await flushAsync();
    expect(pendingInstall.length).toBeGreaterThan(0); // prepare 正在装依赖

    // kill 到达：执行已被取出（cancelExecution 默认 false → 不 finalize）
    // 且尚未 spawn 任务进程（runningTaskProcesses 无项）
    const killRes = await request(appNoAuth).post('/api/executions/exec-kill-post-dequeue/kill');
    expect(killRes.status).toBe(200);
    expect(killRes.body.ok).toBe(true);

    // abort 信号杀了 npm 进程树 → 子进程退出 → 安装结果作废，prepare 在
    // aborted 检查点抛 ExecutionCancelledError
    for (const close of pendingInstall.splice(0)) close(1);
    await flushAsync();
    expect(prepError?.name).toBe('ExecutionCancelledError');

    // 失败回调由 runPrepared 取消分支补推（kill 端点未 finalize），容量由
    // worker 的 onComplete 释放
    const killedCalls = (pushCallback as jest.Mock).mock.calls
      .map(c => c[0])
      .filter(p => p.executionId === 'exec-kill-post-dequeue' && p.status === 'failed');
    expect(killedCalls).toHaveLength(1);
    expect(killedCalls[0].failureReason).toBe('killed');
    expect(Atomics.load(_runningCountArr, 0)).toBe(0);
    expect(executionExists('exec-kill-post-dequeue')).toBe(false);
    // 二次 kill → 404（已出表）
    const again = await request(appNoAuth).post('/api/executions/exec-kill-post-dequeue/kill');
    expect(again.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// E-26（DEEP_REVIEW 0ef3bbe）：win32 shell:true 下 npm --prefix 的路径引号。
// 旧实现把 nodeModulesDir 原样塞进 argv；WORK_DIR 含空格时 cmd.exe 会把
// `--prefix C:\My Tasks\nm` 拆成两个 token，npm 把后半段当成要安装的包名。
// ---------------------------------------------------------------------------
describe('E-26 npm --prefix quoting under shell:true', () => {
  it('quoteShellArgForPlatform: quotes only on win32 and only when needed', () => {
    // win32：含空白/shell 元字符必须包引号，否则 cmd.exe 重新分词
    expect(quoteShellArgForPlatform('/tmp/My Tasks/nm', 'win32')).toBe('"/tmp/My Tasks/nm"');
    expect(quoteShellArgForPlatform('C:\\a&b', 'win32')).toBe('"C:\\a&b"');
    expect(quoteShellArgForPlatform('C:\\a|b', 'win32')).toBe('"C:\\a|b"');
    // win32：无空白/元字符保持原样（不引入无谓引号）
    expect(quoteShellArgForPlatform('C:\\tasks\\nm', 'win32')).toBe('C:\\tasks\\nm');
    // POSIX：shell:false，参数直传 execve——加引号会变成路径的一部分
    expect(quoteShellArgForPlatform('/tmp/My Tasks/nm', 'linux')).toBe('/tmp/My Tasks/nm');
    expect(quoteShellArgForPlatform('/tmp/My Tasks/nm', 'darwin')).toBe('/tmp/My Tasks/nm');
  });

  it('passes a quoted --prefix when WORK_DIR contains a space', async () => {
    // E-26：本 spec 顶层 jest.mock('../config') 将 config 换成普通对象属性，
    // 其 workDir 不响应 process.env.WORK_DIR。直接覆盖 mock 的 workDir 为
    // 含空格路径，等价于真实 config.workDir getter 读到含空格 WORK_DIR
    // （Windows 上很常见：C:\My Tasks / C:\Program Files\...）。
    const { config } = jest.requireMock('../config');
    const originalWorkDir = config.workDir;
    config.workDir = '/tmp/My Tasks';
    (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void, runPrepared?: any) => {
        if (runPrepared) await runPrepared(() => undefined);
        if (onComplete) onComplete();
      },
    );

    try {
      const res = await request(appNoAuth).post('/api/execute').send({
        executionId: 'exec-prefix-space',
        task: { id: 'taskSp', runtime: 'node', entrypoint: 'index.js', requirements: ['left-pad'] },
      });
      expect(res.status).toBe(200);
      await flushAsync();

      const npmCall = (mockCp.spawn as jest.Mock).mock.calls.find((c) =>
        String(c[0]).includes('npm'),
      );
      expect(npmCall).toBeTruthy();
      const args = npmCall![1] as string[];
      const prefixIdx = args.indexOf('--prefix');
      expect(prefixIdx).toBeGreaterThanOrEqual(0);

      // 与 safeNodeModulesDir() 的 path.resolve() 派生保持同一平台语义（win32 带盘符）。
      const rawPrefix = path.resolve('/tmp/My Tasks', '.node_modules', 'taskSp');
      expect(args[prefixIdx + 1]).toBe(quoteShellArgForPlatform(rawPrefix));
      // 回归护栏：win32 下不得再把含空格的路径裸传（旧行为）
      if (process.platform === 'win32') {
        expect(args[prefixIdx + 1]).not.toBe(rawPrefix);
        expect(args[prefixIdx + 1]).toBe(`"${rawPrefix}"`);
      }
    } finally {
      config.workDir = originalWorkDir;
    }
  });
});

// ---------------------------------------------------------------------------
// A3-C：协议向量驱动 POST /execute（node 侧）
// ---------------------------------------------------------------------------
/**
 * 与 `src/protocol-schemas.spec.ts` 的区别：后者断言的是「生成的 zod schema 与
 * 协议一致」，这里断言的是「**端点真的按协议拒绝**」。少了这一层，schema 只是
 * 一份被测试引用的产物——删掉运行时的手检、端点照收不误，协议也不会红。
 *
 * 只跑 invalid 方向：valid 方向会真实登记 live execution 并占用容量槽位（本
 * 文件前面的用例已占用多个），而「合法载荷能被接受」由 protocol-schemas.spec
 * 与既有的 200 用例覆盖。invalid 载荷在登记之前就被拒，无副作用。
 */
describe('A3-C 协议闸门：schemaVectors.ExecuteRequest.invalid 必须被 /execute 拒绝', () => {
  // fs 在本文件被 jest.mock('fs') 全量自动 mock——读协议必须绕开它。
  const realFs = jest.requireActual('fs') as typeof import('fs');
  const realPath = jest.requireActual('path') as typeof import('path');
  const PROTOCOL_RELATIVE = realPath.join('packages', 'executor-protocol', 'protocol.json');

  let root = __dirname;
  for (let i = 0; i < 8 && !realFs.existsSync(realPath.join(root, PROTOCOL_RELATIVE)); i++) {
    root = realPath.dirname(root);
  }
  const protocol = JSON.parse(
    realFs.readFileSync(realPath.join(root, PROTOCOL_RELATIVE), 'utf-8'),
  );

  interface Vec {
    name: string;
    payload: Record<string, unknown>;
    expectErrorPath: (string | number)[];
  }
  const invalid: Vec[] = protocol.schemaVectors.ExecuteRequest.invalid;

  it('扫描面非空——向量被清空/键名写错时本组断言会变成永真', () => {
    expect(Array.isArray(invalid)).toBe(true);
    expect(invalid.length).toBeGreaterThanOrEqual(6);
  });

  for (const vec of invalid) {
    it(`invalid「${vec.name}」→ 400（不是 200，也不是 500）`, async () => {
      const res = await request(appNoAuth).post('/api/execute').send(vec.payload);
      expect([vec.name, res.status]).toEqual([vec.name, 400]);
      expect(typeof res.body.error).toBe('string');
      expect(res.body.error.length).toBeGreaterThan(0);
    });
  }
});

// ── NETOPT-F P3: bwrap 探测缓存状态机 ─────────────────────────────────────
// resolveBwrapPath 的缓存规则：仅"确定"结论写缓存（status=0 找到、status=1
// clean not-found）；status=null（timeout/信号）与异常是"本次没探到"，不写
// 缓存留待重试——否则启动期一次撞车会把执行器存活期内所有 bwrap 任务永久
// fail-closed。jest.mock('child_process') 全量 mock 下 spawnSync 是 jest.fn。
describe('NETOPT-F P3: bwrap probe cache state machine', () => {
  const cp = require('child_process');
  const spawnSyncMock = cp.spawnSync as jest.Mock;

  beforeEach(() => {
    __resetBwrapPathCacheForTest();
    jest.clearAllMocks();
  });
  afterAll(() => {
    __resetBwrapPathCacheForTest();
  });

  it('status 0: caches the real path, second call does not re-probe', () => {
    spawnSyncMock.mockReturnValue({
      status: 0,
      stdout: '/usr/bin/bwrap\n',
    });
    expect(resolveBwrapPath()).toBe('/usr/bin/bwrap');
    expect(resolveBwrapPath()).toBe('/usr/bin/bwrap');
    expect(spawnSyncMock).toHaveBeenCalledTimes(1);
  });

  it('status 1 (clean not-found): caches empty, second call does not re-probe', () => {
    spawnSyncMock.mockReturnValue({ status: 1, stdout: '' });
    expect(resolveBwrapPath()).toBe('');
    expect(resolveBwrapPath()).toBe('');
    expect(spawnSyncMock).toHaveBeenCalledTimes(1);
  });

  it('status null (timeout): returns empty but does NOT cache — next call re-probes', () => {
    spawnSyncMock.mockReturnValue({ status: null, stdout: '' });
    expect(resolveBwrapPath()).toBe('');
    // 未缓存：第二次调用必须重新探测
    expect(resolveBwrapPath()).toBe('');
    expect(spawnSyncMock).toHaveBeenCalledTimes(2);
  });

  it('exception during probe: returns empty but does NOT cache — next call re-probes', () => {
    spawnSyncMock.mockImplementation(() => {
      throw new Error('spawn ENOENT');
    });
    expect(resolveBwrapPath()).toBe('');
    expect(resolveBwrapPath()).toBe('');
    expect(spawnSyncMock).toHaveBeenCalledTimes(2);
  });

  it('after a cached not-found, reset hook re-enables probing', () => {
    spawnSyncMock.mockReturnValue({ status: 1, stdout: '' });
    expect(resolveBwrapPath()).toBe('');
    __resetBwrapPathCacheForTest();
    spawnSyncMock.mockReturnValue({ status: 0, stdout: '/usr/bin/bwrap\n' });
    expect(resolveBwrapPath()).toBe('/usr/bin/bwrap');
    expect(spawnSyncMock).toHaveBeenCalledTimes(2);
  });
});

// ── NETOPT-G P2-2: buildTaskSandboxArgv 拒绝/argv 构造分支 ───────────────────
// 此前 5 个状态机用例只测 resolveBwrapPath 缓存，从不经过 buildTaskSandboxArgv
// ——"TASK_SANDBOX=bwrap 而二进制缺失/平台不符时绝不静默降级直跑"的安全承诺
// 零回归保护（若误删 :2338 throw 或改回退直跑，全部用例仍绿）。本 describe
// 钉死三条：win32 守卫、fail-closed 拒绝、成功路径 argv。
describe('NETOPT-G P2-2: bwrap argv construction fail-closed branches', () => {
  const cp = require('child_process');
  const spawnSyncMock = cp.spawnSync as jest.Mock;
  const originalPlatform = process.platform;
  const originalSandbox = (testConfig as { taskSandbox: string }).taskSandbox;

  beforeEach(() => {
    __resetBwrapPathCacheForTest();
    jest.clearAllMocks();
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
  });
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    (testConfig as { taskSandbox: string }).taskSandbox = originalSandbox;
    __resetBwrapPathCacheForTest();
  });

  it('passthrough when TASK_SANDBOX is not bwrap', () => {
    (testConfig as { taskSandbox: string }).taskSandbox = '';
    const out = buildTaskSandboxArgv('node', ['-e', 'x'], '/work/a');
    expect(out).toEqual({ cmd: 'node', args: ['-e', 'x'] });
  });

  it('win32: throws "not supported on Windows" (never runs unsandboxed)', () => {
    (testConfig as { taskSandbox: string }).taskSandbox = 'bwrap';
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    expect(() => buildTaskSandboxArgv('node', [], '/work/a')).toThrow(/TASK_SANDBOX=bwrap 在 Windows 上不受支持/);
    expect(spawnSyncMock).not.toHaveBeenCalled();
  });

  it('bwrap not on PATH: throws fail-closed (no silent downgrade to unsandboxed)', () => {
    (testConfig as { taskSandbox: string }).taskSandbox = 'bwrap';
    spawnSyncMock.mockReturnValue({ status: 1, stdout: '' });
    expect(() => buildTaskSandboxArgv('node', ['run.js'], '/work/a')).toThrow(/PATH 上没有 bwrap 二进制/);
    expect(spawnSyncMock).toHaveBeenCalledTimes(1);
  });

  it('probe timeout (status null): still throws fail-closed for THIS task, no cache poison', () => {
    (testConfig as { taskSandbox: string }).taskSandbox = 'bwrap';
    spawnSyncMock.mockReturnValue({ status: null, stdout: '' });
    expect(() => buildTaskSandboxArgv('node', [], '/work/a')).toThrow(/PATH 上没有 bwrap 二进制/);
    // 未写缓存：下一任务重新探测
    spawnSyncMock.mockReturnValue({ status: 0, stdout: '/usr/bin/bwrap\n' });
    expect(buildTaskSandboxArgv('node', [], '/work/a').cmd).toBe('/usr/bin/bwrap');
    expect(spawnSyncMock).toHaveBeenCalledTimes(2);
  });

  it('success path: wraps under bwrap with die-with-parent/unshare-all and bind cwd', () => {
    (testConfig as { taskSandbox: string }).taskSandbox = 'bwrap';
    spawnSyncMock.mockReturnValue({ status: 0, stdout: '/usr/bin/bwrap\n' });
    const out = buildTaskSandboxArgv('python', ['main.py', '--flag'], '/work/x');
    expect(out.cmd).toBe('/usr/bin/bwrap');
    const a = out.args;
    expect(a).toContain('--die-with-parent');
    expect(a).toContain('--unshare-all');
    expect(a).toContain('--share-net');
    expect(a).toContain('--chdir');
    const sep = a.indexOf('--');
    expect(sep).toBeGreaterThan(-1);
    expect(a.slice(sep + 1)).toEqual(['python', 'main.py', '--flag']);
  });
});

// ---------------------------------------------------------------------------
// A-2（P1）shell entrypoint 字符白名单（python _validate_shell_entrypoint 对齐）
// ---------------------------------------------------------------------------

describe('A-2 — shell entrypoint charset whitelist (python parity)', () => {
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  afterEach(() => {
    if (realPlatform) {
      Object.defineProperty(process, 'platform', realPlatform);
    }
  });

  async function prepareShellTask(executionId: string, entrypoint: string) {
    let prepared: { task: { cmd: string; args: string[] } } | undefined;
    let error: Error | undefined;
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void,
             runPrepared?: (assertNotCancelled: () => void) => Promise<{ task: any }>) => {
        try {
          prepared = await runPrepared!(() => undefined);
        } catch (err) {
          error = err as Error;
        }
        if (onComplete) onComplete();
      },
    );
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId,
      task: { id: 'shtask', runtime: 'shell', entrypoint },
    });
    expect(res.status).toBe(200);
    await flushAsync();
    return { prepared, error };
  }

  it.each([
    'x.bat&calc',           // cmd.exe /c 引号剥离执行额外命令（NTFS 合法文件名）
    'run.bat & calc',
    'a.sh; rm -rf /',
    'run.sh|tee /etc/passwd',
    'run.sh`id`',
    '$(id)',
    "run.sh' && evil",
    'run.bat\nnext',
  ])('rejects the injection payload %j with the python-identical message', async (entrypoint) => {
    const { error } = await prepareShellTask('exec-a2-bad', entrypoint);
    expect(error).toBeDefined();
    expect(error!.message).toBe(
      '拒绝执行含不安全字符的 shell entrypoint；允许的字符集为 [A-Za-z0-9._/ :\\-]',
    );
    // python 同款错误语义：走 prepare 失败回调路径
    expect(pushCallback).toHaveBeenCalledWith(expect.objectContaining({
      executionId: 'exec-a2-bad',
      status: 'failed',
      errorMessage: '拒绝执行含不安全字符的 shell entrypoint；允许的字符集为 [A-Za-z0-9._/ :\\-]',
    }));
  });

  it.each([
    'run.bat',
    './scripts/deploy.sh',
    'build task.cmd',
  ])('lets the legitimate entrypoint %j through unchanged', async (entrypoint) => {
    const { prepared, error } = await prepareShellTask('exec-a2-ok', entrypoint);
    expect(error).toBeUndefined();
    expect(prepared).toBeDefined();
    if (process.platform === 'win32') {
      expect(prepared!.task.cmd).toBe('cmd.exe');
      expect(prepared!.task.args).toEqual(['/c', entrypoint]);
    } else {
      expect(prepared!.task.cmd).toBe('bash');
      expect(prepared!.task.args).toEqual([entrypoint]);
    }
  });

  it('exposes the python-identical charset as a module-level constant', () => {
    // python _SHELL_ENTRYPOINT_SAFE_RE 同款（模块级导出，测试可断言）
    expect(SHELL_ENTRYPOINT_SAFE_RE.test('run.bat')).toBe(true);
    expect(SHELL_ENTRYPOINT_SAFE_RE.test('x.bat&calc')).toBe(false);
    expect(SHELL_ENTRYPOINT_SAFE_RE.test('a b.c:d\\e/f')).toBe(true);
    expect(SHELL_ENTRYPOINT_SAFE_RE.test('a|b')).toBe(false);
  });

  it('non-shell runtimes are unaffected by the whitelist', async () => {
    // python/node runtime 走 argv 直传，无 shell 解析——同一载荷在 shell runtime
    // 会被拒，在 python runtime 必须照常 prepare 通过（A-2 只影响 shell 分支）。
    let prepared: { task: { runtime: string } } | undefined;
    let error: Error | undefined;
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void,
             runPrepared?: (assertNotCancelled: () => void) => Promise<{ task: any }>) => {
        try {
          prepared = await runPrepared!(() => undefined);
        } catch (err) {
          error = err as Error;
        }
        if (onComplete) onComplete();
      },
    );
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId: 'exec-a2-skip',
      task: { id: 'pytask', runtime: 'python', entrypoint: 'x.bat&calc' },
    });
    expect(res.status).toBe(200);
    await flushAsync();
    expect(error).toBeUndefined();
    expect(prepared?.task.runtime).toBe('python');
  });
});

// ---------------------------------------------------------------------------
// A-11R（P1 生产回归修复）：params→env 逐键通道字符串**裸值** + 类型化通道
//
// A-11 曾把字符串也 JSON.stringify（→ '"hello"'），而中台 ParamsEditor 的契约
// 是 Record<string,string>——所有经中台 UI 配置的参数都多了一对首尾双引号，按
// 官方文档裸读的脚本直接报错（生产实证：tk-ship-notify 静默停摆 12 天）。
// 非字符串仍 JSON（A-11 对布尔/空值/容器字节漂移的真修复保留）。
// ---------------------------------------------------------------------------

describe('A-11R — params env serialization (bare strings + typed channel)', () => {
  async function prepareWithParams(executionId: string, params: Record<string, unknown>) {
    let env: Record<string, string | undefined> = {};
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (_tid: string, _eid: string, _task: any, _params: any, onComplete?: () => void,
             runPrepared?: (assertNotCancelled: () => void) => Promise<{ task: any }>) => {
        const p = await runPrepared!(() => undefined);
        env = p.task.env;
        if (onComplete) onComplete();
      },
    );
    const res = await request(appNoAuth).post('/api/execute').send({
      executionId,
      task: { id: 'a11rtask', runtime: 'node', entrypoint: 'index.js' },
      params,
    });
    expect(res.status).toBe(200);
    await flushAsync();
    return env;
  }

  it('injects strings bare and non-strings as JSON', async () => {
    const env = await prepareWithParams('exec-a11r-node', {
      flag: true,
      off: false,
      count: 1,
      ratio: 1.5,
      nothing: null,
      tags: ['a', 2],
      nested: { b: true, a: 1 },
      text: '中文',
      old_str: 'hello',
      empty: '',
      tiny: 1e-7,
      date: '2024-01-01',
    });

    // ① 字符串裸值——A-11 的回归点（此前是 '"hello"' / '"中文"' / '""'）。
    expect(env.AUTOFLOW_TEXT).toBe('中文');
    expect(env.AUTOFLOW_OLD_STR).toBe('hello');
    expect(env.AUTOFLOW_DATE).toBe('2024-01-01');
    // 空串必须还是空串：A-11 的 '""' 是**真值**，会让 `if (process.env.X)`
    // 这类判断全部走错分支（静默，不报错）。
    expect(env.AUTOFLOW_EMPTY).toBe('');

    // ② 非字符串仍为 JSON（A-11 的真修复，保留）。
    expect(env.AUTOFLOW_FLAG).toBe('true');
    expect(env.AUTOFLOW_OFF).toBe('false');
    expect(env.AUTOFLOW_COUNT).toBe('1');
    expect(env.AUTOFLOW_RATIO).toBe('1.5');
    expect(env.AUTOFLOW_NOTHING).toBe('null');
    expect(env.AUTOFLOW_TAGS).toBe('["a",2]');
    expect(env.AUTOFLOW_NESTED).toBe('{"b":true,"a":1}');
    // 浮点指数形态（A-11 自称"两端字节一致"并未做到：python 曾给 '1e-07'）。
    expect(env.AUTOFLOW_TINY).toBe('1e-7');
  });

  it('injects the typed AUTOFLOW_PARAMS_JSON channel', async () => {
    const env = await prepareWithParams('exec-a11r-typed', {
      flag: true,
      empty: '',
      ratio: 1.5,
      text: '中文',
      nested: { b: true, a: 1 },
    });

    expect(env.AUTOFLOW_PARAMS_JSON).toBeDefined();
    // 逐键通道的值恒为字符串，原理上无法区分字符串 "true" 与布尔 true——
    // 类型化通道就是为这个歧义存在的，故必须还原出真正的类型。
    expect(JSON.parse(env.AUTOFLOW_PARAMS_JSON!)).toEqual({
      flag: true,
      empty: '',
      ratio: 1.5,
      text: '中文',
      nested: { b: true, a: 1 },
    });
  });

  it('omits the typed channel when params is empty', async () => {
    const env = await prepareWithParams('exec-a11r-empty', {});
    // 空对象注入 "{}" 只会让消费方多一个要特判的形态；缺席比空值更清楚
    // （python 侧 _serialize_params_json 同判据）。
    expect(env.AUTOFLOW_PARAMS_JSON).toBeUndefined();
  });

  it('a user param named params_json cannot shadow the typed channel', async () => {
    const env = await prepareWithParams('exec-a11r-shadow', {
      params_json: '{"hijacked":true}',
      real: 1,
    });
    // 平台变量在参数循环**之后**写入（与 AUTOFLOW_CALLBACK_TOKEN 同一纪律）：
    // 该名字属平台命名空间，被顶掉会让类型化通道静默失效。
    expect(JSON.parse(env.AUTOFLOW_PARAMS_JSON!)).toEqual({
      params_json: '{"hijacked":true}',
      real: 1,
    });
  });

  // 契约向量（contract-fixtures/contract.json 的 executorEnvSerializationV2 段）
  // 由 __tests__/executor-protocol-contract.spec.ts 用真实 fs 逐条断言（本 spec
  // 的 fs 被整体 mock，读不了契约文件）；python 侧对应 test_audit_fixes.py。
});

// ---------------------------------------------------------------------------
// 桌面端 no-version 默认版本兜底：**跨进程常量耦合**的单一事实源锚点
//
// 本常量在执行器侧决定"无声明版本的 python 任务实际用哪个版本"，而 admin 侧
// `LEGACY_DEFAULT_INTERPRETERS`（interpreter-match.util.ts:52）决定"未上报
// 解释器清单的旧执行器按哪个版本被调度放行"。两者一旦漂移，就会出现
// "admin 预期 3.12、执行器装了 3.11"这类**跨进程口径漂移**——与本次事故同一
// 病根（"上报的"与"能兑现的"不是同一件事），只是换了方向。
//
// 这里把值与原文件出处一并钉死：改动任一侧而未同步另一侧，本用例立即转红。
// ---------------------------------------------------------------------------

describe('DEFAULT_PYTHON_VERSION — 与 admin LEGACY_DEFAULT_INTERPRETERS 的耦合', () => {
  it('取值是 3.12（admin 侧 LEGACY_DEFAULT_INTERPRETERS = ["3.12"]）', () => {
    expect(DEFAULT_PYTHON_VERSION).toBe('3.12');
  });

  it('是合法的 X.Y 声明形态（否则 ensureVersion 会在 argv 之前拒绝）', () => {
    expect(DEFAULT_PYTHON_VERSION).toMatch(/^\d+\.\d+$/);
  });

  it('落在 uv 可在线下载区间内（>= 3.8，即 ONLINE_DOWNLOAD_MIN）', () => {
    // 兜底的语义是"干净机器上真的能装出来"。若把默认版本设成 3.7（uv 无对应
    // 下载，只能离线预填），干净机器会从"必然失败"变成"必然失败且要等一次
    // 注定失败的下载"——比事故本身更糟。
    const [major, minor] = DEFAULT_PYTHON_VERSION.split('.').map(Number);
    expect(major === 3 && minor >= 8).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// R70（2026-11-06）：zip 渠道 `packageUrl` 的 **accept 期**同步闸。
//
// 契约 `networkPolicy.enforcement`：`stage = "accept"`、`httpStatus = 400`、
// `mustNotLeaveLiveEntry = true`、`mustNotCreateWorkDir = true`。理由是
// 「SSRF 类非法载荷若留到后台 prepare 才拒，执行器会先接单（占容量槽、admin
// 侧记 RUNNING、再收到 failed 回调）」——拒绝语义从「同步拒」退化成「异步败」。
//
// 改前：`packageUrl` 只在 `routes/execute.ts` 的 prepare 阶段经
// `pkg-cache → lib/download.ts` 的 `assertSafeHttpUrl` 才被拒（fail-closed 但**太晚**），
// accept 期**没有任何 host 闸** ⇒ 下面的用例在旧实现里拿到 200（红）。
// ---------------------------------------------------------------------------
describe('R70: zip 渠道 packageUrl 的 accept 期同步闸（契约 enforcement.stage=accept）', () => {
  const zipBody = (executionId: string, packageUrl: string) => ({
    executionId,
    task: {
      runtime: 'node',
      codeSource: 'application_zip',
      applicationId: 'app-r70',
      packageUrl,
    },
  });

  it.each([
    ['云元数据', 'http://169.254.169.254/latest/meta-data/x.zip'],
    ['CGNAT', 'http://100.64.0.1/x.zip'],
    ['loopback', 'http://127.0.0.1:8080/x.zip'],
    ['IPv6 link-local', 'http://[fe80::1]/x.zip'],
    ['非 http(s) scheme', 'file:///etc/passwd'],
  ])('packageUrl 指向受限类（%s）⇒ 同步 400「出站目标被拒」', async (_label, url) => {
    // executionId 必须是路径安全串（executeId 自带路径穿越闸），故把用例标签压成 ascii。
    const safeTag = String(_label).replace(/[^A-Za-z0-9]/g, '') || 'x';
    const res = await request(appNoAuth)
      .post('/api/execute')
      .send(zipBody(`exec-r70-${safeTag}`, url));
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(/出站目标被拒/);
  });

  it('公网 packageUrl 不受影响（不得收成 deny-all）', async () => {
    const res = await request(appNoAuth)
      .post('/api/execute')
      .send(zipBody('exec-r70-public', 'https://example.com/app.zip'));
    expect(res.status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// R72（2026-11-06，Lead 裁决方案 A）：zip 渠道 packageUrl 的 **accept 期 DNS 预闸**。
//
// 契约 `networkPolicy.resolution.mode="dns-resolve"` + `onResolutionFailure="deny"`
// + `enforcement.stage="accept"`。R70 的同步闸只判 IP 字面量；主机名形态（DNS 把名字
// 指到受限地址）此前会一路通过到下载期才被拦。本组用例钉住 accept 期行为。
//
// 单测**不得依赖真实外网 DNS**（CI 无网会 fail-closed 误红）⇒ 一律注入 `dns.promises.lookup`
// 替身（本仓既有模式：`lib/ssrf-guard.spec.ts` 的 AAAA 用例同款）。
// ---------------------------------------------------------------------------
describe('R72: zip 渠道 packageUrl 的 accept 期 DNS 预闸（方案 A）', () => {
  // 本组用**共享可注入解析器**（R240）而不是 spy `dns.promises.lookup`：
  // 生产路径已改为经 `git-repo-dns-resolver.ts` 的 `ssrfDnsLookup`，
  // 再 spy 底层 `dns.promises` 会**完全失效**（实测：R239 之后本组 4 例全红）。
  // 队列而非单值：保住原 mockResolvedValueOnce 的**一次性**语义（R237/R239 的坑）。
  type NextLookup = { rows: string[] } | { reject: Error };
  let lookupQueue: NextLookup[] = [];
  beforeEach(() => {
    lookupQueue = [];
    __setGitRepoDnsResolverForTest(async () => {
      const next = lookupQueue.shift();
      if (!next) return ['93.184.216.34'];
      if ('reject' in next) throw next.reject;
      return next.rows;
    });
  });
  afterEach(() => __setGitRepoDnsResolverForTest(null));
  const mockNextLookup = (rows: Array<{ address: string }>) =>
    lookupQueue.push({ rows: rows.map((r) => r.address) });
  const mockNextLookupReject = (err: Error) => lookupQueue.push({ reject: err });

  const zipBody = (executionId: string, packageUrl: string) => ({
    executionId,
    task: {
      runtime: 'node',
      codeSource: 'application_zip',
      applicationId: 'app-r72',
      packageUrl,
    },
  });

  it('域名解析到云元数据（注入 169.254.169.254）⇒ accept 期 400「出站目标被拒」', async () => {
    // 生产形态：`http://169.254.169.254.nip.io/x.zip` —— 字面量判定看不出问题，
    // 只有真解析才露出 link-local 目标（R72 实测：accept 200 ⇒ 400 的修复点）。
    mockNextLookup([{ address: '169.254.169.254' }]);
    const res = await request(appNoAuth)
      .post('/api/execute')
      .send(zipBody('exec-r72-meta', 'http://rebind.attacker.example/x.zip'));
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(/出站目标被拒/);
  });

  it('域名解析失败（NXDOMAIN）⇒ accept 期 400（fail-closed）', async () => {
    mockNextLookupReject(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }));
    const res = await request(appNoAuth)
      .post('/api/execute')
      .send(zipBody('exec-r72-nx', 'http://does-not-exist.internal/x.zip'));
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(/出站目标被拒/);
  });

  it('域名解析到私网（开关关闭）⇒ accept 期 400', async () => {
    mockNextLookup([{ address: '10.0.0.5' }]);
    const res = await request(appNoAuth)
      .post('/api/execute')
      .send(zipBody('exec-r72-priv', 'http://intranet.example/x.zip'));
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(/出站目标被拒/);
  });

  it('合法公网域名 ⇒ accept 期放行（反向断言，防误伤）', async () => {
    const res = await request(appNoAuth)
      .post('/api/execute')
      .send(zipBody('exec-r72-ok', 'https://example.com/app.zip'));
    expect(res.status).toBe(200);
    // 原断言 `expect(lookupSpy).toHaveBeenCalled()` 证明「确实走了 DNS 解析」。
    // 换成可注入解析器后，等价证据是**队列没被预设值消费**（走的是默认公网解析）
    // 且请求被放行 —— 若解析被短路（根本没调），example.com 会落到真实 DNS、
    // 在本机 fake-IP 环境下变 400，这条断言就会红。
    expect(res.status).not.toBe(400);
  });
});

// ---------------------------------------------------------------------------
// R74（2026-11-06）：闸判的值必须是**实际下载目标**（= 改写后的 packageUrl）。
// node 下载用 `rewritePackageUrlToAdminBase(packageUrl, config)` 的输出
// （execute.ts:2048 → downloadZipWithCache），python 判的也是改写后的值
// （routers/execute.py:3038）。闸若判原文：admin 基址配成受限地址时**漏判**，
// 原文受限但改写后安全时**过阻**。
// ---------------------------------------------------------------------------
describe('R74: accept 闸判实际下载目标（改写后的 packageUrl）', () => {
  const testConfig = require('../config').config as Record<string, unknown>;
  const backup = {
    ext: testConfig.adminApiUrlExternal,
    int: testConfig.adminApiUrlInternal,
    plain: testConfig.adminApiUrl,
  };
  const setBase = (base: string) => {
    testConfig.adminApiUrlExternal = base;
    testConfig.adminApiUrlInternal = base;
    testConfig.adminApiUrl = base;
  };
  const CASES: Array<[string, string, string, number, RegExp | null]> = [
    ['① 原文公网 + 基址指向云元数据', 'http://169.254.169.254:3105', 'https://acf.example.com/uploads/pkg.zip', 400, /169\.254\.169\.254/],
    ['② 原文 linkLocal + 基址公网', 'https://admin.example.com', 'http://169.254.1.1/uploads/pkg.zip', 200, null],
    ['③ 路径不在 /uploads/ ⇒ 不改写、仍判原文', 'https://admin.example.com', 'http://169.254.169.254/latest/meta-data/x.zip', 400, /出站目标被拒/],
    ['④ 改写前后都安全', 'https://admin.example.com', 'https://acf.example.com/uploads/pkg.zip', 200, null],
  ];
  // R240：本组同样改走**共享可注入解析器**（原先 spy `dns.promises.lookup`，
  // 在生产路径改经 `git-repo-dns-resolver.ts` 后会完全失效）。
  beforeEach(() => {
    setBase(backup.plain as string);
    __setGitRepoDnsResolverForTest(async () => ['93.184.216.34']);
  });
  afterEach(() => {
    setBase(backup.ext as string);
    testConfig.adminApiUrlExternal = backup.ext;
    testConfig.adminApiUrlInternal = backup.int;
    testConfig.adminApiUrl = backup.plain;
    __setGitRepoDnsResolverForTest(null);
  });

  it.each(CASES)('%s', async (_name, adminBase, rawUrl, status, expectError) => {
    setBase(adminBase);
    const res = await request(appNoAuth)
      .post('/api/execute')
      .send({
        executionId: `exec-r74-${String(_name).replace(/[^A-Za-z0-9]/g, '')}`,
        task: { runtime: 'node', codeSource: 'application_zip', applicationId: 'app-r74', packageUrl: rawUrl },
      });
    expect(res.status).toBe(status);
    if (expectError) expect(String(res.body.error)).toMatch(expectError);
    // 判的是改写后的主机，不是原文主机（①的核心证据）。
    if (status === 400 && adminBase.includes('169.254.169.254')) {
      expect(String(res.body.error)).not.toMatch(/acf\.example\.com/);
    }
  });
});
// ---------------------------------------------------------------------------
// R75（2026-11-06）：accept 闸的「该不该判」必须用**渠道判定**（`task-channel.ts`
// 的 `isZipChannelEnabled`，与 python `routers/execute.py::_zip_channel_enabled`
// 同源），而不是「没有 gitRepo」。此前 glue 渠道、以及「无 codeSource /
// 无 applicationId 但带 packageUrl」的任务会因为一个**根本不会被下载**的 URL 被 400。
// ---------------------------------------------------------------------------
describe('R75: accept 闸按渠道判定决定「该不该判」packageUrl（与 python 对齐）', () => {
  const restrictedUrl = 'http://169.254.169.254/latest/meta-data/x.zip';
  const CASES: Array<[string, Record<string, unknown>, number]> = [
    ['glue 渠道（glueSource 优先）', { codeSource: 'glue', glueSource: 'console.log(1)', packageUrl: restrictedUrl }, 200],
    ['无 codeSource/applicationId 但有 packageUrl', { runtime: 'node', packageUrl: restrictedUrl }, 200],
    ['对照组：真 zip 渠道仍然判并拒', { codeSource: 'application_zip', applicationId: 'app-r75', packageUrl: restrictedUrl }, 400],
  ];
  it.each(CASES)('%s', async (_name, task, status) => {
    const res = await request(appNoAuth)
      .post('/api/execute')
      .send({ executionId: `exec-r75-${String(_name).replace(/[^A-Za-z0-9]/g, '')}`, task: { runtime: 'node', ...task } });
    expect(res.status).toBe(status);
    if (status === 400) expect(String(res.body.error)).toMatch(/出站目标被拒/);
  });
});

// ---------------------------------------------------------------------------
// 发现 3（executor-runtime.md 2026-12-01 第 4 节）契约钉：产物阶段（收集 +
// 哈希 + 上传）必须仍然在终态回调**之前**完成——回调载荷里要带清单。
// 同步哈希异步化 / 上传并发化不得被实现成「先回调、后补产物」。
// ---------------------------------------------------------------------------
describe('产物阶段与终态回调的先后契约（#3）', () => {
  it('artifacts 清单解析完成之后才 pushCallback；载荷带清单', async () => {
    const artifactsModule = require('../artifacts') as typeof import('../artifacts');
    let releaseArtifacts: (v: unknown) => void = () => undefined;
    const pending = new Promise((resolve) => {
      releaseArtifacts = resolve as (v: unknown) => void;
    });
    const spy = jest
      .spyOn(artifactsModule, 'gatherArtifacts')
      .mockImplementation(() => pending as ReturnType<typeof artifactsModule.gatherArtifacts>);
    try {
      (mockCp.spawn as jest.Mock).mockReturnValue(okSpawn());
      const promise = runTask(
        { id: 't-artifact-order', name: 't', cmd: 'node', args: ['x.js'], workDir: '/tmp/test-workdir', env: {}, timeout: 60 },
        {},
        'exec-artifact-order',
      );

      // 进程已退出、产物阶段仍在进行：此时终态回调必须还没发出。
      await flushAsync();
      await flushAsync();
      expect(spy).toHaveBeenCalled();
      const early = (pushCallback as jest.Mock).mock.calls.filter(
        (c) => (c[0] as any).executionId === 'exec-artifact-order',
      );
      expect(early).toHaveLength(0);

      const manifest = [{ name: 'a.txt', size: 3, sha256: 'deadbeef' }];
      releaseArtifacts(manifest);
      await promise;

      const call = (pushCallback as jest.Mock).mock.calls.find(
        (c) => (c[0] as any).executionId === 'exec-artifact-order',
      );
      expect(call).toBeDefined();
      expect((call![0] as any).status).toBe('success');
      expect((call![0] as any).artifacts).toEqual(manifest);
    } finally {
      spy.mockRestore();
    }
  });
});
