/**
 * C5（Wave 32）：**步骤正文里的受控前缀** → 结构化通知（纯函数，无 IO）。
 *
 * ## 为什么需要这一层
 * 服务端把「试了几次 / 哪一类失败 / 几秒后自动再试」写进了失败步骤的正文：
 * `[模型调用失败·attempt=3/3·kind=rate_limit] 原文`、
 * `[自动续跑] 60s 后第 1 次重试（上次：rate_limit）`。桌面如果只把这行当普通
 * assistant 说话渲染，员工看到的还是「它失败了」——三条信息全在字面里，却读不出来。
 *
 * ## 纪律：只解析**这一个**受控前缀
 * 这两个解析器都以 `[` 开头**整串锚定**（`^…$`）。正文里出现「模型调用失败」字样、
 * 但形态不同的自由文本一律返回 `null` —— 由调用方按原文渲染。
 * **不要**把它改成宽松的 `includes` / 前缀搜索：那等于让客户端用正则解析自由文本，
 * 会把「唯一事实源」复制到渲染层，并且随服务端文案漂移**静默**失效（解析不到时
 * 界面只是少了个徽标，没有任何告警）。
 *
 * ## 与服务端的关系（跨包不能共享代码）
 * 本文件是 `apps/admin-api/src/modules/agent/runtime/agent-llm-retry.ts` 里
 * `parseLlmFailureStepContent` / `parseAutoResumeStepContent` 的**镜像**：字段同构、
 * 词表同源、边界同口径。两侧用**同一组字面量用例**钉住（服务端
 * `agent-llm-retry-notice.spec.ts`、桌面 `session-step-notice.selftest.mjs`），
 * 任何一侧漂移都会在测试里红。
 */

// 文案映射（`employee.retry.*`）：令牌 → 人话在这一层做，组件只渲染结果。
import { tEmployee, tRetryKind } from './texts';

/** 失败步骤前缀（与服务端 `LLM_FAILURE_STEP_HEAD` 同字面量）。 */
export const LLM_FAILURE_STEP_HEAD = '[模型调用失败';
/** 自动续跑步骤前缀（与服务端 `AUTO_RESUME_STEP_HEAD` 同字面量）。 */
export const AUTO_RESUME_STEP_HEAD = '[自动续跑] ';

/**
 * 失败分类受控词表（与服务端 `LLM_FAILURE_KINDS` 逐项一致）。
 *
 * 令牌是**英文**的：中文文案属于渲染层，改文案不该改历史事实。词表外的令牌
 * （将来服务端新增一类）一律按 `unknown` 渲染并保留原令牌 —— 少一个徽标比
 * 显示一句编造的归因好。
 */
export const CLIENT_LLM_FAILURE_KINDS = [
  'rate_limit',
  'timeout',
  'auth',
  'context_length',
  'bad_request',
  'server',
  'network',
  'canceled',
  'unknown',
] as const;

export type ClientLlmFailureKind = (typeof CLIENT_LLM_FAILURE_KINDS)[number];

/** 令牌是否在受控词表内。 */
export function isClientLlmFailureKind(v: unknown): v is ClientLlmFailureKind {
  return typeof v === 'string' && (CLIENT_LLM_FAILURE_KINDS as readonly string[]).includes(v);
}

/** 失败步骤的解析结果（与服务端 `LlmFailureStepNotice` 逐字段同构）。 */
export interface LlmFailureNotice {
  /** 第几次尝试失败（1 起）；`null` = 写入侧不知道（流式路径无重试循环）。 */
  attempt: number | null;
  /** 策略允许的总尝试次数；与 `attempt` 同时缺席。 */
  maxAttempts: number | null;
  /** 受控分类；词表外令牌收敛为 `unknown`。 */
  kind: ClientLlmFailureKind;
  /** 正文里写的原令牌。 */
  rawKind: string;
  /** `rawKind` 是否在词表内（false = 服务端词表漂移，按未知渲染）。 */
  kindRecognized: boolean;
  /** 前缀之后的原文（已去掉分隔空格；可能为空串）。 */
  detail: string;
}

/** 自动续跑步骤的解析结果。 */
export interface AutoResumeNotice {
  delaySeconds: number;
  retryNumber: number;
  previousKind: ClientLlmFailureKind;
  rawPreviousKind: string;
  kindRecognized: boolean;
  detail: string;
}

export type SessionStepNotice =
  | ({ type: 'llm_failure' } & LlmFailureNotice)
  | ({ type: 'auto_resume' } & AutoResumeNotice);

const KIND_TOKEN_SOURCE = '([a-z_][a-z0-9_]{0,31})';

const LLM_FAILURE_STEP_RE = new RegExp(
  `^\\[模型调用失败(?:·attempt=(\\d{1,3})\\/(\\d{1,3}))?·kind=${KIND_TOKEN_SOURCE}\\](?: ([\\s\\S]*))?$`,
);

const AUTO_RESUME_STEP_RE = new RegExp(
  `^\\[自动续跑\\] (\\d{1,5})s 后第 (\\d{1,5}) 次重试（上次：${KIND_TOKEN_SOURCE}）(?: ([\\s\\S]*))?$`,
);

/** 失败步骤前缀解析（形态不符 ⇒ `null`，绝不「尽力猜」）。 */
export function parseLlmFailureNotice(content: unknown): LlmFailureNotice | null {
  if (typeof content !== 'string') return null;
  const m = LLM_FAILURE_STEP_RE.exec(content);
  if (!m) return null;
  const attempt = m[1] ? Number(m[1]) : null;
  const maxAttempts = m[2] ? Number(m[2]) : null;
  // 次数边界同服务端：「第 0 次尝试」与「第 4 次 / 共 3 次」不可能来自本仓写入侧，
  // 出现它们说明有人在拼别的东西 ⇒ 宁可不渲染徽标，也不渲染一个像事实的假数字。
  if (attempt !== null && (attempt < 1 || maxAttempts === null)) return null;
  if (maxAttempts !== null && maxAttempts < 1) return null;
  if (attempt !== null && maxAttempts !== null && attempt > maxAttempts) return null;
  const rawKind = m[3] as string;
  const recognized = isClientLlmFailureKind(rawKind);
  return {
    attempt,
    maxAttempts,
    kind: recognized ? (rawKind as ClientLlmFailureKind) : 'unknown',
    rawKind,
    kindRecognized: recognized,
    detail: m[4] ?? '',
  };
}

/** 自动续跑步骤前缀解析（形态不符 ⇒ `null`）。 */
export function parseAutoResumeNotice(content: unknown): AutoResumeNotice | null {
  if (typeof content !== 'string') return null;
  const m = AUTO_RESUME_STEP_RE.exec(content);
  if (!m) return null;
  const rawKind = m[3] as string;
  const recognized = isClientLlmFailureKind(rawKind);
  return {
    delaySeconds: Number(m[1]),
    retryNumber: Number(m[2]),
    previousKind: recognized ? (rawKind as ClientLlmFailureKind) : 'unknown',
    rawPreviousKind: rawKind,
    kindRecognized: recognized,
    detail: m[4] ?? '',
  };
}

/**
 * 一次步骤正文 → 通知（两条受控前缀，二选一；都不匹配 ⇒ `null`）。
 *
 * 顺序固定：先试失败前缀（更长、更具体），再试续跑前缀。两者的开头字面量互不为
 * 前缀（`[模型调用失败` vs `[自动续跑] `），所以顺序其实不影响结果，写死只是为了让
 * 「新增第三种前缀」时有明确的插入点。
 */
export function parseSessionStepNotice(content: unknown): SessionStepNotice | null {
  const failure = parseLlmFailureNotice(content);
  if (failure) return { type: 'llm_failure', ...failure };
  const resume = parseAutoResumeNotice(content);
  if (resume) return { type: 'auto_resume', ...resume };
  return null;
}

/**
 * 渲染用正文：命中受控前缀时**剥掉**前缀（信息已变成徽标），未命中时**原样**返回。
 *
 * 剥前缀而不是把整行原样显示，是为了避免同一句话在界面上出现两遍
 * （徽标一次、正文一次），且避免把 `·attempt=3/3` 这种结构暴露给最终读者。
 */
export function stepNoticeBody(content: string, notice: SessionStepNotice | null): string {
  if (!notice) return content;
  // detail 是前缀之后的那一段（可能为空）；为空时返回空串（调用方据此不渲染气泡）。
  return notice.detail;
}

/**
 * 通知 → 渲染用三件套（徽标 / 副标题 / 正文）。
 *
 * 放在这里而不是组件里，是为了让「前缀 → 人话」这条映射可被 selftest 逐值钉住
 * （组件只能靠渲染快照，测不出「未知令牌落成什么文案」）。
 *
 * 语义两条：
 *  · **failure**：徽标=「模型调用失败」，副标题=「第 a/b 次尝试后放弃」（次数未知
 *    时**不**编一个 1/1，而是明说未知），正文=前缀之后的原文。
 *  · **auto_resume**：徽标=「即将自动重试」，副标题=「N 秒后第 k 次（上次：kind）」，
 *    正文=空（这行本身没有别的信息，不需要再渲染一个空气泡）。
 */
export interface StepNoticeView {
  badge: string;
  subtitle: string | null;
  body: string;
  tone: 'danger' | 'warning';
}

export function stepNoticeView(notice: SessionStepNotice): StepNoticeView {
  if (notice.type === 'llm_failure') {
    const attempts =
      notice.attempt !== null && notice.maxAttempts !== null
        ? tEmployee('employee.retry.attempt', notice.attempt, notice.maxAttempts)
        : tEmployee('employee.retry.attemptUnknown');
    return {
      badge: tEmployee('employee.retry.failure'),
      subtitle: `${attempts} · ${tRetryKind(notice.kind)}`,
      body: notice.detail,
      tone: 'danger',
    };
  }
  return {
    badge: tEmployee('employee.retry.autoResume'),
    subtitle: tEmployee(
      'employee.retry.autoResumeDetail',
      notice.delaySeconds,
      notice.retryNumber,
      tRetryKind(notice.previousKind),
    ),
    body: notice.detail,
    tone: 'warning',
  };
}
