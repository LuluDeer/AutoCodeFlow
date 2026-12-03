/**
 * Round 14 · task-55（C）：写动作失败的「可操作性」判定 —— 一个判据，两处消费。
 *
 * ## 为什么需要（缺陷形态）
 *
 * `execPkg.pushFail` / `batchAction.rotateFail` 此前是裸「推送失败 / 轮换失败」：
 * 用户知道失败了，但不知道**下一步该做什么**——是「等一会儿再点」还是
 * 「去补一台在线执行器 / 检查 ADMIN_API_URL / 确认账号权限」。
 *
 * ## 真实失败形态（读代码确认，不是猜）
 *
 * · `POST /executor-packages/:id/push` 抛出侧只有三种（`executor-package.service.ts`
 *   `pushToExecutors`）：`EXECUTOR_PACKAGE_PUSH_NO_TARGETS`（**503**，没有在线目标，
 *   执行器下次心跳即可恢复 ⇒ 暂时性）、`_URL_NOT_CONFIGURED` / `_URL_INVALID`
 *   （**503**，配置缺失/非法 ⇒ 确定性，重试无用）。逐台失败**不进异常**，走
 *   `results[].error`（见 `ExecutorPackagesPage` 的 Alert 渲染）。
 * · `POST /executors/:id/rotate-token`：`EXECUTOR_NOT_FOUND`（404）、
 *   非 ADMIN 的 403、以及 bcrypt/DB 的 500。
 *
 * 两处都是 **POST**，`api/client.ts` 的传输层重试只覆盖安全方法 ⇒ 不会自动重放；
 * 判据必须与 `client.ts` 的「瞬时可重试集」**同口径**，否则会出现
 * 「拦截器说可重试、页面说请稍后重试」两套口径。
 *
 * ## 判据（与 client.ts:486 逐字对齐）
 *
 * 可重试 = **无响应**（网络层失败）或 **502 / 503 / 504**；其余（4xx 与 500）是
 * 确定性失败，重试只是把同一次失败再打一遍（F-41 已在本仓钉过这条口径）。
 *
 * ## 判据与文案分离
 *
 * `isRetryableFailure` 是**纯函数**（可单测、不依赖 i18n 实例），
 * `failureActionHint` 只负责把两态映射到既有 `http.error.*` 词条。形态沿用桌面端
 * R7 的 `controlNoticeKey`（`connection-api.ts`）：判据决定**哪一种**提示，文案
 * 仍由既有词条提供。
 */

import i18n from '../i18n';

/**
 * 从 reject 值里取 HTTP 状态码。
 *
 * 两个来源都要认：`api/client.ts` 的拦截器 reject 的是 `err.response?.data`
 * （`.response` 已剥掉）并在其上挂数字型 `__status`；而直接传原始 axios error
 * 的调用方（少数工具函数）只有 `response.status`。与 `utils/error.isNotFoundError`
 * 同款双路径。
 */
function statusOf(err: unknown): number | null {
  if (err === null || typeof err !== 'object') return null;
  const fromMarker = (err as { __status?: unknown }).__status;
  if (typeof fromMarker === 'number') return fromMarker;
  const fromResponse = (err as { response?: { status?: unknown } }).response?.status;
  return typeof fromResponse === 'number' ? fromResponse : null;
}

/**
 * 这次失败是否值得「再点一次」。
 *
 * **无状态码 ⇒ true**：能走到这里的无状态失败只有两种——axios 的 `ERR_NETWORK`
 * （无 `response`），或调用方直接 `throw new Error(...)` 的本地异常。前者是网络
 * 抖动（可重试）；后者在写动作路径上只出现在「解析响应失败」等瞬时场景。方向
 * 上选「可重试」是保守的：它只影响一句提示后缀，不改变任何控制流。
 */
export function isRetryableFailure(err: unknown): boolean {
  const status = statusOf(err);
  if (status === null) return true;
  return status === 502 || status === 503 || status === 504;
}

/**
 * 失败 → 可操作的**下一步**文案（已本地化）。
 *
 * ## 为什么这里直接取 i18n 单例、而不是返回「键」让调用方 `t(key)`
 *
 * `i18n-key-check.mjs` 只认**静态**的 `t('字面量')`：把键经变量传给 `t()` 会被
 * 记为「动态翻译键」，必须往 `i18n-key-baseline.json` 的 `dynamicCallFiles`
 * 里登记——而那是**只增**的棘轮，为两句话去扩基线是错误的代价。所以键以字面量
 * 写在本文件里（判据仍可单测：`isRetryableFailure` 是纯函数）。
 *
 * 直接取单例而非注入 `t`，沿用 `utils/error.getErrMsg` 的既有先例（同一类
 * 非组件路径：它也在 toast 里取当前语言）。
 *
 * 形态沿用 `http.error.*` 一族（短判断 + 下一步），不自创第三套文案。
 */
export function failureActionHint(err: unknown): string {
  return isRetryableFailure(err)
    ? i18n.t('http.error.retryable')
    : i18n.t('http.error.needsFix');
}

/** 把失败文案与「下一步」拼成一句：`<原因> — <下一步>`。 */
export function withFailureAction(err: unknown, reason: string): string {
  return `${reason} — ${failureActionHint(err)}`;
}
