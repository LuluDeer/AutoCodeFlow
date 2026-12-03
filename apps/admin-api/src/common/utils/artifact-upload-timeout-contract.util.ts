/**
 * R15 · task-58（P2）—— `REQUEST_TIMEOUT_MS` 与**客户端产物上传超时**的耦合
 * 从「只有注释」升级为「运行时校验」。
 *
 * ## 缺陷（R14 遗留，不是推演）
 *
 * `PUT /api/executions/:id/artifacts/:name` 的调用方是执行器（另两个进程、另两种
 * 语言），各自持有一个**客户端侧**硬超时：
 *   · `apps/executor-python/artifacts.py` → `ARTIFACT_UPLOAD_TIMEOUT_SECONDS = 60.0`
 *   · `apps/executor-node/src/artifacts.ts` → `ARTIFACT_UPLOAD_TIMEOUT_MS = 60_000`
 * 而本服务的 `TimeoutInterceptor`（`app.requestTimeoutMs`，来自 `REQUEST_TIMEOUT_MS`）
 * 覆盖**整个 handler，含 multer 解析**。两条超时是同一条请求上的两个计时器，
 * 谁先到期谁说话：
 *
 *   | 谁先到期 | 后果 |
 *   |---|---|
 *   | 服务端 | 客户端收到 408，**知道失败了**（可重试、可告警）—— 正确 |
 *   | 客户端 | 客户端 abort，服务端可能**正要写 201** ⇒ 产物丢失、两侧日志对不上 |
 *
 * R14/task-53 修的就是第二种：python 旧值 30.0s 与 admin 默认 30s **相等**，
 * 实测服务端在 30.01s 回 408 ⇒ 客户端先 abort。R14 把 python 提到 60s 解决当下，
 * 但**耦合只写进了断言注释**（`test_cross_runtime_constant_parity.py` 里硬编码
 * `_ADMIN_REQUEST_TIMEOUT_MS = 30_000`），运行时没有任何校验：部署方为了大文件把
 * `REQUEST_TIMEOUT_MS` 调到 ≥60s，就**精确复现** R14 修掉的 bug 的镜像。
 *
 * ## 为什么选「启动校验」而不是「从配置推导」
 *
 * 「推导」要求两侧客户端都从 admin 的配置取值 —— 那是跨进程、跨语言
 * （python `httpx` 的 per-op 超时 / node `AbortSignal.timeout` 的整请求硬死线）的
 * 契约下发，改动面覆盖两个执行器应用（本轮写域只有 `apps/admin-api/**`），且会把
 * 「客户端超时」变成运行时可变量，让 R14 刚钉住的跨端一致性失去单一事实源。
 * **启动校验是更小的改动**：一个镜像常量 + 一次比较，就把「静默的镜像 bug」变成
 * 「启动即拒绝」。
 *
 * ## 为什么 fail-fast 而不是 warn
 *
 * 这是**配置错误**，不是运行时故障。配错之后**每一次**大产物上传都有丢产物风险，
 * 而服务「看起来完全正常」——warn 会被本仓既有的几十条启动期告警淹没。处置与同
 * 文件族的 JWT_SECRET / CORS / registry 一致：在 `ConfigModule` 初始化（即
 * `NestFactory.create` 内、`app.listen` 之前）抛出，`bootstrap().catch` 以非零码退出。
 *
 * ## 判据是**严格小于**（边界值必须拒绝）
 *
 * 相等意味着两个计时器同刻到期：服务端正要把 201/408 写回 socket 的那一刻客户端
 * 已经 abort，结果由调度抖动决定、不可复现（R14 实测的 30.01s vs 30.0s 正是这种
 * 竞态）。所以 `REQUEST_TIMEOUT_MS === 60000` **不是**「恰好合法」。
 *
 * ## 漂移风险（如实登记）
 *
 * `ARTIFACT_UPLOAD_TIMEOUT_MS` 是**镜像**，不是事实源 —— 事实源在执行器两侧。
 * R14 已建立双向闸（python 侧读 node 源码、node 侧读 python 源码）。改客户端超时
 * **必须**同步改这里，否则本校验的阈值就是旧的；本文件的单测钉住「阈值 = 60000」
 * 这个数，让改动可见。
 */

/** 客户端产物上传硬超时（毫秒）—— 执行器 node/python 两侧的值镜像。 */
export const ARTIFACT_UPLOAD_TIMEOUT_MS = 60_000;

/** 未配置 `REQUEST_TIMEOUT_MS` 时的服务端默认请求死线（与 Joi default 一致）。 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/**
 * 解析 `REQUEST_TIMEOUT_MS` 并校验「服务端请求死线 **严格小于** 客户端上传超时」。
 *
 * @param raw `process.env.REQUEST_TIMEOUT_MS`（未设置/空串 ⇒ 取默认 30000）
 * @returns 毫秒数
 * @throws 当值 ≥ `ARTIFACT_UPLOAD_TIMEOUT_MS`（含恰好相等）时抛错，启动即失败
 *
 * 非数字（NaN）**不在本函数判定范围**：那是 `app.module.ts` 的 Joi
 * `number().integer().min(1)` 的职责（它会先以更明确的文案拒绝），两处分工不重叠
 * ——本函数只管**大小关系**。
 */
export function resolveRequestTimeoutMs(raw: string | undefined): number {
  const ms = parseInt(raw || String(DEFAULT_REQUEST_TIMEOUT_MS), 10);
  // NaN 放行给 Joi（见上）；只有「有限数且 ≥ 客户端超时」才是本函数的违规面。
  if (Number.isFinite(ms) && ms >= ARTIFACT_UPLOAD_TIMEOUT_MS) {
    throw new Error(
      `[AutoFlow] REQUEST_TIMEOUT_MS=${ms} 必须**严格小于**客户端产物上传超时 ` +
        `${ARTIFACT_UPLOAD_TIMEOUT_MS}ms（执行器的 ARTIFACT_UPLOAD_TIMEOUT_SECONDS / ` +
        `ARTIFACT_UPLOAD_TIMEOUT_MS）。两者相等或服务端更长时，客户端会先于服务端到期 ` +
        `并 abort——服务端正要写 201 的那次上传会被放弃（产物丢失，R14/task-53 修掉的 ` +
        `bug 的镜像）。请调小 REQUEST_TIMEOUT_MS（默认 ${DEFAULT_REQUEST_TIMEOUT_MS}），` +
        `或同步调大执行器侧上传超时。`,
    );
  }
  return ms;
}
