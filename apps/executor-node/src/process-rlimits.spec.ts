/**
 * R12-fix：applyTaskRlimits 的 sh 包装回归测试。
 *
 * CI selftests pull-dispatch ④ 曾以 `Process exited with code 127` 失败——
 * 根因是包装脚本 `exec "$0" "$@"`：`sh -c <script> task node glue.js` 中
 * $0='task'（占位名）、$1=真实命令、$2..=参数，把占位名当命令 exec 必然
 * command not found → 127（Linux 任务全灭，Windows 直跑不受影响——这正是
 * 本地复现通过而 CI 失败的原因）。修复为 `cmd=$1; shift; exec "$cmd" "$@"`。
 *
 * 本测试不真 spawn（保持单测轻量），断言包装后的 argv 形状与脚本内容：
 * 命令与参数必须经位置参数透传，占位名绝不进入 exec。
 */
import { spawnSync } from "child_process";
import {
  applyTaskRlimits,
  buildPrepareRlimitStatements,
  CPU_CONCURRENCY_ALLOWANCE,
  CPU_CONCURRENCY_ALLOWANCE_ENV,
  CPU_LIMIT_MARGIN_ENV,
  CPU_LIMIT_MARGIN_SECONDS,
  deriveCpuLimitSeconds,
  resolveCpuConcurrencyAllowance,
  resolveCpuLimitMarginSeconds,
  RLIMIT_WARN_MARKER,
  RlimitWrappedArgv,
} from "./process-rlimits";

// applyTaskRlimits 在 win32 上直接返回原样——CI 的 Linux 分支才是生产路径，
// 但测试要跨平台断言脚本形态，故直接校验非 win32 的包装逻辑。
const platform = process.platform;

/**
 * 类型锚：显式标注返回类型为导出的 `RlimitWrappedArgv`，把「applyTaskRlimits
 * 的返回形状」变成编译期契约。若实现改成返回别的形状（如把 args 收进嵌套
 * 对象），这里先红——否则该形状只被实现自己引用，签名漂移要等到调用方
 * 运行期才炸。
 */
function wrap(
  cmd: string,
  args: string[],
  timeoutSec: number,
): RlimitWrappedArgv {
  return applyTaskRlimits(cmd, args, timeoutSec);
}

function describeIfPosix(name: string, fn: () => void) {
  if (platform === "win32") {
    // win32 分支原样返回，用最小断言钉住「不包装」行为
    it(name, () => {
      const r = wrap("node", ["glue_script.js"], 60);
      expect(r.cmd).toBe("node");
      expect(r.args).toEqual(["glue_script.js"]);
    });
    return;
  }
  describe(name, fn);
}

describeIfPosix("applyTaskRlimits POSIX wrapper", () => {
  it("wraps with /bin/sh -c and passes command via positional params", () => {
    const r = wrap("node", ["glue_script.js"], 60);
    expect(r.cmd).toBe("/bin/sh");
    expect(r.args[0]).toBe("-c");
    const script = r.args[1] as string;
    expect(script).toContain("ulimit -n");
    expect(script).toContain("ulimit -t");
    // 占位名 'task' 是 $0，绝不能作为命令执行
    expect(script).not.toContain('exec "$0"');
    // 修复后：取 $1 为命令、shift 后 exec
    expect(script).toContain('cmd=$1; shift; exec "$cmd" "$@"');
    // 位置参数透传：$2.. 是原命令参数
    expect(r.args.slice(3)).toEqual(["node", "glue_script.js"]);
  });

  it("keeps the placeholder name as $0 only", () => {
    const r = wrap("bash", ["-c", "echo hi"], 30);
    expect(r.args[2]).toBe("task"); // $0 = 占位名
    expect(r.args.slice(3)).toEqual(["bash", "-c", "echo hi"]);
  });

  it("still wraps when only cpu limit applies", () => {
    const oldNofile = process.env.TASK_NOFILE_LIMIT;
    const oldCpu = process.env.TASK_CPU_LIMIT_SECONDS;
    process.env.TASK_NOFILE_LIMIT = "0";
    process.env.TASK_CPU_LIMIT_SECONDS = "5";
    try {
      const r = wrap("node", ["glue.js"], 60);
      expect(r.cmd).toBe("/bin/sh");
      expect(r.args[1]).toContain("ulimit -t 5");
      expect(r.args[1]).not.toContain("ulimit -n");
    } finally {
      if (oldNofile === undefined) delete process.env.TASK_NOFILE_LIMIT;
      else process.env.TASK_NOFILE_LIMIT = oldNofile;
      if (oldCpu === undefined) delete process.env.TASK_CPU_LIMIT_SECONDS;
      else process.env.TASK_CPU_LIMIT_SECONDS = oldCpu;
    }
  });

  it("A10: no ulimit -f by default (unset stays unset)", () => {
    const oldFsize = process.env.TASK_FSIZE_LIMIT_MB;
    delete process.env.TASK_FSIZE_LIMIT_MB;
    try {
      const r = wrap("node", ["glue.js"], 60);
      expect(r.args[1]).not.toContain("ulimit -f");
    } finally {
      if (oldFsize === undefined) delete process.env.TASK_FSIZE_LIMIT_MB;
      else process.env.TASK_FSIZE_LIMIT_MB = oldFsize;
    }
  });

  it("A10: TASK_FSIZE_LIMIT_MB emits ulimit -f in 512-byte blocks (MB * 2048)", () => {
    const oldFsize = process.env.TASK_FSIZE_LIMIT_MB;
    process.env.TASK_FSIZE_LIMIT_MB = "4096";
    try {
      const r = wrap("node", ["glue.js"], 60);
      expect(r.args[1]).toContain("ulimit -f 8388608"); // 4096MB = 4096 * 2048 块
    } finally {
      if (oldFsize === undefined) delete process.env.TASK_FSIZE_LIMIT_MB;
      else process.env.TASK_FSIZE_LIMIT_MB = oldFsize;
    }
  });

  it("P1: emits visible AUTOCF_RLIMIT_WARN on ulimit failure instead of silently discarding via >/dev/null 2>&1", () => {
    const r = wrap("node", ["glue.js"], 60);
    const script = r.args[1] as string;
    expect(script).not.toContain(">/dev/null 2>&1");
    expect(script).toContain(RLIMIT_WARN_MARKER);
    expect(script).toContain("RLIMIT_NOFILE");
    expect(script).toContain("RLIMIT_CPU");

    const prep = buildPrepareRlimitStatements();
    expect(prep.length).toBeGreaterThan(0);
    for (const stmt of prep) {
      expect(stmt).not.toContain(">/dev/null 2>&1");
      expect(stmt).toContain(RLIMIT_WARN_MARKER);
    }

    // Real POSIX /bin/sh proof: lower hard NOFILE limit first so attempting to
    // raise it fails, then verify AUTOCF_RLIMIT_WARN is printed to stderr and
    // the wrapped command still executes cleanly.
    const oldNofile = process.env.TASK_NOFILE_LIMIT;
    const oldCpu = process.env.TASK_CPU_LIMIT_SECONDS;
    process.env.TASK_NOFILE_LIMIT = "512";
    process.env.TASK_CPU_LIMIT_SECONDS = "0";
    try {
      const wrapped = wrap("/bin/echo", ["ran-ok"], 0);
      const run = spawnSync(
        "/bin/sh",
        ["-c", 'ulimit -n 256; exec "$@"', "setup", wrapped.cmd, ...wrapped.args],
        { encoding: "utf8" },
      );
      expect(run.status).toBe(0);
      expect(run.stdout).toContain("ran-ok");
      expect(run.stderr).toContain(RLIMIT_WARN_MARKER);
      expect(run.stderr).toContain("ulimit -n 512");
    } finally {
      if (oldNofile === undefined) delete process.env.TASK_NOFILE_LIMIT;
      else process.env.TASK_NOFILE_LIMIT = oldNofile;
      if (oldCpu === undefined) delete process.env.TASK_CPU_LIMIT_SECONDS;
      else process.env.TASK_CPU_LIMIT_SECONDS = oldCpu;
    }
  });
});

// ---------------------------------------------------------------------------
// 审计 2026-12-01 / executor-runtime 发现 6：RLIMIT_CPU 不得早于墙钟超时触发
//
// 旧口径 `cpu = ceil(wall) + 60` 把「本进程（含其全部线程）累计的 CPU 秒」当成了
// 「墙钟秒」：一个进程在 P 核上真并行跑 1 秒墙钟 = P 秒 CPU，4 路线程并行的
// CPU-bound 任务在 (300+60)/4 ≈ 90s 墙钟就烧完 360 CPU 秒被内核 SIGKILL，而墙钟
// 预算还有 210s。于是「超时」被误报成 SIGKILL（execute.ts describeProcessExit
// 归因到 OOM/树杀），且并行度越高误杀越早。
//
// 【实测】node worker_threads ×4 忙等、墙钟 30s：旧口径 ulimit -t 30 → 7.5s 被杀
// （正好 30/4）；新口径 180 → 活到 30s 墙钟。RLIMIT_CPU **不**含已 wait 的子进程
// CPU（4 路 fork/exec 子进程烧到 78 CPU 秒时，父进程 ulimit -t 40 仍活到墙钟）——
// 受影响的形态是单进程多线程真并行，新公式按 4 路覆盖。
//
// 本块钉住三条契约：
//   a) 并行 4 路：CPU 上限 >= 4 × 墙钟（墙钟窗口内怎么并行都不该先撞 CPU 上限）；
//   b) 单进程：仍是有上界的有限值（RLIMIT_CPU 作为「墙钟定时器失效」的第二道
//      保险必须保留，不能退化成不设限）；
//   c) 反证：旧公式在同一条不变量下必须为红——否则这组用例抓不到回归。
// ---------------------------------------------------------------------------

/** 从包装脚本里取 `ulimit -t N` 的 N；没有该语句返回 0（= 未设 CPU 上限）。 */
function cpuLimitOf(script: string): number {
  const m = /ulimit -t (\d+)/.exec(script);
  return m ? Number(m[1]) : 0;
}

/** 走真实包装路径取 CPU 上限（默认配置：TASK_CPU_LIMIT_SECONDS 未设）。 */
function cpuLimitFor(wallSec: number): number {
  const oldCpu = process.env.TASK_CPU_LIMIT_SECONDS;
  delete process.env.TASK_CPU_LIMIT_SECONDS;
  try {
    const r = wrap("node", ["glue.js"], wallSec);
    expect(r.cmd).toBe("/bin/sh");
    return cpuLimitOf(r.args[1] as string);
  } finally {
    if (oldCpu !== undefined) process.env.TASK_CPU_LIMIT_SECONDS = oldCpu;
  }
}

/** 并行度上限：与实现里的默认并发系数同名同值（发现 6 的推导参数）。 */
const PARALLEL_WORKERS = 4;

/**
 * 不变量（发现 6 的核心断言）：CPU 上限必须 >= 墙钟窗口内 P 路并行能烧掉的
 * CPU 秒数，否则任务会在墙钟超时**之前**被 SIGKILL。
 */
function assertCpuBudgetCoversParallelism(
  cpu: number,
  wallSec: number,
  parallel: number,
): void {
  expect(cpu).toBeGreaterThanOrEqual(wallSec * parallel);
}

describeIfPosix("FINDING-6: RLIMIT_CPU 不早于墙钟超时", () => {
  it("a) 4 路并行：CPU 上限覆盖墙钟窗口内的累计 CPU（默认 300s 墙钟）", () => {
    const wall = 300;
    const cpu = cpuLimitFor(wall);
    // 契约本体：4 路并行跑满 300s 墙钟 = 1200 CPU 秒，仍不得先撞 CPU 上限
    assertCpuBudgetCoversParallelism(cpu, wall, PARALLEL_WORKERS);
    // 旧公式 360 恰好等于「单路跑满 + 60」→ 4 路并行第 90s 就被 SIGKILL
    expect(cpu).toBeGreaterThan(wall);
  });

  it("a) 并行 4 路：短墙钟（30s）与长墙钟（3600s）同样成立", () => {
    for (const wall of [30, 60, 120, 600, 3600]) {
      assertCpuBudgetCoversParallelism(cpuLimitFor(wall), wall, PARALLEL_WORKERS);
    }
  });

  it("b) 单进程：CPU 上限仍是有限上界（不因放宽而退化成不设限）", () => {
    const wall = 300;
    const cpu = cpuLimitFor(wall);
    expect(Number.isFinite(cpu)).toBe(true);
    expect(cpu).toBeGreaterThan(0);
    // 必须是有界值而非 0（0 = 不施加 ulimit -t）
    expect(cpu).toBeLessThan(Number.MAX_SAFE_INTEGER);
    // 与墙钟线性相关：上限 = ceil(wall) × 并发系数 + 余量（有限、可计算、可审）
    expect(cpu).toBe(300 * CPU_CONCURRENCY_ALLOWANCE + CPU_LIMIT_MARGIN_SECONDS);
    expect(cpuLimitFor(600)).toBe(600 * CPU_CONCURRENCY_ALLOWANCE + CPU_LIMIT_MARGIN_SECONDS);
    expect(cpuLimitFor(600)).toBeLessThan(wall * 100);
  });

  it("c) 反证：旧公式 ceil(wall)+60 在同一条不变量下为红", () => {
    const legacyCpu = (wall: number): number => Math.ceil(wall) + 60;
    // 旧公式：4 路并行 → 360 < 1200，不变量必须炸（否则用例没有鉴别力）
    expect(() => assertCpuBudgetCoversParallelism(legacyCpu(300), 300, 4)).toThrow();
    // 单路串行时旧公式恰好通过——这正是它「看起来没问题」的原因
    expect(() => assertCpuBudgetCoversParallelism(legacyCpu(300), 300, 1)).not.toThrow();
    // 新公式对两种并行度都通过
    expect(() => assertCpuBudgetCoversParallelism(cpuLimitFor(300), 300, 4)).not.toThrow();
    expect(() => assertCpuBudgetCoversParallelism(cpuLimitFor(300), 300, 1)).not.toThrow();
  });

  it("显式配置 TASK_CPU_LIMIT_SECONDS 仍然优先（收紧上限的逃生舱）", () => {
    const oldCpu = process.env.TASK_CPU_LIMIT_SECONDS;
    process.env.TASK_CPU_LIMIT_SECONDS = "120";
    try {
      const r = wrap("node", ["glue.js"], 300);
      expect(cpuLimitOf(r.args[1] as string)).toBe(120);
    } finally {
      if (oldCpu === undefined) delete process.env.TASK_CPU_LIMIT_SECONDS;
      else process.env.TASK_CPU_LIMIT_SECONDS = oldCpu;
    }
  });

  it("墙钟预算为 0（不限时）时不施加 CPU 上限（既有语义不变）", () => {
    expect(cpuLimitFor(0)).toBe(0);
  });
});

describe("FINDING-6: 公式、常量与 env 旋钮", () => {
  /** 临时改写 env，结束后原样恢复（config 的 getter 是惰性的，测试间会串味）。 */
  function withEnv(vars: Record<string, string | undefined>, fn: () => void): void {
    const saved: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(vars)) {
      saved[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      fn();
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }

  it("默认口径：wall × 4 + 60（300s → 1260，旧口径 360）", () => {
    withEnv({ [CPU_CONCURRENCY_ALLOWANCE_ENV]: undefined, [CPU_LIMIT_MARGIN_ENV]: undefined }, () => {
      expect(CPU_CONCURRENCY_ALLOWANCE).toBe(4);
      expect(CPU_LIMIT_MARGIN_SECONDS).toBe(60);
      expect(deriveCpuLimitSeconds(300)).toBe(1260);
      // 旧口径 = 360 → 4 路并行第 90s 就被 SIGKILL（发现 6 的原始数字）
      expect(deriveCpuLimitSeconds(300)).toBeGreaterThan(90 * 4);
    });
  });

  it("取整：小数墙钟向上取整后才乘系数（永不向下取整到墙钟以下）", () => {
    withEnv({ [CPU_CONCURRENCY_ALLOWANCE_ENV]: undefined, [CPU_LIMIT_MARGIN_ENV]: undefined }, () => {
      expect(deriveCpuLimitSeconds(0.5)).toBe(1 * 4 + 60);
      expect(deriveCpuLimitSeconds(60.2)).toBe(61 * 4 + 60);
      for (const wall of [0.5, 1, 7.3, 30, 120.9, 300, 3600, 86400]) {
        expect(deriveCpuLimitSeconds(wall)).toBeGreaterThanOrEqual(Math.ceil(wall));
      }
    });
  });

  it("不限时（0 / NaN / 负数）→ 0，不施加 CPU 上限（既有语义）", () => {
    expect(deriveCpuLimitSeconds(0)).toBe(0);
    expect(deriveCpuLimitSeconds(-5)).toBe(0);
    expect(deriveCpuLimitSeconds(Number.NaN)).toBe(0);
    expect(deriveCpuLimitSeconds(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("env 可调：TASK_CPU_CONCURRENCY_ALLOWANCE / TASK_CPU_LIMIT_MARGIN_SECONDS", () => {
    withEnv(
      { [CPU_CONCURRENCY_ALLOWANCE_ENV]: "8", [CPU_LIMIT_MARGIN_ENV]: "0" },
      () => {
        // 纯函数跨平台可用：旋钮读取与派生公式本身不依赖 POSIX ulimit
        expect(resolveCpuConcurrencyAllowance()).toBe(8);
        expect(resolveCpuLimitMarginSeconds()).toBe(0);
        expect(deriveCpuLimitSeconds(300)).toBe(2400);
        const r = wrap("node", ["glue.js"], 300);
        if (platform === "win32") {
          // win32 上 applyTaskRlimits 有意直接返回未包装 argv。断言「未包装」本身，
          // 而不是 skip 掉用例：生产若误在 win32 拼了 sh/ulimit 就会红。
          expect(r.cmd).toBe("node");
          expect(r.args).toEqual(["glue.js"]);
          expect(r.args.join(" ")).not.toContain("ulimit");
        } else {
          // POSIX：仍走真实包装路径，精确断言 ulimit -t 数值（不放宽）
          expect(cpuLimitOf(r.args[1] as string)).toBe(2400);
        }
      },
    );
  });

  it("env 非法值回落默认并打 warn（不静默写进 ulimit）", () => {
    withEnv(
      { [CPU_CONCURRENCY_ALLOWANCE_ENV]: "0", [CPU_LIMIT_MARGIN_ENV]: "abc" },
      () => {
        // 系数下限 1：0 会立即打死任务，必须回落
        expect(resolveCpuConcurrencyAllowance()).toBe(CPU_CONCURRENCY_ALLOWANCE);
        expect(resolveCpuLimitMarginSeconds()).toBe(CPU_LIMIT_MARGIN_SECONDS);
      },
    );
  });

  it("参数可覆盖（deriveCpuLimitSeconds 的 opts 优先于 env）", () => {
    withEnv({ [CPU_CONCURRENCY_ALLOWANCE_ENV]: "2", [CPU_LIMIT_MARGIN_ENV]: "5" }, () => {
      expect(deriveCpuLimitSeconds(100)).toBe(2 * 100 + 5);
      expect(deriveCpuLimitSeconds(100, { concurrencyAllowance: 16, marginSeconds: 0 })).toBe(1600);
      // 非法 opts（0/NaN）按串行+零余量兜底，绝不产出低于墙钟的上限
      expect(deriveCpuLimitSeconds(100, { concurrencyAllowance: 0, marginSeconds: -1 })).toBe(100);
    });
  });

  it("派生上限与包装输出的 ulimit -t 完全一致（单一口径，无第二处计算）", () => {
    withEnv({ [CPU_CONCURRENCY_ALLOWANCE_ENV]: undefined, [CPU_LIMIT_MARGIN_ENV]: undefined }, () => {
      for (const wall of [30, 120, 300, 3600]) {
        const derived = deriveCpuLimitSeconds(wall);
        // win32 没有 ulimit，但纯函数口径照样校验：默认 4×ceil(wall)+60
        expect(derived).toBe(Math.ceil(wall) * CPU_CONCURRENCY_ALLOWANCE + CPU_LIMIT_MARGIN_SECONDS);
        const r = wrap("node", ["glue.js"], wall);
        if (platform === "win32") {
          // 断言生产在 win32 跳过包装：原样返回 cmd/args，无 sh、无 ulimit
          expect(r.cmd).toBe("node");
          expect(r.args).toEqual(["glue.js"]);
          expect(r.args.join(" ")).not.toContain("ulimit");
        } else {
          // POSIX：包装输出与纯函数派生值逐字一致（原有精确断言保留）
          expect(cpuLimitOf(r.args[1] as string)).toBe(derived);
        }
      }
    });
  });
});
