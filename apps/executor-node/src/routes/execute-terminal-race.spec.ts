/**
 * R256 · 终态 / kill / 停机竞态锁（apps/executor-node）。
 *
 * 三条窗口此前在本包里没有牙（python Round 255 同型窗口的 node 对照）：
 *
 *  ① **kill 落在「进程已退出、终态回调/产物上传在途」窗口**（python
 *     `terminal_result_ready` 的同型窗口）。此时 `workerFinished` 还是 false
 *     （它在 runTask 返回后的 onComplete 才置位），但任务早已跑完、只是
 *     artifacts 收集（单文件 10s 预算 × 20 个 / 4 路并发）与回调投递在途。
 *     kill 端点既不能补推 killed（会与在途 success/failed 形成双终态，先到的
 *     killed 会让中台把成功执行记成手动终止），也不能提前 release 槽位
 *     （容量账本会在任务仍在收尾时被扣回，后续派发超发）。
 *
 *  ② **停机宽限到期树杀运行中任务**：归因必须是中性值 `unknown`（signal 退出
 *     没有可分类文本；python `shutdown_tree_killed` 同值），绝不能被当成
 *     「prepare/未开始」补发 `executor_restart` 而吞掉真实退出回调。
 *
 *  ③ 两条路径都只产生**一条**终态回调，槽位只释放一次。
 *
 * 本文件走真实 `execute.ts` 路由 + 真实 liveExecutions / execution-abort 状态机，
 * 只把子进程、回调投递、产物上传与文件系统替身化——断言落在**可观察副作用**
 * （回调条数/状态/归因、并发账本、运行表）上，而不是实现文本。
 */
import request from 'supertest';
import express from 'express';
import * as fs from 'fs';
import * as childProcess from 'child_process';
import { EventEmitter } from 'events';

jest.mock('fs');
jest.mock('child_process');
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
  runWithTrace: (_ctx: unknown, fn: () => unknown) => fn(),
}));

// 真实 SharedArrayBuffer 账本：槽位释放断言度量的是 execute.ts 的
// Atomics.sub 语义，替身化会把这半条断言变成自证。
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
  mergeTaskWithManifest: jest.fn((_task: any) => _task),
}));

jest.mock('../callback', () => ({
  pushCallback: jest.fn(),
  truncateCallbackErrorMessage: jest.fn((m?: string) => m),
}));

jest.mock('../device-identity', () => ({
  getDeviceFingerprint: () => null,
  resolveInstanceKind: () => 'node',
  DEVICE_IDENTITY_DIR_NAME: '.device-identity',
}));

jest.mock('../lib/download', () => ({ downloadFile: jest.fn() }));

// 终态产物收集的两个前置（token / admin 基址）与产物上传一样属于外部副作用：
// 替身化后 gatherArtifacts 的调用次数才度量「收集是否真的开始/是否被放弃」。
jest.mock('../middleware/auth', () => ({ getCurrentToken: jest.fn(async () => null) }));
jest.mock('../admin-client', () => ({
  getCurrentAdminUrl: jest.fn(() => 'http://admin-api:3105'),
  post: jest.fn(async () => ({ data: {} })),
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

// 产物上传必须可挂起：窗口本身就定义在「gather 在途」这段时间里。
jest.mock('../artifacts', () => ({
  gatherArtifacts: jest.fn(async () => []),
  artifactsDirFor: (workDir: string) => `${workDir}/artifacts`,
}));

// worker 替身与真实 TaskWorker 的两段语义一致：execute() 在「入队」时立即
// resolve（onComplete/runPrepared 由用例在「轮到该执行」时手动驱动）。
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

import {
  executeRouter,
  runTask,
  abortAllLiveExecutions,
  killRunningTaskProcesses,
  executionExists,
} from './execute';
import { pushCallback } from '../callback';
import { gatherArtifacts } from '../artifacts';
import { taskWorkerManager } from '../task-worker';
import { config as testConfig } from '../config';
import {
  seedToolchainForTest,
  buildToolchainForTest,
  invalidateToolchain,
} from '../toolchain';

const app = express();
app.use(express.json());
app.use('/api', executeRouter);

function flushAsync(): Promise<void> {
  return new Promise((r) => setImmediate(r));
}

function runningProc(pid: number) {
  const proc = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    pid: number;
    kill: jest.Mock;
  };
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.pid = pid;
  proc.kill = jest.fn();
  return proc;
}

function callbacksFor(executionId: string) {
  return (pushCallback as jest.Mock).mock.calls
    .map((c) => c[0])
    .filter((p: any) => p.executionId === executionId);
}

interface CapturedWorker {
  onComplete?: () => void;
  runPrepared?: (assertNotCancelled: () => void) => Promise<{ task: any; params: Record<string, any> }>;
}

/** accept + 驱动 prepare，返回「已 spawn、由 worker 持有 onComplete」的状态。 */
async function startRunningExecution(
  executionId: string,
  pid: number,
): Promise<{ proc: EventEmitter; captured: CapturedWorker; runP: Promise<void> }> {
  const proc = runningProc(pid);
  (childProcess.spawn as jest.Mock).mockReturnValue(proc);
  const captured: CapturedWorker = {};
  (taskWorkerManager.execute as jest.Mock).mockImplementationOnce(
    async (
      _taskId: string,
      _execId: string,
      _task: any,
      _params: any,
      onComplete?: () => void,
      runPrepared?: CapturedWorker['runPrepared'],
    ) => {
      captured.onComplete = onComplete;
      captured.runPrepared = runPrepared;
    },
  );
  const res = await request(app).post('/api/execute').send({
    executionId,
    task: { runtime: 'node', entrypoint: 'index.js' },
  });
  expect(res.status).toBe(200);
  await flushAsync();
  const prepared = await captured.runPrepared!(() => undefined);
  const runP = runTask(prepared.task, prepared.params, executionId);
  await flushAsync(); // runProcess 完成 spawn + 登记
  return { proc, captured, runP };
}

beforeEach(() => {
  jest.clearAllMocks();
  Atomics.store(_runningCountArr, 0, 0);
  (testConfig as unknown as { maxConcurrentTasks: number }).maxConcurrentTasks = 10;
  (gatherArtifacts as jest.Mock).mockResolvedValue([]);
  invalidateToolchain();
  seedToolchainForTest(
    buildToolchainForTest({
      python: { source: 'host', path: 'python3', version: 'Python 3.12.4' },
      node: { source: 'host', path: 'node', version: 'v24.19.0' },
      npm: { source: 'host', path: 'npm', version: '11.17.0' },
      git: { source: 'host', path: 'git', version: 'git version 2.43.0' },
    }),
  );
  (fs.existsSync as jest.Mock).mockReturnValue(false);
  (fs.lstatSync as jest.Mock).mockReturnValue({ isSymbolicLink: () => false });
  (fs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) => p);
});

describe('R256 终态窗口：kill 落在「进程已退出、回调/产物在途」', () => {
  it('不补推 killed、不双终态、槽位不被提前释放（kill 返回 ok 但终态所有权仍在 worker）', async () => {
    const executionId = 'exec-terminal-kill';
    const { proc, captured, runP } = await startRunningExecution(executionId, 7101);

    // 进程已自然退出（exit 0）→ runTaskInner 进入终态产物收集（在途挂起）。
    let releaseGather!: (manifest: unknown[]) => void;
    (gatherArtifacts as jest.Mock).mockImplementationOnce(
      () => new Promise((resolve) => { releaseGather = resolve as (m: unknown[]) => void; }),
    );
    proc.emit('close', 0);
    await flushAsync();
    expect(gatherArtifacts).toHaveBeenCalledTimes(1);
    expect(callbacksFor(executionId)).toHaveLength(0); // 终态回调尚未入队

    // admin kill 恰好落在这个窗口。
    const killRes = await request(app).post(`/api/executions/${executionId}/kill`);
    expect(killRes.status).toBe(200);
    expect(killRes.body).toEqual({ ok: true });

    // ① 不得补推 killed：此刻任何终态回调都还不存在。
    expect(callbacksFor(executionId)).toHaveLength(0);
    // ② 不得提前释放槽位：任务仍在收尾，容量账本必须仍被占用。
    expect(Atomics.load(_runningCountArr, 0)).toBe(1);
    expect(executionExists(executionId)).toBe(true);

    // 在途产物收集结束 → 唯一一条终态回调（success）入队。
    releaseGather([{ name: 'report.txt', size: 3, sha256: 'abc' }]);
    await runP;
    await flushAsync();
    const cbs = callbacksFor(executionId);
    expect(cbs).toHaveLength(1);
    expect(cbs[0].status).toBe('success');
    expect(cbs[0].failureReason).toBeUndefined();
    expect(cbs[0].artifacts).toEqual([{ name: 'report.txt', size: 3, sha256: 'abc' }]);

    // 槽位由 worker 的 onComplete 释放，且只释放一次。
    captured.onComplete!();
    expect(Atomics.load(_runningCountArr, 0)).toBe(0);
    expect(executionExists(executionId)).toBe(false);
    captured.onComplete!();
    expect(Atomics.load(_runningCountArr, 0)).toBe(0);
    // 迟到 kill：运行表已无该执行 → 404，且不补推任何回调。
    const lateKill = await request(app).post(`/api/executions/${executionId}/kill`);
    expect(lateKill.status).toBe(404);
    expect(callbacksFor(executionId)).toHaveLength(1);
  });
});

describe('R256 停机宽限到期：树杀运行中任务的归因', () => {
  it('failureReason=unknown（不是 executor_restart），且只推一条真实退出回调', async () => {
    const executionId = 'exec-terminal-shutdown';
    const { proc, captured, runP } = await startRunningExecution(executionId, 7202);

    // main.ts grace-expiry 的真实顺序：先 abort 全部活跃执行，再树杀登记表。
    expect(abortAllLiveExecutions()).toBeGreaterThanOrEqual(1);
    expect(killRunningTaskProcesses()).toBe(1);
    proc.emit('close', null, 'SIGKILL');
    await runP;
    await flushAsync();

    const cbs = callbacksFor(executionId);
    expect(cbs).toHaveLength(1);
    expect(cbs[0].status).toBe('failed');
    // 运行期 signal 退出 = 中性值 unknown（python shutdown_tree_killed 同值）；
    // 若被当成「prepare/未开始」会变成 executor_restart 并吞掉真实退出回调。
    expect(cbs[0].failureReason).toBe('unknown');
    expect(cbs[0].errorMessage).toContain('SIGKILL');

    captured.onComplete!();
    expect(Atomics.load(_runningCountArr, 0)).toBe(0);
    expect(callbacksFor(executionId)).toHaveLength(1);
  });
});
