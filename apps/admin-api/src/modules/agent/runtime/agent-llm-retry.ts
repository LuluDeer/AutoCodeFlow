/**
 * 推理质量轮（2026-10）：LLM 调用的**分类重试 + 指数退避**。
 *
 * ## 为什么不能「抛了就再试一次」
 * 原实现（`AgentRuntimeService.callLlmWithRetry`）只有一条规则：抛异常就等
 * 250ms 再试一次。两条缺陷在真实故障里都会咬人：
 *
 *   ① **对确定性错误重试**——401 密钥失效、400 上下文超长、403 无配额、
 *      422 参数错，重试除了把失败推迟 250ms、把账单翻一倍以外没有任何作用，
 *      还会把「配置错了」伪装成「偶发抖动」，让运维照着「再试一次」的方向排查。
 *   ② **退避是常数**——provider 抖动时 Agent 队列的 2 个 worker 会在同一毫秒
 *      同时重试，把「一次抖动」放大成「一次小风暴」。
 *
 * ## 参考实现与取舍
 * 判据对齐 langgraph `default_retry_on`（连接错误 / 5xx 重试；`ValueError`
 * 一类确定性错误重试无意义）与 langchain `ModelRetryMiddleware`（指数退避
 * `initial * factor^n`、上限 `max_delay`、±25% 抖动，默认 2 次重试）。
 *
 * 与参考实现的**差异**（都是本项目语义带来的）：
 *   · **多一道墙钟截止**：会话预算（`agent.budget.wallClockMs`）是硬闸门，
 *     重试发生在两道闸门之间。若这一觉睡完预算已到期，重试注定被下一轮
 *     闸门判死，白等 8s 且白烧一次令牌——因此重试前先问截止时间。
 *   · **纯函数 + 可注入时钟/随机源/sleep**：退避与分类是「只在故障时才走到」
 *     的分支，用真实定时器测它既慢又抖；同 `agent-context.ts` 的理由，做成
 *     不依赖网络的纯模块，单测直接钉住每次重试的间隔与判据。
 *
 * ## 不重试什么（比「重试什么」更重要）
 * 4xx 里的 400/401/403/404/409/422 —— 它们由**我们的请求内容或凭据**决定，
 * 同一请求重发必然同样失败。上下文档位超长尤其关键：这类错误只能靠折叠
 * 上下文解决（见 `agent-context.ts`），重试只会烧钱。
 */

/** 重试策略（与 langchain ModelRetryMiddleware 的参数一一对应）。 */
export interface RetryPolicy {
  /** 总尝试次数（含首次），>= 1。默认 3 = 首次 + 2 次重试。 */
  maxAttempts: number;
  /** 首次重试前的等待（毫秒）。 */
  initialDelayMs: number;
  /** 退避倍数：第 n 次重试等待 `initial * factor^n`。 */
  backoffFactor: number;
  /** 单次等待上限（毫秒）——指数退避必须有天花板。 */
  maxDelayMs: number;
  /** 抖动比例（0.25 = ±25%）。多实例同时重试时打散；0 = 关闭（测试）。 */
  jitterRatio: number;
}

/**
 * 默认策略：1s → 2s（上限 8s），共 3 次尝试。
 *
 * 为什么是 3 次而不是 5 次：Agent 的单次推理已经很长（qwen 超时默认 120s），
 * 5 次尝试在最坏情况下会把「一个会话卡 10 分钟」变成常态，而会话预算只有
 * 30 分钟。宁可如实失败，让 `resume` 去续（会话状态是持久化的，续跑不丢
 * 上下文），也不要在一次 run 里死磕。
 */
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  initialDelayMs: 1_000,
  backoffFactor: 2,
  maxDelayMs: 8_000,
  jitterRatio: 0.25,
};

/** 瞬态网络/网关类错误码（axios / Node 通用）。 */
const RETRYABLE_NET_CODES = new Set([
  "ECONNRESET",
  "ECONNABORTED",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "ENETUNREACH",
  "ENETDOWN",
  "EHOSTUNREACH",
  "LLM_STREAM_IDLE_STALL",
  "LLM_STREAM_DEGENERATE_LOOP",
]);

/** 可重试的 HTTP 状态码：超时 / 过早 / 限流 / 5xx（5xx 由前缀判定）。 */
const RETRYABLE_STATUS = new Set([408, 425, 429]);

/**
 * 文本兜底：仅当错误体没有结构化状态码时才看文案。
 *
 * **刻意窄**：只认明确表达「限流 / 连接中断 / 网关故障」的词。不认裸数字——
 * 形如 `max_tokens must be <= 500` 的消息里有个 500，把它当 5xx 重试等于
 * 用一次真实调用去验证一个永远不会变的参数错误。
 */
const RETRYABLE_TEXT_RES: ReadonlyArray<RegExp> = [
  /rate limit|too many requests/i,
  /\bECONNRESET\b|\bETIMEDOUT\b|\bEAI_AGAIN\b|\bECONNABORTED\b/i,
  /socket hang up|connection reset|network error/i,
  /(?:upstream|server|gateway|service)\s*(?:error|unavailable)?\s*[:#-]?\s*5\d{2}\b/i,
  /\b5\d{2}\b\s*(?:bad gateway|service unavailable|internal server error|gateway timeout)/i,
  /bad gateway|service unavailable|gateway timeout|internal server error/i,
];

/** 从各种错误形状里读 HTTP 状态码（axios / Nest / 自定义包装）。 */
function readStatus(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const e = err as Record<string, unknown>;
  const response = e.response as { status?: unknown } | undefined;
  const candidates = [
    response?.status,
    e.status,
    e.statusCode,
    typeof e.getStatus === "function"
      ? (e.getStatus as () => unknown).call(err)
      : undefined,
  ];
  for (const c of candidates) {
    const n = Number(c);
    if (Number.isFinite(n) && n >= 100 && n <= 599) return n;
  }
  return null;
}

/** 从错误里读 axios/Node 的错误码。 */
function readCode(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const code = (err as Record<string, unknown>).code;
  return typeof code === "string" && code.length > 0 ? code : null;
}

function readMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === "string" ? err : String(err ?? "");
}

/**
 * 这一次失败值不值得重试？
 *
 * 判定顺序固定（结构化状态码 → 错误码 → 文案），同一份错误总是得到同一个
 * 结论——否则 `autoflow_agent_llm_retry_total` 的分布会漂移。
 * 主动中止（AbortError）**不重试**：那是调用方收手的信号，重发等于对抗它。
 */
export function isRetryableLlmError(err: unknown): boolean {
  if (!err) return false;

  const name = (err as { name?: unknown }).name;
  if (name === "AbortError" || name === "CanceledError") return false;

  const status = readStatus(err);
  if (status !== null) {
    if (RETRYABLE_STATUS.has(status)) return true;
    if (status >= 500 && status <= 599) return true;
    // 其余带状态码的（含全部 4xx）都是确定性失败
    return false;
  }

  const code = readCode(err);
  if (code) {
    if (RETRYABLE_NET_CODES.has(code)) return true;
    // 有 code 但不认识（如 ERR_BAD_REQUEST）→ 不猜，交给文案判定
  }

  const message = readMessage(err);
  return RETRYABLE_TEXT_RES.some((re) => re.test(message));
}

/** 归一化外部传入的策略（脏值回落默认——重试策略坏了不该让会话直接失败）。 */
export function normalizeRetryPolicy(
  policy?: Partial<RetryPolicy> | null,
): RetryPolicy {
  const p = { ...DEFAULT_RETRY_POLICY, ...(policy ?? {}) };
  const positive = (v: unknown, fallback: number): number => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  return {
    maxAttempts: Math.max(
      1,
      Math.floor(positive(p.maxAttempts, DEFAULT_RETRY_POLICY.maxAttempts)),
    ),
    initialDelayMs: positive(
      p.initialDelayMs,
      DEFAULT_RETRY_POLICY.initialDelayMs,
    ),
    backoffFactor:
      Number.isFinite(Number(p.backoffFactor)) && Number(p.backoffFactor) >= 1
        ? Number(p.backoffFactor)
        : DEFAULT_RETRY_POLICY.backoffFactor,
    maxDelayMs: positive(p.maxDelayMs, DEFAULT_RETRY_POLICY.maxDelayMs),
    jitterRatio:
      Number.isFinite(Number(p.jitterRatio)) && Number(p.jitterRatio) >= 0
        ? Number(p.jitterRatio)
        : DEFAULT_RETRY_POLICY.jitterRatio,
  };
}

/**
 * 第 n 次重试（0 起）的等待毫秒数——指数增长 + 上限 + 对称抖动。
 *
 * 与 langchain `calculate_delay` 同构：`min(initial * factor^n, max)`，
 * 再叠 `±jitterRatio`（结果下限 0）。抖动是**对称**的（不是只加不减），
 * 长期期望不变，不会把平均等待悄悄拉长。
 */
export function computeBackoffDelay(
  retryNumber: number,
  policy: RetryPolicy,
  random: () => number = Math.random,
): number {
  const n = Math.max(0, Math.floor(retryNumber));
  const base = Math.min(
    policy.initialDelayMs * Math.pow(policy.backoffFactor, n),
    policy.maxDelayMs,
  );
  if (policy.jitterRatio <= 0 || base <= 0)
    return Math.max(0, Math.round(base));
  // random() ∈ [0,1) → 偏移 ∈ [-1,1)
  const offset = (random() * 2 - 1) * policy.jitterRatio;
  return Math.max(0, Math.round(base * (1 + offset)));
}

/** 一次重试尝试的观测事件（运行时据此打点/记日志）。 */
export interface RetryEvent {
  /** 第几次尝试失败（1 起）。 */
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  error: unknown;
}

/** 放弃重试的原因。 */
export type RetryGiveUpReason = "exhausted" | "fatal" | "deadline";

export interface RetryGiveUp {
  attempts: number;
  error: unknown;
  reason: RetryGiveUpReason;
}

export interface LlmRetryOptions {
  policy?: Partial<RetryPolicy> | null;
  /**
   * 墙钟截止（epoch ms）。`now() + delay > deadlineAt` 时不再重试——睡完
   * 大概率已被预算闸门判死，白等还白烧一次调用。
   */
  deadlineAt?: number | null;
  /** 注入时钟/随机源/sleep（测试用；生产用真实实现）。 */
  now?: () => number;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** 覆盖判据（默认 `isRetryableLlmError`）。 */
  shouldRetry?: (err: unknown) => boolean;
  onRetry?: (evt: RetryEvent) => void;
  onGiveUp?: (info: RetryGiveUp) => void;
}

const realSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 带分类重试地执行一次 LLM 调用。
 *
 * **只在抛出时重试**——此时还没有任何工具副作用，重发是安全的；而「模型
 * 返回了内容但不合法」属于协议问题，不在这里兜。
 *
 * 最终失败时**抛出最后一个原始错误**（不包装）：上游的失败原因（401 密钥
 * 失效 / 502 网关）是运维判读的第一手信息，包装会把它埋掉。
 */
export async function withLlmRetry<T>(
  call: () => Promise<T>,
  options: LlmRetryOptions = {},
): Promise<T> {
  const policy = normalizeRetryPolicy(options.policy);
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const sleep = options.sleep ?? realSleep;
  const shouldRetry = options.shouldRetry ?? isRetryableLlmError;

  let lastError: unknown;
  for (let attempt = 1; attempt <= policy.maxAttempts; attempt += 1) {
    try {
      return await call();
    } catch (err) {
      lastError = err;

      if (!shouldRetry(err)) {
        options.onGiveUp?.({ attempts: attempt, error: err, reason: "fatal" });
        throw err;
      }
      if (attempt >= policy.maxAttempts) {
        options.onGiveUp?.({
          attempts: attempt,
          error: err,
          reason: "exhausted",
        });
        throw err;
      }

      const delayMs = computeBackoffDelay(attempt - 1, policy, random);
      if (
        typeof options.deadlineAt === "number" &&
        now() + delayMs > options.deadlineAt
      ) {
        options.onGiveUp?.({
          attempts: attempt,
          error: err,
          reason: "deadline",
        });
        throw err;
      }

      options.onRetry?.({
        attempt,
        maxAttempts: policy.maxAttempts,
        delayMs,
        error: err,
      });
      if (delayMs > 0) await sleep(delayMs);
    }
  }

  // 不可达（循环内必 return 或 throw）；仅为类型收敛
  throw lastError;
}

// ── C5（Wave 32）：失败归因与自动续跑的**可读前缀** ─────────────────────────
//
// 为什么是「受控前缀」而不是给 `agent_steps` 加一列 `failureJson`：
// 这一段要回答的三个问题（试了几次 / 为什么放弃 / 续跑排在第几次）在失败发生
// **当场**就已经全部有了——缺的只是「把它变成客户端能读的事实」。加列要迁移 +
// 回填 + 新投影，而步骤正文本来就是客户端渲染的那一面：用**格式固定**的一个
// 前缀写进去，零迁移、零新表，详情 / 导出 / 桌面 / 管理面自动就带上了。
//
// 代价与纪律（三条，缺一条这个方案就是错的）：
//   ① **格式只有一个常量，不许两处各拼一遍**：下面的 `build*` / `parse*` 在同一
//      文件里互为逆运算，单测逐字钉住（`__tests__/agent-llm-retry-notice.spec.ts`）。
//      客户端不能 import 本模块（跨进程/跨包），它的解析器是**这份格式的镜像**，
//      由两侧同一组字面量用例锁住 —— 漂移会在测试里红，而不是在界面上静默失效。
//   ② **只解析这一个前缀**：`parse*` 以 `[` 开头**整串锚定**，正文里出现「模型
//      调用失败」字样但形态不同的自由文本一律返回 `null` ⇒ 客户端不许拿正则去猜
//      自由文本（那会把「唯一事实源」复制一份，并随文案漂移静默失效）。
//   ③ **attempt 允许缺席**：流式路径（`chatMultimodalStream`）根本不经过重试循环，
//      那里没有「尝试次数」可言。缺席就**不写** attempt 段，绝不写 `1/1` 假装
//      「策略只允许一次」—— 那是伪造事实，比缺字段更糟。
//
// 词表（`LLM_FAILURE_KINDS`）是**受控**的：分类器只会产出这些值，客户端据此渲染
// 人话（限流/超时/鉴权/…）。写进正文的是英文令牌而不是中文文案——中文文案属于
// 渲染层，改文案不该改历史事实（历史 step 永远是写入当时那个令牌）。

/** 失败分类受控词表（分类器只会产出这些值）。 */
export const LLM_FAILURE_KINDS = [
  "rate_limit",
  "timeout",
  "auth",
  "context_length",
  "bad_request",
  "server",
  "network",
  "canceled",
  "unknown",
] as const;

export type LlmFailureKind = (typeof LLM_FAILURE_KINDS)[number];

/** 令牌是否是受控词表内的一类（未知令牌按 `unknown` 渲染，绝不猜）。 */
export function isLlmFailureKind(v: unknown): v is LlmFailureKind {
  return (
    typeof v === "string" &&
    (LLM_FAILURE_KINDS as readonly string[]).includes(v)
  );
}

/**
 * 「上下文超长」的**窄**文案判据。
 *
 * 只认明确表达「窗口装不下」的短语：400 有几十种成因（参数错、schema 错、
 * 图片过大…），把它们一律叫 `context_length` 会让「该清历史」与「该改参数」
 * 两个方向相反的处置混成一句话。
 */
const CONTEXT_LENGTH_TEXT_RES: ReadonlyArray<RegExp> = [
  /context(?:_| )length/i,
  /maximum context/i,
  /prompt is too long/i,
  /too many tokens/i,
  /reduce the length/i,
];

/** 鉴权类文案兜底（没有状态码时才会走到）。 */
const AUTH_TEXT_RES: ReadonlyArray<RegExp> = [
  /invalid[_\s-]?api[_\s-]?key/i,
  /\bunauthori[sz]ed\b/i,
  /\bforbidden\b/i,
  /authenticat(?:e|ion) (?:failed|required)/i,
];

/**
 * 一次失败的**受控分类**（与 `isRetryableLlmError` 同一套读取器：状态码 → 错误码
 * → 文案，顺序固定，同一份错误永远得到同一个结论）。
 *
 * 与 `isRetryableLlmError` 的关系：那个回答「要不要再试一次」（二值），本函数
 * 回答「是哪一类失败」（可读归类）。两者**不是**同一判据——429 与 500 都可重试，
 * 但前者该限流退避、后者该查上游；401 都不可重试，但它是**配置错**，与 400 的
 * 「请求错」运维动作也不同。
 */
export function describeLlmErrorKind(err: unknown): LlmFailureKind {
  if (!err) return "unknown";

  const name = (err as { name?: unknown }).name;
  // 主动中止不是「失败」：调用方收手了，把它归成任何一类故障都会误导排查方向。
  if (name === "AbortError" || name === "CanceledError") return "canceled";

  const status = readStatus(err);
  const message = readMessage(err);
  if (status !== null) {
    if (status === 429) return "rate_limit";
    if (status === 401 || status === 403) return "auth";
    if (status === 408 || status === 425) return "timeout";
    if (status >= 500 && status <= 599) return "server";
    if (CONTEXT_LENGTH_TEXT_RES.some((re) => re.test(message))) {
      return "context_length";
    }
    if (status >= 400 && status <= 499) return "bad_request";
    return "unknown";
  }

  const code = readCode(err);
  if (code) {
    if (
      code === "ETIMEDOUT" ||
      code === "ESOCKETTIMEDOUT" ||
      code === "LLM_STREAM_IDLE_STALL"
    ) {
      return "timeout";
    }
    if (RETRYABLE_NET_CODES.has(code)) return "network";
  }

  if (/rate limit|too many requests/i.test(message)) return "rate_limit";
  if (CONTEXT_LENGTH_TEXT_RES.some((re) => re.test(message))) {
    return "context_length";
  }
  if (AUTH_TEXT_RES.some((re) => re.test(message))) return "auth";
  if (/\btimed out\b|\btimeout\b/i.test(message)) return "timeout";
  if (/bad gateway|service unavailable|gateway timeout/i.test(message)) {
    return "server";
  }
  if (/internal server error/i.test(message)) return "server";
  if (/socket hang up|connection reset|network error/i.test(message)) {
    return "network";
  }
  return "unknown";
}

/** 失败步骤的受控前缀开头。 */
export const LLM_FAILURE_STEP_HEAD = "[模型调用失败";
/** 自动续跑步骤的受控前缀。 */
export const AUTO_RESUME_STEP_HEAD = "[自动续跑] ";

/**
 * kind 令牌形状：受控词表之外的令牌也按这个形状读出来，但标 `kindRecognized=false`
 * （词表漂移必须可见，不许当成一条已知分类静默渲染）。
 */
const KIND_TOKEN_SOURCE = "([a-z_][a-z0-9_]{0,31})";

/**
 * 失败步骤前缀的解析结果（客户端据此渲染徽标；`detail` 是前缀之后的原文）。
 *
 * 这个形状与 `apps/executor-desktop/src/renderer/employee/session-step-notice.ts`
 * 的 `LlmFailureNotice` **逐字段同构**：两侧各有一份实现（跨包不能共享代码），
 * 由同一组字面量用例钉住。
 */
export interface LlmFailureStepNotice {
  /** 第几次尝试失败（1 起）；`null` = 写入侧不知道（流式路径无重试循环）。 */
  attempt: number | null;
  /** 策略允许的总尝试次数；与 `attempt` 同时缺席。 */
  maxAttempts: number | null;
  /** 受控分类；未知令牌收敛为 `unknown`（原令牌见 `rawKind`）。 */
  kind: LlmFailureKind;
  /** 正文里写的原令牌（与 `kind` 不同 ⇒ 词表漂移）。 */
  rawKind: string;
  kindRecognized: boolean;
  /** 前缀之后的原文（已去掉分隔空格；可能为空串）。 */
  detail: string;
}

/**
 * 失败步骤正文的**唯一**构造点。
 *
 * 形状：`[模型调用失败·attempt=3/3·kind=rate_limit] <原文>`
 *       attempt 缺席时：`[模型调用失败·kind=rate_limit] <原文>`
 *
 * attempt 只在**两段都合法**时才写：只写一个数字（例如 `attempt=3/?`）比不写
 * 更糟——读者会以为「总次数未知」，实际是我们自己的调用方没拿到策略值。
 */
export function buildLlmFailureStepContent(input: {
  attempt?: number | null;
  maxAttempts?: number | null;
  kind: unknown;
  detail?: string | null;
}): string {
  const attempt = toBoundedInt(input.attempt, 999);
  const maxAttempts = toBoundedInt(input.maxAttempts, 999);
  const kind: LlmFailureKind = isLlmFailureKind(input.kind)
    ? input.kind
    : "unknown";
  const detail = typeof input.detail === "string" ? input.detail : "";
  if (attempt === null || maxAttempts === null) {
    const head = `${LLM_FAILURE_STEP_HEAD}·kind=${kind}]`;
    return detail === "" ? head : `${head} ${detail}`;
  }
  const head = `${LLM_FAILURE_STEP_HEAD}·attempt=${attempt}/${maxAttempts}·kind=${kind}]`;
  return detail === "" ? head : `${head} ${detail}`;
}

/** `buildLlmFailureStepContent` 的逆运算（只认这一个前缀，自由文本一律 `null`）。 */
export function parseLlmFailureStepContent(
  content: unknown,
): LlmFailureStepNotice | null {
  if (typeof content !== "string") return null;
  const re = new RegExp(
    `^\\[模型调用失败(?:·attempt=(\\d{1,3})\\/(\\d{1,3}))?·kind=${KIND_TOKEN_SOURCE}\\](?: ([\\s\\S]*))?$`,
  );
  const m = re.exec(content);
  if (!m) return null;
  const attempt = m[1] ? Number(m[1]) : null;
  const maxAttempts = m[2] ? Number(m[2]) : null;
  // 次数边界是判据的一部分：「第 0 次尝试」与「第 4 次 / 共 3 次」都不可能来自
  // 本仓写入侧 ⇒ 出现它们说明有人在拼别的东西。宁可不渲染徽标，也不渲染一个
  // 读起来像事实的假数字。
  if (attempt !== null && (attempt < 1 || maxAttempts === null)) return null;
  if (maxAttempts !== null && maxAttempts < 1) return null;
  if (attempt !== null && maxAttempts !== null && attempt > maxAttempts) {
    return null;
  }
  const rawKind = m[3] as string;
  const recognized = isLlmFailureKind(rawKind);
  return {
    attempt,
    maxAttempts,
    kind: recognized ? (rawKind as LlmFailureKind) : "unknown",
    rawKind,
    kindRecognized: recognized,
    detail: m[4] ?? "",
  };
}

/**
 * 自动续跑步骤前缀的解析结果（与桌面侧 `AutoResumeNotice` 逐字段同构）。
 *
 * 为什么把「上次错因」也写在这一行：`[模型调用失败]` 那条已经写了 kind，但它在
 * **上一条**步骤里；客户端要回答「它现在为什么还没回话」必须两行拼一起，而拼接
 * 规则一旦散在两处就会漂移。写在同一行里，这条前言不自足的事实就变成自足的。
 */
export interface AutoResumeStepNotice {
  delaySeconds: number;
  retryNumber: number;
  previousKind: LlmFailureKind;
  rawPreviousKind: string;
  kindRecognized: boolean;
  detail: string;
}

/** 自动续跑步骤正文的**唯一**构造点。 */
export function buildAutoResumeStepContent(input: {
  delayMs: number;
  retryNumber: number;
  previousKind: unknown;
}): string {
  const ms = Number.isFinite(Number(input.delayMs))
    ? Math.max(0, Math.trunc(Number(input.delayMs)))
    : 0;
  // 秒是最小现实单位：60_000 → `60s`。文案是「大约什么时候」，不是精确时刻
  // （精确时刻在 job 的延迟与 `agent_sessions.waitingFor` 里）。
  const seconds = Math.round(ms / 1000);
  const retryNumber = toBoundedInt(input.retryNumber, 999) ?? 1;
  const previousKind: LlmFailureKind = isLlmFailureKind(input.previousKind)
    ? input.previousKind
    : "unknown";
  return `${AUTO_RESUME_STEP_HEAD}${seconds}s 后第 ${retryNumber} 次重试（上次：${previousKind}）`;
}

/** `buildAutoResumeStepContent` 的逆运算（只认这一个前缀）。 */
export function parseAutoResumeStepContent(
  content: unknown,
): AutoResumeStepNotice | null {
  if (typeof content !== "string") return null;
  const re = new RegExp(
    `^\\[自动续跑\\] (\\d{1,5})s 后第 (\\d{1,5}) 次重试（上次：${KIND_TOKEN_SOURCE}）(?: ([\\s\\S]*))?$`,
  );
  const m = re.exec(content);
  if (!m) return null;
  const rawKind = m[3] as string;
  const recognized = isLlmFailureKind(rawKind);
  return {
    delaySeconds: Number(m[1]),
    retryNumber: Number(m[2]),
    previousKind: recognized ? (rawKind as LlmFailureKind) : "unknown",
    rawPreviousKind: rawKind,
    kindRecognized: recognized,
    detail: m[4] ?? "",
  };
}

/**
 * 一次 LLM 调用的重试观测**盒子**（调用方创建、`callLlmWithRetry` 填入）。
 *
 * 为什么是盒子而不是给 `withLlmRetry` 加返回值：最终失败时它**抛出原始错误**，
 * 不包装是既有契约（401/502 的原话是运维判读的第一手事实）。要在 catch 里拿到
 * 尝试次数，只有三条路——改抛出契约（不可）、给错误对象挂属性（污染调用方的
 * 错误对象）、或由调用方传入一个可变盒子。盒子是唯一无副作用的那个，且天然按
 * 「这次调用」隔离（并发会话互不串号）。
 */
export interface LlmAttemptInfo {
  /** 实际尝试次数（1 起；1 = 首次即放弃）。 */
  attempt: number;
  maxAttempts: number;
  giveUp: RetryGiveUpReason;
  kind: LlmFailureKind;
}

export interface LlmAttemptBox {
  info: LlmAttemptInfo | null;
}

export function createLlmAttemptBox(): LlmAttemptBox {
  return { info: null };
}

/** 有限正整数收敛（超界/非数 ⇒ `null`，绝不四舍五入成一个假数字）。 */
function toBoundedInt(v: unknown, max: number): number | null {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const i = Math.trunc(n);
  return i >= 1 && i <= max ? i : null;
}
