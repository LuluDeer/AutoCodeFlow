/**
 * W37-3：accept 路径与领取账本的接线判据。
 *
 * 判据面（账本本体由 claim-ledger.spec.ts 覆盖，这里只钉「接线对不对」）：
 *   · 账本拒绝 ⇒ accept 返回 409、**不登记** liveExecutions、容量槽归还、不触发终态回调；
 *   · 账本允许 ⇒ accept 返回 200，且把 executionId / taskId / attemptSeq 原样传给账本；
 *   · 执行终结（kill 未移交路径）⇒ 调用 finishClaim。
 *
 * 为什么要这一层：acceptExecution 是 push（HTTP）与 pull（长轮询）**共用**的领取入口
 * （见 execute.ts 的 ARCH-32 注释），账本只在其中一处接错就等于两条入口语义分叉。
 */
import request from 'supertest';
import express from 'express';
import * as fs from 'fs';
import { acceptExecution, executeRouter, executionExists } from './execute';
import { claimExecution, finishClaim } from '../claim-ledger';
import { getRunningCountArray } from '../scheduler';

jest.mock('fs');
jest.mock('child_process');
jest.mock('axios');

jest.mock('../config', () => ({
  config: {
    workDir: '/tmp/test-claim-ledger-workdir',
    maxConcurrentTasks: 4,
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
  runWithTrace: jest.fn(),
}));

jest.mock('../callback', () => ({
  pushCallback: jest.fn(),
}));

// 永不放行的 execute：让后台链路停在 prepare 之前（enqueued 仍是 false），
// kill 因而走「未移交 ⇒ 立刻收尾 + release()」这条确定性分支。
jest.mock('../task-worker', () => ({
  taskWorkerManager: {
    execute: jest.fn(() => new Promise(() => {})),
    cancelExecution: jest.fn(() => false),
  },
}));

jest.mock('../run-command', () => ({
  runCommand: jest.fn(),
  killProcessTree: jest.fn(),
}));

jest.mock('../env-whitelist', () => ({
  ...jest.requireActual('../env-whitelist'),
  buildChildEnv: jest.fn(() => ({})),
}));

const _sharedBuf = new SharedArrayBuffer(4);
const _runningCountArr = new Int32Array(_sharedBuf);
jest.mock('../scheduler', () => ({
  incrementRunning: jest.fn(),
  decrementRunning: jest.fn(),
  getRunningCountArray: jest.fn(() => _runningCountArr),
  getRunningCount: jest.fn(() => 0),
  registerRunningExecutionIdsProvider: jest.fn(),
  registerDeadLetterCountProvider: jest.fn(),
}));

jest.mock('../claim-ledger', () => ({
  claimExecution: jest.fn(),
  finishClaim: jest.fn(),
}));

const mockClaimExecution = claimExecution as unknown as jest.Mock;
const mockFinishClaim = finishClaim as unknown as jest.Mock;
const mockFs = fs as jest.Mocked<typeof fs>;

function buildApp(): express.Express {
  const app = express();
  app.use(express.json());
  app.use('/api', executeRouter);
  return app;
}

function runningCount(): number {
  return Atomics.load(getRunningCountArray(), 0);
}

function taskBody(executionId: string, taskId: string, attemptSeq?: number) {
  return {
    executionId,
    task: { id: taskId, runtime: 'node', entrypoint: 'index.js' },
    ...(attemptSeq === undefined ? {} : { attemptSeq }),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  Atomics.store(_runningCountArr, 0, 0);
  mockFinishClaim.mockReset();
  // fs automock 默认返回 undefined ⇒ validateExecutionWorkDir 会抛 TypeError 并被
  // 兜成「路径校验失败」400。这三个桩与 execute.traceparent.spec.ts 同款。
  (mockFs.existsSync as jest.Mock).mockReturnValue(false);
  (mockFs.mkdirSync as jest.Mock).mockReturnValue(undefined);
  (mockFs.chmodSync as jest.Mock).mockReturnValue(undefined);
  (mockFs.writeFileSync as jest.Mock).mockReturnValue(undefined);
  (mockFs.lstatSync as jest.Mock).mockReturnValue({ isSymbolicLink: () => false });
  (mockFs.realpathSync as unknown as jest.Mock).mockImplementation((p: string) => p);
});

describe('accept 路径 × 领取账本', () => {
  it('账本拒绝 ⇒ 409 + 不登记 + 容量归还 + 不发终态回调', () => {
    mockClaimExecution.mockReturnValue({
      claimed: false,
      reason: 'duplicate-in-flight',
      message: '执行 exec-dup 已在本执行器上活跃（领取账本命中）',
    });

    const result = acceptExecution(taskBody('exec-dup', 'task-dup') as any);
    expect(result.status).toBe(409);
    expect(result.payload.error).toBe('执行 exec-dup 已在本执行器上活跃（领取账本命中）');
    expect(executionExists('exec-dup')).toBe(false);
    // 容量槽必须归还：拒绝不是「占着槽又不跑」。
    expect(runningCount()).toBe(0);
    // 拒绝路径**绝不能碰账本**：账本里那条记录属于「正在跑的那一次」，写成 finished
    // 会让崩溃后的恢复失去证据（把「静默丢弃」从后门放回来）。这是本用例存在的理由。
    expect(mockFinishClaim).not.toHaveBeenCalled();
    // 入口顺序的判据：拒绝发生在 createExecutionEntry 之前（entry 不存在 ⇒ reject()
    // 只归还容量槽，不会走 release()）。
    expect(mockClaimExecution).toHaveBeenCalledTimes(1);
  });

  it('账本允许 ⇒ 200 + 登记，且 executionId/taskId/attemptSeq 原样传参', () => {
    mockClaimExecution.mockReturnValue({
      claimed: true,
      record: { executionId: 'exec-ok', taskId: 'task-ok', status: 'claimed' },
    });

    const result = acceptExecution(taskBody('exec-ok', 'task-ok', 3) as any);
    expect(result.status).toBe(200);
    expect(executionExists('exec-ok')).toBe(true);
    expect(mockClaimExecution).toHaveBeenCalledTimes(1);
    expect(mockClaimExecution).toHaveBeenCalledWith({
      executionId: 'exec-ok',
      taskId: 'task-ok',
      attemptSeq: 3,
    });
  });

  it('载荷缺 task.id 时以 executionId 作 taskId 传给账本', () => {
    mockClaimExecution.mockReturnValue({ claimed: true, record: {} });
    const result = acceptExecution({ executionId: 'exec-noid', task: { runtime: 'node' } } as any);
    expect(result.status).toBe(200);
    expect(mockClaimExecution).toHaveBeenCalledWith({
      executionId: 'exec-noid',
      taskId: 'exec-noid',
      attemptSeq: undefined,
    });
  });

  it('执行终结（kill 未移交路径）⇒ 调用 finishClaim', async () => {
    mockClaimExecution.mockReturnValue({ claimed: true, record: {} });
    const accepted = acceptExecution(taskBody('exec-kill', 'task-kill') as any);
    expect(accepted.status).toBe(200);

    const app = buildApp();
    const res = await request(app).post('/api/executions/exec-kill/kill');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(mockFinishClaim).toHaveBeenCalledWith('exec-kill');
    expect(executionExists('exec-kill')).toBe(false);
    expect(runningCount()).toBe(0);
  });
});
