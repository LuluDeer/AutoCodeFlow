/**
 * 执行器 task.id 路径穿越 P0 加固（第十一轮审计 R6）——node 侧回归锁。
 *
 * ## 威胁形状
 *
 * `dispatchExecutionToWorker` 旧实现把 `task.id` 原样拼进
 * `.node_modules/<taskId>` 与 `.venvs/<taskId>[-<X.Y>]`；失败清理还会递归
 * `rmSync`。`../../sentinel` 这类 id 可以写到 / 删掉 workDir 之外。
 *
 * ## 本文件的两级证据
 *
 * 1. 纯函数：`deriveExecutionTaskId` 白名单（uuid/slug/空 id 回落逐字节兼容；
 *    恶意形态全拒）。
 * 2. **真实文件系统 tmpdir**：每个用例用 `fs.mkdtempSync(os.tmpdir())` 建
 *    `<root>/work` 与 `<root>/sentinel`（含哨兵文件），通过真实 express
 *    `POST /api/execute` 派发恶意 id。断言：
 *      - HTTP 仍 200 accepted（既有语义），但 failStart 推 `status=failed` 回调；
 *      - `taskWorkerManager.execute` 从未被调用（不进入 worker → 不 prepare、
 *        不 spawn、不 mkdir `.node_modules`/`.venvs`）；
 *      - 哨兵目录/文件存在且内容逐字节不变；
 *      - workDir 下没有 `.node_modules` / `.venvs`。
 *
 * 反证（实测执行）：把 `deriveExecutionTaskId` 临时改成直接返回 `String(raw)`
 * 并让 `assertDirectChildPath` 直接返回 candidate → 本文件必须转红；恢复后绿。
 */

import request from 'supertest';
import express from 'express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as childProcess from 'child_process';

// ---------------------------------------------------------------------------
// Mocks（与 execute.python-multiversion.spec.ts 同构；**刻意不 mock fs**，
// 因为本文件的核心证据就是真实文件系统副作用）
// ---------------------------------------------------------------------------

jest.mock('child_process', () => ({
  spawn: jest.fn(),
  spawnSync: jest.fn(),
}));
jest.mock('axios');

jest.mock('../config', () => {
  const nodePath = require('path');
  return {
    config: {
      workDir: '/tmp/placeholder-workdir',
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
      npmRegistryUser: '',
      npmRegistryPass: '',
      uvPythonInstallDir: nodePath.resolve('/tmp/interpreters'),
      uvBin: nodePath.resolve('/usr/local/bin/uv'),
      uvPythonInstallMirror: '',
      pypiRegistryUrl: '',
      pypiExtraIndexUrl: '',
      pythonRegistryUrl: '',
      interpreterDownloadTimeoutMs: 300_000,
      packageDownloadMaxBytes: 200 * 1024 * 1024,
    },
  };
});

jest.mock('../logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const _sharedBuf = new SharedArrayBuffer(4);
const _runningCountArr = new Int32Array(_sharedBuf);
jest.mock('../scheduler', () => ({
  incrementRunning: jest.fn(),
  decrementRunning: jest.fn(),
  runningCount: 0,
  getRunningCountArray: jest.fn(() => _runningCountArr),
  getRunningCount: jest.fn(() => 0),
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

jest.mock('../file-logger', () => ({
  appendLog: jest.fn(),
  getDeadLetterCount: jest.fn(() => 0),
  registerActiveWorkdirProvider: jest.fn(),
  diskUsagePercent: jest.fn(() => 0),
  DISK_CRITICAL_PERCENT: 95,
  pinLogFilePath: jest.fn(),
  unpinLogFilePath: jest.fn(),
}));

jest.mock('../device-identity', () => ({
  getDeviceFingerprint: () => 'a'.repeat(64),
  DEVICE_IDENTITY_DIR_NAME: '.device-identity',
}));

jest.mock('../lib/download', () => ({
  downloadFile: jest.fn(),
}));

jest.mock('../zip-safety', () => {
  class ZipSafetyErrorStub extends Error {
    violation: string;
    constructor(violation: string, message: string) {
      super(message);
      this.name = 'ZipSafetyError';
      this.violation = violation;
    }
  }
  return {
    ZipSafetyError: ZipSafetyErrorStub,
    safeExtractZip: jest.fn(() => ({ entries: 1, bytes: 1 })),
    vetZip: jest.fn(),
  };
});

// 真实 worker 的契约：排队轮到时调用 runPrepared；失败/取消后 onComplete。
// 恶意 id 在 dispatch 派生处就被拒 ⇒ 本 mock 一次都不该被调用（断言的核心）。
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
          runPrepared?: (a: () => void) => Promise<{ task: any; params: Record<string, any> }>,
        ) => {
          try {
            if (runPrepared) await runPrepared(() => undefined);
          } catch {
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
// Imports（必须在 jest.mock 之后）
// ---------------------------------------------------------------------------

import { executeRouter } from './execute';
import {
  UnsafeTaskKeyError,
  assertSafeVenvDirForRemoval,
  deriveExecutionTaskId,
  safeNodeModulesDir,
  safeVenvDir,
} from '../path-safety';
import { ensurePythonVenv } from '../python-venv';
import { pushCallback } from '../callback';
import { taskWorkerManager } from '../task-worker';
import { config as testConfig } from '../config';

const mockSpawn = childProcess.spawn as jest.Mock;

const app = express();
app.use(express.json());
app.use('/api', executeRouter);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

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

async function settle(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

interface Fixture {
  root: string;
  workDir: string;
  sentinelDir: string;
  sentinelFile: string;
}

const roots: string[] = [];

function makeFixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-taskid-node-'));
  roots.push(root);
  const workDir = path.join(root, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  const sentinelDir = path.join(root, 'sentinel');
  fs.mkdirSync(sentinelDir, { recursive: true });
  const sentinelFile = path.join(sentinelDir, 'keep.txt');
  fs.writeFileSync(sentinelFile, 'keep-me', 'utf8');
  (testConfig as any).workDir = workDir;
  return { root, workDir, sentinelDir, sentinelFile };
}

function postTask(executionId: string, task: Record<string, unknown>) {
  return request(app)
    .post('/api/execute')
    .send({ executionId, task });
}

function expectSentinelIntact(fx: Fixture): void {
  expect(fs.existsSync(fx.sentinelDir)).toBe(true);
  expect(fs.readFileSync(fx.sentinelFile, 'utf8')).toBe('keep-me');
  expect(fs.existsSync(path.join(fx.sentinelDir, 'package.json'))).toBe(false);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSpawn.mockImplementation(() => okSpawn(0));
  (childProcess.spawnSync as jest.Mock).mockReturnValue({
    status: 0,
    stdout: '',
    stderr: '',
  });
});

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 1. 纯函数：白名单与兼容红线
// ---------------------------------------------------------------------------

describe('deriveExecutionTaskId — 白名单与兼容红线', () => {
  const UUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

  it.each([UUID, 'task-a', 't1', 'task-timeout', 't-', 'x', 'probe-task', 'Task_1'])(
    '合法 id %p 逐字节原样返回',
    (id) => {
      expect(deriveExecutionTaskId('exec-77', id)).toBe(id);
    },
  );

  it('空 task.id（空串/None/undefined）回落 executionId（既有语义）', () => {
    expect(deriveExecutionTaskId('exec-77', '')).toBe('exec-77');
    expect(deriveExecutionTaskId('exec-77', null)).toBe('exec-77');
    expect(deriveExecutionTaskId('exec-77', undefined)).toBe('exec-77');
    // 非字符串 id 仍按旧实现 String()（7 → '7'）
    expect(deriveExecutionTaskId('exec-77', 7)).toBe('7');
  });

  it('executionId 回退值保留历史点号形态（协议闸字符集，不是 task.id 白名单）', () => {
    expect(deriveExecutionTaskId('exec.77', '')).toBe('exec.77');
    expect(deriveExecutionTaskId('legacy', '')).toBe('legacy');
    expect(deriveExecutionTaskId('x', '')).toBe('x');
  });

  it.each([
    '../../tmp/x',
    '/tmp/x',
    'a/b',
    '..',
    '.',
    'C:\\tmp\\x',
    'a\0b',
    'a b',
    'a\\b',
    'a:b',
    'a'.repeat(129),
  ])('恶意 id %p 被拒（UnsafeTaskKeyError）', (id) => {
    expect(() => deriveExecutionTaskId('exec-77', id)).toThrow(UnsafeTaskKeyError);
  });

  it('空 task.id + 空/恶意 executionId 也被拒', () => {
    expect(() => deriveExecutionTaskId('', '')).toThrow(UnsafeTaskKeyError);
    expect(() => deriveExecutionTaskId('../../tmp/x', '')).toThrow(UnsafeTaskKeyError);
  });
});

// ---------------------------------------------------------------------------
// 2. 目录边界断言（mkdir / rmSync 前）
// ---------------------------------------------------------------------------

describe('目录边界断言', () => {
  it('合法目录名解析为根的直接子目录', () => {
    const fx = makeFixture();
    expect(safeNodeModulesDir(fx.workDir, 'task-a')).toBe(
      path.join(fx.workDir, '.node_modules', 'task-a'),
    );
    expect(safeVenvDir(fx.workDir, 'task-a-3.11')).toBe(
      path.join(fx.workDir, '.venvs', 'task-a-3.11'),
    );
  });

  it('穿越 / 点段 / 绝对路径全部被拒，且哨兵不动', () => {
    const fx = makeFixture();
    expect(() => safeNodeModulesDir(fx.workDir, '../../sentinel')).toThrow(UnsafeTaskKeyError);
    expect(() => safeVenvDir(fx.workDir, '../../sentinel')).toThrow(UnsafeTaskKeyError);
    expect(() => safeVenvDir(fx.workDir, '../sentinel')).toThrow(UnsafeTaskKeyError);
    expect(() =>
      assertSafeVenvDirForRemoval(fx.workDir, path.join(fx.root, 'sentinel')),
    ).toThrow(UnsafeTaskKeyError);
    expectSentinelIntact(fx);
  });

  it('python-venv.ensurePythonVenv 在 allowedParentDir 之外零副作用拒绝（rmSync 前）', async () => {
    const fx = makeFixture();
    await expect(
      ensurePythonVenv({
        venvDir: fx.sentinelDir,
        allowedParentDir: path.join(fx.workDir, '.venvs'),
        deps: {},
      }),
    ).rejects.toThrow(/不是 .* 的直接子目录/);
    expectSentinelIntact(fx);
  });
});

// ---------------------------------------------------------------------------
// 2b. 软链穿透（F2，Round 2 task-12）
//
// 词法 `path.resolve` 只能证明「字符串形态是直接子目录」。若 `.venvs/<key>`
// 或 `.node_modules/<key>` 被**预置为软链**指向 workDir 之外，词法判定会放行，
// 随后 mkdirSync / uv / npm --prefix 就写到软链目标（复核者实测写出
// `outside/bin/python3`）。python 侧用 `Path.resolve()`（跟随软链）本来就拒绝，
// node 必须对齐到同一强度。
//
// 反证（本轮实测）：去掉 assertDirectChildPath 里的 realpath 比对 → 本组用例红。
// ---------------------------------------------------------------------------
describe('软链穿透：直接子目录必须是**真实**子目录', () => {
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';

  it('safeVenvDir / safeNodeModulesDir / 删除前断言拒绝指向 workDir 外的软链，且目标零写入', () => {
    const fx = makeFixture();
    const outside = path.join(fx.root, 'outside');
    fs.mkdirSync(outside);
    const venvsRoot = path.join(fx.workDir, '.venvs');
    const nodeModulesRoot = path.join(fx.workDir, '.node_modules');
    fs.mkdirSync(venvsRoot, { recursive: true });
    fs.mkdirSync(nodeModulesRoot, { recursive: true });
    fs.symlinkSync(outside, path.join(venvsRoot, 'task-evil'), linkType);
    fs.symlinkSync(outside, path.join(nodeModulesRoot, 'task-evil'), linkType);

    expect(() => safeVenvDir(fx.workDir, 'task-evil')).toThrow(UnsafeTaskKeyError);
    expect(() => safeNodeModulesDir(fx.workDir, 'task-evil')).toThrow(UnsafeTaskKeyError);
    expect(() =>
      assertSafeVenvDirForRemoval(fx.workDir, path.join(venvsRoot, 'task-evil')),
    ).toThrow(UnsafeTaskKeyError);

    // 关键：拒绝必须发生在任何写/删之前——软链目标仍为空。
    expect(fs.readdirSync(outside)).toEqual([]);
    expectSentinelIntact(fx);
  });

  it('venv 内部的软链不受影响（只校验 `.venvs/<name>` 这一层，不递归）', () => {
    // venv 内部（bin/python → python3、lib64 → lib）本来就有大量软链；递归
    // realpath 会把正常 venv 全部误杀。这里钉住「不误杀」这一侧。
    const fx = makeFixture();
    const venv = path.join(fx.workDir, '.venvs', 'task-ok');
    fs.mkdirSync(path.join(venv, 'bin'), { recursive: true });
    fs.symlinkSync(path.join(venv, 'bin', 'python3'), path.join(venv, 'bin', 'python'));

    expect(safeVenvDir(fx.workDir, 'task-ok')).toBe(venv);
  });

  it('ensurePythonVenv 在软链 venvDir 上零副作用拒绝（uv/rmSync 之前）', async () => {
    const fx = makeFixture();
    const outside = path.join(fx.root, 'outside-venv');
    fs.mkdirSync(outside);
    const venvsRoot = path.join(fx.workDir, '.venvs');
    fs.mkdirSync(venvsRoot, { recursive: true });
    const link = path.join(venvsRoot, 'task-link');
    fs.symlinkSync(outside, link, linkType);

    await expect(
      ensurePythonVenv({ venvDir: link, allowedParentDir: venvsRoot, deps: {} }),
    ).rejects.toThrow(UnsafeTaskKeyError);
    expect(fs.readdirSync(outside)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 3. 真实 HTTP + 真实 fs：恶意 task.id 走 failStart，不进入 worker
// ---------------------------------------------------------------------------

describe('POST /api/execute — 恶意 task.id 的真实文件系统回归', () => {
  it.each([
    '../../sentinel',
    '/tmp/x',
    'a/b',
    '..',
    '.',
    'C:\\tmp\\x',
    'a\0b',
  ])('node runtime + requirements：id %p 失败且不建 .node_modules', async (malicious) => {
    const fx = makeFixture();
    const res = await postTask('exec-traversal-node', {
      id: malicious,
      runtime: 'node',
      entrypoint: 'index.js',
      requirements: ['left-pad'],
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual(
      expect.objectContaining({ status: 'accepted', executionId: 'exec-traversal-node' }),
    );
    await settle();

    expect(pushCallback).toHaveBeenCalledWith(
      expect.objectContaining({
        executionId: 'exec-traversal-node',
        status: 'failed',
        errorMessage: expect.stringContaining('无效的 task.id'),
      }),
    );
    // failStart 路径（不是仅仅 throw）：不进入 worker ⇒ 不 prepare / 不 spawn。
    expect(taskWorkerManager.execute).not.toHaveBeenCalled();
    expect(mockSpawn).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(fx.workDir, '.node_modules'))).toBe(false);
    expect(fs.existsSync(path.join(fx.workDir, '.venvs'))).toBe(false);
    expectSentinelIntact(fx);
  });

  it('python runtime + requirements：id ../../sentinel 不会删除哨兵目录', async () => {
    const fx = makeFixture();
    const res = await postTask('exec-traversal-python', {
      id: '../../sentinel',
      runtime: 'python',
      entrypoint: 'main.py',
      requirements: ['requests'],
    });
    expect(res.status).toBe(200);
    await settle();

    expect(pushCallback).toHaveBeenCalledWith(
      expect.objectContaining({
        executionId: 'exec-traversal-python',
        status: 'failed',
        errorMessage: expect.stringContaining('无效的 task.id'),
      }),
    );
    expect(taskWorkerManager.execute).not.toHaveBeenCalled();
    expect(mockSpawn).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(fx.workDir, '.venvs'))).toBe(false);
    expectSentinelIntact(fx);
  });

  it('合法 UUID/slug 照常进入 worker（且空 id 回落 executionId）', async () => {
    const fx = makeFixture();
    const uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    const res = await postTask('exec-legit-uuid', {
      id: uuid,
      runtime: 'node',
      entrypoint: 'index.js',
    });
    expect(res.status).toBe(200);
    await settle();
    expect(taskWorkerManager.execute).toHaveBeenCalledWith(
      uuid,
      'exec-legit-uuid',
      expect.anything(),
      expect.anything(),
      expect.any(Function),
      expect.any(Function),
    );

    const res2 = await postTask('exec-legit-fallback', {
      id: '',
      runtime: 'node',
      entrypoint: 'index.js',
    });
    expect(res2.status).toBe(200);
    await settle();
    expect(taskWorkerManager.execute).toHaveBeenCalledWith(
      'exec-legit-fallback',
      'exec-legit-fallback',
      expect.anything(),
      expect.anything(),
      expect.any(Function),
      expect.any(Function),
    );
    expectSentinelIntact(fx);
  });
});
