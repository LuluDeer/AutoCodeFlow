/**
 * 第十一轮①（PULL-CADENCE）：pull 取件节拍单测。
 *
 * 纪律：不靠真实 sleep——节拍纯函数用注入 random 断言确定值；循环用 jest fake
 * timers + 注入 now 驱动，断言「多少毫秒后发生第几次长轮询」。
 *
 * 为什么独立文件：pull.spec.ts 已是 1028 条非注释行（size-cap ALLOW 豁免、
 * 阈值 900），调度用例按主控要求放本文件，不再撑大既有豁免。
 */
jest.mock('./config', () => ({
  EXECUTOR_VERSION: '1.0.0',
  config: {
    executorAddress: 'localhost:8002',
    executorAddressPublic: '',
    maxConcurrentTasks: 2,
    pullErrorBackoffBaseMs: 500,
    pullErrorBackoffMaxMs: 30_000,
    pullErrorBackoffJitterRatio: 0.2,
    pullIdleBackoffMinMs: 200,
    pullIdleBackoffMaxMs: 1_000,
  },
}));
jest.mock('./logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

// 与 pull.spec.ts 同款：长轮询/配置请求/命令结果上报全部打桩，只观察节拍。
const postMock = jest.fn().mockResolvedValue({ data: {} });
const requestMock = jest.fn().mockResolvedValue({ data: {} });
const adminPostMock = jest.fn().mockResolvedValue({ data: {} });
jest.mock('./admin-client', () => ({
  postLong: postMock,
  request: requestMock,
  post: adminPostMock,
}));
const acceptExecution = jest.fn().mockReturnValue({ status: 200, payload: { status: 'accepted' } });
jest.mock('./routes/execute', () => ({
  acceptExecution,
  truncateCallbackErrorMessage: (m?: string) => m,
}));
jest.mock('./callback', () => ({ pushCallback: jest.fn() }));
const ledger = new Int32Array(new SharedArrayBuffer(4));
const getRunningCount = jest.fn(() => Atomics.load(ledger, 0));
jest.mock('./scheduler', () => ({
  getRunningCount,
  getRunningCountArray: () => ledger,
  registerPullReservedSlotsProvider: jest.fn(),
}));
const executeControlCommand = jest.fn();
jest.mock('./commands', () => {
  const actual = jest.requireActual('./commands');
  return { ...actual, executeControlCommand };
});

import {
  DEFAULT_PULL_SCHEDULE_CONFIG,
  PULL_EMPTY_ROUND_FAST_MS,
  pullErrorBackoffMs,
  pullIdleBackoffMs,
  pullNextDelayMs,
} from './pull-schedule';

const idleResponse = { data: { code: 0, message: 'ok', data: { task: null } } };
const claimedResponse = {
  data: {
    code: 0,
    message: 'ok',
    data: { task: { executionId: 'exec-1', task: {} } },
  },
};

describe('pull-schedule 纯函数（第十一轮①）', () => {
  it('claimed 立即续轮（delay=0），与旧实现固定 1s 形成反证', () => {
    expect(
      pullNextDelayMs({
        outcome: 'claimed',
        consecutiveFailures: 9,
        roundElapsedMs: 25_000,
        random: () => 0.99,
      }),
    ).toBe(0);
  });

  it('idle 快轮（<200ms）短退避 200–1000ms；正常长轮询（>=200ms）不补 sleep', () => {
    const cfg = DEFAULT_PULL_SCHEDULE_CONFIG;
    expect(PULL_EMPTY_ROUND_FAST_MS).toBe(200);
    const fastBase = {
      outcome: 'idle' as const,
      consecutiveFailures: 0,
      roundElapsedMs: 199,
      config: cfg,
    };
    expect(pullNextDelayMs({ ...fastBase, random: () => 0 })).toBe(200);
    expect(pullNextDelayMs({ ...fastBase, random: () => 1 })).toBe(1_000);
    expect(
      pullNextDelayMs({ ...fastBase, roundElapsedMs: 200, random: () => 0 }),
    ).toBe(0);
    expect(
      pullNextDelayMs({ ...fastBase, roundElapsedMs: 25_000, random: () => 0 }),
    ).toBe(0);
  });

  it('error 指数退避 0.5s→1s→2s…触顶前按 2^n 递增，触顶后在 [max/(1+ratio), max] 保留抖动', () => {
    const delays = [1, 2, 3, 4, 5, 6, 7].map((n) =>
      pullErrorBackoffMs(n, () => 0),
    );
    // n=1..6 未触顶；n=7（32s > 30s/1.2=25s）触顶，random=0 落到下界 max/(1+ratio)=25_000
    expect(delays).toEqual([500, 1_000, 2_000, 4_000, 8_000, 16_000, 25_000]);
  });

  it('error 退避带 0–20% 正抖动且触顶不突破 max（random=1）', () => {
    expect(pullErrorBackoffMs(1, () => 1)).toBe(600); // 500 * 1.2
    expect(pullErrorBackoffMs(1, () => 0.5)).toBe(550);
    // 封顶后抖动不得把 30s 抬过 max
    expect(pullErrorBackoffMs(20, () => 1)).toBe(30_000);
  });

  it('BUG-PLAT-11：触顶后在 [max/(1+ratio), max] 均匀随机抖动，避免多节点同步惊群', () => {
    const samples = [0, 0.25, 0.5, 0.75, 1].map((r) =>
      pullErrorBackoffMs(20, () => r),
    );
    // 30_000 / 1.2 = 25_000；均匀覆盖 [25_000, 30_000]
    expect(samples).toEqual([25_000, 26_250, 27_500, 28_750, 30_000]);
    expect(new Set(samples).size).toBe(samples.length);
    for (const ms of samples) {
      expect(ms).toBeGreaterThanOrEqual(25_000);
      expect(ms).toBeLessThanOrEqual(30_000);
    }

    // 自定义配置：当 base*2^(k-1) 落在 (max/(1+ratio), max) 区间时同样保持完整均匀抖动，不向 max 堆积
    const cfg = {
      ...DEFAULT_PULL_SCHEDULE_CONFIG,
      errorBackoffBaseMs: 1_000,
      errorBackoffMaxMs: 10_000,
      errorBackoffJitterRatio: 0.5,
    };
    const midSamples = [0, 0.5, 1].map((r) => pullErrorBackoffMs(4, () => r, cfg));
    expect(midSamples).toEqual([Math.round(10_000 / 1.5), Math.round((10_000 / 1.5) * 1.25), 10_000]);

    // ratio=0 时退化为固定 max
    const noJitterCfg = { ...DEFAULT_PULL_SCHEDULE_CONFIG, errorBackoffJitterRatio: 0 };
    expect(pullErrorBackoffMs(20, () => 0, noJitterCfg)).toBe(30_000);
    expect(pullErrorBackoffMs(20, () => 1, noJitterCfg)).toBe(30_000);
  });

  it('idle 退避区间可配置且 max<min 时安全收敛', () => {
    expect(
      pullIdleBackoffMs(() => 0, {
        ...DEFAULT_PULL_SCHEDULE_CONFIG,
        idleBackoffMinMs: 50,
        idleBackoffMaxMs: 250,
      }),
    ).toBe(50);
    expect(
      pullIdleBackoffMs(() => 1, {
        ...DEFAULT_PULL_SCHEDULE_CONFIG,
        idleBackoffMinMs: 50,
        idleBackoffMaxMs: 250,
      }),
    ).toBe(250);
    expect(
      pullIdleBackoffMs(() => 0.5, {
        ...DEFAULT_PULL_SCHEDULE_CONFIG,
        idleBackoffMinMs: 500,
        idleBackoffMaxMs: 100,
      }),
    ).toBe(500);
  });
});

describe('startPullLoop 自调度循环（第十一轮①）', () => {
  let pull: { startPullLoop: (opts?: { now?: () => number; random?: () => number }) => NodeJS.Timeout; stopPullLoop: () => void };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    Atomics.store(ledger, 0, 0);
    postMock.mockReset();
    postMock.mockResolvedValue(idleResponse);
    adminPostMock.mockResolvedValue({ data: {} });
    executeControlCommand.mockResolvedValue({
      commandId: 'c1',
      type: 'app-stop',
      ok: true,
      status: 200,
      durationMs: 1,
    });
    acceptExecution.mockReturnValue({ status: 200, payload: { status: 'accepted' } });
    pull = require('./pull');
  });

  afterEach(() => {
    pull.stopPullLoop();
    jest.useRealTimers();
  });

  it('idle 快轮按 200ms 退避（random=0），不会变成每秒空转', async () => {
    const timer = pull.startPullLoop({ random: () => 0, now: () => Date.now() });
    expect(timer).toBeDefined();

    await jest.advanceTimersByTimeAsync(0);
    expect(postMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(199);
    expect(postMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(postMock).toHaveBeenCalledTimes(2);
  });

  it('idle 正常长轮询（注入 now 模拟 25s）后立即续轮，不额外等待', async () => {
    let fakeNow = 0;
    postMock.mockImplementation(async () => {
      fakeNow += 25_000;
      return idleResponse;
    });
    pull.startPullLoop({ random: () => 0, now: () => fakeNow });

    await jest.advanceTimersByTimeAsync(0);
    expect(postMock).toHaveBeenCalledTimes(1);
    // 第一轮 roundElapsed=25s → nextDelay=0；零延时定时器在下一轮微任务后触发
    // （fake timers 下用 1ms 越过定时器边界，仍证明没有 200/500ms 级等待）。
    await jest.advanceTimersByTimeAsync(1);
    expect(postMock).toHaveBeenCalledTimes(2);
  });

  it('error 按 500→1000→2000ms 指数退避（random=0），不是固定 1s', async () => {
    postMock.mockRejectedValue(new Error('admin down'));
    pull.startPullLoop({ random: () => 0, now: () => Date.now() });

    await jest.advanceTimersByTimeAsync(0);
    expect(postMock).toHaveBeenCalledTimes(1); // 第 1 次失败 → 等 500ms
    await jest.advanceTimersByTimeAsync(499);
    expect(postMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(postMock).toHaveBeenCalledTimes(2); // 第 2 次失败 → 等 1000ms
    await jest.advanceTimersByTimeAsync(999);
    expect(postMock).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(postMock).toHaveBeenCalledTimes(3); // 第 3 次失败 → 等 2000ms
    await jest.advanceTimersByTimeAsync(1_999);
    expect(postMock).toHaveBeenCalledTimes(3);
    await jest.advanceTimersByTimeAsync(1);
    expect(postMock).toHaveBeenCalledTimes(4);
  });

  it('error 后成功一次即复位退避（claimed 立即续轮）', async () => {
    postMock.mockRejectedValueOnce(new Error('admin down'));
    pull.startPullLoop({ random: () => 0, now: () => Date.now() });

    await jest.advanceTimersByTimeAsync(0); // 失败 1 → 500ms
    postMock.mockResolvedValue(claimedResponse);
    await jest.advanceTimersByTimeAsync(500);
    expect(postMock).toHaveBeenCalledTimes(2); // 成功 → 0ms
    await jest.advanceTimersByTimeAsync(1);
    expect(postMock).toHaveBeenCalledTimes(3);

    // 成功复位后再次失败 → 回到 base 500ms（不是从 1000ms 续涨）
    postMock.mockRejectedValue(new Error('down again'));
    await jest.advanceTimersByTimeAsync(1); // 第 3 次调用失败
    const calls = postMock.mock.calls.length;
    await jest.advanceTimersByTimeAsync(499);
    expect(postMock.mock.calls.length).toBe(calls);
    await jest.advanceTimersByTimeAsync(1);
    expect(postMock.mock.calls.length).toBe(calls + 1);
  });

  it('只有控制命令的轮次视作 claimed：立即续轮（不落 200ms 空闲退避）', async () => {
    postMock.mockResolvedValue({
      data: {
        code: 0,
        message: 'ok',
        data: {
          task: null,
          commands: [{ commandId: 'c1', type: 'app-stop', payload: {} }],
        },
      },
    });
    pull.startPullLoop({ random: () => 0, now: () => Date.now() });

    await jest.advanceTimersByTimeAsync(0);
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(executeControlCommand).toHaveBeenCalledTimes(1);
    // claimed → nextDelay=0；若误判 idle 则是 200ms 退避，1ms 内不会有第二轮。
    await jest.advanceTimersByTimeAsync(1);
    expect(postMock).toHaveBeenCalledTimes(2);
  });

  it('ARCH-33：满载（freeSlots=0）仍发起长轮询，不按容量短路', async () => {
    Atomics.store(ledger, 0, 2); // maxConcurrentTasks=2
    pull.startPullLoop({ random: () => 0, now: () => Date.now() });
    await jest.advanceTimersByTimeAsync(0);
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(postMock.mock.calls[0][1].freeSlots).toBe(0);
  });

  it('stopPullLoop 清除已挂起的退避轮次——停机后不再领取', async () => {
    postMock.mockRejectedValue(new Error('admin down'));
    pull.startPullLoop({ random: () => 0, now: () => Date.now() });
    await jest.advanceTimersByTimeAsync(0);
    expect(postMock).toHaveBeenCalledTimes(1);

    pull.stopPullLoop();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(postMock).toHaveBeenCalledTimes(1);
  });

  it('stopPullLoop abort 在飞长轮询（E-07 语义保留）', async () => {
    let firstSignal: AbortSignal | undefined;
    postMock.mockImplementation(
      (_url: string, _body: unknown, _timeout: number, signal?: AbortSignal) =>
        new Promise((_resolve, reject) => {
          firstSignal = signal;
          signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    pull.startPullLoop({ random: () => 0, now: () => Date.now() });
    await jest.advanceTimersByTimeAsync(0);
    expect(firstSignal?.aborted).toBe(false);
    pull.stopPullLoop();
    expect(firstSignal?.aborted).toBe(true);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(postMock).toHaveBeenCalledTimes(1);
  });
});
