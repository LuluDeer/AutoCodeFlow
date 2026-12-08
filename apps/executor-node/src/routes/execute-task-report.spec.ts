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
// R256：shutdown-state 用**真实模块**（不 mock）——停机边沿通知是本轮修复的
// 判据本体，替身化会把「监听器真的被 setExecutorShuttingDown 触发」这条线
// 一起替掉，红/绿就只剩测试自己跟自己说话。模块无副作用，afterEach 复位。

import { pushCallback } from '../callback';
import { setExecutorShuttingDown, resetShutdownStateForTest } from '../shutdown-state';
import { gatherArtifacts } from '../artifacts';
import { getCurrentToken } from '../middleware/auth';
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
  emitClose: (code: number | null, signal?: string | null) => void;
}

function fakeProc(): FakeProc {
  const closeHandlers: Array<(code: number | null, signal?: string | null) => void> = [];
  const proc = {
    stdout: { on: jest.fn() },
    stderr: { on: jest.fn() },
    // 这里只关心 close；error/data 监听不参与这三条行为锁。
    on: jest.fn((event: string, cb: (code: number | null, signal?: string | null) => void) => {
      if (event === 'close') closeHandlers.push(cb);
    }),
    kill: jest.fn(),
    pid: 98765,
  };
  return {
    proc,
    emitClose: (code, signal) => {
      for (const cb of closeHandlers) cb(code, signal);
    },
  };
}

/** 在 ms 内结算则返回结果，否则返回 'pending'——用于断言「不得被在途 gather 拖住」。 */
async function settlesWithin<T>(promise: Promise<T>, ms = 250): Promise<T | 'pending'> {
  return Promise.race([
    promise,
    new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), ms)),
  ]);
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

    expect(getCurrentToken).not.toHaveBeenCalled();
    expect(gatherArtifacts).not.toHaveBeenCalled();
    const success = (pushCallback as jest.Mock).mock.calls
      .map((c) => c[0])
      .find((p: any) => p.executionId === 'exec-shutdown-artifacts' && p.status === 'success');
    expect(success).toBeDefined();
    expect(success.artifacts).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // R256（终态竞态）：停机开始于**产物收集在途**的窗口。
  //
  // 既有判据 `isExecutorShuttingDown() ? undefined : await gather(...)` 只在
  // 「进入收集之前」求值；收集已在途时（单文件 10s 预算 × 20 个 / 4 路并发）
  // 停机不会打断它，终态回调被拖到 main.ts 的 flush 窗口之外——回调在
  // stopCallbackThread 的排空循环退出后入队，既不投递也不落盘（node 侧无
  // python `_persist_giving_up` 等价物），admin 只能等 stale sweep。
  // 下面两条用例分别钉住成功/失败两条终态路径。
  // -------------------------------------------------------------------------

  it('R256：停机开始于产物收集在途 → 终态回调立即入队，不等待 gather', async () => {
    let releaseGather!: (manifest: unknown[]) => void;
    (gatherArtifacts as jest.Mock).mockImplementationOnce(
      () => new Promise((resolve) => { releaseGather = resolve as (m: unknown[]) => void; }),
    );
    const fake = fakeProc();
    mockCp.spawn.mockReturnValue(fake.proc as any);
    const promise = runTaskInner(TASK, {}, 'exec-shutdown-inflight', ctx());
    fake.emitClose(0);
    await new Promise((r) => setImmediate(r));

    expect(gatherArtifacts).toHaveBeenCalledTimes(1);
    // 收集在途：既有语义是「先产物、后回调」，此刻还没有终态回调。
    expect(pushCallback).not.toHaveBeenCalled();

    setExecutorShuttingDown(true);
    // 停机一开始就必须放行终态回调——不能等在途 gather 跑完。
    expect(await settlesWithin(promise)).not.toBe('pending');

    const success = (pushCallback as jest.Mock).mock.calls
      .map((c) => c[0])
      .find((p: any) => p.executionId === 'exec-shutdown-inflight');
    expect(success).toBeDefined();
    expect(success.status).toBe('success');
    expect(success.artifacts).toBeUndefined();

    // 迟到的产物清单不得补写进回调（终态只入队一次）。
    releaseGather([{ name: 'late.txt', size: 1, sha256: 'x' }]);
    await new Promise((r) => setImmediate(r));
    expect(pushCallback).toHaveBeenCalledTimes(1);
  });

  it('R256：失败终态同样不被在途产物收集拖住，且停机归因不变（unknown）', async () => {
    let releaseGather!: (manifest: unknown[]) => void;
    (gatherArtifacts as jest.Mock).mockImplementationOnce(
      () => new Promise((resolve) => { releaseGather = resolve as (m: unknown[]) => void; }),
    );
    const fake = fakeProc();
    mockCp.spawn.mockReturnValue(fake.proc as any);
    // 停机宽限到期的顺序：abortAllLiveExecutions() 置 aborted → 树杀 → close。
    // spawn 前必须尚未 abort（否则走 runProcess 的「尚未启动」拒绝闸，而不是
    // 本用例要覆盖的运行期树杀路径）。
    let aborted = false;
    const promise = runTaskInner(
      TASK,
      {},
      'exec-shutdown-inflight-fail',
      ctx({ getExecution: () => ({ aborted, killedByRequest: false }) }),
    );
    await new Promise((r) => setImmediate(r));
    aborted = true;
    fake.emitClose(null, 'SIGKILL');
    await new Promise((r) => setImmediate(r));
    expect(gatherArtifacts).toHaveBeenCalledTimes(1);

    setExecutorShuttingDown(true);
    expect(await settlesWithin(promise)).not.toBe('pending');

    const failed = (pushCallback as jest.Mock).mock.calls
      .map((c) => c[0])
      .find((p: any) => p.executionId === 'exec-shutdown-inflight-fail');
    expect(failed).toBeDefined();
    expect(failed.status).toBe('failed');
    // 运行期树杀 = 中性值 unknown（与 python `shutdown_tree_killed` 同义）。
    expect(failed.failureReason).toBe('unknown');
    expect(failed.artifacts).toBeUndefined();
    releaseGather([]);
  });

  // -------------------------------------------------------------------------
  // R258（真正取消，而不是只放弃等待）：停机通知必须 abort 传给 gather 的
  // AbortSignal——后台 fetch/hash 才会停；只 resolve Promise.race 时 gather
  // 仍在跑（反证：删掉 listener 里的 abortController.abort()，本用例在
  // `capturedSignal.aborted` 处转红）。
  // -------------------------------------------------------------------------
  it('R258：停机 abort 在途 gather 的 signal → 终态回调立即入队且无未处理异常', async () => {
    let capturedSignal: AbortSignal | undefined;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      (gatherArtifacts as jest.Mock).mockImplementationOnce(
        (
          _executionId: string,
          _workDir: string,
          _adminUrl: string,
          _token: string | null,
          signal?: AbortSignal,
        ) => {
          capturedSignal = signal;
          return new Promise((_resolve, reject) => {
            // 模拟真实 gather：signal 一 abort，在途 fetch/hash 以 abort 结束。
            signal?.addEventListener(
              'abort',
              () => reject(new Error('The operation was aborted')),
              { once: true },
            );
          });
        },
      );
      const fake = fakeProc();
      mockCp.spawn.mockReturnValue(fake.proc as any);
      const promise = runTaskInner(TASK, {}, 'exec-shutdown-abort-signal', ctx());
      fake.emitClose(0);
      await new Promise((r) => setImmediate(r));

      expect(gatherArtifacts).toHaveBeenCalledTimes(1);
      expect(capturedSignal).toBeInstanceOf(AbortSignal);
      expect(capturedSignal!.aborted).toBe(false);
      expect(pushCallback).not.toHaveBeenCalled();

      setExecutorShuttingDown(true);
      // 终态回调仍按 R256 语义立即入队（不等 gather）。
      expect(await settlesWithin(promise)).not.toBe('pending');
      // 关键新增：信号确实被 abort（反证点），后台 gather 收到取消。
      expect(capturedSignal!.aborted).toBe(true);

      const success = (pushCallback as jest.Mock).mock.calls
        .map((c) => c[0])
        .find((p: any) => p.executionId === 'exec-shutdown-abort-signal');
      expect(success).toBeDefined();
      expect(success.status).toBe('success');
      expect(success.artifacts).toBeUndefined();

      // 被 abort 的 gather 以 rejection 结束，但 collectTerminalArtifacts 必须
      // 已 catch——不能从终态路径漏出 unhandledRejection。
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('首次 token 刷新等待中停机：取消该 waiter，终态回调入队且无产物', async () => {
    // 这里只模拟本次等待。多个调用者共用一次 /token 由 auth.spec 的 R259 用例覆盖。
    const token = jest.mocked(getCurrentToken);
    const onAbort = jest.fn();
    token.mockImplementationOnce((signal) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', (event) => {
        onAbort(event.target);
        reject(signal.reason);
      }, { once: true });
    }));
    const fake = fakeProc();
    mockCp.spawn.mockReturnValue(fake.proc as any);
    const report = runTaskInner(TASK, {}, 'exec-shutdown-token-wait', ctx());
    fake.emitClose(0);
    await new Promise((r) => setImmediate(r));

    expect(token).toHaveBeenCalledTimes(1);
    const [signal] = token.mock.calls[0];
    expect(signal?.aborted).toBe(false);
    expect(pushCallback).not.toHaveBeenCalled();

    setExecutorShuttingDown(true);
    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(onAbort.mock.calls[0][0]).toBe(signal);
    expect(signal?.aborted).toBe(true);
    expect(await settlesWithin(report)).not.toBe('pending');
    expect(gatherArtifacts).not.toHaveBeenCalled();
    expect(pushCallback).toHaveBeenCalledTimes(1);
    expect(pushCallback).toHaveBeenCalledWith(expect.objectContaining({
      executionId: 'exec-shutdown-token-wait', status: 'success', artifacts: undefined,
    }));
  });

  it('R258/P3：停机时 getCurrentToken 挂起 → 不进入 gather，token 返回后也不开始上传', async () => {
    let resolveToken!: (token: string | null) => void;
    (getCurrentToken as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<string | null>((resolve) => {
          resolveToken = resolve;
        }),
    );
    const fake = fakeProc();
    mockCp.spawn.mockReturnValue(fake.proc as any);
    const promise = runTaskInner(TASK, {}, 'exec-shutdown-token-hang', ctx());
    fake.emitClose(0);
    await new Promise((r) => setImmediate(r));

    expect(getCurrentToken).toHaveBeenCalledTimes(1);
    expect(gatherArtifacts).not.toHaveBeenCalled();

    setExecutorShuttingDown(true);
    // 终态回调仍按 R256 语义立即入队（不等可能在 /token 上挂着的 token 获取）。
    expect(await settlesWithin(promise)).not.toBe('pending');
    const success = (pushCallback as jest.Mock).mock.calls
      .map((c) => c[0])
      .find((p: any) => p.executionId === 'exec-shutdown-token-hang');
    expect(success).toBeDefined();
    expect(success.status).toBe('success');
    expect(success.artifacts).toBeUndefined();

    // token 最终返回后：abort 检查必须阻止 gather 启动（否则会发 PUT）。
    resolveToken('late-token');
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(gatherArtifacts).not.toHaveBeenCalled();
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
