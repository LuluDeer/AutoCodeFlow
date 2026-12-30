/**
 * R31-E1: admin-api **稳定错误码**的消费侧（CLI）。
 *
 * 背景：admin-api 已全量错误码化，HTTP 错误响应体形如
 *   { code: <数字 HTTP 状态>, message: <中文兜底>, errorCode: '<稳定码>', params: {...} }
 * 浏览器端按码做 i18n；CLI 此前只透传 `message`——用户看到的是中文兜底文案，
 * 脚本也拿不到稳定码（只能匹配文案，文案一改就断）。
 *
 * 本模块只做三件事，且**不依赖 axios 实例**（纯函数，便于单测与复用）：
 *   1. `extractApiErrorInfo` —— 从任意抛出的值里抽出 { status, errorCode,
 *      params, message }（axios 形状 / SDK 形状 / 普通对象都吃）；
 *   2. `classifyErrorCode` —— 把稳定码归到 **6 类**之一（不枚举几百个码，
 *      用命名约定的前缀/后缀模式；顺序即优先级）；
 *   3. `appendErrorCodeHint` —— 在既有的人读文案后追加「[码] — 一句话处置」。
 *
 * ⚠️ 未知码与无码必须**逐字节保持现状**：这两个分支不追加任何文本
 * （`appendErrorCodeHint` 直接返回入参），因为历史输出被大量测试与用户
 * 习惯钉住，且「猜一个类别」比「不说」更容易误导。
 */

/** 6 个处置类别（认证 / 权限 / 不存在 / 冲突 / 容量或限流 / 校验失败）。 */
export type ApiErrorCategory =
  | 'auth'
  | 'permission'
  | 'not_found'
  | 'conflict'
  | 'capacity'
  | 'validation';

/**
 * 每类的**一句话**处置建议。刻意按类给而不是按码给：三百多个码逐条写建议
 * 必然腐化，而「你是谁不对 / 你没权限 / 东西没了 / 状态冲突 / 服务撑不住 /
 * 入参不合法」这六类的下一步动作是稳定的。
 */
export const CATEGORY_HINTS: Readonly<Record<ApiErrorCategory, string>> = {
  auth: 'run "acf login" (or pass --token / set ACF_TOKEN) to refresh your credentials.',
  permission:
    'your account or role is not allowed to do this — ask an admin for the required role/ownership (some endpoints require ADMIN).',
  not_found:
    'the resource does not exist (or was deleted) — re-check the ID with the matching "acf ... list" command.',
  conflict:
    'the resource already exists or is in a conflicting state — re-read it with "acf ... get" before retrying.',
  capacity:
    'the service is at capacity or throttling — retry later with backoff (for executors: free a slot or raise maxConcurrentTasks).',
  validation:
    'the input was rejected by validation — fix the field(s) named in the message; retrying unchanged fails the same way.',
};

/**
 * 码 → 类别的判定表。**顺序即优先级**：先命中先归类。
 *
 * 优先级刻意如此：
 * - `capacity` 最先：`API_KEY_QUOTA_REACHED`（429）、`NO_AVAILABLE_EXECUTOR`
 *   （503）、`EXECUTOR_OFFLINE`（503）这些状态码本身不表达"容量"，而
 *   "稍后重试/腾容量"才是正确的下一步；
 *   （R178：这两个码的状态已由 409/500 统一到 **503** —— 「等一会儿就有空位」
 *   与「资源处于冲突态」不是一回事；本表按**码名**分类、不读码表状态，
 *   故分类结果不变，但注释里的状态必须跟上，否则下一个人会照着 409 去推理。）
 * - `permission` 早于 `auth`：`API_KEY_SCOPE_DENIED`（403）以 `API_KEY_`
 *   开头，若 auth 先命中就会误给"去 acf login"这种无效建议；
 * - `auth` 早于 `validation`：`INVALID_CREDENTIALS` 含 `INVALID`，但正确
 *   的动作是重新登录，不是"改入参"；
 * - `conflict` 早于 `validation`：`TASK_ALREADY_PAUSED` / `TASK_UPDATE_STALE`
 *   是状态冲突（重新读一次再决定），不是入参写错。
 */
const CATEGORY_RULES: ReadonlyArray<readonly [ApiErrorCategory, RegExp]> = [
  [
    'capacity',
    // 2026-12-26（W43-B / X-7）：补 `_BACKLOG_FULL`——`DELEGATION_BACKLOG_FULL`（429：
    // 员工在办委派背压闸已满）。正确动作是稍后重试（等既有委派收尾）或减少并发，
    // 与 QUOTA / TOO_MANY 同属容量类，不是入参错误，也不该让用户去重登。
    /(QUOTA|RATE_?LIMIT|TOO_MANY|CAPACITY|THROTTL|TIMEOUT|_STREAM_LIMIT|LIMIT_GLOBAL|LIMIT_PER_EXECUTION|NO_[A-Z_]*EXECUTOR|_OFFLINE|_BACKLOG_FULL)/,
  ],
  [
    'permission',
    // 2026-10-30（SEC-1 覆盖闸）：补 `_REQUIRES_EXECUTOR_TOKEN`——
    // `ARTIFACT_UPLOAD_REQUIRES_EXECUTOR_TOKEN`（403）说的是「你这条凭据不足以
    // 证明你是该执行行的执行器」（共享令牌不携带身份 / 执行行没有地址锚点），
    // 正确动作是**换一枚 per-executor 令牌或让管理员补身份**，不是 `acf login`
    // （那条建议来自下面 auth 规则的裸 `TOKEN`，对机器面凭据完全无效）。
    //
    // 为什么只补这个后缀、而非泛化 `_REQUIRES_`：泛化会把三个**已在基线里的**
    // 码一并改判且给错建议（`TASK_RUNTIME_VERSION_REQUIRES_PYTHON` /
    // `TASK_CODE_SOURCE_ZIP_REQUIRES_APPLICATION` 是「改入参/换运行时」的校验类；
    // `EVENT_SUBSCRIPTION_PRIVATE_NETWORK_REQUIRES_ADMIN` 才是权限类），并把基线
    // 里那两条变成「已能归类」的反向红。故按**语义明确的后缀**归类。
    /(FORBIDDEN|_DENIED|NOT_AUTHORIZED|_NOT_OWNER|NO_OWNER|NOT_MEMBER|NOT_VISIBLE|_SELF_ONLY|ADMIN_ONLY|_READONLY|PERMISSION|ROLE_|_REQUIRES_EXECUTOR_TOKEN)/,
  ],
  [
    'auth',
    /(UNAUTHORIZED|INVALID_CREDENTIALS|CREDENTIAL|LOGIN_|SESSION_|TOKEN|API_KEY_|ACCOUNT_|OIDC_|TOTP|AUTH_FAILED|USERNAME_OR_PASSWORD)/,
  ],
  ['not_found', /(_NOT_FOUND)/],
  [
    'conflict',
    // `(?<!MAX_)CONCURRENT`：`EXECUTOR_MAX_CONCURRENT_INVALID` 说的是"参数非法"
    // （validation），而 `TASK_TRIGGER_CONCURRENT` / `_CONCURRENT_MODIFICATION`
    // 才是并发冲突。少了这个环视，前者会被误判成冲突、给出"重新读一次"的
    // 无效建议（实测红过一条）。
    // 2026-10-23：补两条 SOP 归档语义——
    //   · `SOP_ARCHIVE_HAS_ACTIVE_ASSIGNMENTS`：还有未结束的指派（先处理再归档）
    //   · `SOP_NOT_DEPRECATED`：不是归档态（无可恢复）
    // 两者都是**状态冲突**（"重新读一次再决定"），不是入参错误。不加这两条
    // 时它们会落到「未知」分支：用户拿到码却没有任何下一步。
    // 2026-10-30（R108 覆盖闸）：补 AI SOP 会话与幂等触发两组状态冲突——
    //   · `AI_SOP_TURN_IN_PROGRESS`（409：同一会话已有轮次在跑）、
    //     `AI_SOP_QUESTIONS_EXHAUSTED` / `AI_SOP_VIDEO_LIMIT`（400：会话级状态已到顶，
    //     正确动作是开新会话/补关键信息，不是「改入参重试」）；
    //   · `TASK_IDEMPOTENCY_REPLAY` / `TASK_IDEMPOTENCY_KEY_REUSED`（409：换新键或
    //     复用原参数）。注意**不能**写成裸 `IDEMPOTENCY`——那会把
    //     `TASK_IDEMPOTENCY_KEY_INVALID`（400，入参非法）误判成冲突。
    // 2026-12-11（R347/R355 申请单域）：补 `_PENDING`——`EMPLOYEE_GRANT_REQUEST_PENDING`
    // （409：同员工×用户已有待审批申请）与 `MEMORY_PROMOTION_PENDING`（409：同记忆已有
    // 待审批升格）。动作都是「先读回已有那张申请单，再决定等批还是换对象」，与
    // `_NOT_PENDING`（申请已被决定）是同一状态机的两面，故同归 conflict。
    // `_NOT_PENDING` 已被 `_PENDING` 覆盖，两者并列只为让状态机两面可读。
    // 2026-12-13（员工分身上线）：补 `CLONE_INACTIVE`——`EMPLOYEE_CLONE_INACTIVE`
    // （403：分身被暂停/回收后不可开会话）。这不是"没权限"，而是**对象状态**不允许；
    // 正确动作是让 owner 恢复分身或换一个分身（先 `acf ... get` 读回状态），
    // 与 `_PAUSED` 同类，故归 conflict。不用裸 `_INACTIVE`：`ACCOUNT_INACTIVE`
    // 必须先落到 auth（重新登录/找管理员），不能被状态冲突抢走。
    // 2026-12-23（R38 接入客户端注册表）：补 `APP_CLIENT_REVOKED`——接入客户端被撤销是**终态**，
    // 调用方拿着 client_id 再试不会变通；正确动作是找管理员重新注册一个（先读回状态）。
    // 刻意**不**用裸 `_REVOKED`：`SESSION_REVOKED` / `API_KEY_REVOKED` 的处置是「重新登录 / 换 key」，
    // 属 auth 面，不能被状态冲突抢走。
    // 2026-12-23（R39 应用授权 / 技能版本）：
    //   · `OAUTH_AUTHORIZATION_REVOKED`（409 终态）：用户已撤销该应用的授权，拿旧 grant 再换令牌
    //     不会变通。正确动作是**重新发起一次授权并由用户同意**——状态变更，不是权限不足，也不是
    //     改入参。仍不用裸 `_REVOKED`（理由同上）；这里精确到本码。
    //   · `CAPABILITY_VERSION_YANKED`（409）：撤下的版本不能当回滚目标，正确动作是换一个未撤下的
    //     版本号（先 `acf capability versions` 读回），故归 conflict 而非 validation。
    //     不用裸 `_YANKED` 并非必要，但保持「新码精确登记」的习惯，避免日后别的域复用该词。
    /(EXISTS|_TAKEN|ALREADY_|CONFLICT|STILL_|IN_FLIGHT|(?<!MAX_)CONCURRENT|STALE|IMMUTABLE|_TERMINAL|_PAUSED|CLONE_INACTIVE|LAST_ADMIN|SELF_DELETE|AWAITING_|_PENDING|_HAS_ACTIVE_|_NOT_DEPRECATED|_TURN_IN_PROGRESS|_QUESTIONS_EXHAUSTED|_SOP_VIDEO_LIMIT|IDEMPOTENCY_(?:REPLAY|KEY_REUSED)|APP_CLIENT_REVOKED|INSTALL_VERSION_UNAVAILABLE|OAUTH_AUTHORIZATION_REVOKED|CAPABILITY_VERSION_YANKED)/,
  ],
  [
    'validation',
    // `_NO_INPUT`（AI_SOP_NO_INPUT：既没文字也没视频）/ `_TYPE_NOT_ALLOWED`
    // （AI_MEDIA_TYPE_NOT_ALLOWED：格式白名单）都是「改入参就能过」，属校验类。
    //
    // 2026-11-04（A6b 提前触发消耗计划点）：补两条 —— `TASK_FIRE_POINT_NOT_CRON`
    // （400：只有 cron 任务有「计划点」可消耗，fixed_rate / webhook / manual 没有）、
    // `TASK_FIRE_POINT_UNRESOLVABLE`（400：cron 表达式为空/非法，算不出下一个落点）
    // ⇒ 两者正确动作都是**改任务配置**（触发类型 / cron 表达式），属「改入参就能过」。
    //
    // ⚠️ 第二个码**不能用裸 `_UNRESOLVABLE`**：那会撞上基线里两个 DNS 解析类的码
    // （`EXECUTOR_HOST_UNRESOLVABLE` / `GIT_REPO_HOST_UNRESOLVABLE`）——它们的处置是
    // 「运维/网络侧」（基线里明写「6 类里没有这一类」），归进 validation 会给出
    // 「改入参重试」的错误建议。⇒ 用 `FIRE_POINT_UNRESOLVABLE` 精确到本域。
    // 同理不能写成裸 `_NOT_CRON` 之外的宽泛形式，也不能进 conflict（重读不会让它变可消耗）。
    // 2026-12-30（审批中心行内改参）：三条都是**改请求就能过**的输入/口径问题——
    //  · MODIFIED_ARGS_NOT_ALLOWED（400）：只支持单条 agent_approval 的 approve，换决策/批量即拒；
    //  · DENY_CATEGORY_NOT_ALLOWED（400）：reasonCategory 只能随 deny 决策传；
    //  · MODIFIED_ARGS_REJECTED（409）：改参后的参数未过安全校验，按 message 里的 reason 改参重提。
    // 不用裸 `_NOT_ALLOWED` / `_REJECTED`：基线里的 CORS_ORIGIN_NOT_ALLOWED 等必须保持未归类。
    /(INVALID|VALIDATION|_REQUIRED|_MISSING|_EMPTY|_UNCHANGED|UNSUPPORTED|OUT_OF_RANGE|_TOO_|_MALFORMED|_EXCLUSIVE|_MISMATCH|_INCORRECT|_NOT_OBJECT|_NOT_ZIP|_NOT_ARCHIVE|_BLOCKED|SSRF|PASSWORD|NOT_SEMVER|DEPENDENCY|_NO_INPUT|_TYPE_NOT_ALLOWED|_NOT_CRON|FIRE_POINT_UNRESOLVABLE|APPROVAL_CENTER_(?:MODIFIED_ARGS_(?:NOT_ALLOWED|REJECTED)|DENY_CATEGORY_NOT_ALLOWED))/,
  ],
];

/**
 * 稳定码 → 类别；未知码 / 非字符串 / 空串 → `null`（调用方据此保持现状）。
 *
 * 只做命名约定匹配，**不维护码表清单**：新增码只要沿用约定就自动归类，
 * 不沿用则安全地落到「未知」分支（不猜、不误导）。
 */
export function classifyErrorCode(errorCode: unknown): ApiErrorCategory | null {
  if (typeof errorCode !== 'string' || errorCode.length === 0) return null;
  const code = errorCode.toUpperCase();
  for (const [category, pattern] of CATEGORY_RULES) {
    if (pattern.test(code)) return category;
  }
  return null;
}

/** 稳定码 → 一句话处置建议；未知码 / 无码 → `null`。 */
export function hintForErrorCode(errorCode: unknown): string | null {
  const category = classifyErrorCode(errorCode);
  return category === null ? null : CATEGORY_HINTS[category];
}

/** 从错误响应体里抽人读文案（`message` / class-validator 的 `message[]` / `error`）。 */
export function messageFromData(data: unknown): string {
  if (!data || typeof data !== 'object') return '';
  const d = data as Record<string, unknown>;
  const m = d.message;
  // QA-07 契约：空串 message 视为「未提供」，继续走 message[]/error 兜底
  //（与 mcp-server extractDetail 对齐；此前空串 message 会遮蔽 error 字段）。
  if (typeof m === 'string' && m) return m;
  if (Array.isArray(m) && m.length) return m.map(String).join('; ');
  if (typeof d.error === 'string' && d.error) return d.error;
  return '';
}

/** 错误的可机读面（缺什么就没有对应键，不写 undefined）。 */
export interface ApiErrorInfo {
  /** HTTP 状态（优先 `response.status`，回落响应体里的数值 `code`）。 */
  status?: number;
  /** 管理员侧稳定码（如 `TASK_NOT_FOUND`）。 */
  errorCode?: string;
  /** 码的插值参数。 */
  params?: Record<string, unknown>;
  /** 服务端人读文案（已含 message[] / error 兜底）。 */
  message?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 从任意抛出的值里抽出可机读的错误面。
 *
 * 三种来源都要吃（CLI 一条链路上都会出现）：
 * - axios 错误：`err.response.data` 是 admin-api 的错误体；
 * - node SDK 标记过的错误：`errorCode` / `params` 直接挂在 Error 上
 *   （packages/autocodeflow-node-sdk 的 attachErrorCode），没有 response；
 * - 直接抛的普通对象（本地派生错误 / 测试桩）。
 */
export function extractApiErrorInfo(e: unknown): ApiErrorInfo {
  if (e === null || typeof e !== 'object') return {};
  const err = e as {
    response?: { status?: unknown; data?: unknown };
    errorCode?: unknown;
    params?: unknown;
    message?: unknown;
  };
  const data = err.response?.data;
  const body = isPlainObject(data) ? data : undefined;
  const info: ApiErrorInfo = {};

  const responseStatus = err.response?.status;
  if (typeof responseStatus === 'number') {
    info.status = responseStatus;
  } else if (body && typeof body.code === 'number') {
    // 响应体里的数值 code 就是 HTTP 状态（admin-api 的过滤器如此写）
    info.status = body.code;
  }

  // 稳定码：先看响应体（管理员侧真值源），再看错误对象自身（SDK 透传 / 直接抛出）
  const bodyCode = body?.errorCode;
  const ownCode = err.errorCode;
  const errorCode =
    typeof bodyCode === 'string' && bodyCode
      ? bodyCode
      : typeof ownCode === 'string' && ownCode
        ? ownCode
        : undefined;
  if (errorCode !== undefined) info.errorCode = errorCode;

  // 插值参数：同上优先级（响应体优先），非普通对象一律丢弃
  const params = isPlainObject(body?.params)
    ? body?.params
    : isPlainObject(err.params)
      ? err.params
      : undefined;
  if (params !== undefined) info.params = params;

  const message = messageFromData(body);
  if (message) {
    info.message = message;
  } else if (typeof err.message === 'string' && err.message) {
    info.message = err.message;
  }
  return info;
}

/**
 * 在既有的人读文案后追加「[码] — 一句话处置」；**未知码 / 无码原样返回**。
 *
 * 之所以把码本身也打出来：用户报障时贴一行就够定位（不必再开 --json），
 * 而这个码正是 README/文档里能搜到的稳定标识。
 */
export function appendErrorCodeHint(base: string, e: unknown): string {
  const { errorCode } = extractApiErrorInfo(e);
  const hint = hintForErrorCode(errorCode);
  if (errorCode === undefined || hint === null) return base;
  return `${base} [${errorCode}] — ${hint}`;
}
