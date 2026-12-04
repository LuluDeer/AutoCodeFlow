/**
 * R17 · task-69（切片 5）：`execute-task-report.ts` 的三条**行为锁**。
 *
 * 这三条都不是「实现文本断言」，而是反证时发现**原本没有守卫**的三处可观察行为：
 *   ① running 阶段被 kill 的终态文案：既有用例只断言 `failureReason='killed'`，
 *      把 `killed ? killedMessage : message` 改成 `message` 仍然全绿；
 *   ② 停机 drain 期间跳过终态 artifacts 收集：没有任何用例让
 *      `isExecutorShuttingDown()` 为 true 后驱动 `runTaskInner`；
 *   ③ `durationMs`：既有用例从未断言回调里的耗时字段，改成常量 0 仍然全绿。
 *
 * 本文件直接驱动 `runTaskInner`（不经 worker/prepare），只 mock 进程与外部
 * 副作用；这样三条断言都落在**搬迁后的模块边界**上，不依赖 `execute.ts` 的
 * 其它路径。
 */
import * as childProcess from 'child_process';

jest.mock('child_process');
jest.mock('../config', () => ({
  config: {
    workDir: '/tmp/test-workdir',
    taskSandbox: '',
    taskMemoryLimitMb: 0,
    taskMemoryWatchdogIntervalMs: 1000,
    taskNofileLimit: 0,
    taskCpuLimitSeconds: 0,
    taskFsizeLimitMb: 0,
    taskTimeoutSeconds: 300,
    adminApiUrl: '',
    adminApiUrlInternal: '',
    adminApiUrlExternal: '',
    executorAddress: '',
  },
}));
jest.mock('../logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../file-logger', () => ({ appendLog: jest.fn() }));
jest.mock('../artifacts', () => ({ gatherArtifacts: jest.fn(), artifactsDirFor: jest.fn() }));
jest.mock('../callback', () => ({ pushCallback: jest.fn() }));
jest.mock('../middleware/auth', () => ({ getCurrentToken: jest.fn(async () => null) }));
jest.mock('../admin-client', () => ({
  getCurrentAdminUrl: jest.fn(() => ''),
  post: jest.fn(async () => ({ data: {} })),
}));
jest.mock('../shutdown-state', () => {
  let shuttingDown = false;
  return {
    isExecutorShuttingDown: jest.fn(() => shuttingDown),
    setExecutorShuttingDown: jest.fn((value: boolean) => {
      shuttingDown = value;
    }),
    resetShutdownStateForTest: jest.fn(() => {
      shuttingDown = false;
    }),
  };
});

import { pushCallback } from '../callback';
import { setExecutorShuttingDown, resetShutdownStateForTest } from '../shutdown-state';
import { gatherArtifacts } from '../artifacts';
import { runTaskInner, type TaskRunContext } from './execute-task-report';

const mockCp = childProcess as jest.Mocked<typeof childProcess>;

interface FakeProc {
  proc: {
    stdout: { on: jest.Mock };
    stderr: { on: jest.Mock };
    on: jest.Mock;
    kill: jest.Mock;
    pid: number;
  };
  emitClose: (code: number | null) => void;
}

function fakeProc(): FakeProc {
  const closeHandlers: Array<(code: number | null) => void> = [];
  const proc = {
    stdout: { on: jest.fn() },
    stderr: { on: jest.fn() },
    // 这里只关心 close；error/data 监听不参与这三条行为锁。
    on: jest.fn((event: string, cb: (code: number | null) => void) => {
      if (event === 'close') closeHandlers.push(cb);
    }),
    kill: jest.fn(),
    pid: 98765,
  };
  return {
    proc,
    emitClose: (code) => {
      for (const cb of closeHandlers) cb(code);
    },
  };
}

function ctx(overrides: Partial<TaskRunContext> = {}): TaskRunContext {
  return {
    writeExecMeta: jest.fn(),
    classifyFailure: jest.fn(() => ({})),
    getExecution: jest.fn(() => undefined),
    ...overrides,
  };
}

const TASK = {
  id: 'task-r17',
  name: 'r17',
  cmd: 'node',
  args: ['x.js'],
  workDir: '/tmp/test-workdir',
  env: {},
  timeout: 60,
};

describe('execute-task-report 终态上报守卫', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (gatherArtifacts as jest.Mock).mockResolvedValue([]);
  });

  afterEach(() => {
    resetShutdownStateForTest();
  });

  it('running 阶段 killed：终态 errorMessage 取 abortTerminalMessage，而不是进程退出原文', async () => {
    const fake = fakeProc();
    mockCp.spawn.mockReturnValue(fake.proc as any);
    const promise = runTaskInner(
      TASK,
      {},
      'exec-killed-message',
      ctx({
        getExecution: () => ({ aborted: true, killedByRequest: true }),
      }),
    );
    fake.emitClose(null);
    await promise;

    const failed = (pushCallback as jest.Mock).mock.calls
      .map((c) => c[0])
      .find((p: any) => p.executionId === 'exec-killed-message' && p.status === 'failed');
    expect(failed).toBeDefined();
    expect(failed.failureReason).toBe('killed');
    expect(failed.errorMessage).toBe('任务进程树已按中台请求终止');
  });

  it('停机 drain（isExecutorShuttingDown=true）时跳过终态 artifacts 收集', async () => {
    setExecutorShuttingDown(true);
    const fake = fakeProc();
    mockCp.spawn.mockReturnValue(fake.proc as any);
    const promise = runTaskInner(TASK, {}, 'exec-shutdown-artifacts', ctx());
    fake.emitClose(0);
    await promise;

    expect(gatherArtifacts).not.toHaveBeenCalled();
    const success = (pushCallback as jest.Mock).mock.calls
      .map((c) => c[0])
      .find((p: any) => p.executionId === 'exec-shutdown-artifacts' && p.status === 'success');
    expect(success).toBeDefined();
    expect(success.artifacts).toBeUndefined();
  });

  it('durationMs 记录真实耗时（不是常量 0）', async () => {
    const fake = fakeProc();
    mockCp.spawn.mockReturnValue(fake.proc as any);
    const promise = runTaskInner(TASK, {}, 'exec-duration', ctx());
    // 进程保持 30ms 不退出：durationMs 必须覆盖这段真实时间。
    await new Promise((r) => setTimeout(r, 30));
    fake.emitClose(0);
    await promise;

    const success = (pushCallback as jest.Mock).mock.calls
      .map((c) => c[0])
      .find((p: any) => p.executionId === 'exec-duration' && p.status === 'success');
    expect(success).toBeDefined();
    expect(success.durationMs).toBeGreaterThanOrEqual(20);
  });
});
