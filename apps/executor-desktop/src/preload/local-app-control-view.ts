/**
 * 本机应用启停结果的**桥面投影**（preload 侧）。
 *
 * ## 为什么单独一个文件
 *
 * `preload/index.ts` import electron，裸 node 加载即崩 ⇒ 投影逻辑留在里面就只能
 * 靠「源码文本锚点」验证，而 retryable 这类**字段在中途被吃掉**的缺陷恰恰是
 * 文本锚点抓不到的（源码里 `retryable` 三个字还在，值却没透出去）。本模块
 * **零依赖**（消毒函数由调用方注入），可以被 node 直接驱动真分支。
 *
 * ## 字段契约（与 executor-node / main / renderer 三侧同源）
 *
 *   · `retryable?: true` —— 只在 **503 停机拒绝**时出现，且**只认严格 `true`**；
 *     `"false"` / `1` 之类的真值串一律不带（`Boolean(rec.retryable)` 会把
 *     `"false"` 变成 `true`，那正是本文件要防的那类静默错误）。
 *   · `error` 一律经注入的 `sanitize`（`safeLocalText`）截断/脱敏，绝不把
 *     令牌或绝对路径交给 renderer。
 */

/** 桥面上的启停结果（与 `renderer/electron-api.d.ts` 的同名接口保持同形）。 */
export interface LocalAppControlResultView {
  ok: boolean;
  error?: string;
  retryable?: true;
}

/** 桥面上的失败信封（preload 的 `LocalAgentResult` 失败支）。 */
export interface LocalAppFailureEnvelope {
  ok: false;
  error: string;
  retryable?: true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 投影一次启停应答。
 *
 * @param raw      主进程 `apps:start` / `apps:stop` 的返回值（`{ok, error?, retryable?}`）
 * @param sanitize 文本消毒（preload 的 `safeLocalText`）
 * @param max      error 文本上限（与既有投影一致：240）
 */
export function projectLocalAppControl(
  raw: unknown,
  sanitize: (value: unknown, max: number) => string,
  max = 240,
): LocalAppControlResultView {
  const rec = isRecord(raw) ? raw : {};
  return {
    ok: rec.ok === true,
    ...(typeof rec.error === 'string' ? { error: sanitize(rec.error, max) } : {}),
    // 严格真值：字符串 "false" 不得被真值化成 true。
    ...(rec.retryable === true ? { retryable: true } : {}),
  };
}

/**
 * `apps:*` 裸返回值的**失败信封**（preload `invokeLocalAppBridge` 的 ok:false 支）。
 *
 * 这一层此前把整个 `raw` 丢掉、只留 `error` ⇒ 后面三跳再怎么投影都拿不到
 * `retryable`。单独抽出来是因为 preload/index.ts import electron、裸 node 加载即崩，
 * 留在里面就只能靠文本锚点——而「字还在、值没透出去」正是文本锚点抓不到的形态。
 */
export function localAppFailureEnvelope(
  raw: unknown,
  sanitize: (value: unknown, max: number) => string,
  max = 240,
): LocalAppFailureEnvelope {
  const rec = isRecord(raw) ? raw : {};
  return {
    ok: false,
    error: sanitize(rec.error, max) || 'local_app_failed',
    // 严格真值：`"false"` 字符串不得被真值化。
    ...(rec.retryable === true ? { retryable: true } : {}),
  };
}
