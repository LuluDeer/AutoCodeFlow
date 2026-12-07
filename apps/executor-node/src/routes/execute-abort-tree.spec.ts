/**
 * R6 · task-27（执行器 abort 路径）：`runProcess` 与 `run-command.ts` 是两份实现。
 *
 * 本文件回答两件事，全部用**真实子进程 + 真实文件系统**（不 mock
 * child_process——mock 的子进程永远"能被 kill"，正是 abort 缺陷藏身的地方）：
 *
 *  ① `runProcess` 的组杀语义：kill 端点 / 停机 grace-expiry 两条入口都直接
 *     调用 `killProcessTree`（负 pid 进程组），子进程**与它自己拉起的孙进程**
 *     必须一起消失。README 里 abort 缺陷的判据就是 `ps` 里孙进程还活着。
 *  ② spawn 前窗口：kill/停机 abort 可能落在「prepare 最后一个检查点之后、
 *     `runProcess` 还没把 pid 登记进 `runningTaskProcesses`」的 async 段里。
 *     此时 killProcessTree 找不到目标；若不在 spawn 前拦下，任务会在 abort
 *     之后照常起进程并跑完（`ps` 有、回调 success）——与 run-command 的
 *     removeEventListener 缺陷同一后果，只是机制不同。
 */
import express from 'express';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import request from 'supertest';

// 真实 fs：配置里的 workDir 指向临时目录，本文件不 mock fs。
const realFs: typeof import('fs') = require('fs');

jest.mock('../config', () => {
  const fsMod = require('fs');
  const osMod = require('os');
  const pathMod = require('path');
  const workDir = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'acf-exec-abort-'));
  return {
    config: {
      workDir,
      maxConcurrentTasks: 8,
      appName: 'test-executor',
      executorAddress: 'localhost:8002',
      executorAddressPublic: '',
      token: 'test-shared-secret',
      executionCallbackSecret: '',
      adminApiUrl: '',
      adminApiUrlInternal: '',
      adminApiUrlExternal: '',
      npmRegistryUrl: '',
      npmRegistryToken: '',
      pythonRegistryUrl: '',
      uvPythonInstallDir: pathMod.join(workDir, 'interpreters'),
      uvBin: '',
      taskSandbox: 'none',
      taskMemoryLimitMb: 0,
      taskMemoryWatchdogIntervalMs: 1000,
      taskNofileLimit: 0,
      taskCpuLimitSeconds: 0,
      taskFsizeLimitMb: 0,
    },
  };
});

jest.mock('../logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  runWithTrace: (_ctx: unknown, fn: () => unknown) => fn(),
}));

jest.mock('../admin-client', () => ({
  getCurrentAdminUrl: jest.fn(() => ''),
  post: jest.fn(async () => ({ data: {} })),
}));

jest.mock('../middleware/auth', () => ({
  getCurrentToken: jest.fn(async () => null),
}));

jest.mock('../callback', () => ({
  pushCallback: jest.fn(),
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

const runningCount = new Int32Array(new SharedArrayBuffer(4));
jest.mock('../scheduler', () => ({
  incrementRunning: jest.fn(),
  decrementRunning: jest.fn(),
  runningCount: 0,
  getRunningCountArray: jest.fn(() => runningCount),
  getRunningCount: jest.fn(() => 0),
  registerRunningExecutionIdsProvider: jest.fn(),
  registerDeadLetterCountProvider: jest.fn(),
}));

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
      // 本文件直接驱动 runTask，不需要 worker 真正执行 prepare。
      execute: jest.fn(async () => undefined),
      cancelExecution: jest.fn(() => false),
    },
  };
});

jest.mock('../shutdown-state', () => ({
  isExecutorShuttingDown: jest.fn(() => false),
  // R256：终态产物收集用「停机开始」边沿竞速退出；本文件从不触发停机，
  // 订阅即空实现（返回可调用的取消函数，runTaskInner 的 finally 会调它）。
  onExecutorShutdown: jest.fn(() => () => undefined),
  setExecutorShuttingDown: jest.fn(),
  resetShutdownStateForTest: jest.fn(),
}));

import {
  abortAllLiveExecutions,
  executeRouter,
  killRunningTaskProcesses,
  runTask,
} from './execute';
import { pushCallback } from '../callback';
import { config } from '../config';

const app = express();
app.use(express.json());
app.use('/api', executeRouter);

const workDir = (config as unknown as { workDir: string }).workDir;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 8_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  expect(predicate()).toBe(true);
}

function readPid(file: string): number | null {
  try {
    const raw = realFs.readFileSync(file, 'utf8').trim();
    return raw ? Number(raw) : null;
  } catch {
    return null;
  }
}

/** 起一个真实任务：组长 + 一个孙进程（孙进程忽略 SIGTERM，只有组杀能收掉）。
 *  POSIX 用 /bin/sh + sh -c；win32 没有 /bin/sh，改用等价的 node.exe 组长 +
 *  node.exe 孙进程——同样是「真父子进程」，killProcessTree 的 taskkill /T /F
 *  照样必须整树回收，断言强度不变（POSIX 代码路径保持原样）。 */
function spawnRealTree(executionId: string, workDirForTask: string, pidDir: string): Promise<void> {
  const childPidFile = path.join(pidDir, 'child.pid');
  const grandPidFile = path.join(pidDir, 'grand.pid');
  if (process.platform === 'win32') {
    const script =
      `const fs = require('fs');\n` +
      `const cp = require('child_process');\n` +
      `fs.writeFileSync(${JSON.stringify(childPidFile)}, String(process.pid));\n` +
      `const g = cp.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });\n` +
      `fs.writeFileSync(${JSON.stringify(grandPidFile)}, String(g.pid));\n` +
      `setInterval(() => {}, 1000);\n`;
    return runTask(
      {
        id: 'task-real-tree',
        name: 'real-tree',
        cmd: process.execPath,
        args: ['-e', script],
        workDir: workDirForTask,
        env: { ...process.env },
        timeout: 0,
      },
      {},
      executionId,
    );
  }
  const script =
    `echo "$$" > '${childPidFile}'\n` +
    `sh -c 'trap "" TERM; while :; do sleep 1; done' &\n` +
    `echo "$!" > '${grandPidFile}'\n` +
    'wait\n';
  return runTask(
    {
      id: 'task-real-tree',
      name: 'real-tree',
      cmd: '/bin/sh',
      args: ['-c', script],
      workDir: workDirForTask,
      env: { ...process.env },
      timeout: 0,
    },
    {},
    executionId,
  );
}

function fakeLiveEntry(executionId: string): Promise<void> {
  // acceptExecution 会同步登记 liveExecutions，并把 prepare 交给（本文件 stub 的）
  // worker——这里只需要一条"已入队但尚未 spawn"的真实执行记录。
  return request(app)
    .post('/api/execute')
    .send({
      executionId,
      task: { id: `task-${executionId}`, runtime: 'shell', entrypoint: 'run.sh' },
    })
    .then((res) => {
      expect(res.status).toBe(200);
      return new Promise<void>((r) => setImmediate(r));
    });
}

describe('runProcess abort 路径（真实进程组）', () => {
  const cleanups: Array<() => void> = [];
  const pidDirs: string[] = [];

  function pidDir(): string {
    const dir = realFs.mkdtempSync(path.join(os.tmpdir(), 'acf-tree-pids-'));
    pidDirs.push(dir);
    cleanups.push(() => {
      for (const name of ['child.pid', 'grand.pid', 'spawned.txt']) {
        const file = path.join(dir, name);
        const pid = readPid(file);
        if (pid) {
          if (process.platform === 'win32') {
            // win32 不支持负 pid 组杀（Node 文档明确会抛错）；按进程树回收，
            // 避免夹具自身在 Windows 上留下孤儿进程污染后续用例。
            try {
              spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore' });
            } catch {
              /* gone */
            }
          } else {
            try {
              process.kill(-pid, 'SIGKILL');
            } catch {
              try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
            }
          }
        }
      }
      realFs.rmSync(dir, { recursive: true, force: true });
    });
    return dir;
  }

  afterEach(() => {
    for (const fn of cleanups.splice(0)) {
      try { fn(); } catch { /* best effort */ }
    }
  });

  it('kill 端点：整组回收真实任务进程（含孙进程）', async () => {
    const executionId = `exec-tree-kill-${process.pid}-${Date.now()}`;
    const dir = pidDir();
    const taskWorkDir = path.join(workDir, executionId);
    realFs.mkdirSync(taskWorkDir, { recursive: true });

    await fakeLiveEntry(executionId);
    const running = spawnRealTree(executionId, taskWorkDir, dir).catch(() => undefined);

    await waitFor(() => readPid(path.join(dir, 'child.pid')) !== null && readPid(path.join(dir, 'grand.pid')) !== null);
    const childPid = readPid(path.join(dir, 'child.pid'))!;
    const grandPid = readPid(path.join(dir, 'grand.pid'))!;
    expect(isAlive(childPid)).toBe(true);
    expect(isAlive(grandPid)).toBe(true);

    const killRes = await request(app).post(`/api/executions/${executionId}/kill`);
    expect(killRes.status).toBe(200);
    expect(killRes.body).toEqual({ ok: true });

    await waitFor(() => !isAlive(childPid) && !isAlive(grandPid), 6_000);
    await running;
  }, 20_000);

  it('停机 grace-expiry：abortAllLiveExecutions + killRunningTaskProcesses 整组回收', async () => {
    const executionId = `exec-tree-shutdown-${process.pid}-${Date.now()}`;
    const dir = pidDir();
    const taskWorkDir = path.join(workDir, executionId);
    realFs.mkdirSync(taskWorkDir, { recursive: true });

    await fakeLiveEntry(executionId);
    const running = spawnRealTree(executionId, taskWorkDir, dir).catch(() => undefined);

    await waitFor(() => readPid(path.join(dir, 'child.pid')) !== null && readPid(path.join(dir, 'grand.pid')) !== null);
    const childPid = readPid(path.join(dir, 'child.pid'))!;
    const grandPid = readPid(path.join(dir, 'grand.pid'))!;

    expect(abortAllLiveExecutions()).toBeGreaterThanOrEqual(1);
    expect(killRunningTaskProcesses()).toBe(1);

    await waitFor(() => !isAlive(childPid) && !isAlive(grandPid), 6_000);
    await running;
  }, 20_000);

  it('spawn 前窗口：abort 已发生 ⇒ 不再拉起任务进程（进程从未存在）', async () => {
    const executionId = `exec-tree-pre-spawn-${process.pid}-${Date.now()}`;
    const dir = pidDir();
    const waitForSpawn = async () => {
      await new Promise((r) => setTimeout(r, 400));
      // 失败信息用于定位：若这里出现 marker，说明 abort 之后进程仍被拉起。
      expect(realFs.existsSync(path.join(dir, 'spawned.txt'))).toBe(false);
    };

    await fakeLiveEntry(executionId);
    // 与 main.ts 的 grace-expiry 同一条：先把执行标成 abort，再树杀运行表。
    expect(abortAllLiveExecutions()).toBeGreaterThanOrEqual(1);
    expect(killRunningTaskProcesses()).toBe(0);

    const taskWorkDir = path.join(workDir, executionId);
    const marker = path.join(dir, 'spawned.txt');
    const script =
      `echo "$$" > '${path.join(dir, 'child.pid')}'\n` +
      `echo "spawned" > '${marker}'\n` +
      'while :; do sleep 1; done\n';
    const running = runTask(
      {
        id: 'task-pre-spawn',
        name: 'pre-spawn',
        cmd: '/bin/sh',
        args: ['-c', script],
        workDir: taskWorkDir,
        env: { ...process.env },
        timeout: 0,
      },
      {},
      executionId,
    ).catch(() => undefined);

    await waitForSpawn();
    await running;

    const failed = (pushCallback as jest.Mock).mock.calls
      .map((c) => c[0])
      .find((p) => p.executionId === executionId && p.status === 'failed');
    expect(failed).toBeTruthy();
    // 停机 abort 与 kill 端点不同：不带 killed（那是中台 kill 的语义），
    // 走 executor_restart 归因（与 runPrepared 的停机分支同口径）。
    expect(failed.failureReason).toBe('executor_restart');
  }, 20_000);
});
