// TOAST-01：错误 toast 与全站同走 utils/toast 出口（App 实例优先，暗色主题
// 下样式正确）；仅此一处 import，供 showApiError 使用。
import { message } from './toast';
// ABORT-TOAST：与 api/client.ts 响应拦截器同一判据（client.ts 的 axios.isCancel），
// 在错误 toast 的统一出口再兜一层取消请求——调用方漏写 abort/seq guard 时也不
// 会把 CanceledError 误弹成「请求失败」。命名导入即 axios 默认实例上的 isCancel。
import { isCancel } from 'axios';
// N-04：兜底文案走 i18n（defaultMsg 是 toast 直出用户面，不能内联中文）。
import i18n from '../i18n';

/**
 * R83：**复制用文本** = 本地化文案 +（可选）空行 + 服务端原文。
 *
 * ## 为什么复制要两份
 *
 * 受众不同：**用户**看本地化文案，**排障的人**要能对得上服务端日志/告警里的原文。
 * 只复制本地化 ⇒ 排障时找不到那段英文；只复制原文 ⇒ 又回到 R82 修掉的
 * 「界面中文、报错英文」问题。两份并列、各出现一次。
 *
 * ## 文案只给一份的两种情形
 *
 * · 没有原文（`message` 缺失）⇒ 只有本地化文案，拼空行是纯噪音；
 * · 原文与本地化**逐字相同**（未知码回落 message 的情形）⇒ 文案拼两遍等于重复，
 *   只给一份；但 `[errorCode]` 标记**必须留下**——码本身是语言中立的机器标识，
 *   正是排障要 grep 的东西。后端先上新码、前端字典还没跟上的滚动升级窗口里，
 *   这条路径是 errorCode 唯一可能露出的地方，连标记一起丢等于「无法排障」。
 *
 * ## 原文的标记
 *
 * 用 `errorCode`（如 `[SSRF_HOST_DENIED]`）而不是中文字面量「[原始]」：
 * 后者在英文界面下会露出中文，且新增 i18n key 需另行批准（R83 约束）；
 * `errorCode` 是**语言中立**的机器标识，正是排障时要 grep 的那个东西。
 * 无码时不加标记（只拼原文）。
 *
 * @param localized 界面上展示的（已本地化）文案
 * @param raw 服务端原文（`message`），可为空
 * @param errorCode 后端错误码，用作原文的标记前缀
 */
export function buildErrorCopyText(
  localized: string,
  raw?: string | null,
  errorCode?: string | null,
): string {
  const base = (localized ?? '').trim();
  const original = (raw ?? '').trim();
  const marker = typeof errorCode === 'string' && errorCode.trim() ? `[${errorCode.trim()}] ` : '';
  // 无原文 ⇒ 只给本地化文案，拼空行是纯噪音（保持原行为）。
  if (!original) return base;
  // 原文与本地化逐字相同 ⇒ 文案只给一份（不重复），但保留 errorCode 标记：
  // 未知码回落 message 时，码是排障要 grep 的唯一线索，不能随着去掉重复文案
  // 一起被吞掉。
  if (original === base) return `${marker}${base}`;
  return `${base}\n\n${marker}${original}`;
}

/**
 * Extract a human-readable message from an unknown catch value.
 * Handles Axios-style errors (err.response.data.message), plain Error,
 * and falls back to the provided defaultMsg.
 *
 * LANG-ERR-01（后端错误码化）：**优先按 `errorCode` 取本地化文案**。
 *
 * 为什么必须存在这条路径：后端的 `message` 是**单语言**的（源码在抛出时刻就
 * 写死了），无论用户把界面切成什么语言，透传它都只会得到那一种语言——这正是
 * 「界面英文、报错中文」的成因。
 *
 * 三级降级（顺序不可颠倒）：
 *   ① `errorCode` + 前端字典里有 `err.<CODE>` → 按**当前界面语言**渲染，并用
 *      `params` 插值。这是唯一能跟随用户语言的路径。
 *   ② 码存在但字典没有（后端先上线了新码，前端还没跟上）→ 回落服务端 `message`
 *      （中文兜底）。**绝不把裸码渲染给用户**（那是"界面看起来坏了"的形态，
 *      同 i18n-source-guard 挡的裸 key 问题）。
 *   ③ 无码（老后端 / 非本机制抛出的异常）→ 维持原行为，透传 `message`。
 */
export function getErrMsg(err: unknown, defaultMsg = i18n.t('common.operateFailed')): string {
  if (err instanceof Error) {
    // Axios wraps the response on the Error object
    const axiosData = (err as unknown as {
      response?: { data?: { message?: string; errorCode?: string; params?: Record<string, unknown> } };
    })?.response?.data;
    const localized = translateByErrorCode(axiosData);
    if (localized) return localized;
    if (axiosData?.message) return axiosData.message;
    return err.message || defaultMsg;
  }
  if (err && typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    const localized = translateByErrorCode(obj);
    if (localized) return localized;
    if (typeof obj['message'] === 'string') return obj['message'];
  }
  return defaultMsg;
}

/**
 * F-8（UIAUDIT P3-1）：i18next nesting 注入中和。
 *
 * 背景：`translateByErrorCode` 把后端错误体里的 `params` 原样传给 i18next
 * 插值，而全局配置是 `escapeValue: false`（React 文本节点已转义，无需二次）。
 * i18next 在插值之后还会对**结果串**做 nesting 扫描（`$t(key)` → 取词典）——
 * param 值若含 `$t(`，就是「数据牵引词条」的注入面（v26 的 skipOnVariables
 * 默认挡掉了「插值引入新 nesting」的情形，但那是库的默认行为而非本层的
 * 契约；未来任何非 React sink 或库行为变化都会重新打开它，故在边界中和）。
 *
 * 中和方式：在 `$t(` 的 `$` 与 `t` 之间插一个空格（`$t (`）——破坏 nesting
 * 触发 token（regexp 要求 `$t(` 连续），且**不删除任何原有字符**，恶意/畸形
 * 输入仍如实可见。合法参数（任务名、路径、计数）不含 `$t(`，展示零影响。
 *
 * 单次全局替换即不动点：替换产物 `$t (` 里 `$` 与 `t` 相邻、`t` 与 `(` 不相邻，
 * 与前后文字拼接都重组不出新的连续 `$t(`（逐字符用例见
 * __tests__/error-code-i18n.test.ts 的 F-8 组）。
 */
export function neutralizeI18nNesting(value: string): string {
  return value.replace(/\$t\(/g, '$t (');
}

/**
 * 递归中和 params 里的所有字符串。i18next 的插值只吃顶层标量，但非字符串值
 * （数组/嵌套对象）会被 makeString 成串后混进结果，nesting 扫描作用在**整串**
 * 上——所以必须深走一遍，而不是只处理顶层。
 */
function sanitizeI18nParams(params: Record<string, unknown>): Record<string, unknown> {
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return neutralizeI18nNesting(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v !== null && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) out[k] = walk(val);
      return out;
    }
    return v;
  };
  return walk(params) as Record<string, unknown>;
}

/**
 * 按 `errorCode` 取当前语言的文案；取不到返回 `null`（由调用方回落服务端
 * `message`）。抽成独立函数是为了让「码 → 本地化」这条链路可被单测直接钉住，
 * 不必构造整个 axios 错误对象。
 */
export function translateByErrorCode(data: {
  errorCode?: unknown;
  params?: unknown;
} | null | undefined): string | null {
  const code = data?.errorCode;
  if (typeof code !== 'string' || !code) return null;
  // v2 §2.2 B-3：配额越界的 err.* 词条带 employeeId / rule 原值，而 api/client.ts
  // 的全局 429 toast 也走本函数。这里同样收口到业务化文案，避免「页面文案干净、
  // 但 toast 仍泄露 UUID 与英文规则码」。translateEmployeeQuotaError 对本码不再
  // 回调本函数，故无递归。
  if (code === 'EMPLOYEE_QUOTA_EXCEEDED') return translateEmployeeQuotaError(data);
  const key = `err.${code}`;
  // 用 `i18n.exists` 而非 try/catch：i18next 在缺失 key 时**不抛错**，它会把 key
  // 原样返回——直接 `t(key)` 会把 `err.EXECUTOR_NOT_FOUND` 这种标识符渲染给
  // 用户，既不报错也不影响构建（正是 i18n-source-guard 记录过的那类生产故障）。
  if (!i18n.exists(key)) return null;
  const params = (data?.params ?? {}) as Record<string, unknown>;
  // F-8：params 是后端错误体原样对象——先中和 `$t(` 再交给 i18next（见
  // neutralizeI18nNesting 注释），nesting 注入面在本层关闭。
  return i18n.t(key, sanitizeI18nParams(params));
}

/**
 * 框架样板英文串判据（唯一事实源，client.ts 兼容重导出）。
 *
 * 判定口径：只认**框架自己生成**的样板串（状态名 / 异常类名前缀），其余一律当
 * 业务文案原样透出（后端大量业务错误是中文描述，必须保留）。列表故意保守——
 * 宁可漏判（回落旧行为、显示后端原文）也不误判（吃掉业务文案）。不在表内的
 * 文案行为与改动前逐位一致，不会更坏。
 *
 * 放在 utils/error.ts 而非 api/client.ts：StateError 等组件要用它把 403
 * 的 `Forbidden resource` 本地化，而大量 spec 会 `vi.mock('../api/client')`；
 * 让判据住在不被 mock 的纯工具层，避免组件因测试替身缺导出而整体渲染失败。
 */
export const FRAMEWORK_BOILERPLATE_MESSAGES = new Set([
  // @nestjs/common 内置 HttpException 的状态名（initMessage 生成）
  'Bad Request',
  'Unauthorized',
  'Forbidden',
  'Not Found',
  'Conflict',
  'Internal Server Error',
  'Service Unavailable',
  'Too Many Requests',
  // 本仓守卫/过滤器的固定英文文案（roles.guard / http-exception.filter）
  'Forbidden resource',
  'Internal server error',
  'Resource already exists',
  'Related resource not found',
]);

export function isFrameworkBoilerplateMessage(msg: string): boolean {
  if (FRAMEWORK_BOILERPLATE_MESSAGES.has(msg)) return true;
  // 形如 `ThrottlerException: Too Many Requests`——任何 NestJS 异常类的
  // `${name}: ${message}` 形态（UnauthorizedException…）都是框架产物，
  // 不是业务语义。
  return /^[A-Za-z]+Exception: /.test(msg);
}

/** `http.error.*` 词条里已定义的状态码（与 client.ts 拦截器同口径）。 */
const HTTP_ERROR_STATUS_KEYS: Record<number, string> = {
  403: 'http.error.403',
  404: 'http.error.404',
  409: 'http.error.409',
  429: 'http.error.429',
  500: 'http.error.500',
  503: 'http.error.503',
};

function asHttpStatus(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^\d{3}$/.test(value.trim())) return Number(value.trim());
  return null;
}

/**
 * 从多种错误形态里取 HTTP 状态码：
 * `{statusCode}` / `{__status}`（client 拦截器打在 reject 值上）/
 * `Error` 带 `response.data`（statusCode / __status / status）或 `response.status`。
 */
export function extractHttpStatus(error: unknown): number | null {
  if (error === null || typeof error !== 'object') return null;
  const e = error as {
    statusCode?: unknown;
    __status?: unknown;
    status?: unknown;
    response?: { status?: unknown; data?: unknown };
  };
  const responseData = e.response?.data;
  const data = responseData !== null && typeof responseData === 'object'
    ? (responseData as Record<string, unknown>)
    : null;
  for (const candidate of [
    data?.['statusCode'],
    data?.['__status'],
    data?.['status'],
    e.statusCode,
    e.__status,
    e.status,
    e.response?.status,
  ]) {
    const status = asHttpStatus(candidate);
    if (status !== null) return status;
  }
  return null;
}

/** 按 HTTP 状态码取 `http.error.<code>`；无对应词条返回 null（由调用方兜底）。 */
export function translateByHttpStatus(status: unknown): string | null {
  const code = asHttpStatus(status);
  if (code === null) return null;
  const key = HTTP_ERROR_STATUS_KEYS[code];
  if (!key || !i18n.exists(key)) return null;
  return i18n.t(key);
}

/**
 * v2 §2.2 B-3：员工配额越界的**业务化文案**。
 *
 * 后端 `err.EMPLOYEE_QUOTA_EXCEEDED` 的 zh/en 词条含 `{{employeeId}}` 与
 * `{{rule}}` 原值（排障用），直接走 `translateByErrorCode` 会把员工 UUID 与
 * `dailyRuns` 这类英文规则码暴露给业务用户。这里按 `params.rule` 映射到
 * 不含 UUID / 不含原码的业务词条；未知规则码落到通用文案，绝不把后端
 * `params` 交给 i18next。其它错误码保持既有「码 → err.<CODE>」口径。
 */
const EMPLOYEE_QUOTA_RULE_KEYS: Record<string, string> = {
  dailyRuns: 'workbench.employees.quota.dailyRuns',
  monthlyRuns: 'workbench.employees.quota.monthlyRuns',
  maxActive: 'workbench.employees.quota.maxActive',
};

export function translateEmployeeQuotaError(data: {
  errorCode?: unknown;
  params?: unknown;
} | null | undefined): string | null {
  if (data?.errorCode !== 'EMPLOYEE_QUOTA_EXCEEDED') {
    return translateByErrorCode(data);
  }
  const params = (data?.params ?? {}) as Record<string, unknown>;
  const rule = typeof params['rule'] === 'string' ? params['rule'] : '';
  const key = EMPLOYEE_QUOTA_RULE_KEYS[rule] ?? 'workbench.employees.quota.generic';
  if (!i18n.exists(key)) return null;
  return i18n.t(key);
}

/**
 * ABORT-TOAST（纵深防御）：识别「主动取消」而非「请求失败」的 throw 值。
 *
 * 口径与 api/client.ts:441 响应拦截器一致：
 *   · `axios.isCancel(err)` —— CanceledError / CancelToken（内部即 `__CANCEL__===true`）；
 *   · `err.code === 'ERR_CANCELED'` —— AbortController 在传输层 abort 时 axios/xhr 的形态。
 * 另补 DOM AbortController / fetch 生态（TanStack Query 等）直接抛出的
 * `DOMException{name:'AbortError'}`：它不带 `__CANCEL__`/`code`，只能按 name 兜住。
 *
 * 为什么必须在 showApiError 自身兜底：client.ts 拦截器虽已对取消静默，但页面
 * catch 只要漏一次 `if (signal.aborted) return` / seq guard，就会把取消交给
 * showApiError；这里是所有错误 toast 的唯一出口，兜住才不会弹假「请求失败」。
 */
export function isCanceledRequest(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (err === null || typeof err !== 'object') return false;
  const e = err as { code?: unknown; name?: unknown };
  return e.code === 'ERR_CANCELED' || e.name === 'AbortError';
}

/**
 * DUP-TOAST（本轮审计）：api/client.ts 的响应拦截器已对常见 HTTP 错误（403/
 * 404/409/429/5xx/网络错误）统一弹过一次 toast，并在 reject 值上打了
 * `__toastedByClient` 标（reject 形态是 `err.response?.data || err`——标打在
 * 页面 catch 实际收到的那个对象上）。页面 catch 的兜底提示统一走本函数：
 * 已打标的直接 return（同一失败只弹拦截器那一条），未打标（本地异常、
 * 非 client 发起的请求失败）才弹 getErrMsg 归一后的消息。
 *
 * fallback 语义与 getErrMsg 的 defaultMsg 一致：不传时回退「操作失败」。
 */
export function showApiError(err: unknown, fallback?: string): void {
  // ABORT-TOAST：取消请求不是故障——先于 __toastedByClient 去重判定拦下，
  // 保证未来任何直接 showApiError(err) 的 catch 都不会弹假「请求失败」。
  if (isCanceledRequest(err)) return;
  if (
    err !== null &&
    typeof err === 'object' &&
    (err as Record<string, unknown>)['__toastedByClient'] === true
  ) {
    return;
  }
  message.error(getErrMsg(err, fallback));
}

/** Returns true when the caught value is an Ant Design form validation error (has errorFields). */
export function isFormValidationError(err: unknown): boolean {
  return (
    err !== null &&
    typeof err === 'object' &&
    'errorFields' in (err as object) &&
    Array.isArray((err as Record<string, unknown>)['errorFields'])
  );
}

/**
 * UX-05（本轮体验审查）：判断错误是否为「资源不存在」（HTTP 404）。
 *
 * 用于区分两种失败归宿：404 说明该 id 确实不存在，跳回列表是合理行为；
 * 其余错误（500 / 网络抖动 / 超时）只是**这次没读到**，应留在原位给重试——
 * 把用户正在看的页面直接跳走、只留一条几秒后消失的 toast，是很差的体验。
 *
 * 注意：axios 拦截器在 401 且刷新失败时会 logout + 跳登录，那条链路不经过
 * 这里；此处只处理「已经拿到响应且状态码是 404」的情形。
 *
 * P1-3（生产审查）：api/client.ts 的响应拦截器 reject 的是
 * `err.response?.data`（原始 error 的 .response 已剥掉），并在该值上挂了数字型
 * `__status`（见 client.ts 同名注释）——此前只读 `err.response?.status` 对
 * 拦截器的 reject 值恒为 false，页面「404 → 跳回列表」从未生效。现优先读
 * `__status`；对直接传 axios 原始 error（带 response.status）的调用方保留
 * 旧路径回退。
 */
export function isNotFoundError(err: unknown): boolean {
  if (err === null || typeof err !== 'object') return false;
  const status = (err as { __status?: unknown }).__status;
  if (status !== undefined) return status === 404;
  return (err as { response?: { status?: unknown } })?.response?.status === 404;
}
