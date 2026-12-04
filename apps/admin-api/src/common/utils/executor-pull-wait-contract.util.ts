/**
 * R17 · task-67：pull 长轮询等待窗口的 **admin 侧契约源**。
 *
 * ## 三方不是「应该相等」
 *
 * `POST /executors/pull` 上有三个时间量：
 *   · admin：`EXECUTOR_PULL_WAIT_MS`（默认 25s，Joi 上限 = 55s 硬帽）；
 *   · executor-node：`postLong` 40s / pull 循环 45s 停摆看门狗；
 *   · executor-python：`httpx` 的 35s（per-operation，不是整请求总时限）。
 *
 * 正确关系是**区间**，不是相等：
 *
 *     客户端超时 ∈ (服务端实际最大 hold + 轮询粒度 + 网络余量,
 *                   服务端实际最大 hold × 2)
 *
 * 其中 `服务端实际最大 hold = min(客户端请求 waitMs, EXECUTOR_PULL_WAIT_MS, 硬帽)`。
 *
 * 为什么不能相等：服务端在 hold 到点后要写响应（200 + `{task:null,commands:[]}`），
 * 客户端若同一刻到期就会先 abort——服务端正要返回的这一次长轮询被丢弃。这正是
 * R14/task-53 修掉的「上传超时 30s == 服务端死线 30s」bug 的镜像，只是换到长轮询面。
 *
 * 为什么不能太大：执行器停机/网络半开时，客户端超时决定预留槽位与连接被钉住多久；
 * 超过服务端可能 hold 的两倍只是白等。硬帽 55s 另受反代 60s 读超时约束。
 *
 * ## 实测依据（2026-12-04，本机真 PG `autoflow_test` + 真 admin-api）
 *
 *   · 空队列 `waitMs=25_000`：node 实测 25.1–25.3s、python 实测 25.1–25.4s 收到
 *     HTTP 200 `{task:null,dispatchMode:"pull",commands:[],configVersion}`（不是 204）；
 *   · `waitMs=1_234`：实测 1.517–1.519s（500ms 轮询粒度的最大越界 < 0.5s）；
 *   · `waitMs=999_999`：实测 25.160s（被 `EXECUTOR_PULL_WAIT_MS=25000` 钳住）。
 *   · 对「永不回包」的本机黑洞服务：node axios `timeout=40_000` 在 40.008s
 *     以 `ECONNABORTED` 断开；python httpx `timeout=35` 在 35.021s 以
 *     `ReadTimeout` 断开——两者都远晚于服务端 25.1s 的返回点。
 *
 * 故本文件取 `网络余量 = 2s`（实测本机往返 < 10ms；2s 覆盖跨境内网抖动、GC 与
 * 调度延迟，同时让 python 的 35s 仍留 7s+ 余量）。
 *
 * ## 35/40 的差异与 python per-op 的边界
 *
 * 35 vs 40 **不是**「python 有额外网络重试」：python 的 `request_with_self_heal`
 * 只在 401 时重试一次，超时/传输错误不重试；node 反而有最多 3 次尝试，但 pull
 * 循环再用 45s 停摆看门狗封顶。差异是两个客户端各自留的余量不同：35s 是
 * httpx 的 **per-operation**（connect/read/write/pool 各自 35s，不是整请求总
 * 时限），40s 是 axios 的 socket/connect-phase 超时。
 *
 * 作为「等响应」预算，python 的 35s 落在区间内（25.4s + 0.5s + 2s < 35 < 50）；
 * 但它的 connect 阶段另有独立 35s，极端慢连接下总时长可能超过本区间——这是
 * executor-python 的残余边界（本轮写域只含 admin-api），建议后续用外层总
 * deadline（如 `asyncio.timeout(40)`）收口，而不是再调大/调小这里的数值。
 *
 * ## 单一事实源
 *
 * 默认值与硬帽此前分散在 `configuration.ts` 的 `"25000"` 字面量、`app.module.ts`
 * 的 Joi `.default(25000)/.max(55000)`、`executor.controller.ts` 的私有
 * `PULL_WAIT_HARD_CAP_MS = 55_000` 三处。现在都从这里取值；跨端关系断言在
 * `__tests__/executor-pull-wait-contract.spec.ts`，它同时读 node/python 源码文本。
 */

/** `EXECUTOR_PULL_WAIT_MS` 的默认值（Joi default 与 configuration fallback 同源）。 */
export const EXECUTOR_PULL_WAIT_DEFAULT_MS = 25_000;

/**
 * `EXECUTOR_PULL_WAIT_MS` 的硬帽（55s）。
 *
 * 必须低于反代/网关通用 60s 读超时；配置被调得更大时控制器用
 * `Math.min(请求值, 配置值, 硬帽)` 钳住，避免长轮询被反代 504/断流。
 */
export const EXECUTOR_PULL_WAIT_HARD_CAP_MS = 55_000;

/**
 * pullWork 的轮询间隔（RPOP 无阻塞语义，每 500ms 取一次队头）。
 *
 * 它决定服务端 hold 的最大越界：deadline 到点后仍可能先睡满最后一个 500ms
 * 再退出循环，因此客户端超时的下界必须带上它。
 */
export const EXECUTOR_PULL_POLL_INTERVAL_MS = 500;
