/**
 * `migration-lock-cli.ts` —— migration:run/revert 的 advisory-lock 包裹入口。
 *
 * 该入口是**脚本**：import 期即读 `process.argv[2]` 决定 up/down、立即执行
 * `main()`，并在失败时 `console.error` + `process.exit(1)`。因此这里用
 * `jest.isolateModules` + `jest.doMock` 把入口的两个依赖（数据源 / 迁移执行器）
 * 换成内存替身，每例重新加载模块，从而在不连库、不真起进程的前提下钉住：
 *   1) 未初始化 → initialize；已初始化 → 跳过；
 *   2) argv[2]==="down" → mode=down，其余（含缺省/未知值）→ mode=up；
 *   3) 成功路径把 log/warn 回调透给执行器（且带 [migration-lock] 前缀）；
 *   4) 失败路径 finally 仍 destroy，且错误经 .catch → exit(1)。
 *
 * 这是**单测/内存替身**级验证：证明分支编排成立，不证明真实 PG advisory lock
 * 的跨实例互斥（那由 migration-runner.util 的集成侧负责）。
 */
type RunOptions = {
  mode?: "up" | "down";
  log?: (message: string) => void;
  warn?: (message: string) => void;
};

describe("migration-lock-cli (migration mutex entry)", () => {
  const mockInitialize = jest.fn();
  const mockDestroy = jest.fn();
  const mockRun = jest.fn();
  let mockInitialized = false;

  const exitCodes: Array<string | number | undefined> = [];
  const logSpy = jest.spyOn(console, "log").mockImplementation(() => undefined);
  const warnSpy = jest
    .spyOn(console, "warn")
    .mockImplementation(() => undefined);
  const errorSpy = jest
    .spyOn(console, "error")
    .mockImplementation(() => undefined);
  const exitSpy = jest
    .spyOn(process, "exit")
    .mockImplementation((code?: string | number) => {
      exitCodes.push(code);
      return undefined as never;
    });

  /**
   * 重新加载 CLI 一次，返回执行器拿到的 options。
   * setImmediate 用于冲刷 main() 的整条异步链（initialize → run → destroy → catch）。
   */
  const loadCli = async (
    argv2: string | undefined,
    opts: { initialized?: boolean; runError?: Error } = {},
  ): Promise<RunOptions> => {
    jest.resetModules();
    mockInitialized = opts.initialized ?? false;
    mockInitialize.mockReset().mockResolvedValue(undefined);
    mockDestroy.mockReset().mockResolvedValue(undefined);
    mockRun.mockReset();
    if (opts.runError) {
      mockRun.mockRejectedValue(opts.runError);
    } else {
      mockRun.mockImplementation(async (_ds: unknown, runOpts: RunOptions) => {
        // 主动调用入口透传的回调，使 log/warn 两处箭头函数真正被执行（覆盖计数）
        runOpts.log?.("acquired lock");
        runOpts.warn?.("waiting for lock");
      });
    }

    const originalArgv = process.argv;
    process.argv =
      argv2 === undefined
        ? ["node", "migration-lock-cli"]
        : ["node", "migration-lock-cli", argv2];
    try {
      jest.isolateModules(() => {
        jest.doMock("../data-source", () => ({
          AppDataSource: {
            get isInitialized() {
              return mockInitialized;
            },
            initialize: mockInitialize,
            destroy: mockDestroy,
          },
        }));
        jest.doMock("../common/utils/migration-runner.util", () => ({
          runMigrationsWithAdvisoryLock: mockRun,
        }));
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- CLI 入口需动态 require 以在 doMock 后触发模块副作用
        require("../migration-lock-cli");
      });
    } finally {
      process.argv = originalArgv;
    }

    await new Promise<void>((resolve) => setImmediate(resolve));
    return (mockRun.mock.calls[0]?.[1] ?? {}) as RunOptions;
  };

  beforeEach(() => {
    exitCodes.length = 0;
  });

  afterEach(() => {
    logSpy.mockClear();
    warnSpy.mockClear();
    errorSpy.mockClear();
    exitSpy.mockClear();
    jest.resetModules();
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it("缺省方向 up：先 initialize，执行器拿到 mode=up + 日志回调，最后 destroy", async () => {
    const runOpts = await loadCli(undefined);

    expect(mockInitialize).toHaveBeenCalledTimes(1);
    expect(mockRun).toHaveBeenCalledTimes(1);
    expect(runOpts.mode).toBe("up");
    expect(logSpy).toHaveBeenCalledWith("[migration-lock] acquired lock");
    expect(warnSpy).toHaveBeenCalledWith("[migration-lock] waiting for lock");
    expect(mockDestroy).toHaveBeenCalledTimes(1);
    // 成功路径不报错、不退出进程
    expect(errorSpy).not.toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it("argv[2]==='down'：mode=down（revert 路径）", async () => {
    const runOpts = await loadCli("down");

    expect(mockInitialize).toHaveBeenCalledTimes(1);
    expect(runOpts.mode).toBe("down");
    expect(mockDestroy).toHaveBeenCalledTimes(1);
  });

  it("已初始化的数据源：跳过 initialize，仍正常执行并 destroy", async () => {
    const runOpts = await loadCli("up", { initialized: true });

    expect(mockInitialize).not.toHaveBeenCalled();
    expect(runOpts.mode).toBe("up");
    expect(mockDestroy).toHaveBeenCalledTimes(1);
  });

  it("未知方向值回退为 up（仅字面量 down 触发 revert）", async () => {
    const runOpts = await loadCli("sideways");

    expect(runOpts.mode).toBe("up");
  });

  it("错误边界：执行器抛错 → finally 仍 destroy，.catch 打印错误并 exit(1)", async () => {
    const boom = new Error("advisory lock acquisition failed");

    await loadCli("up", { runError: boom });

    // finally 语义：失败也释放数据源
    expect(mockDestroy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      "[migration-lock] migration failed:",
      boom,
    );
    expect(exitSpy).toHaveBeenCalledTimes(1);
    expect(exitCodes).toEqual([1]);
  });
});
