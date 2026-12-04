/**
 * PULL-THROTTLE（2026-12-01）：`POST /executors/pull` 机器面独立档位。
 *
 * ## 为什么需要这条 spec
 *
 * executor-python 的 pull 循环此前在循环体首行固定 `await asyncio.sleep(1)`，
 * 把派发吞吐钉死在 ~1 exec/s（与 `max_concurrent_tasks` 脱钩）。删掉该 sleep
 * 后吞吐回到并发上限，代价是请求速率正比于任务**完成速率**：单执行器 10 个
 * 1 秒短任务 ≈ 600 次 /executors/pull / 分钟。
 *
 * 该路由此前只靠全局默认 `THROTTLE_LIMIT=60/min` 兜底（旧注释「长轮询空闲态
 * ~2.4/min，全局默认档兜底即可」——那条推导只对空闲态成立，已过期）。60 会在
 * 高峰期把 pull 打成 429 ⇒ 执行器退避 ⇒ 刚修好的吞吐回落。本 spec 把
 * 「pull 有独立档、默认 600、且 env 可覆盖」钉成回归判据。
 *
 * ## 读法（与 throttle-domain-metadata.spec.ts 同源）
 *
 * `@Throttle({ default: {...} })` 经 @nestjs/throttler 6.x 的 `Throttle()`
 * 装饰器把值写到 **handler 函数对象**上的
 * `THROTTLER:LIMITdefault` / `THROTTLER:TTLdefault` 元数据——即
 * `ThrottlerGuard.canActivate` 实际读取的位置。断言读这里，不读装饰器常量，
 * 才证明「档位真的挂到了这个 handler 上」（而不是定义了一个没人用的常量）。
 *
 * 档位常量在**模块求值期**固化（W-22 现场：装饰器参数早于 ConfigModule
 * 生命周期应用 .env），故 env 生效性只能靠 `jest.resetModules()` 后重新
 * require 模块来观测——这正是本文件 b/c 两条用例的做法。
 */
const LIMIT_KEY = "THROTTLER:LIMITdefault";
const TTL_KEY = "THROTTLER:TTLdefault";
const SKIP_KEY = "THROTTLER:SKIPdefault";

/** pull handler 的元数据（未配置 env 的默认求值）。 */
const pullHandler = (): object => {
  const handler = Object.getOwnPropertyDescriptor(
    // require 而非顶层 import：本文件要对同一模块做「默认求值」与
    // 「改 env 后重新求值」两次读取，顶层 import 会先固化一份。
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("../executor.controller").ExecutorController.prototype,
    "pullDispatch",
  )?.value as object;
  return handler;
};

const readPullThrottle = (handler: object) => ({
  limit: Reflect.getMetadata(LIMIT_KEY, handler),
  ttl: Reflect.getMetadata(TTL_KEY, handler),
  skip: Reflect.getMetadata(SKIP_KEY, handler),
});

/**
 * 在「重新求值 executor.controller 模块」的隔离环境里读 pull 档位。
 *
 * `jest.resetModules()` 清掉模块注册表 ⇒ 下一次 require 会重新执行模块体 ⇒
 * `positiveInt("EXECUTOR_PULL_THROTTLE_LIMIT", 600)` 重新读 env。
 * 手工恢复 env（含「原本不存在」这一态）——否则本文件会污染同 worker 里
 * 后续 spec 的求值（jest 单文件一个 worker 时不共享，但顺序不可假设）。
 */
const readThrottleWithEnv = (
  limit?: string,
): ReturnType<typeof readPullThrottle> => {
  const prevLimit = process.env.EXECUTOR_PULL_THROTTLE_LIMIT;
  if (limit === undefined) delete process.env.EXECUTOR_PULL_THROTTLE_LIMIT;
  else process.env.EXECUTOR_PULL_THROTTLE_LIMIT = limit;

  try {
    let value: ReturnType<typeof readPullThrottle> | undefined;
    jest.resetModules();
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require("../executor.controller");
      const handler = Object.getOwnPropertyDescriptor(
        mod.ExecutorController.prototype,
        "pullDispatch",
      )?.value as object;
      value = readPullThrottle(handler);
    });
    return value as ReturnType<typeof readPullThrottle>;
  } finally {
    if (prevLimit === undefined)
      delete process.env.EXECUTOR_PULL_THROTTLE_LIMIT;
    else process.env.EXECUTOR_PULL_THROTTLE_LIMIT = prevLimit;
    // 恢复到「默认求值」的模块状态，免得后续用例读到被污染的实例。
    jest.resetModules();
  }
};

describe("PULL-THROTTLE: POST /executors/pull 机器面独立档", () => {
  // ── a) 独立档存在且默认 600 ─────────────────────────────────────────────
  it("(a) pull handler 带独立档位元数据，limit=600 / ttl=60000", () => {
    const { limit, ttl } = readPullThrottle(pullHandler());
    // 独立档的存在性：读不到元数据 ⇒ undefined ⇒ 落回全局默认 60（本 bug 的形态）。
    expect(limit).toBe(600);
    expect(ttl).toBe(60_000);
  });

  it("(a') 独立档必须高于全局默认 60——否则等同于没有", () => {
    const { limit } = readPullThrottle(pullHandler());
    // 全局默认档是 60（THROTTLE_LIMIT）。这条断言是「档位真的解决了问题」的
    // 判据：把它改成 60 或者删掉 @Throttle，这条立刻红。
    expect(limit).toBeGreaterThan(60);
  });

  it("(a'') 不 skip throttler（有限档，不是无限放行）", () => {
    const { skip } = readPullThrottle(pullHandler());
    expect(skip).toBeUndefined();
  });

  // ── b) env 覆盖生效 ────────────────────────────────────────────────────
  it("(b) EXECUTOR_PULL_THROTTLE_LIMIT=1200 ⇒ 常量变 1200（env 生效）", () => {
    const { limit } = readThrottleWithEnv("1200");
    expect(limit).toBe(1200);
  });

  it("(b') EXECUTOR_PULL_THROTTLE_TTL 同样可覆盖", () => {
    const prevTtl = process.env.EXECUTOR_PULL_THROTTLE_TTL;
    process.env.EXECUTOR_PULL_THROTTLE_TTL = "30000";
    try {
      let ttl: unknown;
      jest.resetModules();
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const mod = require("../executor.controller");
        const handler = Object.getOwnPropertyDescriptor(
          mod.ExecutorController.prototype,
          "pullDispatch",
        )?.value as object;
        ttl = Reflect.getMetadata(TTL_KEY, handler);
      });
      expect(ttl).toBe(30_000);
    } finally {
      if (prevTtl === undefined) delete process.env.EXECUTOR_PULL_THROTTLE_TTL;
      else process.env.EXECUTOR_PULL_THROTTLE_TTL = prevTtl;
      jest.resetModules();
    }
  });

  // ── c) 未配置时是 600 ──────────────────────────────────────────────────
  it("(c) 未配置 env 时回退 600（不是全局默认 60）", () => {
    const { limit, ttl } = readThrottleWithEnv(undefined);
    expect(limit).toBe(600);
    expect(ttl).toBe(60_000);
  });

  it("(c') 非法值（0 / 负数 / 非数字）回退 600 —— positiveInt 的既有语义", () => {
    for (const bad of ["0", "-5", "abc"]) {
      const { limit } = readThrottleWithEnv(bad);
      expect(limit).toBe(600);
    }
  });

  // ── 与既有装饰器共存 ───────────────────────────────────────────────────
  it("既有装饰器语义未被 @Throttle 打乱：@Public + @WriteGuard 仍在 pull 上", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ExecutorController } = require("../executor.controller");
    const handler = Object.getOwnPropertyDescriptor(
      ExecutorController.prototype,
      "pullDispatch",
    )?.value as object;
    // @Public() ⇒ SetMetadata("isPublic", true)
    expect(Reflect.getMetadata("isPublic", handler)).toBe(true);
    // @WriteGuard("executor", { scope: "token", ... }) ⇒ SetMetadata("writeGuard", ...)
    const writeGuard = Reflect.getMetadata("writeGuard", handler) as
      { scope?: string } | undefined;
    expect(writeGuard?.scope).toBe("token");
  });

  it("pull 仍是 POST 路由（@Post 元数据未因加装饰器而丢失）", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ExecutorController } = require("../executor.controller");
    const path = Reflect.getMetadata(
      "path",
      ExecutorController.prototype.pullDispatch,
    );
    const method = Reflect.getMetadata(
      "method",
      ExecutorController.prototype.pullDispatch,
    );
    expect(path).toBe("pull");
    // RequestMethod.POST === 1
    expect(method).toBe(1);
  });
});
