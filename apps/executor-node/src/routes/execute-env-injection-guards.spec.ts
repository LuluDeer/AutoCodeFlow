/**
 * R19 · task-78：env 注入段 / 执行记录段的**行为守卫**。
 *
 * 为什么单独一个 spec 文件：`execute.spec.ts` 已在 `scripts/source-size-baseline.json`
 * 登记 `maxLines: 2686`（platform 写域，本轮不得改），任何新增用例都会越过棘轮；
 * 与 R11 的 `execute-timeout-unbounded.spec.ts` 同一处置——新用例放新文件，
 * 不上调基线。
 *
 * 本文件三条守卫对应**此前完全没有用例**的常量/分支（R19 反证实测原本全绿）：
 *   ① `isInjectableParamEnvKey` 的 skip-and-warn 分支（非法键绝不进 env，且必须留痕）；
 *   ② 跳过参数预览的 `slice(0, 10)` 与 `… (+N more)` 截断（魔法 10 的唯一边界）；
 *   ③ `injectSecretEnv` 返回的 skipped 名单必须经 `logPrepare` 留痕（不许静默丢凭据）。
 * 另两条守卫覆盖平台变量分支：宿主 `NODE_PATH` 的拼接保序、指纹采集失败不注入。
 */
import request from 'supertest';
import express from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { executeRouter } from './execute';
import { taskWorkerManager } from '../task-worker';
import { pushCallback } from '../callback';
import { logger } from '../logger';
import { appendLog } from '../file-logger';
import { buildChildEnv } from '../env-whitelist';
import { buildToolchainForTest, seedToolchainForTest, invalidateToolchain } from '../toolchain';

const mockGetDeviceFingerprint: jest.Mock = jest.fn(() => 'a'.repeat(64));

jest.mock('fs');
jest.mock('child_process');
jest.mock('axios');
jest.mock('../device-identity', () => ({
  getDeviceFingerprint: () => mockGetDeviceFingerprint(),
  DEVICE_IDENTITY_DIR_NAME: '.device-identity',
}));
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
jest.mock('../callback', () => ({ pushCallback: jest.fn() }));
jest.mock('../file-logger', () => ({
  appendLog: jest.fn(),
  getDeadLetterCount: jest.fn(() => 0),
  registerActiveWorkdirProvider: jest.fn(),
  diskUsagePercent: jest.fn(() => 0),
  DISK_CRITICAL_PERCENT: 95,
  pinLogFilePath: jest.fn(),
  unpinLogFilePath: jest.fn(),
}));
jest.mock('../scheduler', () => {
  const buf = new SharedArrayBuffer(4);
  return {
    incrementRunning: jest.fn(),
    decrementRunning: jest.fn(),
    runningCount: 0,
    getRunningCountArray: jest.fn(() => new Int32Array(buf)),
    getRunningCount: jest.fn(() => 0),
    registerRunningExecutionIdsProvider: jest.fn(),
    registerDeadLetterCountProvider: jest.fn(),
  };
});
jest.mock('../task-worker', () => {
  class ExecutionCancelledErrorStub extends Error {
    constructor(executionId: string) {
      super(`Execution ${executionId} was cancelled`);
      this.name = 'ExecutionCancelledError';
    }
  }
  return {
    ExecutionCancelledError: ExecutionCancelledErrorStub,
    taskWorkerManager: { execute: jest.fn(), cancelExecution: jest.fn(() => false) },
  };
});
jest.mock('../run-command', () => ({
  runCommand: jest.fn().mockResolvedValue({ status: 0, stdout: '', stderr: '' }),
  killProcessTree: jest.fn(),
}));
jest.mock('../env-whitelist', () => ({
  ...jest.requireActual('../env-whitelist'),
  buildChildEnv: jest.fn(() => ({})),
}));

const mockFs = fs as jest.Mocked<typeof fs>;
const mockBuildChildEnv = buildChildEnv as jest.Mock;
const captured: Array<Record<string, string | undefined>> = [];

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api', executeRouter);
  return app;
}

const app = buildApp();

async function prepareEnv(body: Record<string, unknown>): Promise<Record<string, string | undefined>> {
  captured.length = 0;
  (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
    async (_taskId: string, _execId: string, _task: unknown, _params: unknown,
           onComplete?: () => void, runPrepared?: (assertNotCancelled: () => void) => Promise<{ task: { env: Record<string, string | undefined> } }>) => {
      const prepared = await runPrepared!(() => undefined);
      captured.push(prepared.task.env);
      if (onComplete) onComplete();
    },
  );
  const res = await request(app).post('/api/execute').send(body);
  expect(res.status).toBe(200);
  await new Promise((r) => setImmediate(r));
  expect(captured).toHaveLength(1);
  return captured[0];
}

beforeEach(() => {
  jest.clearAllMocks();
  captured.length = 0;
  invalidateToolchain();
  seedToolchainForTest(buildToolchainForTest({
    node: { source: 'host', path: process.platform === 'win32' ? 'node.exe' : 'node', version: 'v24.19.0' },
    python: { source: 'host', path: process.platform === 'win32' ? 'python.exe' : 'python3', version: 'Python 3.12.4' },
  }));
  (mockFs.existsSync as jest.Mock).mockReturnValue(false);
  (mockFs.mkdtempSync as jest.Mock).mockImplementation(() => '/tmp/autocodeflow-npm-guards');
  (mockFs.mkdirSync as jest.Mock).mockReturnValue(undefined);
  (mockFs.chmodSync as jest.Mock).mockReturnValue(undefined);
  (mockFs.writeFileSync as jest.Mock).mockReturnValue(undefined);
  (mockFs.lstatSync as jest.Mock).mockReturnValue({ isSymbolicLink: () => false });
  (mockFs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) => p);
  mockBuildChildEnv.mockReturnValue({});
  mockGetDeviceFingerprint.mockReturnValue('a'.repeat(64));
});

describe('R19 · env 注入段的 skip-and-warn 分支', () => {
  it('非法 params 键被跳过（绝不进 env），且 warning 点名全部被跳键', async () => {
    const env = await prepareEnv({
      executionId: 'exec-env-bad-param',
      task: { id: 'env-bad-param', runtime: 'node', entrypoint: 'index.js' },
      params: { good_key: 'ok', 'bad key': 'x', 'x=y': 'z' },
    });
    expect(env.AUTOFLOW_GOOD_KEY).toBe('ok');
    expect(Object.keys(env).filter((k) => /BAD|X=Y/i.test(k))).toEqual([]);
    const warning = (logger.warn as jest.Mock).mock.calls
      .map((c) => String(c[0]))
      .find((m) => m.includes('Ignored 2 task param(s)'));
    expect(warning).toBeDefined();
    expect(warning).toContain('bad key');
    expect(warning).toContain('x=y');
  });

  it('跳过清单只预览前 10 个（第 11 个起折叠为 … (+N more)）', async () => {
    const params: Record<string, string> = {};
    for (let i = 1; i <= 12; i += 1) params[`bad key ${i}`] = 'x';
    await prepareEnv({
      executionId: 'exec-env-preview',
      task: { id: 'env-preview', runtime: 'node', entrypoint: 'index.js' },
      params,
    });
    const warning = (logger.warn as jest.Mock).mock.calls
      .map((c) => String(c[0]))
      .find((m) => m.includes('Ignored 12 task param(s)'));
    expect(warning).toBeDefined();
    expect(warning).toContain('bad key 10');
    expect(warning).toContain('… (+2 more)');
    expect(warning).not.toContain('bad key 11');
  });

  it('被跳过的 secrets 必须经 logPrepare 留痕（静默丢凭据是最难排查的失败）', async () => {
    const env = await prepareEnv({
      executionId: 'exec-env-bad-secret',
      task: { id: 'env-bad-secret', runtime: 'node', entrypoint: 'index.js' },
      secrets: { 'bad name': 'x', PATH: 'evil', OK_SECRET: 'yes' },
    });
    expect(env.OK_SECRET).toBe('yes');
    expect(env.PATH).toBeUndefined();
    const logged = (appendLog as jest.Mock).mock.calls
      .map((c) => String(c[1]))
      .find((m) => m.includes('Ignored 2 task secret(s)'));
    expect(logged).toBeDefined();
    expect(logged).toContain('bad name');
    expect(logged).toContain('PATH');
  });
});

describe('R19 · 平台 env 的边界分支', () => {
  it('宿主已有 NODE_PATH 时保留原有值并前置任务 node_modules（顺序不可反）', async () => {
    mockBuildChildEnv.mockReturnValue({ NODE_PATH: '/host/node_modules' });
    const env = await prepareEnv({
      executionId: 'exec-env-node-path',
      task: { id: 'env-node-path', runtime: 'node', entrypoint: 'index.js', requirements: ['left-pad'] },
    });
    // safeNodeModulesDir() 经 assertDirectChildPath() 用 path.resolve() 派生绝对路径；
    // 期望值必须走同一个 API，win32 上才会一致带上盘符（D:\tmp\...）。
    const taskNodeModules = path.resolve('/tmp/test-workdir', '.node_modules', 'env-node-path', 'node_modules');
    // 精确校验顺序（任务 node_modules 在前、宿主在后）与平台分隔符
    expect(env.NODE_PATH).toBe(`${taskNodeModules}${path.delimiter}/host/node_modules`);
  });

  it('指纹采集失败（null）时不注入 AUTOFLOW_DEVICE_FINGERPRINT', async () => {
    mockGetDeviceFingerprint.mockReturnValueOnce(null);
    const env = await prepareEnv({
      executionId: 'exec-env-no-fingerprint',
      task: { id: 'env-no-fingerprint', runtime: 'node', entrypoint: 'index.js' },
    });
    expect('AUTOFLOW_DEVICE_FINGERPRINT' in env).toBe(false);
  });

  it('artifacts 目录创建失败是 non-critical：任务照常 prepare，env 仍指向该目录', async () => {
    // 生产 workDir = path.join(config.workDir, executionId)，artifactsDirFor() 再
    // path.join(workDir, 'artifacts')——与 NODE_PATH 不同，这里不经过 path.resolve，
    // win32 上不带盘符（\tmp\...），故期望值必须用 join 派生，用 resolve 反而会
    // 多出 D: 前缀而与生产逐字不等。
    const artifactsDir = path.join('/tmp/test-workdir', 'exec-env-artifacts-fail', 'artifacts');
    (mockFs.mkdirSync as jest.Mock).mockImplementation((p: fs.PathLike) => {
      // workspace helper 会先 path.resolve 再 mkdir（win32 上会补盘符），
      // 故与期望目录比较时必须两边都归一化。
      if (path.resolve(String(p)) === path.resolve(artifactsDir)) throw new Error('EACCES');
      return undefined;
    });
    const env = await prepareEnv({
      executionId: 'exec-env-artifacts-fail',
      task: { id: 'env-artifacts-fail', runtime: 'node', entrypoint: 'index.js' },
    });
    expect(env.AUTOFLOW_ARTIFACTS_DIR).toBe(artifactsDir);
    // 失败不阻断：prepare 照常返回，env 仍指向该目录，且 warn 留痕
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('create artifacts dir failed'));
  });

  it('P2: creates per-task <workDir>/.tmp (0o700) and points TMPDIR/TEMP/TMP at it, falling back safely on error', async () => {
    const expectedTmp = path.resolve('/tmp/test-workdir', 'exec-env-private-tmp', '.tmp');
    const env = await prepareEnv({
      executionId: 'exec-env-private-tmp',
      task: { id: 'env-private-tmp', runtime: 'node', entrypoint: 'index.js' },
    });
    expect(env.TMPDIR).toBe(expectedTmp);
    expect(env.TEMP).toBe(expectedTmp);
    expect(env.TMP).toBe(expectedTmp);
    expect(mockFs.chmodSync).toHaveBeenCalledWith(expectedTmp, 0o700);

    // Fallback safely when .tmp creation fails
    mockBuildChildEnv.mockReturnValue({ TMPDIR: '/host/tmp', TEMP: '/host/tmp', TMP: '/host/tmp' });
    (mockFs.mkdirSync as jest.Mock).mockImplementation((p: fs.PathLike) => {
      if (String(p).endsWith('.tmp')) throw new Error('EACCES');
      return undefined;
    });
    const fallbackEnv = await prepareEnv({
      executionId: 'exec-env-private-tmp-fail',
      task: { id: 'env-private-tmp-fail', runtime: 'node', entrypoint: 'index.js' },
    });
    expect(fallbackEnv.TMPDIR).toBe('/host/tmp');
    expect(fallbackEnv.TEMP).toBe('/host/tmp');
    expect(fallbackEnv.TMP).toBe('/host/tmp');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('create task tmpdir failed'));
  });

  it('Upgrade: scrubs req.secrets values from prepare-phase errorMessage before callback emission', async () => {
    const secretVal = 'prep_secret_token_987654';
    (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
      async (
        _taskId: string,
        _execId: string,
        _task: unknown,
        _params: unknown,
        onComplete?: () => void,
        runPrepared?: (assertNotCancelled: () => void) => Promise<unknown>,
      ) => {
        try {
          await runPrepared!(() => undefined);
        } catch {
          // Expected prepare failure
        } finally {
          if (onComplete) onComplete();
        }
      },
    );

    const res = await request(app)
      .post('/api/execute')
      .send({
        executionId: 'exec-env-scrub-prepare-err',
        task: {
          id: 'env-scrub-prepare-err',
          runtime: `unsupported-${secretVal}`,
          entrypoint: 'index.js',
        },
        secrets: { MY_TOKEN: secretVal },
      });
    expect(res.status).toBe(200);
    await new Promise((r) => setImmediate(r));

    const failedCb = (pushCallback as jest.Mock).mock.calls
      .map((c) => c[0])
      .find((p: { executionId?: string; status?: string }) => p.executionId === 'exec-env-scrub-prepare-err' && p.status === 'failed');
    expect(failedCb).toBeDefined();
    expect(failedCb.errorMessage).not.toContain(secretVal);
    expect(failedCb.errorMessage).toContain('[REDACTED]');
  });
});
