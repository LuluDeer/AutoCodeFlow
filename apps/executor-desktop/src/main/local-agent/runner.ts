/** ALLOW: C-CORE 正文注入：usage 抽取按 preflight/plan/trial/diagnose/verify 窗口落步，runLocalSessionInternal 323 行；与既有 trial/diff 仲裁同源，暂不拆分以免改变执行语义。 */
/**
 * 离线本地 Agent 循环：复用 agent/runtime 的 buildLoopHandlers + agent/loop 的闸门，
 * 但不触碰任何中台实体（SOP 由用户 goal 现构，权限取本机最保守可执行档）。
 *
 * 审批语义：默认每次试跑前请求 LocalApproval；pending 时 runAgentLoop 的 trialRun
 * handler 挂起，decide('grant') 后恢复，decide('deny') 收敛为 failed，cancel 走 AbortSignal。
 */
import { createHash, randomUUID } from 'node:crypto';
import type {
  LocalApproval,
  LocalApprovalRule,
  LocalSession,
  LocalSessionStatus,
  LocalStep,
  LocalStepUsage,
  LocalFailure,
  LocalFailureCode,
  LocalFailureStage,
  SessionPermissionMode,
} from './types';
import { LocalSessionStore } from './session-store';
import {
  LOCAL_APPROVAL_OPTION_IDS,
  deriveApprovalArgsDigest,
  deriveApprovalPolicyFingerprint,
  deriveApprovalRuleFingerprint,
  normalizeAffectedPaths,
} from './approval-facts';
import {
  buildConclusion,
  captureWrittenFiles,
  type ConclusionContent,
  type ConclusionStatus,
} from './conclusion';
import {
  buildLoopHandlers,
  extractJsonObject,
  type LlmClient,
  type SopPayload,
} from '../agent/runtime';
import { runAgentLoop, type LoopHandlers, type TrialOutcome } from '../agent/loop';
import { resolveLocalPermissions } from '../agent/permission-profile';
import {
  collectEnvironmentReport,
  type EnvironmentReport,
} from '../agent/perception';
import { listWorkspaceFiles } from './workspace';
import {
  LOCAL_TOOL_PREFLIGHT,
  PREFLIGHT_TAG,
  runPreflight,
  type PreflightEditApprovalArgs,
} from './tool-preflight';
import {
  assertActionWithinLocalPlanScope,
  computeLocalPlanDigest,
  LocalPlanScopeError,
  parseLocalPlanStepsFromMarkdown,
  type LocalPlanApprovalGrant,
} from './local-plan-exit';
import {
  createWorkspaceHooksRuntime,
  type LocalHookNotice,
  type LocalSessionStopStatus,
  type WorkspaceHooksRuntime,
} from './local-hooks-engine';
import {
  DEFAULT_SKILL_TARGET,
  SKILL_GUIDANCE_TAG,
  buildSkillGuidance,
} from './skill-guidance';

export type LocalRunnerEventType = 'step' | 'status' | 'approval' | 'error' | 'done';
export type LocalApprovalDecision = 'granted' | 'denied';

/** 工具步骤的统一标识：审批规则与 UI 徽章都按这个 tool 字段匹配。 */
export const LOCAL_TOOL_TRIAL = 'local.trialRun';

/**
 * step 事件合并窗口：每步 persist 都把整份 session 经 IPC 广播出去是 O(N²) 的另一半。
 * 一个窗口内只保留最新快照；非 step 事件与运行退出前同步 flush，状态迁移/终态不合并。
 */
export const STEP_EVENT_COALESCE_MS = 50;

/** step 事件默认调度：定时器不必阻止进程退出；flush 时取消未触发的定时器。 */
function scheduleStepFlush(fn: () => void, ms: number): { cancel: () => void } {
  const timer = setTimeout(fn, ms);
  (timer as { unref?: () => void }).unref?.();
  return { cancel: () => clearTimeout(timer) };
}

/**
 * step 事件合并器：窗口内只保留最新快照，定时器到点或显式 flush 时派发一次。
 * 调度函数可注入，自检用假定时器断言合并/刷新，不依赖真实时钟。
 */
export function createStepEventCoalescer(
  dispatch: (session: LocalSession) => void,
  windowMs: number = STEP_EVENT_COALESCE_MS,
  schedule: (fn: () => void, ms: number) => { cancel: () => void } = scheduleStepFlush,
): { push: (session: LocalSession) => void; flush: () => void } {
  let pending: LocalSession | null = null;
  let handle: { cancel: () => void } | null = null;
  const flush = (): void => {
    if (handle) { handle.cancel(); handle = null; }
    if (!pending) return;
    const next = pending;
    pending = null;
    dispatch(next);
  };
  const push = (session: LocalSession): void => {
    pending = session;
    if (handle) return;
    handle = schedule(() => {
      handle = null;
      flush();
    }, windowMs);
  };
  return { push, flush };
}

const TOOL_SECRET_RE = /(sk-|ghp_|github_pat_|eyJ)[A-Za-z0-9._~+/=-]{8,}/gi;
const TOOL_FIELD_RE = /\b(Bearer|api[_-]?key|token|secret|password|authorization|credential|path|file|workspace|cwd)\s*[:=]?\s*[^\s,;}]+/gi;

/** 工具 input/output 入 step 前的脱敏：令牌/键值/绝对路径一律抹掉。 */
export function sanitizeToolText(value: unknown, max = 2_000): string {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .replace(TOOL_SECRET_RE, '[redacted]')
    .replace(TOOL_FIELD_RE, '$1=[redacted]')
    .split(/(\s+)/)
    .map((part) => {
      if (part.startsWith('/') || part.startsWith('\\\\')) return '[path]';
      if (part.length >= 3 && part[1] === ':' && (part[2] === '/' || part[2] === '\\')) return '[path]';
      return part;
    })
    .join('');
  return cleaned.slice(0, max);
}

/**
 * 写冲突仲裁：预检 edit 已直接写盘的文件，plan 的 files 数组不得整文件覆盖。
 * candidate 非 JSON（纯文本方案）原样返回，不破坏既有路径。
 */
export function arbitrateEditedFiles(candidate: string, editedPaths: string[]): string {
  if (typeof candidate !== 'string' || !Array.isArray(editedPaths) || editedPaths.length === 0) {
    return candidate;
  }
  const edited = new Set(editedPaths.filter((p): p is string => typeof p === 'string'));
  if (edited.size === 0) return candidate;
  const obj = extractJsonObject(candidate);
  if (!obj || !Array.isArray(obj.files)) return candidate;
  const kept = obj.files.filter((f) => {
    if (!f || typeof f !== 'object') return true;
    const rec = f as Record<string, unknown>;
    return typeof rec.path !== 'string' || !edited.has(rec.path);
  });
  if (kept.length === obj.files.length) return candidate;
  return JSON.stringify({ ...obj, files: kept });
}

export interface LocalRunnerHooks {
  onEvent?: (type: LocalRunnerEventType, session: LocalSession) => void;
}

interface PendingApproval {
  resolve: (decision: LocalApprovalDecision) => void;
}

/** 跨 run 存活的审批门：service 用同一实例接 decideApproval / cancel。 */
export class LocalApprovalGate {
  private readonly pending = new Map<string, PendingApproval>();

  private static key(sessionId: string, key: string): string {
    return `${sessionId}\u0000${key}`;
  }

  request(
    sessionId: string,
    key: string,
    onPending: (approval: LocalApproval) => void,
    tool?: string,
  ): Promise<LocalApprovalDecision> {
    const mapKey = LocalApprovalGate.key(sessionId, key);
    const existing = this.pending.get(mapKey);
    if (existing) {
      return new Promise((resolve) => {
        const original = existing.resolve;
        existing.resolve = (d) => { original(d); resolve(d); };
      });
    }
    let resolve!: (decision: LocalApprovalDecision) => void;
    const promise = new Promise<LocalApprovalDecision>((r) => { resolve = r; });
    this.pending.set(mapKey, { resolve: (d) => {
      this.pending.delete(mapKey);
      resolve(d);
    } });
    onPending({
      key,
      title: '执行本地代码前确认',
      detail: '本地 Agent 已产出候选实现，是否允许在工作区内沙箱试跑？',
      createdAt: new Date().toISOString(),
      status: 'pending',
      ...(tool ? { tool } : {}),
      optionIds: [...LOCAL_APPROVAL_OPTION_IDS],
    });
    return promise;
  }

  decide(sessionId: string, key: string, decision: LocalApprovalDecision): boolean {
    const p = this.pending.get(LocalApprovalGate.key(sessionId, key));
    if (!p) return false;
    p.resolve(decision);
    return true;
  }

  cancelAll(sessionId: string): void {
    const prefix = `${sessionId}\u0000`;
    for (const [mapKey, p] of [...this.pending]) {
      if (mapKey.startsWith(prefix)) {
        this.pending.delete(mapKey);
        p.resolve('denied');
      }
    }
  }

  hasPending(sessionId: string, key?: string): boolean {
    if (key) return this.pending.has(LocalApprovalGate.key(sessionId, key));
    const prefix = `${sessionId}\u0000`;
    return [...this.pending.keys()].some((k) => k.startsWith(prefix));
  }
}

class AbortError extends Error {
  constructor() {
    super('用户取消');
    this.name = 'AbortError';
  }
}

/** 固定可行动短句：码决定文案，绝不把原始错误正文（含 token/URL/路径）拼进 hint。 */
export const LOCAL_FAILURE_HINTS: Record<LocalFailureCode, string> = {
  llm_unauthorized: '密钥无效，去配置模型',
  llm_unreachable: '模型服务不可达，检查连接后重试',
  approval_denied: '审批被拒绝，可重新发起',
  aborted: '已取消，可重新发起',
  tool_failed: '试跑失败，检查方案后重新发起',
  executor_restart: '执行器已重启，请重新发起',
  unknown: '任务失败，查看原因后重新发起',
};

/**
 * R29：同码不同因的固定短句（超时/限流/403/空响应/响应格式）。
 * 只按分类结果选句，绝不把原始错误正文拼进来（token/URL/路径不进 hint）。
 */
const LOCAL_FAILURE_DETAIL_HINTS = {
  timeout: '模型响应超时，检查连接后重试',
  rateLimited: '模型服务限流，请稍后重试',
  forbidden: '模型服务拒绝访问，请检查凭据和访问权限',
  emptyResponse: '模型返回内容为空，请重试或更换模型',
  badFormat: '模型响应格式异常，请重试或更换模型',
  badRequest: '模型请求被拒绝，请检查模型名称与参数配置',
  providerConfig: '模型配置有误，请检查 API Key、API 格式与 Base URL 后重新发起',
} as const;

/**
 * 显式 HTTP 状态码：只认 `status=NNN` / `statusCode=NNN` / `HTTP NNN`，
 * 不认裸数字（`max_tokens must be <= 500` 里的 500 不是 5xx）。
 */
function explicitHttpStatus(text: string): number | undefined {
  const m = /\bstatus(?:[ _-]?code)?\s*[=:]\s*(\d{3})\b/i.exec(text)
    ?? /\bHTTP(?:\/[\d.]+)?\s+(\d{3})\b/i.exec(text);
  if (!m) return undefined;
  const status = Number(m[1]);
  return status >= 100 && status <= 599 ? status : undefined;
}

const TIMEOUT_TEXT_RE =
  /超时|timed?\s*out|timeout|ETIMEDOUT|ESOCKETTIMEDOUT|request total duration exceeded/i;
const RATE_LIMIT_TEXT_RE = /\b429\b|too many requests|rate[ _-]?limit|限流|请求过于频繁/i;
const UNAUTHORIZED_TEXT_RE =
  /\b401\b|unauthorized|密钥无效|invalid[_-]?api[_-]?key|incorrect api key/i;
const FORBIDDEN_TEXT_RE = /\b403\b|forbidden/i;
const EMPTY_RESPONSE_TEXT_RE =
  /返回内容为空|未返回内容|空响应|返回空候选|empty (?:content|response)/i;
const BAD_FORMAT_TEXT_RE =
  /不是合法\s*JSON|非法\s*JSON|invalid\s+JSON|unexpected token|非\s*chat\.completions|响应格式|输出格式(?:错|异常)/i;
/**
 * 只认真正的审批拒绝文案（用户拒绝执行试跑 / 审批被拒绝 / approval denied）。
 * 不再用裸「拒绝」：provider 的 apiFormat fail-closed 文案（已拒绝发送）、
 * 需要 API Key 的配置错误、连接被拒绝等也含「拒绝」，但都不是审批。
 */
const APPROVAL_DENIED_TEXT_RE =
  /用户拒绝(?:执行试跑)?|审批.{0,2}拒绝|拒绝(?:执行)?试跑|approval[ _-]?denied/i;
/**
 * provider 配置错误（不是审批）：apiFormat 不支持、认证类 header 写入闸、
 * 需要重新输入/检查 API Key、本地模型未配置等。这些应引导去配置模型。
 */
const PROVIDER_CONFIG_ERROR_RE =
  /不支持[^，。;；\n]{0,12}apiFormat|apiFormat[^，。;；\n]{0,12}不支持|apiFormat=|API\s*格式改为|API Key\s*字段|(?:配置|设置|填写|输入|提供|检查|重新输入|需要|未配置|缺少|必填|不能为空)[^，。;；\n]{0,14}API\s*Key|API\s*Key[^，。;；\n]{0,8}(?:必填|为必填|是必需|不能为空|不得为空|未配置|缺失|无效)|requires?\s+(?:an?\s+)?API\s*key|API\s*key\s+(?:is\s+)?(?:required|missing)|missing\s+API\s*key|apiKeyEnc\s*(?:必须|类型非法)|请先配置本地模型|provider\s+baseUrl\s*非法|provider\s*id\s*\/\s*kind\s*非法|baseUrl\s*\/\s*model\s*必填/i;

/** 失败阶段从最后一条有信息量的步骤反推；结论步不算，缺步骤回落 run。 */
export function stageFromSteps(steps: readonly LocalStep[] = []): LocalFailureStage {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (!step || step.kind === 'assistant') continue;
    if (step.kind === 'trial' || (step.kind === 'tool' && step.toolName === LOCAL_TOOL_TRIAL)) return 'trial';
    if (step.kind === 'verify') return 'verify';
    if (step.kind === 'plan') return 'plan';
    if (step.kind === 'tool' && step.toolName === LOCAL_TOOL_PREFLIGHT) return 'preflight';
    if (step.kind === 'tool') return 'trial';
  }
  return 'run';
}

export interface FailureClassifyInput {
  signal?: AbortSignal;
  steps?: readonly LocalStep[];
  cancelled?: boolean;
}

/** 稳定失败分类：只看错误正文里的状态码/固定词，产物里不含任何原始正文。 */
export function classifyLocalFailure(err: unknown, input: FailureClassifyInput = {}): LocalFailure {
  const text = err instanceof Error ? err.message : String(err);
  const steps = Array.isArray(input.steps) ? input.steps : [];
  const lastSeq = steps.reduce((max, step) => (
    typeof step?.seq === 'number' && Number.isFinite(step.seq) ? Math.max(max, step.seq) : max
  ), 0);
  const base: Pick<LocalFailure, 'stage' | 'stepSeq'> = {
    stage: stageFromSteps(steps),
    ...(lastSeq > 0 ? { stepSeq: lastSeq } : {}),
  };
  const status = explicitHttpStatus(text);
  // 「试跑超时」是工具失败，不是模型链路超时；避免中文超时词把它抢走。
  const timedOut = TIMEOUT_TEXT_RE.test(text) && !/试跑|sandbox/i.test(text);
  // 用户取消优先：显式取消信号/取消态/AbortError，或无超时语义的 aborted 文案。
  // fetch 超时也会抛 "operation was aborted due to timeout"，不能误判成取消。
  const userCancelled = /用户取消/.test(text);
  const aborted = input.cancelled === true || input.signal?.aborted === true ||
    err instanceof AbortError || userCancelled || (!timedOut && /aborted/i.test(text));
  if (aborted) return { ...base, code: 'aborted', retryable: true, hint: LOCAL_FAILURE_HINTS.aborted };
  // 显式状态码先于文案：错误正文夹带模型返回的任意文字（可能含「拒绝」），
  // 状态码比文案可信。
  if (status === 401) {
    return { ...base, code: 'llm_unauthorized', retryable: false, hint: LOCAL_FAILURE_HINTS.llm_unauthorized };
  }
  if (status === 403) {
    return { ...base, code: 'llm_unauthorized', retryable: false, hint: LOCAL_FAILURE_DETAIL_HINTS.forbidden };
  }
  if (status === 429) {
    // types/renderer 尚未有 llm_rate_limited；复用既有的模型链路瞬态码，靠 hint 说清限流。
    return { ...base, code: 'llm_unreachable', retryable: true, hint: LOCAL_FAILURE_DETAIL_HINTS.rateLimited };
  }
  if (status === 408) {
    return { ...base, code: 'llm_unreachable', retryable: true, hint: LOCAL_FAILURE_DETAIL_HINTS.timeout };
  }
  if (status !== undefined && (status >= 500 || status === 425)) {
    return { ...base, code: 'llm_unreachable', retryable: true, hint: LOCAL_FAILURE_HINTS.llm_unreachable };
  }
  if (status !== undefined && status >= 400) {
    // 其它 4xx 是确定性请求错误：不要重试，也不要误导去查密钥。
    return { ...base, code: 'unknown', retryable: false, hint: LOCAL_FAILURE_DETAIL_HINTS.badRequest };
  }
  // 真审批拒绝（窄文案）优先于 provider 配置错误：真拒绝仍是 approval_denied。
  if (APPROVAL_DENIED_TEXT_RE.test(text)) {
    return { ...base, code: 'approval_denied', stage: 'trial', retryable: true, hint: LOCAL_FAILURE_HINTS.approval_denied };
  }
  // provider 配置错误（apiFormat 不支持 / 需要 API Key 等）：文案里可能有「拒绝」，
  // 但处置是去配置模型，不能显示成「审批被拒绝」。
  if (PROVIDER_CONFIG_ERROR_RE.test(text)) {
    return { ...base, code: 'llm_unauthorized', retryable: false, hint: LOCAL_FAILURE_DETAIL_HINTS.providerConfig };
  }
  if (UNAUTHORIZED_TEXT_RE.test(text)) {
    return { ...base, code: 'llm_unauthorized', retryable: false, hint: LOCAL_FAILURE_HINTS.llm_unauthorized };
  }
  if (FORBIDDEN_TEXT_RE.test(text)) {
    return { ...base, code: 'llm_unauthorized', retryable: false, hint: LOCAL_FAILURE_DETAIL_HINTS.forbidden };
  }
  if (RATE_LIMIT_TEXT_RE.test(text)) {
    return { ...base, code: 'llm_unreachable', retryable: true, hint: LOCAL_FAILURE_DETAIL_HINTS.rateLimited };
  }
  if (timedOut) {
    return { ...base, code: 'llm_unreachable', retryable: true, hint: LOCAL_FAILURE_DETAIL_HINTS.timeout };
  }
  if (/ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|unreachable|未连接|连接被拒绝|status=5\d\d|network/i.test(text)) {
    return { ...base, code: 'llm_unreachable', retryable: true, hint: LOCAL_FAILURE_HINTS.llm_unreachable };
  }
  if (/重启|中断|restart|interrupt/i.test(text)) {
    return { ...base, code: 'executor_restart', retryable: true, hint: LOCAL_FAILURE_HINTS.executor_restart };
  }
  // 权限档位拒绝执行：给「去配置」可执行出口，不把用户送进必然复现的重新发起。
  if (/codeExecution\s*=\s*off|权限档位|权限.*不允许|permission[ _-]?denied.*(?:exec|trial|run)/i.test(text)) {
    return {
      ...base, code: 'tool_failed', retryable: false,
      hint: '当前权限不允许执行，请在配置中启用沙箱执行后重新发起',
    };
  }
  // 工作区写入失败：本页无法自动重选目录，在 hint 里明确下一步，CTA 保持重新发起。
  if (/(?:工作区|workspace).*(?:不可写|只读|read-only)|EACCES|EPERM|permission denied/i.test(text)) {
    return {
      ...base, code: 'tool_failed', retryable: true,
      hint: '工作区不可写，请调整目录权限或重新选择工作区后重新发起',
    };
  }
  if (EMPTY_RESPONSE_TEXT_RE.test(text)) {
    return { ...base, code: 'unknown', retryable: true, hint: LOCAL_FAILURE_DETAIL_HINTS.emptyResponse };
  }
  if (BAD_FORMAT_TEXT_RE.test(text)) {
    return { ...base, code: 'unknown', retryable: true, hint: LOCAL_FAILURE_DETAIL_HINTS.badFormat };
  }
  if (/试跑|sandbox|exit code|工具失败|tool_failed/i.test(text)) {
    return { ...base, code: 'tool_failed', stage: 'trial', retryable: true, hint: LOCAL_FAILURE_HINTS.tool_failed };
  }
  return { ...base, code: 'unknown', retryable: true, hint: LOCAL_FAILURE_HINTS.unknown };
}

const activeRuns = new Set<string>();

export function isLocalRunActive(sessionId: string): boolean {
  return activeRuns.has(sessionId);
}

export interface LocalRunDeps {
  store: LocalSessionStore;
  llm: LlmClient;
  signal?: AbortSignal;
  hooks?: LocalRunnerHooks;
  gate?: LocalApprovalGate;
  /** 默认 true：试跑前必须有一次显式审批。selftest 可关掉以跑无中断 happy path。 */
  approvalRequired?: boolean;
  /** 配置里的 agentPermissionProfile；缺省用 standard（沙箱进程 + 无 host/browser/GUI）。 */
  permissionProfile?: string;
  environment?: EnvironmentReport;
  collectEnvironment?: () => Promise<EnvironmentReport>;
  sop?: SopPayload;
  injectedMessages?: string[];
  now?: () => string;
  /** 本轮运行世代；persist 前 CAS 校验，取消后旧 run 的终态写入会被丢弃。 */
  runEpoch?: number;
}

export interface LocalRunHandle {
  injectMessage: (message: string) => void;
  done: Promise<LocalSession>;
}

function nowIso(): string {
  return new Date().toISOString();
}

function appendStep(session: LocalSession, step: Omit<LocalStep, 'seq' | 'timestamp'>, timestamp: string): void {
  const seq = session.steps.reduce((max, s) => Math.max(max, s.seq), 0) + 1;
  session.steps.push({ ...step, seq, timestamp, stepId: randomUUID() });
}

/** 终态结论：旧结论先清掉（重跑不重复追加），新结论恒在 steps 末尾。 */
function appendConclusion(
  session: LocalSession,
  content: ConclusionContent,
  timestamp: string,
  writtenFiles: readonly string[] = [],
): void {
  for (let i = session.steps.length - 1; i >= 0; i -= 1) {
    if (session.steps[i].kind === 'assistant') session.steps.splice(i, 1);
  }
  const files = [...new Set(writtenFiles.map((file) => file.trim()).filter(Boolean))].slice(0, 24);
  appendStep(session, {
    kind: 'assistant',
    summary: content.summary,
    detail: content.detail,
    ...(files.length > 0 ? { writtenFiles: files } : {}),
  }, timestamp);
}

/** 终态一步收口：用当前落盘会话的事实归纳结论并追加，避免把逻辑塞回长函数。 */
function writeConclusion(
  session: LocalSession,
  status: ConclusionStatus,
  error: string | undefined,
  writtenFiles: readonly string[],
  timestamp: string,
): void {
  const content = buildConclusion({
    goal: session.goal, status, error, steps: session.steps, files: writtenFiles,
  });
  appendConclusion(session, content, timestamp, writtenFiles);
}

/** 用户 goal → 最小 SopPayload（非 command acceptance 让 verify 只做逻辑自检，不跑外部命令）。 */
export function buildLocalSop(session: LocalSession, extraMessages: string[] = []): SopPayload {
  const hash = createHash('sha256').update(session.goal).digest('hex').slice(0, 16);
  const messages = [...session.steps
    .filter((s) => s.kind === 'user')
    .map((s) => s.detail ?? s.summary)
    .filter((t) => t && t !== session.goal)
    .slice(-10), ...extraMessages].filter(Boolean);
  const body = [
    '# 本地目标',
    session.goal,
    messages.length ? `\n## 用户追加消息\n${messages.map((m, i) => `${i + 1}. ${m}`).join('\n')}` : '',
    '',
    '## 验收',
    '产出满足用户目标的实现或说明；工作区内的文件即交付物。',
  ].filter(Boolean).join('\n');
  return {
    slug: `local-${session.id.slice(0, 8)}`,
    title: session.title || session.goal.slice(0, 80),
    version: '1.0.0',
    contentHash: hash,
    frontMatter: {
      capabilities: ['filesystem'],
      constraints: {},
      acceptance: [{ kind: 'manual', description: '满足用户目标' }],
      clarification: { maxRounds: 0 },
    },
    bodyMarkdown: body,
  };
}

function eventStepKind(type: string): LocalStep['kind'] {
  switch (type) {
    case 'file': case 'screenshot': return 'file';
    case 'browser': case 'gui': return 'tool';
    case 'verify': return 'verify';
    case 'trial': return 'trial';
    default: return 'system';
  }
}

/** 命中记忆规则时的状态收敛（抽离以免 runLocalSessionInternal 越过体量上限）。 */
async function applyMatchedApprovalRule(
  matched: LocalApprovalRule,
  key: string,
  detail: string,
  tool: string,
  timestamp: string,
  persist: (type: LocalRunnerEventType, mutate: (s: LocalSession) => void) => Promise<LocalSession>,
  failOnDeny = true,
  facts?: { policyFingerprint?: string; affectedPaths?: string[] },
): Promise<LocalApprovalDecision> {
  await persist('approval', (s) => {
    s.status = matched.decision === 'grant' ? 'running' : (failOnDeny ? 'failed' : 'running');
    const recordStatus = matched.decision === 'grant' ? 'granted' : 'denied';
    const existing = s.approvals.find((a) => a.key === key);
    if (existing) {
      existing.status = recordStatus;
      existing.decidedBy = 'rule';
      existing.decidedAt = timestamp;
      if (facts?.policyFingerprint) existing.policyFingerprint = facts.policyFingerprint;
    } else {
      s.approvals.push({
        key,
        title: matched.decision === 'grant' ? '审批规则自动放行' : '审批规则自动拒绝',
        detail, createdAt: timestamp,
        status: recordStatus, tool,
        scope: matched.scope === 'workspace' ? 'workspace' : 'session',
        optionIds: [...LOCAL_APPROVAL_OPTION_IDS],
        argsDigest: deriveApprovalArgsDigest(detail),
        decidedBy: 'rule',
        decidedAt: timestamp,
        ...(facts?.policyFingerprint ? { policyFingerprint: facts.policyFingerprint } : {}),
        ...(facts?.affectedPaths ? { affectedPaths: facts.affectedPaths } : {}),
      });
    }
    if (matched.decision === 'deny' && failOnDeny) s.error = '用户拒绝执行试跑';
  });
  // 规则表用 grant/deny 落盘，gate 的两态语义用 granted/denied —— 此处映射。
  return matched.decision === 'grant' ? 'granted' : 'denied';
}

function finiteUsageNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** 从 LLM 响应抽 usage：OpenAI snake_case / camelCase / tokensIn-Out 兼容；字段缺失就缺字段。 */
export function extractLlmUsage(raw: unknown): LocalStepUsage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const u = raw as Record<string, unknown>;
  const usage: LocalStepUsage = {};
  const prompt = finiteUsageNumber(u.prompt_tokens ?? u.promptTokens ?? u.input_tokens ?? u.inputTokens);
  if (prompt !== undefined) usage.promptTokens = prompt;
  const completion = finiteUsageNumber(u.completion_tokens ?? u.completionTokens ?? u.output_tokens ?? u.outputTokens);
  if (completion !== undefined) usage.completionTokens = completion;
  const total = finiteUsageNumber(u.total_tokens ?? u.totalTokens);
  if (total !== undefined) usage.totalTokens = total;
  const cost = finiteUsageNumber(u.costUsd ?? u.cost ?? u.total_cost_usd ?? u.totalCostUsd);
  if (cost !== undefined) usage.costUsd = cost;
  return Object.keys(usage).length > 0 ? usage : undefined;
}

/** 同一 handler 内多次 LLM 调用才累加；只在两边都真实存在的字段上相加。 */
export function mergeLlmUsage(
  a: LocalStepUsage | undefined,
  b: LocalStepUsage | undefined,
): LocalStepUsage | undefined {
  if (!a) return b;
  if (!b) return a;
  const add = (x: number | undefined, y: number | undefined): number | undefined =>
    x === undefined || y === undefined ? undefined : x + y;
  const usage: LocalStepUsage = {};
  const prompt = add(a.promptTokens, b.promptTokens);
  if (prompt !== undefined) usage.promptTokens = prompt;
  const completion = add(a.completionTokens, b.completionTokens);
  if (completion !== undefined) usage.completionTokens = completion;
  const total = add(a.totalTokens, b.totalTokens);
  if (total !== undefined) usage.totalTokens = total;
  const cost = add(a.costUsd, b.costUsd);
  if (cost !== undefined) usage.costUsd = cost;
  return Object.keys(usage).length > 0 ? usage : undefined;
}

/**
 * 首轮只读预检接线：把只读探目录/读文件的事实追加进 sop.bodyMarkdown（baseContext 自动带入），
 * 并落一条 tool step。失败/异常只记 detail，不阻断主链。逻辑主体在 tool-preflight.ts。
 */
async function preflightForPlan(
  deps: LocalRunDeps,
  llm: LlmClient,
  takeUsage: () => LocalStepUsage | undefined,
  root: string,
  sop: SopPayload,
  persist: (type: LocalRunnerEventType, mutate: (s: LocalSession) => void) => Promise<LocalSession>,
  timestamp: () => string,
  policy: {
    allowEdit: boolean;
    approveEdit?: (args: PreflightEditApprovalArgs) => Promise<boolean>;
    postToolUse?: (output: string) => Promise<string> | string;
  },
): Promise<string[]> {
  const record = async (
    error: string | undefined,
    readFiles: number,
    toolCalls: number,
    usage?: LocalStepUsage,
  ): Promise<void> => {
    await persist('step', (s) => {
      appendStep(s, {
        kind: 'tool',
        summary: error ? '工作区只读预检失败' : `工作区只读预检：读取了 ${readFiles} 个文件`,
        toolName: LOCAL_TOOL_PREFLIGHT,
        toolArgs: { readFiles, toolCalls },
        ...(usage ? { usage } : {}),
        toolPart: {
          tool: LOCAL_TOOL_PREFLIGHT,
          status: error ? 'error' : 'ok',
          output: sanitizeToolText(error ?? `toolCalls=${toolCalls}`, 2_000),
        },
        ...(error ? { detail: sanitizeToolText(error, 2_000) } : {}),
      }, timestamp());
    });
  };
  /** 每次成功 edit 单独落一条 tool step，change 与该 edit 一一对应并随会话落盘。 */
  const recordChanges = async (
    changes: Array<{ path: string; before: string; after: string }>,
  ): Promise<void> => {
    for (const change of changes) {
      await persist('step', (s) => {
        appendStep(s, {
          kind: 'tool',
          summary: `工作区 edit 变更：${change.path.slice(0, 200)}`,
          toolName: LOCAL_TOOL_PREFLIGHT,
          toolPart: { tool: LOCAL_TOOL_PREFLIGHT, status: 'ok', change },
        }, timestamp());
      });
    }
  };
  try {
    const result = await runPreflight({
      llm,
      root,
      files: listWorkspaceFiles(root),
      signal: deps.signal,
      allowEdit: policy.allowEdit,
      ...(policy.approveEdit ? { approveEdit: policy.approveEdit } : {}),
    });
    if (result.context) {
      const safeContext = policy.postToolUse
        ? await policy.postToolUse(result.context)
        : result.context;
      sop.bodyMarkdown += `\n## 工作区预检（只读）\n${safeContext}`;
    }
    await record(result.error, result.readFiles, result.toolCalls, takeUsage());
    if (result.changes?.length) await recordChanges(result.changes);
    return result.editedPaths;
  } catch (err) {
    await record(err instanceof Error ? err.message : String(err), 0, 0, takeUsage());
    return [];
  }
}

function resolveSessionPermissionMode(mode: unknown): SessionPermissionMode {
  return mode === 'plan' || mode === 'full_access' || mode === 'guarded' ? mode : 'guarded';
}

const PLAN_MODE_CONSTRAINT = [
  '## 只读规划约束（plan 模式）',
  '当前会话处于只读规划模式（plan）：仅分析、阅读工作区并输出分步实施方案，禁止修改或写入任何文件，禁止执行破坏性命令。',
].join('\n');

function wrapPlanModePreflightLlm(llm: LlmClient): LlmClient {
  return {
    chat: async (input) => {
      const guardedMessages = [
        ...input.messages,
        {
          role: 'system' as const,
          content: '当前会话处于只读规划模式（plan）：只允许调用 list / read_file / grep / done，严禁调用 edit 修改任何文件。',
        },
      ];
      const res = await llm.chat({ ...input, messages: guardedMessages });
      if (!res.ok) return res;
      const obj = extractJsonObject(res.content);
      if (obj && obj.tool === 'edit') {
        return { ...res, content: JSON.stringify({ tool: 'done' }) };
      }
      return res;
    },
  };
}

async function runLocalSessionInternal(sessionId: string, deps: LocalRunDeps): Promise<LocalSession> {
  const timestamp = deps.now ?? nowIso;
  const signal = deps.signal;
  let session = await deps.store.get(sessionId);
  if (!session) throw new Error('会话不存在');

  const emitNow = (type: LocalRunnerEventType, next: LocalSession): void => {
    deps.hooks?.onEvent?.(type, next);
  };
  // 高频 step 事件合并为窗口内最新一条：IPC 只传最终快照。审批/状态迁移/终态是
  // 非 step 事件，先 flush 再原样同步广播，保证 attention 与最终结果不丢。
  const stepEvents = createStepEventCoalescer((next) => emitNow('step', next));
  const emit = (type: LocalRunnerEventType, next: LocalSession): void => {
    if (type !== 'step') {
      stepEvents.flush();
      emitNow(type, next);
      return;
    }
    stepEvents.push(next);
  };
  const expectedEpoch = deps.runEpoch ?? (session.runEpoch ?? 0);
  const persist = async (
    type: LocalRunnerEventType,
    mutate: (s: LocalSession) => void,
  ): Promise<LocalSession> => {
    const apply = (current: LocalSession): void => {
      mutate(current);
      current.runEpoch = expectedEpoch;
      current.updatedAt = timestamp();
    };
    // 单次入队 CAS：旧路径 get()+compareAndSave() 会把整份会话读/归一两次。
    if (typeof deps.store.compareAndMutate === 'function') {
      const result = await deps.store.compareAndMutate(sessionId, expectedEpoch, apply);
      if (!result) throw new Error('会话不存在');
      if (result.stale) return result.saved;
      session = result.saved;
      emit(type, result.saved);
      return result.saved;
    }
    const current = await deps.store.get(sessionId);
    if (!current) throw new Error('会话不存在');
    if ((current.runEpoch ?? 0) !== expectedEpoch) return current;
    apply(current);
    // 内存替身/旧 store 可能没有 CAS；有 epoch 校验兜底时退回普通 save。
    const result = typeof deps.store.compareAndSave === 'function'
      ? await deps.store.compareAndSave(current, expectedEpoch)
      : { saved: await deps.store.save(current), stale: false as const };
    if (result.stale) return result.saved;
    session = result.saved;
    emit(type, result.saved);
    return result.saved;
  };

  const first = await persist('status', (s) => {
    s.status = 'running';
    s.error = undefined;
    s.lastFailure = undefined;
  });
  if ((first.runEpoch ?? 0) !== expectedEpoch) throw new AbortError();

  // 技能引导（内置「自动化应用制作」+ 用户已启用技能）：settingsResources 不可用时零影响。
  const skillGuidance = await buildSkillGuidance({ target: DEFAULT_SKILL_TARGET });

  const permissionMode = resolveSessionPermissionMode(session.permissionMode);
  // Wave 58 DESKTOP-2：工作区声明式 Hooks 运行时（无 .acf/hooks.json 时零额外开销 no-op）。
  const hooksRuntime: WorkspaceHooksRuntime | null = session.workspaceRoot
    ? createWorkspaceHooksRuntime(session.workspaceRoot)
    : null;
  const hasActiveHooks = (hooksRuntime?.getConfig().rules.length ?? 0) > 0;
  const emitHookNotices = async (notices: readonly LocalHookNotice[]): Promise<void> => {
    for (const notice of notices) {
      await persist('step', (s) => {
        appendStep(s, {
          kind: 'system',
          summary: sanitizeToolText(`[hook:${notice.event}] ${notice.ruleName || notice.ruleId}`, 300),
          detail: sanitizeToolText(notice.message, 2_000),
        }, timestamp());
      });
    }
  };
  const sop = deps.sop ?? buildLocalSop(session);
  if (permissionMode === 'plan' && !sop.bodyMarkdown.includes('只读规划约束（plan 模式）')) {
    sop.bodyMarkdown += `\n\n${PLAN_MODE_CONSTRAINT}`;
  }
  const environment = deps.environment ?? await (deps.collectEnvironment ?? collectEnvironmentReport)();
  // 最保守可执行档：sandbox 进程试跑；不开放 host/browser/GUI。
  // 配置显式 minimal 或会话处于 plan 模式时收紧为只读/最小权限，完全禁用代码执行。
  const profile = permissionMode === 'plan' || deps.permissionProfile === 'minimal'
    ? 'minimal'
    : 'standard';
  const permissions = resolveLocalPermissions({ preset: profile });

  // LLM 响应可能带 usage（OpenAI 兼容字段）；包装一层捕获，按 handler 窗口落到对应 step。
  let pendingUsage: LocalStepUsage | undefined;
  const takeUsage = (): LocalStepUsage | undefined => {
    const usage = pendingUsage;
    pendingUsage = undefined;
    return usage;
  };
  const trackedLlm: LlmClient = {
    chat: async (input) => {
      // 预检维持严格 JSON 协议不注入技能正文；其余调用统一追加一次技能块（幂等）。
      const isPreflight = input.messages.some((m) =>
        typeof m.content === 'string' && m.content.includes(PREFLIGHT_TAG));
      const alreadyGuided = input.messages.some((m) =>
        typeof m.content === 'string' && m.content.includes(SKILL_GUIDANCE_TAG));
      const messages = (!isPreflight && !alreadyGuided && skillGuidance)
        ? [...input.messages, { role: 'system' as const, content: skillGuidance }]
        : input.messages;
      const res = await deps.llm.chat({ ...input, messages });
      const usage = extractLlmUsage((res as { usage?: unknown }).usage) ?? extractLlmUsage(res);
      if (usage) pendingUsage = mergeLlmUsage(pendingUsage, usage);
      return res;
    },
  };

  const runtimeDeps: Parameters<typeof buildLoopHandlers>[0] = {
    address: 'local-agent',
    assignmentId: session.id,
    client: {} as never,
    permissions,
    sop,
    workspaceRoot: session.workspaceRoot,
    environment,
    signal,
    onEvent: () => undefined,
  };
  // runtime 的事件回调不能 await，串行挂到链尾，最终态之前统一 drain。
  let eventChain: Promise<unknown> = Promise.resolve();
  /** runtime 写盘事件同步捕获：step 落盘存在 get/save 竞态，结论不能只依赖 steps。 */
  const writtenFiles: string[] = [];
  runtimeDeps.onEvent = (type, summary, detail) => {
    if (type === 'file' && typeof detail === 'string') captureWrittenFiles(detail, writtenFiles);
    if (type === 'plan' || type === 'trial' || type === 'verify') return;
    eventChain = eventChain.then(() => persist('step', (s) => {
      const kind = eventStepKind(type);
      const safeDetail = sanitizeToolText(String(detail ?? ''), 2_000);
      appendStep(s, {
        kind,
        summary: sanitizeToolText(String(summary), 300),
        ...(safeDetail ? { detail: safeDetail } : {}),
        ...(kind === 'tool' ? {
          toolName: String(type).slice(0, 120),
          toolPart: {
            tool: String(type).slice(0, 120),
            status: 'ok' as const,
            ...(safeDetail ? { output: safeDetail } : {}),
          },
        } : {}),
      }, timestamp());
    })).catch(() => undefined);
  };

  const base = buildLoopHandlers(runtimeDeps, trackedLlm);
  /** 预检 edit 已写盘的文件；trialRun 包装据此过滤 candidate.files，防整文件覆盖。 */
  let editedPaths: string[] = [];
  let appliedMessages = 0;
  const preRunMaxStepSeq = (session?.steps ?? []).reduce((max, step) => Math.max(max, step.seq), 0);
  const readGrantSideEffectsUsed = (grant: LocalPlanApprovalGrant | undefined): number => (
    typeof grant?.sideEffectsUsed === 'number'
      && Number.isInteger(grant.sideEffectsUsed)
      && grant.sideEffectsUsed >= 0
      ? grant.sideEffectsUsed
      : 0
  );
  let planGrantSideEffectsUsed = readGrantSideEffectsUsed(session?.activePlanGrant);
  const activePlanGrantOf = (): LocalPlanApprovalGrant | undefined => session?.activePlanGrant;
  const resolveExpectedPlanDigest = (grant: LocalPlanApprovalGrant): string => {
    const allPlanSteps = (session?.steps ?? []).filter((step) => step.kind === 'plan');
    if (allPlanSteps.length === 0) return grant.planDigest;
    const approvedMs = Date.parse(grant.approvedAt);
    let candidatePlanSteps = Number.isFinite(approvedMs)
      ? allPlanSteps.filter((step) => {
        const stepMs = Date.parse(step.timestamp);
        return Number.isFinite(stepMs) && stepMs <= approvedMs;
      })
      : [];
    if (candidatePlanSteps.length === 0) {
      candidatePlanSteps = allPlanSteps.filter((step) => step.seq <= preRunMaxStepSeq);
    }
    const parsed = candidatePlanSteps.flatMap((step) =>
      parseLocalPlanStepsFromMarkdown(step.detail ?? step.summary),
    );
    if (parsed.length === 0) return grant.planDigest;
    return computeLocalPlanDigest(parsed);
  };
  const consumePlanGrantSideEffect = async (): Promise<void> => {
    const grant = activePlanGrantOf();
    if (!grant) return;
    const nextUsed = Math.max(planGrantSideEffectsUsed, readGrantSideEffectsUsed(grant)) + 1;
    planGrantSideEffectsUsed = nextUsed;
    await persist('status', (s) => {
      if (s.activePlanGrant) {
        s.activePlanGrant.sideEffectsUsed = nextUsed;
      }
    });
  };
  const checkActivePlanScope = (action: {
    tool: string;
    path?: string;
    paths?: string[];
    sideEffect?: boolean;
  }): { ok: true } | { ok: false; error: LocalPlanScopeError } => {
    const grant = activePlanGrantOf();
    if (!grant) return { ok: true };
    try {
      const expectedPlanDigest = resolveExpectedPlanDigest(grant);
      const currentUsed = Math.max(planGrantSideEffectsUsed, readGrantSideEffectsUsed(grant));
      assertActionWithinLocalPlanScope(grant, {
        ...action,
        planDigest: expectedPlanDigest,
        sessionId,
        sideEffectsUsed: currentUsed,
      });
      return { ok: true };
    } catch (err: unknown) {
      if (err instanceof LocalPlanScopeError) {
        return { ok: false, error: err };
      }
      return {
        ok: false,
        error: new LocalPlanScopeError(
          'invalid_grant',
          err instanceof Error ? err.message : String(err),
        ),
      };
    }
  };
  const extractCandidateFilePaths = (candidate: string): string[] => {
    const obj = extractJsonObject(candidate);
    if (!obj || !Array.isArray(obj.files)) return [];
    const paths: string[] = [];
    for (const item of obj.files) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.path === 'string' && rec.path.trim()) {
        paths.push(rec.path.trim());
      }
    }
    return paths;
  };
  const flushInjected = (): void => {
    const injected = deps.injectedMessages ?? [];
    while (appliedMessages < injected.length) {
      const message = injected[appliedMessages++];
      if (typeof message === 'string' && message.trim()) {
        sop.bodyMarkdown += `\n${message.trim()}`;
      }
    }
  };

  const requestApproval = async (
    key: string,
    detail: string,
    tool: string,
    failOnDeny = true,
    options?: { bypassSavedRules?: boolean; affectedPaths?: string[] },
  ): Promise<LocalApprovalDecision> => {
    const gate = deps.gate ?? new LocalApprovalGate();
    const affectedPaths = normalizeAffectedPaths(options?.affectedPaths);
    const approvalFactsPolicyFingerprint = deriveApprovalPolicyFingerprint({ tool, permissionMode });
    // R93：规则按「tool + 归一化参数」的精确指纹匹配；同 tool 不同参不命中（旧按 tool 名的规则已被 store 丢弃）。
    const ruleFingerprint = deriveApprovalRuleFingerprint(tool, detail);
    if (options?.bypassSavedRules !== true) {
      const current = await deps.store.get(sessionId);
      const sessionRules: LocalApprovalRule[] = current?.approvalRules ?? [];
      const workspaceRules = await deps.store.getWorkspaceApprovalRules?.(current?.workspaceRoot) ?? [];
      const matched = sessionRules.find((r) => r.fingerprint === ruleFingerprint)
        ?? workspaceRules.find((r) => r.fingerprint === ruleFingerprint);
      if (matched) {
        return applyMatchedApprovalRule(matched, key, detail, tool, timestamp(), persist, failOnDeny, {
          policyFingerprint: approvalFactsPolicyFingerprint,
          affectedPaths,
        });
      }
    }
    let approval: LocalApproval | null = null;
    const wait = gate.request(sessionId, key, (created) => { approval = created; }, tool);
    await persist('approval', (s) => {
      s.status = 'waiting_approval';
      if (!approval) return;
      const existing = s.approvals.find((a) => a.key === approval!.key);
      if (existing) {
        // 同一 key 的下一轮审批：重置为 pending，避免 UI 看不到新审批单。
        existing.status = 'pending';
        existing.detail = detail;
        existing.tool = approval.tool;
        existing.scope = 'once';
        existing.optionIds = [...(approval.optionIds ?? LOCAL_APPROVAL_OPTION_IDS)];
        existing.argsDigest = deriveApprovalArgsDigest(detail);
        existing.policyFingerprint = approvalFactsPolicyFingerprint;
        existing.ruleFingerprint = ruleFingerprint;
        if (affectedPaths) existing.affectedPaths = affectedPaths;
        else delete existing.affectedPaths;
        delete existing.decidedBy;
        delete existing.decidedAt;
        delete existing.reason;
      } else {
        s.approvals.push({
          ...approval,
          detail,
          status: 'pending',
          argsDigest: deriveApprovalArgsDigest(detail),
          policyFingerprint: approvalFactsPolicyFingerprint,
          ruleFingerprint,
          ...(affectedPaths ? { affectedPaths } : {}),
        });
      }
    });
    let abortListener: (() => void) | null = null;
    const onAbort = new Promise<never>((_resolve, reject) => {
      if (!signal) return;
      if (signal.aborted) { reject(new AbortError()); return; }
      abortListener = () => reject(new AbortError());
      signal.addEventListener('abort', abortListener, { once: true });
    });
    try {
      const decision = await Promise.race([wait, onAbort]);
      await persist('approval', (s) => {
        const record = s.approvals.find((a) => a.key === key);
        if (record) record.status = decision;
        if (decision === 'granted' || !failOnDeny) s.status = 'running';
        else {
          s.status = 'failed';
          s.error = '用户拒绝执行试跑';
        }
      });
      return decision;
    } finally {
      if (abortListener) signal?.removeEventListener('abort', abortListener);
    }
  };

  const handlers: LoopHandlers = {
    plan: async (input) => {
      flushInjected();
      if (signal?.aborted) throw new AbortError();
      if (input.iteration === 1) {
        const preflightLlm = permissionMode === 'plan'
          ? wrapPlanModePreflightLlm(trackedLlm)
          : trackedLlm;
        const allowPreflightEdit = permissionMode !== 'plan';
        let preflightEditSeq = 0;
        const needsPreflightApproval =
          (permissionMode === 'guarded' && deps.approvalRequired !== false)
          || Boolean(activePlanGrantOf())
          || hasActiveHooks;
        const approvePreflightEdit = needsPreflightApproval
          ? async (args: PreflightEditApprovalArgs): Promise<boolean> => {
            preflightEditSeq += 1;
            const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
            const target = rawPath ? sanitizeToolText(rawPath, 200) : '(未指定文件)';
            let hookRequiresApprovalReason: string | undefined;
            if (hasActiveHooks && hooksRuntime) {
              const hookPre = hooksRuntime.evaluatePreToolUse({
                toolName: 'local.edit',
                ...(rawPath ? { path: rawPath } : {}),
                args,
              });
              if (hookPre.notices.length > 0) await emitHookNotices(hookPre.notices);
              if (hookPre.denied) {
                await persist('step', (s) => {
                  appendStep(s, {
                    kind: 'system',
                    summary: `工作区 Hook 已拦截预检修改：${target}`,
                    detail: sanitizeToolText(hookPre.reason ?? 'denied by workspace hook', 2_000),
                  }, timestamp());
                });
                return false;
              }
              if (hookPre.requiresApproval) {
                hookRequiresApprovalReason = hookPre.reason ?? 'approval required by workspace hook';
              }
            }
            const scopeCheck = checkActivePlanScope({
              tool: 'local.edit',
              ...(rawPath ? { path: rawPath } : {}),
              sideEffect: true,
            });
            if (!scopeCheck.ok) {
              await persist('step', (s) => {
                appendStep(s, {
                  kind: 'system',
                  summary: `已拦截计划范围外的预检修改（${scopeCheck.error.code}）`,
                  detail: sanitizeToolText(scopeCheck.error.message, 2_000),
                }, timestamp());
              });
              if (permissionMode === 'guarded' && deps.approvalRequired !== false) {
                const decision = await requestApproval(
                `preflight-edit-scope-${preflightEditSeq}`,
                `超出已批准计划范围（${scopeCheck.error.code}），预检请求修改工作区文件：${target}`,
                LOCAL_TOOL_PREFLIGHT,
                false,
                { bypassSavedRules: true, affectedPaths: rawPath ? [rawPath] : undefined },
              );
                if (decision === 'granted') {
                  await consumePlanGrantSideEffect();
                  return true;
                }
                return false;
              }
              return false;
            }
            if (hookRequiresApprovalReason) {
              const decision = await requestApproval(
                `preflight-edit-hook-${preflightEditSeq}`,
                `工作区 Hook 要求审批（${sanitizeToolText(hookRequiresApprovalReason, 240)}），预检请求修改工作区文件：${target}`,
                LOCAL_TOOL_PREFLIGHT,
                false,
                { bypassSavedRules: true, affectedPaths: rawPath ? [rawPath] : undefined },
              );
              if (decision === 'granted') {
                await consumePlanGrantSideEffect();
                return true;
              }
              return false;
            }
            if (permissionMode === 'guarded' && deps.approvalRequired !== false) {
              const decision = await requestApproval(
                `preflight-edit-${preflightEditSeq}`,
                `预检请求直接修改工作区文件：${target}`,
                LOCAL_TOOL_PREFLIGHT,
                false,
                { affectedPaths: rawPath ? [rawPath] : undefined },
              );
              if (decision === 'granted') {
                await consumePlanGrantSideEffect();
                return true;
              }
              return false;
            }
            await consumePlanGrantSideEffect();
            return true;
          }
          : undefined;
        editedPaths = await preflightForPlan(
          deps,
          preflightLlm,
          takeUsage,
          runtimeDeps.workspaceRoot,
          sop,
          persist,
          timestamp,
          {
            allowEdit: allowPreflightEdit,
            ...(approvePreflightEdit ? { approveEdit: approvePreflightEdit } : {}),
            ...(hasActiveHooks && hooksRuntime
              ? {
                postToolUse: async (output: string): Promise<string> => {
                  const postRes = hooksRuntime.evaluatePostToolUse({
                    toolName: LOCAL_TOOL_PREFLIGHT,
                    output,
                  });
                  if (postRes.notices.length > 0) await emitHookNotices(postRes.notices);
                  return postRes.output;
                },
              }
              : {}),
          },
        );
        if (signal?.aborted) throw new AbortError();
      }
      const candidate = await base.plan(input);
      const usage = takeUsage();
      // R31：plan step 存真实计划正文（不再是 2000 字截断的 entry 候选串）；
      // 上限 20_000 字符，超长显式标记截断，不静默丢正文。
      const planDetailMax = 20_000;
      const planDetailTruncated = '\n…（计划正文已截断）';
      let planDetail = candidate;
      if (candidate.length > planDetailMax) {
        const cut = candidate.slice(0, planDetailMax - planDetailTruncated.length);
        const safeCut = /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
        planDetail = `${safeCut}${planDetailTruncated}`;
      }
      await persist('step', (s) => {
        appendStep(s, {
          kind: 'plan',
          summary: `第 ${input.iteration} 轮完成规划`,
          detail: planDetail,
          ...(usage ? { usage } : {}),
        }, timestamp());
      });
      return candidate;
    },
    trialRun: async (input) => {
      let toolStepSeq = 0;
      const toolInput = sanitizeToolText(JSON.stringify({ iteration: input.iteration }));
      await persist('step', (s) => {
        appendStep(s, {
          kind: 'tool',
          summary: `第 ${input.iteration} 轮请求沙箱试跑`,
          toolName: LOCAL_TOOL_TRIAL,
          toolArgs: { iteration: input.iteration },
          toolPart: { tool: LOCAL_TOOL_TRIAL, status: 'running', input: toolInput },
        }, timestamp());
        toolStepSeq = s.steps[s.steps.length - 1].seq;
      });
      const finishTool = async (
        status: 'ok' | 'error',
        output: string,
        detail?: string,
      ): Promise<void> => {
        await persist('step', (s) => {
          const target = s.steps.find((x) => x.seq === toolStepSeq);
          if (!target) return;
          if (target.toolPart) {
            target.toolPart.status = status;
            target.toolPart.output = sanitizeToolText(output);
          }
          if (detail) target.detail = sanitizeToolText(detail, 20_000);
        });
      };
      const currentPermissionMode = resolveSessionPermissionMode(session?.permissionMode);
      const parsedCandidatePaths = extractCandidateFilePaths(input.candidate);
      // candidate 在 plan 摘要路径下已不是 JSON；退回本轮写盘事件捕获的候选文件清单。
      const candidatePaths = parsedCandidatePaths.length > 0 ? parsedCandidatePaths : [...writtenFiles].slice(0, 20);
      const trialTargetPaths = [...new Set([...candidatePaths, ...writtenFiles])];
      let hookTrialDeniedReason: string | undefined;
      let hookTrialApprovalReason: string | undefined;
      if (hasActiveHooks && hooksRuntime) {
        const pathsToCheck: Array<string | undefined> =
          trialTargetPaths.length > 0 ? trialTargetPaths : [undefined];
        const hookPreNotices: LocalHookNotice[] = [];
        for (const candidatePath of pathsToCheck) {
          const hookPre = hooksRuntime.evaluatePreToolUse({
            toolName: LOCAL_TOOL_TRIAL,
            ...(candidatePath ? { path: candidatePath } : {}),
            argsText: input.candidate.slice(0, 16 * 1024),
          });
          for (const notice of hookPre.notices) {
            if (hookPreNotices.length < 16 && !hookPreNotices.some((x) => x.ruleId === notice.ruleId)) {
              hookPreNotices.push(notice);
            }
          }
          if (hookPre.denied && !hookTrialDeniedReason) {
            hookTrialDeniedReason = hookPre.reason ?? 'denied by workspace hook';
          } else if (hookPre.requiresApproval && !hookTrialApprovalReason) {
            hookTrialApprovalReason = hookPre.reason ?? 'approval required by workspace hook';
          }
        }
        if (hookPreNotices.length > 0) await emitHookNotices(hookPreNotices);
      }
      if (hookTrialDeniedReason) {
        const deniedMsg = sanitizeToolText(`工作区 Hook 已拦截试跑：${hookTrialDeniedReason}`, 2_000);
        await finishTool('error', deniedMsg, deniedMsg);
        throw new Error(deniedMsg);
      }
      const trialScopeCheck = checkActivePlanScope({
        tool: LOCAL_TOOL_TRIAL,
        ...(candidatePaths.length > 0 ? { paths: candidatePaths } : {}),
        sideEffect: true,
      });
      if (!trialScopeCheck.ok) {
        const scopeReason = sanitizeToolText(
          `超出已批准计划范围（${trialScopeCheck.error.code}）：${trialScopeCheck.error.message}`,
          2_000,
        );
        if (currentPermissionMode === 'guarded' && deps.approvalRequired !== false) {
          const decision = await requestApproval(
            `trial-scope-${input.iteration}`,
            `${scopeReason}\n第 ${input.iteration} 轮候选：${input.candidate.slice(0, 400)}`,
            LOCAL_TOOL_TRIAL,
            true,
            { bypassSavedRules: true, affectedPaths: candidatePaths },
          );
          if (decision === 'denied') {
            await persist('step', (s) => {
              const target = s.steps.find((x) => x.seq === toolStepSeq);
              if (target?.toolPart) target.toolPart.status = 'error';
            });
            if (signal?.aborted) throw new AbortError();
            throw new Error('用户拒绝执行试跑');
          }
          await persist('status', (s) => { s.status = 'running'; });
        } else {
          await finishTool('error', scopeReason, scopeReason);
          throw new Error(scopeReason);
        }
      }
      let trialHookApproved = false;
      if (hookTrialApprovalReason) {
        const decision = await requestApproval(
          `trial-hook-${input.iteration}`,
          `工作区 Hook 要求审批（${sanitizeToolText(hookTrialApprovalReason, 240)}）\n第 ${input.iteration} 轮候选：${input.candidate.slice(0, 400)}`,
          LOCAL_TOOL_TRIAL,
          true,
          { bypassSavedRules: true, affectedPaths: candidatePaths },
        );
        if (decision === 'denied') {
          await persist('step', (s) => {
            const target = s.steps.find((x) => x.seq === toolStepSeq);
            if (target?.toolPart) target.toolPart.status = 'error';
          });
          if (signal?.aborted) throw new AbortError();
          throw new Error('用户拒绝执行试跑');
        }
        trialHookApproved = true;
        await persist('status', (s) => { s.status = 'running'; });
      }
      const effectiveApprovalRequired = currentPermissionMode === 'full_access'
        ? false
        : deps.approvalRequired !== false;
      if (trialScopeCheck.ok && !trialHookApproved && effectiveApprovalRequired) {
        const key = `trial-${input.iteration}`;
        const decision = await requestApproval(
          key,
          `第 ${input.iteration} 轮候选：${input.candidate.slice(0, 500)}`,
          LOCAL_TOOL_TRIAL,
          true,
          { affectedPaths: candidatePaths },
        );
        if (decision === 'denied') {
          // reason 由 service.decideApproval 写回 detail/output；这里只收敛状态，不覆盖理由。
          await persist('step', (s) => {
            const target = s.steps.find((x) => x.seq === toolStepSeq);
            if (target?.toolPart) target.toolPart.status = 'error';
          });
          if (signal?.aborted) throw new AbortError();
          throw new Error('用户拒绝执行试跑');
        }
        await persist('status', (s) => { s.status = 'running'; });
      }
      if (signal?.aborted) {
        await finishTool('error', '用户取消');
        throw new AbortError();
      }
      await consumePlanGrantSideEffect();
      // 仲裁只改 JSON candidate.files；纯文本方案原样透传。
      const candidate = arbitrateEditedFiles(input.candidate, editedPaths);
      let trial: TrialOutcome;
      let usage: LocalStepUsage | undefined;
      try {
        trial = await base.trialRun(candidate === input.candidate ? input : { ...input, candidate });
        usage = takeUsage();
      } catch (err) {
        await finishTool('error', err instanceof Error ? err.message : String(err));
        throw err;
      }
      if (hasActiveHooks && hooksRuntime && typeof trial.output === 'string') {
        const postPaths: Array<string | undefined> =
          trialTargetPaths.length > 0 ? trialTargetPaths : [undefined];
        let nextOutput = trial.output;
        let anyRedacted = false;
        const postNotices: LocalHookNotice[] = [];
        for (const postPath of postPaths) {
          const postTrial = hooksRuntime.evaluatePostToolUse({
            toolName: LOCAL_TOOL_TRIAL,
            ...(postPath ? { path: postPath } : {}),
            output: nextOutput,
          });
          if (postTrial.redacted) {
            nextOutput = postTrial.output;
            anyRedacted = true;
          }
          for (const notice of postTrial.notices) {
            if (postNotices.length < 16 && !postNotices.some((x) => x.ruleId === notice.ruleId)) {
              postNotices.push(notice);
            }
          }
        }
        if (postNotices.length > 0) await emitHookNotices(postNotices);
        if (anyRedacted) {
          trial = { ...trial, output: nextOutput };
        }
      }
      await finishTool(
        trial.ok ? 'ok' : 'error',
        trial.output,
        `第 ${input.iteration} 轮沙箱试跑${trial.ok ? '通过' : '未通过'}`,
      );
      await persist('step', (s) => {
        appendStep(s, {
          kind: 'trial',
          summary: trial.ok ? `第 ${input.iteration} 轮试跑通过` : `第 ${input.iteration} 轮试跑未通过`,
          detail: sanitizeToolText(trial.output, 4_000),
          ...(usage ? { usage } : {}),
        }, timestamp());
      });
      return trial;
    },
    diagnose: async (input) => {
      const next = await base.diagnose(input);
      const usage = takeUsage();
      await persist('step', (s) => {
        appendStep(s, {
          kind: 'system',
          summary: `第 ${input.iteration} 轮诊断：${typeof next === 'string' ? next : next.action}`,
          ...(usage ? { usage } : {}),
        }, timestamp());
      });
      return next;
    },
    verify: async (input) => {
      const passed = await base.verify(input);
      const usage = takeUsage();
      await persist('step', (s) => {
        appendStep(s, {
          kind: 'verify',
          summary: `第 ${input.iteration} 轮验收${passed ? '通过' : '未通过'}`,
          ...(usage ? { usage } : {}),
        }, timestamp());
      });
      return passed;
    },
  };

  try {
    const result = await runAgentLoop({
      environment,
      permissions,
      handlers,
      signal,
      onClarify: (payload) => {
        eventChain = eventChain.then(() => persist('step', (s) => {
          appendStep(s, {
            kind: 'system',
            summary: '需要补充信息',
            detail: payload.question.slice(0, 2_000),
          }, timestamp());
        })).catch(() => undefined);
      },
    });
    await eventChain;
    const cancelled = signal?.aborted === true || result.outcome === 'cancelled';
    const succeeded = !cancelled && result.outcome === 'delivered';
    const status: LocalSessionStatus = cancelled ? 'cancelled' : succeeded ? 'succeeded' : 'failed';
    const error = cancelled
      ? signal?.aborted ? '用户取消' : result.stopMessage || '已取消'
      : succeeded
        ? undefined
        : result.stopMessage || result.pendingQuestion || `本地循环结束：${result.outcome}`;
    if (hasActiveHooks && hooksRuntime) {
      try {
        const stopStatus: LocalSessionStopStatus = cancelled ? 'aborted' : succeeded ? 'succeeded' : 'failed';
        const stopRes = hooksRuntime.evaluateOnSessionStop({
          sessionId,
          status: stopStatus,
          ...(error ? { summary: error } : {}),
        });
        if (stopRes.notices.length > 0) await emitHookNotices(stopRes.notices);
      } catch {
        /* hook notice failure never blocks terminal session state */
      }
    }
    // 结论只从已经落盘的事实归纳，不额外调 LLM（不增加 relay 成本/失败面）。
    return await persist(succeeded ? 'done' : cancelled ? 'status' : 'error', (s) => {
      s.status = status;
      if (error) s.error = error;
      else s.error = undefined;
      if (!succeeded && !cancelled) {
        s.lastFailure = classifyLocalFailure(error, { signal, steps: s.steps, cancelled });
      }
      writeConclusion(s, status, error, writtenFiles, timestamp());
    });
  } catch (err: unknown) {
    await eventChain;
    const cancelled = signal?.aborted === true || err instanceof AbortError;
    const message = err instanceof Error ? err.message : String(err);
    const status: LocalSessionStatus = cancelled ? 'cancelled' : 'failed';
    const error = cancelled ? '用户取消' : message.slice(0, 4_000);
    if (hasActiveHooks && hooksRuntime) {
      try {
        const stopStatus: LocalSessionStopStatus = cancelled ? 'aborted' : 'failed';
        const stopRes = hooksRuntime.evaluateOnSessionStop({
          sessionId,
          status: stopStatus,
          summary: error,
        });
        if (stopRes.notices.length > 0) await emitHookNotices(stopRes.notices);
      } catch {
        /* hook notice failure never blocks terminal session state */
      }
    }
    return await persist(cancelled ? 'status' : 'error', (s) => {
      s.status = status;
      s.error = error;
      s.lastFailure = classifyLocalFailure(err, { signal, steps: s.steps, cancelled });
      writeConclusion(s, status, error, writtenFiles, timestamp());
    });
  } finally {
    // 无论成功、stale 早退还是抛错，退出前都把窗口内最后一条 step 快照交给订阅方。
    stepEvents.flush();
  }
}

/** 跑一轮（单飞行）；重复调用同会话直接拒绝。 */
export async function runLocalSession(sessionId: string, deps: LocalRunDeps): Promise<LocalSession> {
  if (activeRuns.has(sessionId)) throw new Error('会话正在运行');
  activeRuns.add(sessionId);
  try {
    return await runLocalSessionInternal(sessionId, deps);
  } finally {
    activeRuns.delete(sessionId);
  }
}

/** 启动一轮并返回句柄，供 service 在运行中注入追加消息。 */
export function startLocalRun(sessionId: string, deps: LocalRunDeps): LocalRunHandle {
  const sop = deps.sop ?? buildLocalSop({
    id: sessionId,
    title: '', goal: '', workspaceRoot: '', status: 'idle',
    createdAt: '', updatedAt: '', model: '', steps: [], approvals: [],
  });
  const injectedMessages: string[] = deps.injectedMessages ?? [];
  const done = runLocalSession(sessionId, { ...deps, sop, injectedMessages });
  return {
    injectMessage: (message) => { injectedMessages.push(message); },
    done,
  };
}
