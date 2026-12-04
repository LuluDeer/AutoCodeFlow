/**
 * R17 · task-67：**pull 长轮询等待窗口**的三方契约（admin 侧断言）。
 *
 * ## 为什么不是「相等」
 *
 * 三个数不是同一个量的三个副本：
 *   · `EXECUTOR_PULL_WAIT_MS`（默认 25s / 硬帽 55s）是**服务端 hold**；
 *   · node `postLong` 40s（+ pull 循环 45s 停摆看门狗）是**客户端截止线**；
 *   · python `httpx timeout=35` 是 **per-operation**（connect/read/write/pool
 *     各自 35s），对一次健康连接而言实际是「等响应」的 35s。
 *
 * 客户端超时**必须严格大于**服务端 hold：服务端到点要写 200
 * `{task:null,commands:[]}`，客户端同刻到期会先 abort——R14/task-53 修掉的
 * 「上传超时 30s == 服务端 30s」bug 的镜像。也**不能太大**：执行器停机/网络
 * 半开时，客户端超时决定预留槽位与连接被钉住多久。
 *
 * 正确关系（实测依据见 `executor-pull-wait-contract.util.ts` 头注）：
 *
 *     客户端超时 ∈ (服务端实际最大 hold + 500ms 轮询粒度 + 2s 网络余量,
 *                   服务端实际最大 hold × 2)
 *
 * 其中 `服务端实际最大 hold = min(客户端请求 waitMs, 服务端默认值, 硬帽)`。
 * 之所以用 min 而不是硬帽：当前 node/python 都在请求体里显式发 `waitMs=25000`，
 * 服务端 `pullDispatch` 用 `Math.min(请求值, 配置值, 硬帽)` 钳位——所以即使
 * 运维把 `EXECUTOR_PULL_WAIT_MS` 调到 55s，这两条客户端实际仍只被 hold 25s。
 * 硬帽只在「客户端自己请求 >55s」时才成为上界；把它当所有客户端的下界会
 * 得出「35/40s 都越界」的错误结论（那会逼出 60s+ 的客户端超时，反而把停机
 * 时的预留槽位钉得更久）。
 *
 * ## 判据形态（沿用 R16/task-63）
 *
 * 直接读 node/python 的**源码文本**（不 import、不执行），解析数值字面量；
 * admin 侧的值从契约 util import。三端任一改值都会在本文件红。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  EXECUTOR_PULL_POLL_INTERVAL_MS,
  EXECUTOR_PULL_WAIT_DEFAULT_MS,
  EXECUTOR_PULL_WAIT_HARD_CAP_MS,
} from "../../../common/utils/executor-pull-wait-contract.util";

/** 仓库根：apps/admin-api/src/modules/executor/__tests__ → 6 级上。 */
const REPO_ROOT = join(__dirname, "..", "..", "..", "..", "..", "..");

/**
 * 网络/调度余量（实测本机往返 <10ms；2s 覆盖跨境内网抖动、GC 与事件循环
 * 调度，同时让 python 35s 仍留 ~7s 余量）。这个值只属于「关系断言」，不是
 * 生产常量——生产只认下界里的 500ms 轮询粒度。
 */
const NETWORK_MARGIN_MS = 2_000;

function readSource(rel: string): string {
  return readFileSync(join(REPO_ROOT, rel), "utf-8");
}

function parseNumericExpr(raw: string, label: string): number {
  const expr = raw.replace(/_/g, "").trim();
  const factors = expr.split("*").map((s) => s.trim());
  if (!factors.every((factor) => /^\d+(\.\d+)?$/.test(factor))) {
    throw new Error(`${label} 不是可解析的数值字面量：${raw}`);
  }
  return factors.reduce((acc, factor) => acc * Number(factor), 1);
}

function readTsConstant(rel: string, name: string): number {
  const source = readSource(rel);
  const match = new RegExp(
    `(?:export\\s+)?(?:const|let)\\s+${name}\\s*=\\s*([^;\\n]+);`,
  ).exec(source);
  if (!match) throw new Error(`${rel} 里找不到 TS 常量 ${name}`);
  return parseNumericExpr(match[1]!, `${rel}::${name}`);
}

/** `postLong` 的默认参数 `timeoutMs = 40_000`（不是模块级 const）。 */
function readNodePostLongTimeoutMs(): number {
  const source = readSource("apps/executor-node/src/admin-client.ts");
  const fn =
    /export async function postLong[\s\S]{0,500}?timeoutMs\s*=\s*([\d_]+)/.exec(
      source,
    );
  if (!fn)
    throw new Error("admin-client.ts::postLong 里找不到 timeoutMs 默认值");
  return parseNumericExpr(fn[1]!, "admin-client.ts::postLong.timeoutMs");
}

/** pull.ts 请求体里的 `waitMs: 25_000`。 */
function readNodePullWaitMs(): number {
  const source = readSource("apps/executor-node/src/pull.ts");
  const match = /waitMs:\s*([\d_]+)/.exec(source);
  if (!match) throw new Error("pull.ts 里找不到 waitMs");
  return parseNumericExpr(match[1]!, "pull.ts::waitMs");
}

/** scheduler.py 的 `'waitMs': 25000`。 */
function readPythonPullWaitMs(): number {
  const source = readSource("apps/executor-python/scheduler.py");
  const match = /['"]waitMs['"]\s*:\s*(\d+)/.exec(source);
  if (!match) throw new Error("scheduler.py 里找不到 waitMs");
  return Number(match[1]);
}

/** scheduler.py 的 pull 调用实参 `timeout=35`（取 `/executors/pull` 之后最近一个）。 */
function readPythonPullTimeoutMs(): number {
  const source = readSource("apps/executor-python/scheduler.py");
  const callAt = source.indexOf("build_admin_api_url('/executors/pull')");
  if (callAt < 0) throw new Error("scheduler.py 里找不到 /executors/pull 调用");
  const call = source.slice(callAt, callAt + 4_000);
  const match = /timeout\s*=\s*(\d+(?:\.\d+)?)/.exec(call);
  if (!match) throw new Error("scheduler.py 的 pull 调用里找不到 timeout=");
  return Number(match[1]) * 1_000;
}

/** 客户端超时区间：下界含轮询粒度 + 网络余量；上界取 2×hold 与硬帽的较小者。 */
function assertClientTimeoutInWindow(
  clientTimeoutMs: number,
  clientWaitMs: number,
): void {
  const serverMaxHoldMs = Math.min(
    clientWaitMs,
    EXECUTOR_PULL_WAIT_DEFAULT_MS,
    EXECUTOR_PULL_WAIT_HARD_CAP_MS,
  );
  const lowerExclusive =
    serverMaxHoldMs + EXECUTOR_PULL_POLL_INTERVAL_MS + NETWORK_MARGIN_MS;
  const upperInclusive = Math.min(
    serverMaxHoldMs * 2,
    EXECUTOR_PULL_WAIT_HARD_CAP_MS,
  );

  // 相等 = R14 修掉的竞态镜像：服务端正要写响应时客户端先断。
  expect(clientTimeoutMs).not.toBe(serverMaxHoldMs);
  expect(clientTimeoutMs).toBeGreaterThan(lowerExclusive);
  expect(clientTimeoutMs).toBeLessThanOrEqual(upperInclusive);
}

describe("R17/task-67：pull 等待窗口三方契约", () => {
  it("admin 默认值 / 硬帽 / 轮询粒度 = 25s / 55s / 500ms，且硬帽 < 反代 60s", () => {
    expect(EXECUTOR_PULL_WAIT_DEFAULT_MS).toBe(25_000);
    expect(EXECUTOR_PULL_WAIT_HARD_CAP_MS).toBe(55_000);
    expect(EXECUTOR_PULL_POLL_INTERVAL_MS).toBe(500);
    // 硬帽的用途是「服务端阻塞窗口 < 反代读超时」；55s 对 60s 留 5s 余量。
    expect(EXECUTOR_PULL_WAIT_HARD_CAP_MS).toBeLessThan(60_000);
    expect(EXECUTOR_PULL_WAIT_DEFAULT_MS).toBeLessThanOrEqual(
      EXECUTOR_PULL_WAIT_HARD_CAP_MS,
    );
  });

  it("默认值/硬帽只有契约 util 一处字面量（configuration / Joi / 控制器都引用它）", () => {
    const configuration = readSource(
      "apps/admin-api/src/config/configuration.ts",
    );
    const appModule = readSource("apps/admin-api/src/app.module.ts");
    const controller = readSource(
      "apps/admin-api/src/modules/executor/executor.controller.ts",
    );
    expect(configuration).toContain("EXECUTOR_PULL_WAIT_DEFAULT_MS");
    expect(configuration).not.toMatch(/EXECUTOR_PULL_WAIT_MS\s*\|\|\s*"25000"/);
    expect(appModule).toContain("EXECUTOR_PULL_WAIT_HARD_CAP_MS");
    expect(appModule).toContain("EXECUTOR_PULL_WAIT_DEFAULT_MS");
    expect(controller).toContain("EXECUTOR_PULL_WAIT_HARD_CAP_MS");
  });

  it("node / python 的请求 waitMs 都是 25s（服务端实际 hold 的客户侧输入）", () => {
    expect(readNodePullWaitMs()).toBe(25_000);
    expect(readPythonPullWaitMs()).toBe(25_000);
    // 两个客户端请求值都必须 ≤ 硬帽，否则 min(request, hardcap) 的语义被绕过。
    expect(readNodePullWaitMs()).toBeLessThanOrEqual(
      EXECUTOR_PULL_WAIT_HARD_CAP_MS,
    );
    expect(readPythonPullWaitMs()).toBeLessThanOrEqual(
      EXECUTOR_PULL_WAIT_HARD_CAP_MS,
    );
  });

  it("node：postLong 40s 与 pull 停摆看门狗 45s 都落在区间内（后者是真正的总截止线）", () => {
    const waitMs = readNodePullWaitMs();
    const postLongMs = readNodePostLongTimeoutMs();
    const stallMs = readTsConstant(
      "apps/executor-node/src/pull.ts",
      "PULL_STALL_TIMEOUT_MS",
    );

    expect(postLongMs).toBe(40_000);
    expect(stallMs).toBe(45_000);
    // 看门狗必须晚于单次请求超时：先让 axios 自己失败，再由看门狗兜住
    // 半开连接/重试循环（否则 axios 的 40s 永远轮不到触发）。
    expect(stallMs).toBeGreaterThan(postLongMs);
    assertClientTimeoutInWindow(postLongMs, waitMs);
    assertClientTimeoutInWindow(stallMs, waitMs);
  });

  it("python：httpx 的 35s（per-op）落在区间内；35/40 的差异是语义差异不是漂移", () => {
    const waitMs = readPythonPullWaitMs();
    const timeoutMs = readPythonPullTimeoutMs();
    expect(timeoutMs).toBe(35_000);
    assertClientTimeoutInWindow(timeoutMs, waitMs);
    // 记录 35/40 差异的成立条件：python 的 35s 是**单次操作**超时，没有
    // 网络层重试（request_with_self_heal 只在 401 时重试一次）；node 的 40s
    // 是同一条 socket 上的单次请求超时，但外面还有 3 次重试循环 + 45s 看门狗。
    // 两者的「有效截止线」分别是 35s 和 45s，不是同一刻度，故不要求相等。
    expect(readPythonPullTimeoutMs()).not.toBe(readNodePostLongTimeoutMs());
  });
});
