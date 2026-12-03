/**
 * R11 · task-46（切片 4）：**timeout=0（不限时）不得挂 kill 定时器**。
 *
 * ## 为什么单独一个 spec 文件（而不是塞回 `execute.spec.ts`）
 *
 * `execute.spec.ts` 已在 `scripts/source-size-baseline.json` 里登记了
 * `maxLines: 2686` 的棘轮上限（该登记项属 platform 写域，本轮不得改）。本用例
 * 加进去会让它越过上限 ⇒ 守卫变红。而这条守卫的**设计意图**恰恰是「文件继续
 * 长大时必须有签字」——正确的应对是**把新用例放进新文件**，而不是去上调基线
 * （那等于放宽判据）。同一纪律见 R10 · task-41 把依赖安装用例放进
 * `execute-dependency-install.spec.ts`。
 *
 * ## 这条用例守的是什么（搬迁后反证出来的**原本没有守卫**的一块）
 *
 *   · 生产语义：`timeout: 0` = 不限时（`prepareExecution` 把它翻成 `Infinity`，
 *     `runProcess` 的定时器条件 `timeoutSec && Number.isFinite(timeoutSec)` 于是
 *     为假 ⇒ 不挂定时器）。若条件退化成只看 `Number.isFinite`，`0` 是有限数
 *     ⇒ **立刻**挂一个 `setTimeout(..., 0)` ⇒ 任务在 spawn 后第一个 tick 就被判
 *     「任务执行超时（0s）」并树杀。
 *   · 为什么此前没被抓住：`execute.spec.ts` 的既有用例都断言**准备结果**
 *     （`preparedTask.timeout === Infinity`）与回调 token 的 TTL，从不观察
 *     `runProcess` 是否真的**挂了定时器**；`execute-abort-tree.spec.ts` 用
 *     `timeout: 0` 只是为了让真实进程活得够久，靠「进程被提前杀掉」**偶然**
 *     变红，不是在守这条语义（本轮实测：只改这一行，该文件全绿）。
 *   · 反证：删掉 `timeoutSec && ` ⇒ 本文件第一条用例转红（第二条对照组仍绿，
 *     证明判据不是恒真）。
 */
import { EventEmitter } from 'events';
import * as childProcess from 'child_process';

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
}));

jest.mock('../scheduler', () => ({
  incrementRunning: jest.fn(),
  decrementRunning: jest.fn(),
  runningCount: 0,
  getRunningCountArray: jest.fn(() => new Int32Array(new SharedArrayBuffer(4))),
  getRunningCount: jest.fn(() => 0),
  registerRunningExecutionIdsProvider: jest.fn(),
  registerDeadLetterCountProvider: jest.fn(),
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

import { runTask } from './execute';

const mockCp = childProcess as jest.Mocked<typeof childProcess>;

function flushAsync() {
  return new Promise((r) => setImmediate(r));
}

function fakeTaskProc(pid = 7901) {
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

describe('R11 timeout=0：不限时任务绝不挂 kill 定时器', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  /**
   * 起一个假任务进程，返回 spy 到的「定时器延时」列表。
   *
   * 只记录 `runProcess` 的 kill 定时器（`timeoutSec * 1000`）——其它定时器
   * （flushAsync 的 0ms、jest 内部）都立即放行，不干扰被测语义。延时 0 的记录
   * 恰恰**就是** kill 定时器在 `timeoutSec=0` 下的形态（`0 * 1000 === 0`），
   * 所以「列表里有没有 0」是这条用例的判据。
   */
  async function startWithTimeout(timeout: number) {
    const proc = fakeTaskProc();
    (mockCp.spawn as jest.Mock).mockReturnValue(proc);
    const realSetTimeout = global.setTimeout;
    const delays: number[] = [];
    const spy = jest
      .spyOn(global, 'setTimeout')
      .mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
        delays.push(Number(ms));
        return realSetTimeout(fn as never, 0, ...(rest as never[]));
      }) as never);
    try {
      const promise = runTask(
        {
          id: 'task-t0',
          name: 't0',
          cmd: 'node',
          args: ['x.js'],
          workDir: '/tmp/test-workdir',
          env: {},
          timeout,
        },
        {},
        `exec-t0-${timeout}`,
      );
      await flushAsync();
      proc.emit('close', 0);
      await promise;
      return delays;
    } finally {
      spy.mockRestore();
    }
  }

  it('timeout=0 ⇒ 没有任何 kill 定时器（注入 `timeoutSec &&` 删除即转红）', async () => {
    const delays = await startWithTimeout(0);
    // runProcess 的 kill 定时器唯一形态是 `setTimeout(..., timeoutSec * 1000)`；
    // timeout=0 时它根本不该出现。
    expect(delays).not.toContain(0);
  });

  it('timeout=60 ⇒ 恰好挂一个 60000ms 的 kill 定时器（对照组，证明上面的判据不是恒真）', async () => {
    const delays = await startWithTimeout(60);
    expect(delays).toContain(60_000);
  });
});
