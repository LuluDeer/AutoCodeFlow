/**
 * RT-03 回归锁：executionId / task.id 的「Windows 归一化键」并发判重（node 侧）。
 *
 * 威胁形状：Windows（以及 macOS 默认大小写不敏感卷）上 `abc` / `ABC` / `abc.`
 * 指向同一个 `<workDir>/<id>` 与 `.venvs/<id>`；liveExecutions / worker 表
 * 按原字符串为键 ⇒ 两个「不同 id」可以同时领取、共享同一目录。本文件钉住：
 *   - 归一化纯函数与 zip-safety 的 EXEC-03 判据同形（裁尾随点/空格 + 小写）；
 *   - 真实 express `POST /api/execute`：首个执行保持活跃时，归一化后同名的
 *     executionId（`abc.` / `ABC`）与 task.id（`TASK`）被 400 拒；
 *   - 被拒不泄漏容量槽位、不登记 live 条目；释放后顺序执行仍允许；
 *   - 原值相同的 task.id 仍按既有「同任务串行」语义放行；正常 UUID 照常通过。
 *
 * 说明：本机 macOS 默认卷大小写不敏感——因此这里**不**在磁盘上创建 `abc` /
 * `ABC` 两个目录做碰撞（清理麻烦），只用纯函数 + 真实 HTTP 领取守卫验证。
 */

import request from 'supertest';
import express from 'express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// ---------------------------------------------------------------------------
// Mocks（与 execute.task-id-traversal.spec.ts 同构；**不 mock fs**：用真实 tmp）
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
// 本文件的桩**默认不调用 onComplete**：把执行留在 liveExecutions 里以测并发判重；
// 用例通过 captured onComplete 手动释放（模拟执行结束）。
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
      execute: jest.fn(async () => undefined),
      cancelExecution: jest.fn(() => false),
    },
  };
});

// ---------------------------------------------------------------------------
// Imports（必须在 jest.mock 之后）
// ---------------------------------------------------------------------------

import { executeRouter, executionExists } from './execute';
import { normalizePathKeyForWin32 } from '../path-safety';
import { taskWorkerManager } from '../task-worker';
import { config as testConfig } from '../config';

const app = express();
app.use(express.json());
app.use('/api', executeRouter);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function settle(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const roots: string[] = [];
/** executionId → onComplete（由 taskWorkerManager.execute 桩捕获）。 */
const held = new Map<string, () => void>();

function makeWorkDir(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-rt03-node-'));
  roots.push(root);
  const workDir = path.join(root, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  (testConfig as any).workDir = workDir;
  return workDir;
}

function postTask(executionId: string, task: Record<string, unknown>) {
  return request(app).post('/api/execute').send({ executionId, task });
}

function releaseHeld(executionId: string): void {
  const done = held.get(executionId);
  held.delete(executionId);
  done?.();
}

beforeEach(() => {
  jest.clearAllMocks();
  held.clear();
  Atomics.store(_runningCountArr, 0, 0);
  (testConfig as any).maxConcurrentTasks = 10;
  (taskWorkerManager.execute as jest.Mock).mockImplementation(
    async (
      _taskId: string,
      executionId: string,
      _task: any,
      _params: any,
      onComplete?: () => void,
    ) => {
      if (onComplete) held.set(executionId, onComplete);
    },
  );
});

afterEach(() => {
  for (const executionId of [...held.keys()]) releaseHeld(executionId);
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 1. 纯函数：归一化判据
// ---------------------------------------------------------------------------

describe('normalizePathKeyForWin32', () => {
  it.each([
    ['abc', 'abc'],
    ['abc.', 'abc'],
    ['abc..', 'abc'],
    ['ABC', 'abc'],
    ['A1_b.c-d', 'a1_b.c-d'],
    ['a.b', 'a.b'],
    ['task-a-3.7', 'task-a-3.7'],
    ['3f2504e0-4f89-41d3-9a0c-0305e82c3301', '3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
  ])('%p → %p', (input, expected) => {
    expect(normalizePathKeyForWin32(input)).toBe(expected);
  });

  it('abc / ABC / abc. 折叠到同一个比较键', () => {
    expect(normalizePathKeyForWin32('abc.')).toBe(normalizePathKeyForWin32('abc'));
    expect(normalizePathKeyForWin32('ABC')).toBe(normalizePathKeyForWin32('abc'));
  });
});

// ---------------------------------------------------------------------------
// 2. 真实 HTTP：归一化后同名的 executionId 不得同时领取
// ---------------------------------------------------------------------------

describe('POST /api/execute — RT-03 executionId 归一化判重', () => {
  it('abc 活跃时 abc. 与 ABC 被 400 拒，容量不泄漏；释放后顺序领取仍允许', async () => {
    makeWorkDir();
    const first = await postTask('rt03-exec-abc', {
      id: 'rt03-exec-task-1',
      runtime: 'node',
      entrypoint: 'index.js',
    });
    expect(first.status).toBe(200);
    expect(first.body).toEqual(
      expect.objectContaining({ status: 'accepted', executionId: 'rt03-exec-abc' }),
    );
    await settle();
    expect(executionExists('rt03-exec-abc')).toBe(true);
    expect(Atomics.load(_runningCountArr, 0)).toBe(1);

    for (const variant of ['rt03-exec-abc.', 'RT03-EXEC-ABC']) {
      const res = await postTask(variant, {
        id: 'rt03-exec-task-2',
        runtime: 'node',
        entrypoint: 'index.js',
      });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/已在本执行器上活跃/);
      expect(executionExists(variant)).toBe(false);
    }
    // 被拒路径不得泄漏槽位 / 不得在 live 表留下条目
    expect(Atomics.load(_runningCountArr, 0)).toBe(1);

    // 释放首个执行后，顺序（非并发）使用大小写/尾点变体仍被允许：
    // 归一化只用于并发判重，不改写也不永久封禁这些名字。
    releaseHeld('rt03-exec-abc');
    expect(executionExists('rt03-exec-abc')).toBe(false);
    const after = await postTask('rt03-exec-abc.', {
      id: 'rt03-exec-task-3',
      runtime: 'node',
      entrypoint: 'index.js',
    });
    expect(after.status).toBe(200);
    await settle();
    expect(executionExists('rt03-exec-abc.')).toBe(true);
    expect(Atomics.load(_runningCountArr, 0)).toBe(1);
  });

  it('正常小写 UUID executionId 与 task.id 照常领取', async () => {
    makeWorkDir();
    const uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    const res = await postTask(uuid, {
      id: '3f2504e0-4f89-41d3-9a0c-0305e82c3302',
      runtime: 'node',
      entrypoint: 'index.js',
    });
    expect(res.status).toBe(200);
    await settle();
    expect(executionExists(uuid)).toBe(true);
    expect(taskWorkerManager.execute).toHaveBeenCalledWith(
      '3f2504e0-4f89-41d3-9a0c-0305e82c3302',
      uuid,
      expect.anything(),
      expect.anything(),
      expect.any(Function),
      expect.any(Function),
    );
  });
});

// ---------------------------------------------------------------------------
// 3. 真实 HTTP：归一化后同名的 task.id 不得同时领取（但同原值仍放行）
// ---------------------------------------------------------------------------

describe('POST /api/execute — RT-03 task.id 归一化判重', () => {
  it('task.id 大小写变体被拒；同原值 task.id 仍按同任务串行语义放行', async () => {
    makeWorkDir();
    const first = await postTask('rt03-tid-exec-1', {
      id: 'rt03-shared-task',
      runtime: 'node',
      entrypoint: 'index.js',
    });
    expect(first.status).toBe(200);
    await settle();
    expect(executionExists('rt03-tid-exec-1')).toBe(true);

    const variant = await postTask('rt03-tid-exec-2', {
      id: 'RT03-SHARED-TASK',
      runtime: 'node',
      entrypoint: 'index.js',
    });
    expect(variant.status).toBe(400);
    expect(variant.body.error).toMatch(/归一化后同名/);
    expect(executionExists('rt03-tid-exec-2')).toBe(false);
    expect(Atomics.load(_runningCountArr, 0)).toBe(1);

    // 原值完全相同的 task.id：同一 worker 队列串行（既有语义）→ 仍允许领取
    const sameTask = await postTask('rt03-tid-exec-3', {
      id: 'rt03-shared-task',
      runtime: 'node',
      entrypoint: 'index.js',
    });
    expect(sameTask.status).toBe(200);
    await settle();
    expect(Atomics.load(_runningCountArr, 0)).toBe(2);

    // 不同 task.id 正常通过
    const otherTask = await postTask('rt03-tid-exec-4', {
      id: 'rt03-other-task',
      runtime: 'node',
      entrypoint: 'index.js',
    });
    expect(otherTask.status).toBe(200);
    await settle();
    expect(Atomics.load(_runningCountArr, 0)).toBe(3);
  });

  it('空 task.id 回落 executionId：回退 task 键与显式 task.id 归一化碰撞也被拒', async () => {
    makeWorkDir();
    const first = await postTask('rt03-fallback-abc', {
      id: '',
      runtime: 'node',
      entrypoint: 'index.js',
    });
    expect(first.status).toBe(200);
    await settle();

    // 回落 task 键 = rt03-fallback-abc；显式 task.id 大小写变体 ⇒ 同 .venvs 目录
    const collision = await postTask('rt03-fallback-other', {
      id: 'RT03-FALLBACK-ABC',
      runtime: 'node',
      entrypoint: 'index.js',
    });
    expect(collision.status).toBe(400);
    expect(collision.body.error).toMatch(/归一化后同名/);
    expect(executionExists('rt03-fallback-other')).toBe(false);
    expect(Atomics.load(_runningCountArr, 0)).toBe(1);

    // 尾点回退键（executionId 允许尾点，task.id 不允许）同样折叠
    const dotted = await postTask('rt03-fallback-dot.', {
      id: '',
      runtime: 'node',
      entrypoint: 'index.js',
    });
    expect(dotted.status).toBe(200);
    await settle();
    const dottedCollision = await postTask('rt03-fallback-dot-other', {
      id: 'RT03-FALLBACK-DOT',
      runtime: 'node',
      entrypoint: 'index.js',
    });
    expect(dottedCollision.status).toBe(400);
    expect(dottedCollision.body.error).toMatch(/归一化后同名/);
  });
});
