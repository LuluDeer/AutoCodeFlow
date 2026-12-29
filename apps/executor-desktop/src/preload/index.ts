/** ALLOW: L-BRIDGE 字段白名单新增 forkSession/revertFile/projectLocalStep.stepId 投影与会话生命周期通道，非注释行 928>900；拆分桥面属独立任务。 */
import { contextBridge, ipcRenderer, webUtils } from 'electron';
// R102-A1：桥形参归一（fail-closed）。签名只是类型声明，运行时可以是任何形状
// ——主进程的 sender 闸只校验 frame，不校验参数，所以这里先收成
// string / number / boolean 再投递（理由见 bridge-args.ts 文件头）。
import { asBool, asLineNumber, asString, MAX_CLIPBOARD_ARG, MAX_STRING_ARG } from './bridge-args';
// 启停结果投影外提（零依赖，裸 node 可驱动真分支）：retryable 只认严格 true。
import { localAppFailureEnvelope, projectLocalAppControl } from './local-app-control-view';
// R23：switch-tab 早到消息缓冲（纯逻辑，裸 Node selftest 直接驱动真分支）。
import { createSwitchTabBuffer } from '../main/switch-tab-buffer';

/**
 * P3 首帧主题防闪：页面脚本（theme-init）执行前，在 preload 阶段**同步**取一次
 * 已加载的 config.theme 三态快照。主进程只回 light/dark/system 之一；这里再
 * 按值域白名单收一次（非法值一律 null → theme-init 回落 system），绝不把整份
 * 配置或任何 token 字段过桥。sendSync 只在启动期发生一次，不进热路径。
 */
const bootTheme: 'light' | 'dark' | 'system' | null = (() => {
  try {
    const raw = ipcRenderer.sendSync('theme:boot-snapshot');
    return raw === 'light' || raw === 'dark' || raw === 'system' ? raw : null;
  } catch {
    return null;
  }
})();

// R23：新窗深链的「早到消息」缓冲。新建主窗时主进程在 did-finish-load 后立即
// send，但真机实测它仍可能早于 App 的 useEffect 订阅 onSwitchTab（React 尚未
// 挂载完成），旧实现只有 ipcRenderer.on 订阅，消息直接丢失。这里在 preload
// 顶层先挂一条常驻监听：无订阅者时只留最后一条（有界），订阅时补投并清空；
// 有订阅者时直接分发。preload 随页面重载重新求值，缓冲不跨导航存活。
const switchTabBuffer = createSwitchTabBuffer<unknown>();
ipcRenderer.on('switch-tab', (_: Electron.IpcRendererEvent, raw: unknown) => {
  switchTabBuffer.push(raw);
});

// Quick-Ask 冷启动展开的「早到消息」缓冲（与 switchTabBuffer 同构）：
// 主窗首次创建时主进程在 did-finish-load 后立即推送 quick-ask:expand，可能早于 React
// 挂载并订阅 quickAsk.onExpand；顶层常驻监听先保留最后一条，订阅时同步补投并清空。
const quickAskExpandBuffer = createSwitchTabBuffer<unknown>();
ipcRenderer.on('quick-ask:expand', (_: Electron.IpcRendererEvent, raw: unknown) => {
  quickAskExpandBuffer.push(raw);
});

/** T1/T3：switch-tab 载荷二次白名单。主进程已归一一次，桥上再收一次形状：
 *  只放 tab + 三枚 history* 字段；未知键、超长串、非法值一律掉，字符串 tab
 *  保持旧形态（托盘菜单仍走纯字符串）。不新增 IPC channel。 */
// R5：与渲染层 tab-switch.ts 的 TAB_WHITELIST 完全一致。此前只有 4 个 tab，
// 主进程发起的 workbench / console 跳转会被 preload 静默归一成空串。
const SWITCH_TAB_VALUES = ['status', 'workbench', 'history', 'apps', 'console', 'config', 'employee'];
const SWITCH_TAB_FILTERS = ['success', 'failed', 'running'];
const SWITCH_TAB_FIELD_MAX = 256;

function switchTabField(raw: Record<string, unknown>, key: string): string | undefined {
  const value = raw[key];
  return typeof value === 'string' && value.trim() !== '' && value.length <= SWITCH_TAB_FIELD_MAX
    ? value.trim()
    : undefined;
}

function normalizeSwitchTabPayload(raw: unknown): string | {
  tab: string;
  historyExecutionId?: string;
  historyTaskQuery?: string;
  historyStatusFilter?: string;
  executorId?: string;
  workbenchSessionId?: string;
  employeeSessionId?: string;
  employeeId?: string;
} {
  const obj = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  const tab = typeof raw === 'string' ? raw : obj?.tab;
  if (typeof tab !== 'string' || !SWITCH_TAB_VALUES.includes(tab)) return '';
  if (!obj) return tab;
  const payload: {
    tab: string;
    historyExecutionId?: string;
    historyTaskQuery?: string;
    historyStatusFilter?: string;
    executorId?: string;
    workbenchSessionId?: string;
    employeeSessionId?: string;
    employeeId?: string;
  } = { tab };
  const id = switchTabField(obj, 'historyExecutionId');
  const query = switchTabField(obj, 'historyTaskQuery');
  const status = obj.historyStatusFilter;
  const executorId = switchTabField(obj, 'executorId');
  const workbenchSessionId = switchTabField(obj, 'workbenchSessionId');
  const employeeSessionId = switchTabField(obj, 'employeeSessionId');
  const employeeId = switchTabField(obj, 'employeeId');
  if (id) payload.historyExecutionId = id;
  if (query) payload.historyTaskQuery = query;
  if (executorId) payload.executorId = executorId;
  if (workbenchSessionId) payload.workbenchSessionId = workbenchSessionId;
  if (employeeSessionId) payload.employeeSessionId = employeeSessionId;
  if (employeeId) payload.employeeId = employeeId;
  if (SWITCH_TAB_FILTERS.includes(String(status))) payload.historyStatusFilter = String(status);
  return Object.keys(payload).length > 1 ? payload : tab;
}

// ─────────────────────────────────────────────────────────────────────────────
// L-BRIDGE：本地 Agent 工作台桥。preload 是 IPC 返回值的最后一道字段白名单，
// 主进程即便被污染，多出来的键（apiKey/baseUrl 原文/toolArgs/凭据字段）也不会
// 进入 renderer。这里只放同形投影，不 import renderer 类型（独立 tsconfig）。
// ─────────────────────────────────────────────────────────────────────────────
// retryable 只出现在失败支，且只由 503 停机拒绝置 true（见 local-app-control-view.ts）。
type LocalAgentResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; retryable?: true };
type LocalSessionStatus = 'idle' | 'running' | 'waiting_approval' | 'queued' | 'succeeded' | 'failed' | 'cancelled';
type SessionPermissionMode = 'guarded' | 'plan' | 'full_access';
type LocalStepKind = 'user' | 'assistant' | 'plan' | 'tool' | 'trial' | 'file' | 'verify' | 'system';
type LocalAgentEventType = 'step' | 'status' | 'approval' | 'error' | 'done';

interface LocalSessionSummaryView {
  id: string;
  title: string;
  goal: string;
  workspaceRoot: string; // 仅 basename；绝对路径只在 pickWorkspace 成功回传
  workspaceHash?: string; // FNV-1a 短 hash，renderer 区分同名目录用
  parentId?: string; // 派生来源父会话 id（旧数据缺省）
  originStepId?: string; // 派生来源步骤 stepId（旧数据缺省）
  resumeState?: string; // 冷恢复排队态
  resumeQueuePosition?: number;
  resumeQueueTotal?: number;
  status: LocalSessionStatus;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
  model: string;
  permissionMode?: SessionPermissionMode;
  thoughtLevel?: string;
  unreadAt?: string | null;
  pinned?: boolean;
  archived?: boolean;
  groupId?: string | null;
  order?: number;
  error?: string;
  lastFailure?: LocalFailureView;
}
interface LocalFailureView {
  code: 'llm_unauthorized' | 'llm_unreachable' | 'approval_denied' | 'aborted' | 'tool_failed' | 'executor_restart' | 'unknown';
  stage: 'preflight' | 'plan' | 'trial' | 'verify' | 'run';
  stepSeq?: number;
  retryable: boolean;
  hint: string;
}
interface LocalStepUsageView {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  costUsd?: number;
}
interface LocalStepView {
  seq: number;
  /** 稳定步骤身份；分叉按钮用它锚定，缺字段的旧会话步骤不带。 */
  stepId?: string;
  kind: LocalStepKind;
  summary: string;
  detail?: string;
  timestamp: string;
  toolName?: string;
  // toolArgs 刻意不投影：工具参数可能含凭据/绝对路径，UI 用 toolName + detail 展示。
  toolPart?: {
    tool: string;
    status: 'running' | 'ok' | 'error';
    input?: string;
    output?: string;
    /** input 超过 2,000 码点被截断，input 仅为前 2,000 个字符。 */
    inputTruncated?: true;
    /** output 超过 2,000 码点被截断，output 仅为前 2,000 个字符。 */
    outputTruncated?: true;
    /** 截断前 output 的码点数；未截断时不带。 */
    outputChars?: number;
    change?: { path: string; before: string; after: string };
  };
  /** 只投影实际存在的有限非负数；缺字段的 step 不带 usage，UI 显示「—」。 */
  usage?: LocalStepUsageView;
  /** 结论步的结构化产物清单：相对路径白名单、去重、最多 50 条。 */
  writtenFiles?: string[];
}
interface LocalApprovalView {
  key: string;
  title: string;
  detail: string;
  createdAt: string;
  status: 'pending' | 'granted' | 'denied';
  scope?: 'once' | 'session' | 'workspace';
  reason?: string;
  tool?: string;
  optionIds?: string[];
  policyFingerprint?: string;
  argsDigest?: string;
  decidedBy?: string;
  decidedAt?: string;
  affectedPaths?: string[];
}
interface LocalSessionView extends LocalSessionSummaryView {
  steps: LocalStepView[];
  approvals: LocalApprovalView[];
}
/** WB-06：单会话导出与「导出全部」共用同一份显式白名单契约。 */
interface LocalSessionExportView {
  format: 'auto-code-flow-local-session';
  version: 1;
  exportedAt: string;
  id: string;
  title: string;
  goal: string;
  workspaceRoot: string;
  model: string;
  status: LocalSessionStatus;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
  steps: LocalStepView[];
  approvals: LocalApprovalView[];
  conclusion?: { summary: string; detail?: string; timestamp: string };
}
interface LocalModelConfigView {
  contextWindow?: number;
  maxTokens?: number;
  temperature?: number;
  reasoningEffort?: string;
  thinkingBudget?: number;
  supportsVision?: boolean;
  supportsTools?: boolean;
  supportsJsonSchema?: boolean;
  supportsWebSearch?: boolean;
}
interface LocalProviderView {
  id: string;
  label: string;
  model: string;
  models?: string[];
  modelConfigs?: Record<string, LocalModelConfigView>;
  apiFormat?: 'openai-completions' | 'openai-responses' | 'anthropic-messages';
  baseUrlMasked: string;
  apiKeyMasked: boolean;
  apiKeyPlaintext: boolean;
  contextWindow?: number;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: string;
  supportsVision?: boolean;
  supportsTools?: boolean;
  timeoutMs?: number;
  headers?: Record<string, string>;
  enabled: boolean;
}
type LocalProviderConfigLike = {
  kind: 'openai-compatible';
  label?: string;
  baseUrl: string;
  apiKey?: string;
  model: string;
  models?: string[];
  modelConfigs?: Record<string, LocalModelConfigView>;
  apiFormat?: 'openai-completions' | 'openai-responses' | 'anthropic-messages';
  contextWindow?: number;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: string;
  supportsVision?: boolean;
  supportsTools?: boolean;
  timeoutMs?: number;
  headers?: Record<string, string>;
};
interface LocalAgentEventView {
  sessionId: string;
  type: LocalAgentEventType;
  session: LocalSessionView;
}

const LOCAL_AGENT_STATUSES: readonly LocalSessionStatus[] = [
  'idle', 'running', 'waiting_approval', 'queued', 'succeeded', 'failed', 'cancelled',
];
const LOCAL_SESSION_PERMISSION_MODES: readonly SessionPermissionMode[] = [
  'guarded', 'plan', 'full_access',
];
const SESSION_THOUGHT_LEVEL_RE = /^[A-Za-z0-9._-]{1,32}$/;
const LOCAL_AGENT_STEP_KINDS: readonly LocalStepKind[] = [
  'user', 'assistant', 'plan', 'tool', 'trial', 'file', 'verify', 'system',
];
const LOCAL_AGENT_EVENT_TYPES: readonly LocalAgentEventType[] = [
  'step', 'status', 'approval', 'error', 'done',
];
const LOCAL_FAILURE_CODES: readonly LocalFailureView['code'][] = [
  'llm_unauthorized', 'llm_unreachable', 'approval_denied', 'aborted',
  'tool_failed', 'executor_restart', 'unknown',
];
const LOCAL_FAILURE_STAGES: readonly LocalFailureView['stage'][] = [
  'preflight', 'plan', 'trial', 'verify', 'run',
];
const LOCAL_SECRET_TOKEN_RE = /(sk-|ghp_|github_pat_|eyJ)[A-Za-z0-9._~+/=-]{8,}/gi;
const LOCAL_SECRET_FIELD_RE = /\b(Bearer|api[_-]?key|token|secret|password|authorization|credential|path|file|workspace|cwd)\s*[:=]?\s*[^\s,;}]+/gi;
/** 路径专用字段脱敏：只在真的出现 `key=value` 赋值时抹值，不把 path/file 等合法目录名当字段。 */
const PATH_SECRET_FIELD_RE = /\b(Bearer|api[_-]?key|token|secret|password|authorization|credential)\s*[:=]\s*[^\s,;}]+/gi;

function isLocalRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function oneOf<T extends string>(value: unknown, values: readonly T[], fallback: T): T {
  return typeof value === 'string' && (values as readonly string[]).includes(value) ? value as T : fallback;
}

function boundedText(value: unknown, max = 256): string {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : '';
}

/** 令牌/路径消毒：只留下安全文本，绝不把 apiKey 或绝对路径交给 renderer。 */
function sanitizeLocalText(value: string): string {
  const withoutSecrets = value
    .replace(LOCAL_SECRET_TOKEN_RE, '[redacted]')
    .replace(LOCAL_SECRET_FIELD_RE, '$1=[redacted]');
  return withoutSecrets
    .split(/(\s+)/)
    .map((part) => {
      if (part.startsWith('/')) return '[path]';
      if (part.length >= 3 && part[1] === ':' && (part[2] === '/' || part[2] === '\\')) return '[path]';
      return part;
    })
    .join('');
}

/** 标识型短文本：超长仍按缺失丢弃（path/ID 等调用点保持旧语义）。 */
function safeLocalText(value: unknown, max = MAX_STRING_ARG): string {
  if (typeof value !== 'string' || value.length > max) return '';
  return sanitizeLocalText(value);
}

/** 按 Unicode 码点计数：代理对算 1 个字符。 */
function localTextChars(value: string): number {
  let count = 0;
  for (const _ of value) count += 1;
  return count;
}

/**
 * 按码点安全截断到 max：最多保留 max 个 Unicode 码点，绝不切开代理对。
 * 返回的 chars 是原文本码点数；截断点为第 max 个码点的末位 UTF-16 下标。
 */
function localTextClip(value: string, max: number): { text: string; truncated: boolean; chars: number } {
  let chars = 0;
  let end = 0;
  for (const ch of value) {
    chars += 1;
    if (chars <= max) end += ch.length;
  }
  if (chars <= max) return { text: value, truncated: false, chars };
  return { text: value.slice(0, end), truncated: true, chars };
}

/**
 * 工具 input/output 专用：先整体脱敏再码点安全截断，超长时不再整段丢弃。
 * 截断前脱敏保证跨截断边界的 token 片段不会以「不完整 token」形式漏出。
 * 短文本路径与 safeLocalText 完全同口径；其它调用点仍用 safeLocalText。
 */
function safeLocalTextClamped(value: unknown, max: number): { text: string; truncated: boolean; chars: number } {
  if (typeof value !== 'string' || value.length === 0) return { text: '', truncated: false, chars: 0 };
  const chars = localTextChars(value);
  const clipped = localTextClip(sanitizeLocalText(value), max);
  return { text: clipped.text, truncated: chars > max || clipped.truncated, chars };
}

/**
 * change 片段投影：**空串是合法值**（新建文件 before=''、删除文件 after=''），
 * 判据只能是「是不是字符串」——safeLocalText 对非字符串同样返回 ''，直接用它
 * 兜底会把缺字段冒充成空文件。非字符串/超长仍按缺失丢弃：超长内容若折成空串，
 * UI 会把整段旧文误报成新建。
 */
function projectChangeFragment(value: unknown, max = 2_048): string | null {
  if (typeof value !== 'string' || value.length > max) return null;
  return safeLocalText(value, max);
}

function projectWorkspaceRoot(raw: unknown): string {
  const value = typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_STRING_ARG ? raw : '';
  if (!value) return '';
  const base = value.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? '';
  return safeLocalText(base, 256);
}

/** 工作区绝对路径的稳定短 hash（FNV-1a 32bit 前 6 位），供 renderer 区分同名目录。 */
function workspaceHash(raw: unknown): string | undefined {
  const value = typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_STRING_ARG ? raw : '';
  if (!value) return undefined;
  let h = 0x811c9dc5;
  for (const ch of value) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0').slice(0, 6);
}

/** usage 白名单投影：与 d.ts 同形，只收有限非负数，不凭模型价目推算成本。 */
function projectLocalStepUsage(raw: unknown): LocalStepUsageView | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const u = raw as Record<string, unknown>;
  const num = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
  const usage: LocalStepUsageView = {};
  const promptTokens = num(u.promptTokens);
  if (promptTokens !== undefined) usage.promptTokens = promptTokens;
  const completionTokens = num(u.completionTokens);
  if (completionTokens !== undefined) usage.completionTokens = completionTokens;
  const totalTokens = num(u.totalTokens);
  if (totalTokens !== undefined) usage.totalTokens = totalTokens;
  const costUsd = num(u.costUsd);
  if (costUsd !== undefined) usage.costUsd = costUsd;
  return Object.keys(usage).length > 0 ? usage : undefined;
}

/**
 * 工作区相对路径白名单投影（writtenFiles / change.path 共用）：只收相对路径，
 * 有界 200 字符；拒收绝对路径、盘符、URL、`..` 段与控制字符。
 * 路径按「路径」消毒而不是按自由文本：只抹令牌与绝对路径片段，不套用
 * `path/file/token/...` 字段名关键词替换（否则 src/file/guide.ts 会被截断）。
 */
function projectRelativePath(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (!value || value.length > 200) return '';
  if (/[\u0000-\u001f\u007f]/.test(value)) return '';
  if (value.startsWith('/') || value.startsWith('\\')) return '';
  if (/^[A-Za-z]:/.test(value) || value.includes('://')) return '';
  if (value.split(/[\\/]+/).some((segment) => segment === '..')) return '';
  const withoutSecrets = value
    .replace(LOCAL_SECRET_TOKEN_RE, '[redacted]')
    .replace(PATH_SECRET_FIELD_RE, '$1=[redacted]');
  return withoutSecrets.split(/(\s+)/).map((part) => {
    if (part.startsWith('/')) return '[path]';
    if (part.length >= 3 && part[1] === ':' && (part[2] === '/' || part[2] === '\\')) return '[path]';
    return part;
  }).join('');
}

/** writtenFiles 白名单投影：只收相对路径，脱敏、去重、最多 50 条。 */
function projectWrittenFiles(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const files: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (files.length >= 50) break;
    const safe = projectRelativePath(item);
    if (!safe || seen.has(safe)) continue;
    seen.add(safe);
    files.push(safe);
  }
  return files.length > 0 ? files : undefined;
}

function projectLocalStep(raw: unknown): LocalStepView | null {
  if (!isLocalRecord(raw)) return null;
  if (typeof raw.seq !== 'number' || !Number.isFinite(raw.seq)) return null;
  const summary = safeLocalText(raw.summary, 4096);
  const timestamp = boundedText(raw.timestamp, 64);
  if (!summary || !timestamp) return null;
  const step: LocalStepView = {
    seq: Math.floor(raw.seq),
    kind: oneOf(raw.kind, LOCAL_AGENT_STEP_KINDS, 'system'),
    summary,
    timestamp,
  };
  const stepId = boundedText(raw.stepId, 64);
  if (stepId) step.stepId = stepId;
  const detail = safeLocalText(raw.detail, MAX_CLIPBOARD_ARG);
  if (detail) step.detail = detail;
  const toolName = boundedText(raw.toolName, 256);
  if (toolName) step.toolName = toolName;
  const usage = projectLocalStepUsage(raw.usage);
  if (usage) step.usage = usage;
  // 结构化工具步骤：字段白名单 + 有界脱敏投影（change 是 edit 的替换片段，
  // before/after 按不可信文本处理：令牌/路径脱敏由 safeLocalText 负责）。
  const part = raw.toolPart;
  if (part && typeof part === 'object' && !Array.isArray(part)) {
    const p = part as Record<string, unknown>;
    const tool = boundedText(p.tool, 120);
    if (tool) {
      const view: NonNullable<LocalStepView['toolPart']> = {
        tool,
        status: p.status === 'ok' || p.status === 'error' || p.status === 'running' ? p.status : 'running',
      };
      const input = safeLocalTextClamped(p.input, 2_000);
      if (input.text) {
        view.input = input.text;
        if (input.truncated) view.inputTruncated = true;
      }
      const output = safeLocalTextClamped(p.output, 2_000);
      if (output.text) {
        view.output = output.text;
        if (output.truncated) {
          view.outputTruncated = true;
          view.outputChars = output.chars;
        }
      }
      const ch = p.change;
      if (ch && typeof ch === 'object' && !Array.isArray(ch)) {
        const c = ch as Record<string, unknown>;
        const path = projectRelativePath(c.path);
        const before = projectChangeFragment(c.before);
        const after = projectChangeFragment(c.after);
        // path 非空仍是前提；before/after 允许空串（新建/删除），空串不能被当缺字段丢掉。
        if (path && before !== null && after !== null) view.change = { path, before, after };
      }
      step.toolPart = view;
    }
  }
  const writtenFiles = projectWrittenFiles(raw.writtenFiles);
  if (writtenFiles) step.writtenFiles = writtenFiles;
  return step;
}

/** R16：审批选项 id 白名单投影（宿主给出的字符串数组，去重、有界 12 个）。 */
const APPROVAL_OPTION_ID_RE = /^[a-z][a-z0-9_]{0,40}$/;
const APPROVAL_DIGEST_RE = /^[A-Za-z0-9:_-]{6,128}$/;
const APPROVAL_DECIDED_BY_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
function projectApprovalOptionIds(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    if (out.length >= 12) break;
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (!APPROVAL_OPTION_ID_RE.test(id) || out.includes(id)) continue;
    out.push(id);
  }
  return out.length > 0 ? out : undefined;
}
function projectApprovalDigest(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const v = raw.trim();
  return APPROVAL_DIGEST_RE.test(v) ? v : undefined;
}
function projectApprovalDecidedBy(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const v = raw.trim();
  return APPROVAL_DECIDED_BY_RE.test(v) ? v : undefined;
}
function projectApprovalDecidedAt(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 64) return undefined;
  return Number.isFinite(Date.parse(raw)) ? raw : undefined;
}
/** 受影响路径：复用相对路径白名单（拒绝绝对路径/..），去重、有界 20 条、每条 ≤512。 */
function projectApprovalAffectedPaths(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= 20) break;
    const safe = projectRelativePath(item);
    if (!safe || safe.length > 512 || seen.has(safe)) continue;
    seen.add(safe);
    out.push(safe);
  }
  return out.length > 0 ? out : undefined;
}

function projectLocalApproval(raw: unknown): LocalApprovalView | null {
  if (!isLocalRecord(raw)) return null;
  const key = boundedText(raw.key);
  const createdAt = boundedText(raw.createdAt, 64);
  if (!key || !createdAt) return null;
  const view: LocalApprovalView = {
    key,
    title: safeLocalText(raw.title, 512),
    detail: safeLocalText(raw.detail, MAX_CLIPBOARD_ARG),
    createdAt,
    status: oneOf(raw.status, ['pending', 'granted', 'denied'] as const, 'pending'),
  };
  const scope = raw.scope;
  if (scope === 'once' || scope === 'session' || scope === 'workspace') view.scope = scope;
  const reason = safeLocalText(raw.reason, 2_000);
  if (reason) view.reason = reason;
  const tool = boundedText(raw.tool, 120);
  if (tool) view.tool = tool;
  const optionIds = projectApprovalOptionIds(raw.optionIds);
  if (optionIds) view.optionIds = optionIds;
  const policyFingerprint = projectApprovalDigest(raw.policyFingerprint);
  if (policyFingerprint) view.policyFingerprint = policyFingerprint;
  const argsDigest = projectApprovalDigest(raw.argsDigest);
  if (argsDigest) view.argsDigest = argsDigest;
  const decidedBy = projectApprovalDecidedBy(raw.decidedBy);
  if (decidedBy) view.decidedBy = decidedBy;
  const decidedAt = projectApprovalDecidedAt(raw.decidedAt);
  if (decidedAt) view.decidedAt = decidedAt;
  const affectedPaths = projectApprovalAffectedPaths(raw.affectedPaths);
  if (affectedPaths) view.affectedPaths = affectedPaths;
  return view;
}

/** 失败投影：稳定码/阶段白名单 + 有界脱敏 hint；绝不把原始 error 正文过桥。 */
function projectLocalFailure(raw: unknown): LocalFailureView | undefined {
  if (!isLocalRecord(raw)) return undefined;
  const hint = safeLocalText(raw.hint, 256);
  if (!hint) return undefined;
  const view: LocalFailureView = {
    code: oneOf(raw.code, LOCAL_FAILURE_CODES, 'unknown'),
    stage: oneOf(raw.stage, LOCAL_FAILURE_STAGES, 'run'),
    retryable: raw.retryable === true,
    hint,
  };
  if (typeof raw.stepSeq === 'number' && Number.isFinite(raw.stepSeq) && raw.stepSeq >= 1) {
    view.stepSeq = Math.floor(raw.stepSeq);
  }
  return view;
}

/** R27：会话思考档位只放行有界字符白名单；脏值按缺失处理，'off' 是合法值。 */
function projectThoughtLevel(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const level = raw.trim();
  return SESSION_THOUGHT_LEVEL_RE.test(level) ? level : undefined;
}

function projectLocalSessionSummary(raw: unknown): LocalSessionSummaryView | null {
  if (!isLocalRecord(raw)) return null;
  const id = boundedText(raw.id);
  if (!id) return null;
  const thoughtLevel = projectThoughtLevel(raw.thoughtLevel);
  const summary: LocalSessionSummaryView = {
    id,
    title: safeLocalText(raw.title, 256),
    goal: safeLocalText(raw.goal, MAX_CLIPBOARD_ARG),
    workspaceRoot: projectWorkspaceRoot(raw.workspaceRoot),
    status: oneOf(raw.status, LOCAL_AGENT_STATUSES, 'idle'),
    createdAt: boundedText(raw.createdAt, 64),
    updatedAt: boundedText(raw.updatedAt, 64),
    model: safeLocalText(raw.model, 256),
    ...(typeof raw.permissionMode === 'string'
      && (LOCAL_SESSION_PERMISSION_MODES as readonly string[]).includes(raw.permissionMode)
      ? { permissionMode: raw.permissionMode as SessionPermissionMode }
      : {}),
    ...(thoughtLevel ? { thoughtLevel } : {}),
    ...(raw.unreadAt === null
      ? { unreadAt: null }
      : typeof raw.unreadAt === 'string' && raw.unreadAt
        ? { unreadAt: boundedText(raw.unreadAt, 64) }
        : {}),
    ...(raw.pinned === true ? { pinned: true } : {}),
    ...(raw.archived === true ? { archived: true } : {}),
    ...(typeof raw.groupId === 'string' && raw.groupId
      ? { groupId: boundedText(raw.groupId, 128) }
      : raw.groupId === null ? { groupId: null } : {}),
    ...(typeof raw.order === 'number' && Number.isFinite(raw.order)
      ? { order: Math.max(-1_000_000, Math.min(1_000_000, Math.trunc(raw.order))) }
      : {}),
    ...(workspaceHash(raw.workspaceRoot) ? { workspaceHash: workspaceHash(raw.workspaceRoot) } : {}),
    ...(typeof raw.resumeState === 'string' ? { resumeState: raw.resumeState.slice(0, 32) } : {}),
    ...(typeof raw.resumeQueuePosition === 'number' && Number.isFinite(raw.resumeQueuePosition)
      ? { resumeQueuePosition: Math.max(0, Math.floor(raw.resumeQueuePosition)) } : {}),
    ...(typeof raw.resumeQueueTotal === 'number' && Number.isFinite(raw.resumeQueueTotal)
      ? { resumeQueueTotal: Math.max(0, Math.floor(raw.resumeQueueTotal)) } : {}),
  };
  const error = safeLocalText(raw.error, 2048);
  if (error) summary.error = error;
  const failure = projectLocalFailure(raw.lastFailure);
  if (failure) summary.lastFailure = failure;
  const parentId = boundedText(raw.parentId, 128);
  if (parentId) summary.parentId = parentId;
  const originStepId = boundedText(raw.originStepId, 128);
  if (originStepId) summary.originStepId = originStepId;
  const deletedAt = boundedText(raw.deletedAt, 64);
  if (deletedAt) summary.deletedAt = deletedAt;
  return summary;
}

function projectLocalSession(raw: unknown): LocalSessionView | null {
  const summary = projectLocalSessionSummary(raw);
  if (!summary) return null;
  const source = isLocalRecord(raw) ? raw : {};
  return {
    ...summary,
    steps: Array.isArray(source.steps)
      ? source.steps.map(projectLocalStep).filter((step): step is LocalStepView => step !== null)
      : [],
    approvals: Array.isArray(source.approvals)
      ? source.approvals.map(projectLocalApproval).filter((approval): approval is LocalApprovalView => approval !== null)
      : [],
  };
}

interface LocalSessionSearchHitView {
  sessionId: string;
  title: string;
  snippet: string;
}

/** 正文检索命中白名单投影：只回 id/标题/160 码点以内的脱敏片段。 */
function projectLocalSearchHits(raw: unknown): LocalSessionSearchHitView[] {
  if (!Array.isArray(raw)) return [];
  const hits: LocalSessionSearchHitView[] = [];
  for (const item of raw.slice(0, 20)) {
    if (!isLocalRecord(item)) continue;
    const sessionId = boundedText(item.sessionId, 128);
    if (!sessionId) continue;
    const snippet = sanitizeLocalText(String(item.snippet ?? '').slice(0, 2_048));
    hits.push({
      sessionId,
      title: safeLocalText(item.title, 256),
      snippet: localTextClip(snippet, 160).text,
    });
  }
  return hits;
}

/**
 * WB-06：导出信封投影。不能复用 projectLocalSession——它只返回会话视图，
 * 会把 format/version/exportedAt/conclusion 全部丢掉，导致单会话导出与
 * 「导出全部」契约不一致。这里保留白名单字段并复用会话/步骤/审批投影。
 */
function projectLocalSessionExport(raw: unknown): LocalSessionExportView | null {
  if (!isLocalRecord(raw) || raw.format !== 'auto-code-flow-local-session' || raw.version !== 1) return null;
  const exportedAt = boundedText(raw.exportedAt, 64);
  const session = projectLocalSession(raw);
  if (!exportedAt || !session) return null;
  const result: LocalSessionExportView = {
    format: 'auto-code-flow-local-session',
    version: 1,
    exportedAt,
    id: session.id,
    title: session.title,
    goal: session.goal,
    workspaceRoot: session.workspaceRoot,
    model: session.model,
    status: session.status,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    steps: session.steps,
    approvals: session.approvals,
  };
  if (session.deletedAt) result.deletedAt = session.deletedAt;
  const conclusion = isLocalRecord(raw.conclusion) ? raw.conclusion : null;
  if (conclusion) {
    const summary = safeLocalText(conclusion.summary, MAX_STRING_ARG);
    const timestamp = boundedText(conclusion.timestamp, 64);
    if (summary && timestamp) {
      result.conclusion = { summary, timestamp };
      const detail = safeLocalText(conclusion.detail, MAX_STRING_ARG);
      if (detail) result.conclusion.detail = detail;
    }
  }
  return result;
}

function maskLocalBaseUrl(raw: unknown): string {
  const value = typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_STRING_ARG ? raw : '';
  if (!value) return '';
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ''}/***`;
  } catch {
    const safe = safeLocalText(value, 512);
    const marker = safe.indexOf('://');
    return marker >= 0 ? `${safe.slice(0, marker + 3)}[redacted]` : '[redacted]';
  }
}

function projectLocalProvider(raw: unknown): LocalProviderView | null {
  if (!isLocalRecord(raw)) return null;
  const id = boundedText(raw.id);
  const label = safeLocalText(raw.label, 256);
  const model = safeLocalText(raw.model, 256);
  if (!id || !label || !model) return null;
  const explicitMask = safeLocalText(raw.baseUrlMasked, 512);
  const out: LocalProviderView = {
    id,
    label,
    model,
    baseUrlMasked: explicitMask || maskLocalBaseUrl(raw.baseUrl),
    apiKeyMasked: raw.apiKeyMasked === true || (typeof raw.apiKey === 'string' && raw.apiKey.length > 0),
    // 只信主进程布尔，不自行从 apiKey/apiKeyMasked 推断（防上游污染把明文误报成加密）。
    apiKeyPlaintext: raw.apiKeyPlaintext === true,
    enabled: raw.enabled === true,
  };
  if (Array.isArray(raw.models)) {
    const models = raw.models
      .map((m) => safeLocalText(m, 200))
      .filter((m): m is string => Boolean(m))
      .slice(0, 64);
    if (models.length > 0) out.models = models;
  }
  if (raw.apiFormat === 'openai-completions' || raw.apiFormat === 'openai-responses' || raw.apiFormat === 'anthropic-messages') {
    out.apiFormat = raw.apiFormat;
  }
  if (typeof raw.contextWindow === 'number' && Number.isFinite(raw.contextWindow)) out.contextWindow = raw.contextWindow;
  if (typeof raw.temperature === 'number' && Number.isFinite(raw.temperature)) out.temperature = raw.temperature;
  if (typeof raw.maxTokens === 'number' && Number.isFinite(raw.maxTokens)) out.maxTokens = raw.maxTokens;
  if (isLocalRecord(raw.modelConfigs)) {
    const modelConfigs: Record<string, LocalModelConfigView> = {};
    for (const [mKey, mRaw] of Object.entries(raw.modelConfigs)) {
      const idKey = safeLocalText(mKey, 200);
      if (!idKey || !isLocalRecord(mRaw)) continue;
      modelConfigs[idKey] = {
        ...(typeof mRaw.contextWindow === 'number' && Number.isFinite(mRaw.contextWindow) ? { contextWindow: mRaw.contextWindow } : {}),
        ...(typeof mRaw.maxTokens === 'number' && Number.isFinite(mRaw.maxTokens) ? { maxTokens: mRaw.maxTokens } : {}),
        ...(typeof mRaw.temperature === 'number' && Number.isFinite(mRaw.temperature) ? { temperature: mRaw.temperature } : {}),
        ...(typeof mRaw.reasoningEffort === 'string' && safeLocalText(mRaw.reasoningEffort, 32) ? { reasoningEffort: safeLocalText(mRaw.reasoningEffort, 32) } : {}),
        ...(typeof mRaw.thinkingBudget === 'number' && Number.isFinite(mRaw.thinkingBudget) ? { thinkingBudget: mRaw.thinkingBudget } : {}),
        ...(typeof mRaw.supportsVision === 'boolean' ? { supportsVision: mRaw.supportsVision } : {}),
        ...(typeof mRaw.supportsTools === 'boolean' ? { supportsTools: mRaw.supportsTools } : {}),
        ...(typeof mRaw.supportsJsonSchema === 'boolean' ? { supportsJsonSchema: mRaw.supportsJsonSchema } : {}),
        ...(typeof mRaw.supportsWebSearch === 'boolean' ? { supportsWebSearch: mRaw.supportsWebSearch } : {}),
      };
    }
    if (Object.keys(modelConfigs).length > 0) out.modelConfigs = modelConfigs;
  }
  if (typeof raw.reasoningEffort === 'string' && safeLocalText(raw.reasoningEffort, 32)) {
    out.reasoningEffort = safeLocalText(raw.reasoningEffort, 32);
  }
  if (typeof raw.supportsVision === 'boolean') out.supportsVision = raw.supportsVision;
  if (typeof raw.supportsTools === 'boolean') out.supportsTools = raw.supportsTools;
  if (typeof raw.timeoutMs === 'number' && Number.isFinite(raw.timeoutMs)) out.timeoutMs = raw.timeoutMs;
  if (isLocalRecord(raw.headers)) {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw.headers)) {
      const key = safeLocalText(k, 128);
      const val = safeLocalText(v, 1024);
      if (key && val) headers[key] = val;
    }
    if (Object.keys(headers).length > 0) out.headers = headers;
  }
  return out;
}

function projectLocalAgentEvent(raw: unknown): LocalAgentEventView | null {
  if (!isLocalRecord(raw)) return null;
  const sessionId = boundedText(raw.sessionId);
  const session = projectLocalSession(raw.session);
  if (!sessionId || !session) return null;
  return { sessionId, type: oneOf(raw.type, LOCAL_AGENT_EVENT_TYPES, 'status'), session };
}

function localAgentInput(value: unknown): Record<string, unknown> {
  return isLocalRecord(value) ? value : {};
}

function localAgentProviderConfigInput(value: unknown): Record<string, unknown> {
  const cfg = localAgentInput(value);
  const out: Record<string, unknown> = {
    kind: 'openai-compatible',
    baseUrl: asString(cfg.baseUrl, MAX_STRING_ARG),
    model: asString(cfg.model, 256),
  };
  if (typeof cfg.label === 'string' && cfg.label.length <= 128) out.label = cfg.label;
  if (typeof cfg.apiKey === 'string' && cfg.apiKey.length <= MAX_STRING_ARG) out.apiKey = cfg.apiKey;
  if (Array.isArray(cfg.models)) {
    out.models = cfg.models.filter((m): m is string => typeof m === 'string').map((m) => m.slice(0, 200)).slice(0, 64);
  }
  if (cfg.apiFormat === 'openai-completions' || cfg.apiFormat === 'openai-responses' || cfg.apiFormat === 'anthropic-messages') {
    out.apiFormat = cfg.apiFormat;
  }
  if (typeof cfg.contextWindow === 'number' && Number.isFinite(cfg.contextWindow)) out.contextWindow = cfg.contextWindow;
  if (typeof cfg.temperature === 'number' && Number.isFinite(cfg.temperature)) out.temperature = cfg.temperature;
  if (typeof cfg.maxTokens === 'number' && Number.isFinite(cfg.maxTokens)) out.maxTokens = cfg.maxTokens;
  if (isLocalRecord(cfg.modelConfigs)) {
    const modelConfigs: Record<string, LocalModelConfigView> = {};
    for (const [mKey, mRaw] of Object.entries(cfg.modelConfigs)) {
      const idKey = asString(mKey, 200);
      if (!idKey || !isLocalRecord(mRaw)) continue;
      modelConfigs[idKey] = {
        ...(typeof mRaw.contextWindow === 'number' && Number.isFinite(mRaw.contextWindow) ? { contextWindow: mRaw.contextWindow } : {}),
        ...(typeof mRaw.maxTokens === 'number' && Number.isFinite(mRaw.maxTokens) ? { maxTokens: mRaw.maxTokens } : {}),
        ...(typeof mRaw.temperature === 'number' && Number.isFinite(mRaw.temperature) ? { temperature: mRaw.temperature } : {}),
        ...(typeof mRaw.reasoningEffort === 'string' && mRaw.reasoningEffort.trim() ? { reasoningEffort: asString(mRaw.reasoningEffort, 32) } : {}),
        ...(typeof mRaw.thinkingBudget === 'number' && Number.isFinite(mRaw.thinkingBudget) ? { thinkingBudget: mRaw.thinkingBudget } : {}),
        ...(typeof mRaw.supportsVision === 'boolean' ? { supportsVision: mRaw.supportsVision } : {}),
        ...(typeof mRaw.supportsTools === 'boolean' ? { supportsTools: mRaw.supportsTools } : {}),
        ...(typeof mRaw.supportsJsonSchema === 'boolean' ? { supportsJsonSchema: mRaw.supportsJsonSchema } : {}),
        ...(typeof mRaw.supportsWebSearch === 'boolean' ? { supportsWebSearch: mRaw.supportsWebSearch } : {}),
      };
    }
    if (Object.keys(modelConfigs).length > 0) out.modelConfigs = modelConfigs;
  }
  if (typeof cfg.reasoningEffort === 'string' && cfg.reasoningEffort.trim()) {
    out.reasoningEffort = asString(cfg.reasoningEffort, 32);
  }
  if (typeof cfg.supportsVision === 'boolean') out.supportsVision = cfg.supportsVision;
  if (typeof cfg.supportsTools === 'boolean') out.supportsTools = cfg.supportsTools;
  if (typeof cfg.timeoutMs === 'number' && Number.isFinite(cfg.timeoutMs)) out.timeoutMs = cfg.timeoutMs;
  if (isLocalRecord(cfg.headers)) {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(cfg.headers)) {
      if (typeof v === 'string' && k.length <= 128 && v.length <= 1024) headers[k] = v;
    }
    if (Object.keys(headers).length > 0) out.headers = headers;
  }
  return out;
}

/**
 * R102-A1/C：channel 必须在调用点以字面量出现（否则等于把 channel 选择权交给页面）。
 * 因此这里接收**已绑定字面量 channel 的 thunk**，helper 只做 envelope 归一与投影，
 * 自身不出现 ipcRenderer.invoke —— 所有 invoke 调用点都在下方具名方法里逐字写明。
 */
async function invokeLocalAgent<T>(
  invoke: () => Promise<unknown>,
  project: (data: unknown) => T,
): Promise<LocalAgentResult<T>> {
  try {
    const res: unknown = await invoke();
    if (!isLocalRecord(res) || res.ok !== true) {
      const error = isLocalRecord(res) ? safeLocalText(res.error, 240) : '';
      return { ok: false, error: error || 'local_agent_failed' };
    }
    return { ok: true, data: project(res.data) };
  } catch {
    return { ok: false, error: 'local_agent_failed' };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// S9-BRIDGE：设置资源白名单桥。channel 在下方具名方法逐字绑定，helper 只做
// 信封归一 / 字段收敛；主进程仍是 kind / target / 字段的权威校验点。
// ─────────────────────────────────────────────────────────────────────────────
type SettingsBridgeResult<T> = { ok: true; data: T } | { ok: false; error: string };

function settingsPayload(value: unknown): Record<string, unknown> {
  if (!isLocalRecord(value)) return {};
  const out: Record<string, unknown> = {};
  for (const key of ['id', 'name', 'description', 'enabled', 'config', 'source', 'trusted', 'status', 'error']) {
    if (key in value) out[key] = value[key];
  }
  return out;
}

async function invokeSettings<T>(invoke: () => Promise<unknown>): Promise<SettingsBridgeResult<T>> {
  try {
    const res: unknown = await invoke();
    if (!isLocalRecord(res)) return { ok: false, error: 'settings_failed' };
    if (res.ok === false) {
      return { ok: false, error: boundedText(res.error, 240) || 'settings_failed' };
    }
    if (res.ok === true) return { ok: true, data: res.data as T };
    return { ok: false, error: 'settings_failed' };
  } catch {
    return { ok: false, error: 'settings_failed' };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// A-BRIDGE：连接中台高级操作（用户 JWT 管理面）。与 localAgent 同款 envelope
// 归一 + 字段白名单投影；channel 一律在下方具名方法里以字面量绑定 thunk。
// ─────────────────────────────────────────────────────────────────────────────
type AcfConsoleResult<T> = { ok: true; data: T } | { ok: false; error: string; status?: number };
interface AcfSessionViewLike {
  username: string;
  role: string;
  expiresAt: number;
  authenticated: boolean;
}

function acfInput(value: unknown): Record<string, unknown> {
  return isLocalRecord(value) ? value : {};
}

// ── C1（R361）：本机节点状态投影 ─────────────────────────────────────────────
const PERSONAL_NODE_STATES = [
  'unauthenticated', 'idle', 'registering', 'online', 'offline', 'conflict', 'error',
] as const;
export type PersonalNodeStateView = (typeof PERSONAL_NODE_STATES)[number];

export interface PersonalNodeStatusView {
  state: PersonalNodeStateView;
  nodeId: string | null;
  fingerprintTail: string;
  lastHeartbeatAt: string | null;
  lastError: string | null;
  clientVersion: string;
}

function isPersonalNodeState(value: unknown): value is PersonalNodeStateView {
  return typeof value === 'string' && (PERSONAL_NODE_STATES as readonly string[]).includes(value);
}

/**
 * 字段白名单投影：state 非法时回落 `error`（宁可显示异常，也不把坏状态当在线）。
 * nodeId 只保留前 8 位（排障锚点，不是身份凭据）。
 */
function projectPersonalNodeStatus(raw: unknown): PersonalNodeStatusView | null {
  if (!isLocalRecord(raw)) return null;
  const text = (value: unknown, max: number): string =>
    typeof value === 'string' ? value.slice(0, max) : '';
  const nodeIdRaw = text(raw.nodeId, 64);
  return {
    state: isPersonalNodeState(raw.state) ? raw.state : 'error',
    nodeId: nodeIdRaw ? nodeIdRaw.slice(0, 8) : null,
    fingerprintTail: text(raw.fingerprintTail, 8),
    lastHeartbeatAt: text(raw.lastHeartbeatAt, 40) || null,
    lastError: text(raw.lastError, 300) || null,
    clientVersion: text(raw.clientVersion, 32),
  };
}

/** 会话字段白名单：token/refreshToken/user.id 等多余字段一律丢弃。 */
function projectAcfSession(raw: unknown): AcfSessionViewLike | null {
  if (!isLocalRecord(raw)) return null;
  return {
    username: boundedText(raw.username, 256),
    role: boundedText(raw.role, 128),
    expiresAt:
      typeof raw.expiresAt === 'number' && Number.isFinite(raw.expiresAt) ? raw.expiresAt : 0,
    authenticated: raw.authenticated === true,
  };
}

/** 与 invokeLocalAgent 同构：helper 自身不出现 ipcRenderer.invoke。 */
async function invokeAcfConsole<T>(
  invoke: () => Promise<unknown>,
  project: (data: unknown) => T,
): Promise<AcfConsoleResult<T>> {
  try {
    const res: unknown = await invoke();
    if (!isLocalRecord(res) || res.ok !== true) {
      const error = isLocalRecord(res) ? safeLocalText(res.error, 300) : '';
      const status = isLocalRecord(res) && typeof res.status === 'number' ? res.status : undefined;
      return {
        ok: false,
        error: error || 'acf_console_failed',
        ...(status === undefined ? {} : { status }),
      };
    }
    return { ok: true, data: project(res.data) };
  } catch {
    return { ok: false, error: 'acf_console_failed' };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// C-CORE 文件上下文：相对路径与内容都在桥上收窄，绝对路径/超大载荷不进 renderer。
// ─────────────────────────────────────────────────────────────────────────────
const WORKSPACE_FILE_MAX = 200;
const WORKSPACE_PATH_MAX = 4096;
const GIT_DIFF_MAX_BRIDGE_BYTES = 512 * 1024;
const WORKSPACE_CONTENT_MAX = 2 * 1024 * 1024;

/** DL-18：列表仍是字符串数组，附 truncated/total 可枚举元信息（可跨 structuredClone）。 */
interface WorkspaceFileListView extends Array<string> {
  truncated?: boolean;
  total?: number;
}

function projectWorkspaceFileList(raw: unknown): WorkspaceFileListView {
  if (!Array.isArray(raw)) return [];
  const meta = raw as { truncated?: unknown; total?: unknown };
  const totalRaw = meta.total;
  const total = typeof totalRaw === 'number' && Number.isFinite(totalRaw) && totalRaw >= 0
    ? Math.trunc(totalRaw)
    : raw.length;
  const files = raw
    .filter(
      (entry): entry is string =>
        typeof entry === 'string' &&
        entry.length > 0 &&
        entry.length <= WORKSPACE_PATH_MAX &&
        !entry.startsWith('/') &&
        !/^[A-Za-z]:[\\/]/.test(entry),
    )
    .slice(0, WORKSPACE_FILE_MAX) as WorkspaceFileListView;
  Object.defineProperties(files, {
    truncated: {
      value: meta.truncated === true || total > files.length,
      enumerable: true,
      configurable: true,
    },
    total: { value: total, enumerable: true, configurable: true },
  });
  return files;
}

const WORKSPACE_DIR_MAX = 200;
const WORKSPACE_DIR_IGNORED = new Set(['node_modules', '.git', 'dist', 'build']);

interface WorkspaceDirEntryView {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size?: number;
}

interface WorkspaceDirListingView {
  entries: WorkspaceDirEntryView[];
  truncated: boolean;
  total: number;
}

/**
 * R29：目录懒加载投影。只放行「相对路径 + 单段 name + 非保留目录」的条目，
 * 绝对路径 / `..` / 反斜杠 / 符号链接（主进程已跳）一律丢弃；单层 ≤200 项。
 */
function projectWorkspaceDirListing(raw: unknown): WorkspaceDirListingView {
  if (!isLocalRecord(raw)) return { entries: [], truncated: false, total: 0 };  // mutation-residue-ok: 空目录早退：零条目零总量且未截断，属正常返回形状
  const source = Array.isArray(raw.entries) ? raw.entries : [];
  const entries: WorkspaceDirEntryView[] = [];
  const seen = new Set<string>();
  for (const item of source) {
    if (!isLocalRecord(item)) continue;
    const rawPath = typeof item.path === 'string' ? item.path : '';
    const name = typeof item.name === 'string' ? item.name : '';
    const type = item.type === 'dir' ? 'dir' : item.type === 'file' ? 'file' : null;
    if (!type || !rawPath || rawPath.length > WORKSPACE_PATH_MAX || !name || name.length > 255) continue;
    if (rawPath.startsWith('/') || rawPath.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(rawPath)) continue;
    if (rawPath.includes('\\') || rawPath.includes('\u0000') || name.includes('/') || name.includes('\\')) continue;
    const parts = rawPath.split('/');
    if (parts.some((part) => !part || part === '.' || part === '..' || WORKSPACE_DIR_IGNORED.has(part))) continue;
    if (parts[parts.length - 1] !== name || seen.has(rawPath)) continue;
    seen.add(rawPath);
    const entry: WorkspaceDirEntryView = { name, path: rawPath, type };
    if (type === 'file' && typeof item.size === 'number' && Number.isFinite(item.size) && item.size >= 0) {
      entry.size = Math.trunc(item.size);
    }
    entries.push(entry);
    if (entries.length >= WORKSPACE_DIR_MAX) break;
  }
  const totalRaw = typeof raw.total === 'number' && Number.isFinite(raw.total) && raw.total >= 0
    ? Math.trunc(raw.total)
    : entries.length;
  const total = Math.max(totalRaw, entries.length);
  return { entries, truncated: raw.truncated === true || total > entries.length, total };  // mutation-residue-ok: 截断派生比较 total 与已列数，方向未翻转，非变异体
}

function projectWorkspaceFile(raw: unknown): { path: string; content: string; size: number } {
  if (!isLocalRecord(raw)) return { path: '', content: '', size: 0 };
  const relPath =
    typeof raw.path === 'string' && raw.path.length <= WORKSPACE_PATH_MAX ? raw.path : '';
  const content = typeof raw.content === 'string' ? raw.content.slice(0, WORKSPACE_CONTENT_MAX) : '';
  const size =
    typeof raw.size === 'number' && Number.isFinite(raw.size) && raw.size >= 0
      ? raw.size
      : content.length;
  return { path: relPath, content, size };
}

interface WorkspaceGitFileEntryView {
  path: string;
  status: string;
  staged: boolean;
}

interface WorkspaceGitStatusView {
  isGitRepo: boolean;
  branch: string;
  dirtyCount: number;
  ahead?: number;
  behind?: number;
  upstream?: string;
  branches?: string[];
  remotes?: string[];
  /** R14：Git 写操作是否开启（主进程从 ConfigStore 合并；缺字段按旧桥兼容）。 */
  writesEnabled?: boolean;
  entries: WorkspaceGitFileEntryView[];
}

/** 上游目标白名单：只让 origin/main 这类安全 upstream 过桥。 */
function projectGitUpstreamTarget(value: unknown): string {
  const text = boundedText(value, 512);
  if (!text || /\s/.test(text) || /[\u0000-\u001f\u007f]/.test(text) || text.includes('..')) return '';
  const slash = text.indexOf('/');
  if (slash <= 0 || slash === text.length - 1) return '';
  if (text.startsWith('-') || text.slice(slash + 1).startsWith('-')) return '';
  return text;
}

/** switchBranch 目标白名单：本地分支名同主进程形状闸（单段名也合法，不要求含 `/`）。 */
function projectGitWriteBranchTarget(value: unknown): string {
  const text = boundedText(value, 200).trim();
  if (!text) return '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(text)) return '';
  if (text.startsWith('-') || text.startsWith('refs/') || text.includes('..')) return '';
  if (text.split('/').some((segment) => !segment || segment === '.' || segment === '..')) return '';
  return text;
}

/** push 显式 remote 白名单：与 main 进程同形状；只收安全 remote 名，不收 URL/凭据。 */
function projectGitWriteRemoteTarget(value: unknown): string {
  const text = boundedText(value, 200).trim();
  if (!text) return '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(text)) return '';
  if (text.startsWith('-') || text.includes('..')) return '';
  return text;
}

function projectWorkspaceGitStatus(raw: unknown): WorkspaceGitStatusView {
  if (!isLocalRecord(raw) || raw.isGitRepo !== true) {
    return { isGitRepo: false, branch: '', dirtyCount: 0, entries: [] };
  }
  const branch = boundedText(raw.branch, 200);
  const entries: WorkspaceGitFileEntryView[] = [];
  if (Array.isArray(raw.entries)) {
    for (const item of raw.entries) {
      if (entries.length >= WORKSPACE_FILE_MAX) break;
      if (!isLocalRecord(item)) continue;
      const entryPath = typeof item.path === 'string' ? item.path.trim() : '';
      if (
        !entryPath
        || entryPath.length > WORKSPACE_PATH_MAX
        || entryPath.startsWith('/')
        || entryPath.startsWith('\\')
        || /^[A-Za-z]:[\\/]/.test(entryPath)
        || entryPath.split(/[\\/]+/).some((seg) => seg === '..')
      ) {
        continue;
      }
      const status = boundedText(item.status, 4);
      if (!status) continue;
      entries.push({
        path: entryPath,
        status,
        staged: item.staged === true,
      });
    }
  }
  const dirtyCount = typeof raw.dirtyCount === 'number' && Number.isFinite(raw.dirtyCount) && raw.dirtyCount >= 0
    ? Math.trunc(raw.dirtyCount)
    : entries.length;
  const out: WorkspaceGitStatusView = {
    isGitRepo: true,
    branch,
    dirtyCount,
    entries,
  };
  if (typeof raw.ahead === 'number' && Number.isFinite(raw.ahead) && raw.ahead >= 0) {
    out.ahead = Math.trunc(raw.ahead);
  }
  if (typeof raw.behind === 'number' && Number.isFinite(raw.behind) && raw.behind >= 0) {
    out.behind = Math.trunc(raw.behind);
  }
  if (typeof raw.writesEnabled === 'boolean') out.writesEnabled = raw.writesEnabled;
  const upstream = projectGitUpstreamTarget(raw.upstream);
  if (upstream) out.upstream = upstream;
  if (Array.isArray(raw.branches)) {
    const branches: string[] = [];
    for (const item of raw.branches) {
      if (branches.length >= WORKSPACE_FILE_MAX) break;
      const branch = projectGitWriteBranchTarget(item);
      if (branch && !branches.includes(branch)) branches.push(branch);
    }
    out.branches = branches;
  }
  if (Array.isArray(raw.remotes)) {
    const remotes: string[] = [];
    for (const item of raw.remotes) {
      if (remotes.length >= WORKSPACE_FILE_MAX) break;
      const remote = projectGitWriteRemoteTarget(item);
      if (remote && !remotes.includes(remote)) remotes.push(remote);
    }
    out.remotes = remotes;
  }
  return out;
}

type GitWriteActionView =
  | 'stage'
  | 'unstage'
  | 'commit'
  | 'push'
  | 'switchBranch'
  | 'stageHunk'
  | 'unstageHunk'
  | 'revertHunk';

const GIT_HUNK_PATCH_MAX_BRIDGE_BYTES = 64 * 1024;
const QUICK_ASK_EXPAND_TABS_BRIDGE: ReadonlySet<string> = new Set([
  'status',
  'logs',
  'history',
  'apps',
  'console',
  'employee',
  'workbench',
  'config',
]);
const QUICK_ASK_PLAYBOOK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

interface GitWriteResultView {
  action: GitWriteActionView;
  paths?: string[];
  commit?: string;
  target?: string;
  summary: string;
  auditStepId: string;
  auditOk: boolean;
}

function isGitWriteActionView(value: unknown): value is GitWriteActionView {
  return value === 'stage'
    || value === 'unstage'
    || value === 'commit'
    || value === 'push'
    || value === 'switchBranch'
    || value === 'stageHunk'
    || value === 'unstageHunk'
    || value === 'revertHunk';
}

/** R9/R10/R12 Git 写回执字段白名单：只回 action/paths/commit/target/summary/auditStepId/auditOk。 */
function projectGitWriteResult(raw: unknown): GitWriteResultView {
  if (!isLocalRecord(raw) || !isGitWriteActionView(raw.action)) {
    throw new Error('invalid git write result');
  }
  const paths = Array.isArray(raw.paths)
    ? raw.paths
      .filter((item): item is string =>
        typeof item === 'string'
        && item.length > 0
        && item.length <= WORKSPACE_PATH_MAX
        && !item.startsWith('/')
        && !item.includes('\\')
        && !item.includes('\u0000'))
      .slice(0, 100)
    : [];
  const commit = typeof raw.commit === 'string' ? raw.commit.replace(/[^0-9a-f]/gi, '').slice(0, 64) : '';
  const target = raw.action === 'switchBranch'
    ? projectGitWriteBranchTarget(raw.target)
    : projectGitUpstreamTarget(raw.target);
  return {
    action: raw.action,
    ...(paths.length > 0 ? { paths } : {}),
    ...(commit ? { commit } : {}),
    ...((raw.action === 'push' || raw.action === 'switchBranch') && target ? { target } : {}),
    summary: typeof raw.summary === 'string' ? safeLocalText(raw.summary, 240) : '',
    auditStepId: typeof raw.auditStepId === 'string' ? raw.auditStepId.slice(0, 128) : '',
    auditOk: raw.auditOk === true,
  };
}

/** R31：Git worktree 回执字段白名单（list / create / remove 两种形状）。 */
function projectGitWorktreeResult(raw: unknown): Record<string, unknown> {
  if (!isLocalRecord(raw)) throw new Error('invalid git worktree result');
  const action = raw.action;
  if (action !== 'list' && action !== 'create' && action !== 'remove') {
    throw new Error('invalid git worktree result');
  }
  const summary = typeof raw.summary === 'string' ? safeLocalText(raw.summary, 240) : '';
  if (action === 'list') {
    const worktrees: Array<Record<string, unknown>> = [];
    if (Array.isArray(raw.worktrees)) {
      for (const item of raw.worktrees.slice(0, 200)) {
        if (!isLocalRecord(item)) continue;
        const entryPath = boundedText(item.path, WORKSPACE_PATH_MAX);
        if (!entryPath) continue;
        worktrees.push({
          path: entryPath,
          branch: boundedText(item.branch, 200),
          head: boundedText(item.head, 64),
          bare: item.bare === true,
          detached: item.detached === true,
        });
      }
    }
    return { action, worktrees, summary };
  }
  const branch = boundedText(raw.branch, 200);
  return {
    action,
    name: boundedText(raw.name, 64),
    path: boundedText(raw.path, WORKSPACE_PATH_MAX),
    ...(branch ? { branch } : {}),
    summary,
    auditStepId: typeof raw.auditStepId === 'string' ? raw.auditStepId.slice(0, 128) : '',
    auditOk: raw.auditOk === true,
  };
}

/** Wave 57 DESKTOP-1：结构化 Plan Exit 授予范围白名单投影（绝不把绝对 workspaceRoot 传回 renderer）。 */
interface LocalPlanApprovalGrantView {
  version: 1;
  planDigest: string;
  approvedStepIds: string[];
  skippedStepIds: string[];
  targetMode: 'guarded' | 'full_access';
  allowedScope: {
    tools: string[];
    pathPrefixes: string[];
    maxSideEffects: number;
  };
  sessionId?: string;
  approvedAt: string;
}

function projectLocalPlanGrant(raw: unknown): LocalPlanApprovalGrantView | null {
  if (!isLocalRecord(raw) || raw.version !== 1) return null;
  const planDigest = boundedText(raw.planDigest, 64).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(planDigest)) return null;
  const targetMode = raw.targetMode === 'guarded' || raw.targetMode === 'full_access'
    ? raw.targetMode
    : null;
  if (!targetMode || !isLocalRecord(raw.allowedScope)) return null;
  const approvedStepIds = Array.isArray(raw.approvedStepIds)
    ? raw.approvedStepIds.map((id) => boundedText(id, 128)).filter(Boolean).slice(0, 200)
    : [];
  const skippedStepIds = Array.isArray(raw.skippedStepIds)
    ? raw.skippedStepIds.map((id) => boundedText(id, 128)).filter(Boolean).slice(0, 200)
    : [];
  const scope = raw.allowedScope;
  const tools = Array.isArray(scope.tools)
    ? scope.tools.map((t) => boundedText(t, 64)).filter(Boolean).slice(0, 128)
    : [];
  const pathPrefixes = Array.isArray(scope.pathPrefixes)
    ? scope.pathPrefixes.map((p) => projectRelativePath(p)).filter(Boolean).slice(0, 128)
    : [];
  const maxSideEffects = typeof scope.maxSideEffects === 'number' && Number.isFinite(scope.maxSideEffects) && scope.maxSideEffects >= 0
    ? Math.min(200, Math.floor(scope.maxSideEffects))
    : 0;
  const sessionId = boundedText(raw.sessionId, 128);
  return {
    version: 1,
    planDigest,
    approvedStepIds,
    skippedStepIds,
    targetMode,
    allowedScope: { tools, pathPrefixes, maxSideEffects },
    ...(sessionId ? { sessionId } : {}),
    approvedAt: boundedText(raw.approvedAt, 64),
  };
}

/** Wave 57 DESKTOP-2：本地后台作业快照白名单投影（仅相对 cwd，脱敏字段）。 */
const LOCAL_JOB_STATUSES = ['running', 'completed', 'failed', 'stopped'] as const;
type LocalJobStatusView = (typeof LOCAL_JOB_STATUSES)[number];

interface LocalJobSnapshotView {
  jobId: string;
  sessionId: string;
  label: string;
  command: string;
  args: string[];
  cwdRelative: string;
  status: LocalJobStatusView;
  pid: number | null;
  startedAt: number;
  startedAtIso: string;
  endedAt: number | null;
  endedAtIso: string | null;
  elapsedMs: number;
  exitCode: number | null;
  signal: string | null;
  errorMessage: string | null;
  outputTotalBytes: number;
  outputStartCursor: number;
  outputTruncated: boolean;
}

function projectLocalJobSnapshot(raw: unknown): LocalJobSnapshotView | null {
  if (!isLocalRecord(raw)) return null;
  const jobId = boundedText(raw.jobId, 128);
  const sessionId = boundedText(raw.sessionId, 128);
  if (!jobId || !sessionId) return null;
  const numOrNull = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : null;
  const nonNeg = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0;
  const rawCwd = typeof raw.cwdRelative === 'string' ? raw.cwdRelative.trim() : '.';
  const cwdRelative = rawCwd === '.' ? '.' : (projectRelativePath(rawCwd) || '.');
  return {
    jobId,
    sessionId,
    label: safeLocalText(raw.label, 160),
    command: safeLocalText(raw.command, 512),
    args: Array.isArray(raw.args)
      ? raw.args.slice(0, 64).map((a) => safeLocalText(a, 1024))
      : [],
    cwdRelative,
    status: oneOf(raw.status, LOCAL_JOB_STATUSES, 'failed'),
    pid: numOrNull(raw.pid),
    startedAt: nonNeg(raw.startedAt),
    startedAtIso: boundedText(raw.startedAtIso, 64),
    endedAt: numOrNull(raw.endedAt),
    endedAtIso: boundedText(raw.endedAtIso, 64) || null,
    elapsedMs: nonNeg(raw.elapsedMs),
    exitCode: numOrNull(raw.exitCode),
    signal: boundedText(raw.signal, 32) || null,
    errorMessage: typeof raw.errorMessage === 'string' && raw.errorMessage
      ? safeLocalText(raw.errorMessage, 512)
      : null,
    outputTotalBytes: nonNeg(raw.outputTotalBytes),
    outputStartCursor: nonNeg(raw.outputStartCursor),
    outputTruncated: raw.outputTruncated === true,
  };
}

interface LocalJobReadOutputView {
  jobId: string;
  sessionId: string;
  status: LocalJobStatusView;
  chunk: string;
  fromCursor: number;
  nextCursor: number;
  earliestCursor: number;
  totalBytes: number;
  droppedBeforeCursor: boolean;
  hasMore: boolean;
  eof: boolean;
}

function projectLocalJobReadOutput(raw: unknown): LocalJobReadOutputView | null {
  if (!isLocalRecord(raw)) return null;
  const jobId = boundedText(raw.jobId, 128);
  const sessionId = boundedText(raw.sessionId, 128);
  if (!jobId || !sessionId) return null;
  const nonNeg = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0;
  return {
    jobId,
    sessionId,
    status: oneOf(raw.status, LOCAL_JOB_STATUSES, 'failed'),
    chunk: typeof raw.chunk === 'string' ? raw.chunk.slice(0, 256 * 1024) : '',
    fromCursor: nonNeg(raw.fromCursor),
    nextCursor: nonNeg(raw.nextCursor),
    earliestCursor: nonNeg(raw.earliestCursor),
    totalBytes: nonNeg(raw.totalBytes),
    droppedBeforeCursor: raw.droppedBeforeCursor === true,
    hasMore: raw.hasMore === true,
    eof: raw.eof === true,
  };
}

interface LocalJobStopResultView {
  jobId: string;
  stopped: boolean;
  alreadyTerminal: boolean;
  signalSent: 'SIGTERM' | 'SIGKILL' | null;
  status: LocalJobStatusView;
}

function projectLocalJobStopResult(raw: unknown): LocalJobStopResultView | null {
  if (!isLocalRecord(raw)) return null;
  const jobId = boundedText(raw.jobId, 128);
  if (!jobId) return null;
  const signalSent = raw.signalSent === 'SIGTERM' || raw.signalSent === 'SIGKILL'
    ? raw.signalSent
    : null;
  return {
    jobId,
    stopped: raw.stopped === true,
    alreadyTerminal: raw.alreadyTerminal === true,
    signalSent,
    status: oneOf(raw.status, LOCAL_JOB_STATUSES, 'stopped'),
  };
}

/** Wave 57 DESKTOP-3：OSC 133 终端命令块只读投影（字段白名单 + 4 KiB 有界输出）。 */
const TERMINAL_BLOCK_STATUSES = ['running', 'ok', 'failed'] as const;
interface TerminalCommandBlockView {
  id: string;
  seq: number;
  command: string;
  outputPreview: string;
  exitCode: number | null;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  status: (typeof TERMINAL_BLOCK_STATUSES)[number];
  redactionCount: number;
  outputTruncated: boolean;
}

function projectTerminalCommandBlock(raw: unknown): TerminalCommandBlockView | null {
  if (!isLocalRecord(raw)) return null;
  const id = boundedText(raw.id, 160);
  if (!id) return null;
  const numOrNull = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : null;
  const nonNeg = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0;
  return {
    id,
    seq: nonNeg(raw.seq),
    command: typeof raw.command === 'string' ? raw.command.slice(0, 1024) : '',
    outputPreview: typeof raw.outputPreview === 'string' ? raw.outputPreview.slice(0, 8 * 1024) : '',
    exitCode: numOrNull(raw.exitCode),
    startedAt: nonNeg(raw.startedAt),
    finishedAt: numOrNull(raw.finishedAt),
    durationMs: numOrNull(raw.durationMs),
    status: oneOf(raw.status, TERMINAL_BLOCK_STATUSES, 'ok'),
    redactionCount: nonNeg(raw.redactionCount),
    outputTruncated: raw.outputTruncated === true,
  };
}

/** Wave 58 DESKTOP-1：本地协同浏览快照白名单投影（仅允许非敏感响应头与有界 DOM/诊断字段）。 */
const LOCAL_BROWSER_ALLOWED_RESPONSE_HEADERS = new Set<string>([
  'content-type',
  'content-length',
  'cache-control',
  'content-security-policy',
  'x-frame-options',
  'x-content-type-options',
  'x-powered-by',
  'server',
  'etag',
  'last-modified',
  'vary',
  'access-control-allow-origin',
]);
const LOCAL_BROWSER_MATCH_SOURCES = ['default_localhost', 'explicit_allowlist'] as const;
const LOCAL_BROWSER_CONSOLE_LEVELS = ['error', 'warn', 'info'] as const;
const LOCAL_BROWSER_CONTROL_TAGS = ['a', 'button', 'input', 'select', 'textarea', 'form'] as const;

interface LocalBrowserSnapshotView {
  id: string;
  url: string;
  finalUrl: string;
  origin: string;
  matchSource: (typeof LOCAL_BROWSER_MATCH_SOURCES)[number];
  capturedAt: string;
  durationMs: number;
  httpStatus: number;
  httpStatusText: string;
  contentType: string;
  bodyBytes: number;
  bodyTruncated: boolean;
  redirectsFollowed: number;
  responseHeaders: Record<string, string>;
  title: string;
  metaDescription: string;
  headings: Array<{ level: 1 | 2 | 3 | 4 | 5 | 6; text: string; id?: string }>;
  interactiveControls: Array<{
    tag: (typeof LOCAL_BROWSER_CONTROL_TAGS)[number];
    type?: string;
    role?: string;
    label: string;
    name?: string;
    id?: string;
    href?: string;
    disabled: boolean;
  }>;
  domTextSummary: string;
  domTextTruncated: boolean;
  htmlMeta: {
    lang?: string;
    charset?: string;
    scriptCount: number;
    stylesheetCount: number;
    formCount: number;
    linkCount: number;
  };
  consoleEntries: Array<{
    level: (typeof LOCAL_BROWSER_CONSOLE_LEVELS)[number];
    message: string;
    source?: string;
    line?: number;
    column?: number;
    stack?: string;
    timestamp: string;
  }>;
  networkErrors: Array<{
    url: string;
    method: string;
    status: number | null;
    statusText?: string;
    errorText?: string;
    durationMs?: number;
    timestamp: string;
  }>;
  redactionCount: number;
}

type LocalBrowserUrlValidationView =
  | {
    ok: true;
    normalizedUrl: string;
    origin: string;
    protocol: 'http:' | 'https:';
    hostname: string;
    port: string;
    matchSource: (typeof LOCAL_BROWSER_MATCH_SOURCES)[number];
  }
  | {
    ok: false;
    errorCode: string;
    reason: string;
  };

function projectBrowserAllowlist(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .slice(0, 32)
    .map((item) => item.trim().slice(0, 256));
}

function projectLocalBrowserUrlValidation(raw: unknown): LocalBrowserUrlValidationView {
  if (!isLocalRecord(raw)) {
    return { ok: false, errorCode: 'invalid_url', reason: 'invalid_url' };
  }
  if (raw.ok === true) {
    const protocol = raw.protocol === 'https:' ? 'https:' : 'http:';
    return {
      ok: true,
      normalizedUrl: boundedText(raw.normalizedUrl, 2048),
      origin: boundedText(raw.origin, 256),
      protocol,
      hostname: boundedText(raw.hostname, 256),
      port: boundedText(raw.port, 16),
      matchSource: oneOf(raw.matchSource, LOCAL_BROWSER_MATCH_SOURCES, 'default_localhost'),
    };
  }
  return {
    ok: false,
    errorCode: boundedText(raw.errorCode, 64) || 'invalid_url',
    reason: boundedText(raw.reason, 240) || 'invalid_url',
  };
}

function projectLocalBrowserSnapshot(raw: unknown): LocalBrowserSnapshotView | null {
  if (!isLocalRecord(raw)) return null;
  const id = boundedText(raw.id, 128);
  const url = boundedText(raw.url, 2048);
  const finalUrl = boundedText(raw.finalUrl, 2048);
  if (!id || !url) return null;
  const nonNeg = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0;

  const responseHeaders: Record<string, string> = {};
  if (isLocalRecord(raw.responseHeaders)) {
    for (const [k, v] of Object.entries(raw.responseHeaders)) {
      const lower = k.toLowerCase();
      if (!LOCAL_BROWSER_ALLOWED_RESPONSE_HEADERS.has(lower)) continue;
      if (typeof v === 'string') responseHeaders[lower] = v.slice(0, 512);
    }
  }

  const headings: LocalBrowserSnapshotView['headings'] = [];
  if (Array.isArray(raw.headings)) {
    for (const item of raw.headings.slice(0, 40)) {
      if (!isLocalRecord(item)) continue;
      const lvl = typeof item.level === 'number' && Number.isInteger(item.level) && item.level >= 1 && item.level <= 6
        ? (item.level as 1 | 2 | 3 | 4 | 5 | 6)
        : 1;
      const text = boundedText(item.text, 240);
      if (!text) continue;
      const hId = boundedText(item.id, 128);
      headings.push({ level: lvl, text, ...(hId ? { id: hId } : {}) });
    }
  }

  const interactiveControls: LocalBrowserSnapshotView['interactiveControls'] = [];
  if (Array.isArray(raw.interactiveControls)) {
    for (const item of raw.interactiveControls.slice(0, 60)) {
      if (!isLocalRecord(item)) continue;
      const tag = oneOf(item.tag, LOCAL_BROWSER_CONTROL_TAGS, 'button');
      const label = boundedText(item.label, 240);
      const ctrlType = boundedText(item.type, 40);
      const role = boundedText(item.role, 40);
      const name = boundedText(item.name, 128);
      const ctrlId = boundedText(item.id, 128);
      const href = boundedText(item.href, 512);
      interactiveControls.push({
        tag,
        label,
        disabled: item.disabled === true,
        ...(ctrlType ? { type: ctrlType } : {}),
        ...(role ? { role } : {}),
        ...(name ? { name } : {}),
        ...(ctrlId ? { id: ctrlId } : {}),
        ...(href ? { href } : {}),
      });
    }
  }

  const rawMeta = isLocalRecord(raw.htmlMeta) ? raw.htmlMeta : {};
  const metaLang = boundedText(rawMeta.lang, 32);
  const metaCharset = boundedText(rawMeta.charset, 32);

  const consoleEntries: LocalBrowserSnapshotView['consoleEntries'] = [];
  if (Array.isArray(raw.consoleEntries)) {
    for (const item of raw.consoleEntries.slice(0, 50)) {
      if (!isLocalRecord(item)) continue;
      const message = boundedText(item.message, 1024);
      if (!message) continue;
      const source = boundedText(item.source, 512);
      const stack = boundedText(item.stack, 1024);
      const line = typeof item.line === 'number' && Number.isFinite(item.line) ? Math.trunc(item.line) : undefined;
      const column = typeof item.column === 'number' && Number.isFinite(item.column) ? Math.trunc(item.column) : undefined;
      consoleEntries.push({
        level: oneOf(item.level, LOCAL_BROWSER_CONSOLE_LEVELS, 'info'),
        message,
        timestamp: boundedText(item.timestamp, 64),
        ...(source ? { source } : {}),
        ...(line !== undefined ? { line } : {}),
        ...(column !== undefined ? { column } : {}),
        ...(stack ? { stack } : {}),
      });
    }
  }

  const networkErrors: LocalBrowserSnapshotView['networkErrors'] = [];
  if (Array.isArray(raw.networkErrors)) {
    for (const item of raw.networkErrors.slice(0, 50)) {
      if (!isLocalRecord(item)) continue;
      const errUrl = boundedText(item.url, 1024);
      if (!errUrl) continue;
      const status = typeof item.status === 'number' && Number.isFinite(item.status)
        ? Math.trunc(item.status)
        : null;
      const statusText = boundedText(item.statusText, 128);
      const errorText = boundedText(item.errorText, 512);
      const durationMs = typeof item.durationMs === 'number' && Number.isFinite(item.durationMs) && item.durationMs >= 0
        ? Math.trunc(item.durationMs)
        : undefined;
      networkErrors.push({
        url: errUrl,
        method: boundedText(item.method, 16) || 'GET',
        status,
        timestamp: boundedText(item.timestamp, 64),
        ...(statusText ? { statusText } : {}),
        ...(errorText ? { errorText } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
      });
    }
  }

  return {
    id,
    url,
    finalUrl: finalUrl || url,
    origin: boundedText(raw.origin, 256),
    matchSource: oneOf(raw.matchSource, LOCAL_BROWSER_MATCH_SOURCES, 'default_localhost'),
    capturedAt: boundedText(raw.capturedAt, 64),
    durationMs: nonNeg(raw.durationMs),
    httpStatus: nonNeg(raw.httpStatus),
    httpStatusText: boundedText(raw.httpStatusText, 128),
    contentType: boundedText(raw.contentType, 160),
    bodyBytes: nonNeg(raw.bodyBytes),
    bodyTruncated: raw.bodyTruncated === true,
    redirectsFollowed: nonNeg(raw.redirectsFollowed),
    responseHeaders,
    title: boundedText(raw.title, 256),
    metaDescription: boundedText(raw.metaDescription, 512),
    headings,
    interactiveControls,
    domTextSummary: typeof raw.domTextSummary === 'string' ? raw.domTextSummary.slice(0, 8 * 1024) : '',
    domTextTruncated: raw.domTextTruncated === true,
    htmlMeta: {
      ...(metaLang ? { lang: metaLang } : {}),
      ...(metaCharset ? { charset: metaCharset } : {}),
      scriptCount: nonNeg(rawMeta.scriptCount),
      stylesheetCount: nonNeg(rawMeta.stylesheetCount),
      formCount: nonNeg(rawMeta.formCount),
      linkCount: nonNeg(rawMeta.linkCount),
    },
    consoleEntries,
    networkErrors,
    redactionCount: nonNeg(raw.redactionCount),
  };
}

/** Wave 58 DESKTOP-2：工作区 Hooks & 本地 MCP 只读检查与演练白名单投影（绝不透出明文密钥与原始绝对路径）。 */
const LOCAL_HOOK_CONFIG_STATUSES = [
  'loaded',
  'missing',
  'unsafe_path',
  'too_large',
  'parse_error',
  'invalid_schema',
] as const;
const LOCAL_HOOK_EVENTS_BRIDGE = ['PreToolUse', 'PostToolUse', 'OnSessionStop'] as const;
const LOCAL_HOOK_ACTIONS_BRIDGE = ['deny_tool', 'require_approval', 'redact_output', 'notify_banner'] as const;
const LOCAL_HOOK_SEVERITIES_BRIDGE = ['info', 'warning', 'danger'] as const;
const LOCAL_HOOK_DECISIONS_BRIDGE = ['allow', 'require_approval', 'deny'] as const;
const LOCAL_HOOK_STOP_STATUSES_BRIDGE = ['succeeded', 'failed', 'aborted', 'stopped'] as const;
const LOCAL_MCP_TRANSPORTS_BRIDGE = ['stdio', 'http', 'sse', 'unknown'] as const;
const MASKED_MCP_ENV_CONSTANT = '••••••••';

interface LocalHookValidationIssueView {
  code: string;
  message: string;
  ruleIndex?: number;
  ruleId?: string;
  field?: string;
}

interface LocalHookRuleView {
  id: string;
  name?: string;
  description?: string;
  event: (typeof LOCAL_HOOK_EVENTS_BRIDGE)[number];
  enabled: boolean;
  action: (typeof LOCAL_HOOK_ACTIONS_BRIDGE)[number];
  matcher: {
    tool?: string;
    pathPrefix?: string;
    pathGlob?: string;
    argRegex?: string;
  };
  reason?: string;
  message?: string;
  severity: (typeof LOCAL_HOOK_SEVERITIES_BRIDGE)[number];
  pattern?: string;
  literal?: boolean;
  flags?: string;
  replacement?: string;
  sessionStatuses?: Array<(typeof LOCAL_HOOK_STOP_STATUSES_BRIDGE)[number]>;
}

interface LoadedLocalHooksConfigView {
  workspaceRoot: string;
  configPath: string;
  status: (typeof LOCAL_HOOK_CONFIG_STATUSES)[number];
  version: number;
  sizeBytes: number;
  rules: LocalHookRuleView[];
  issues: LocalHookValidationIssueView[];
  loadedAt: string;
}

interface LocalMcpServerBridgeView {
  name: string;
  transport: (typeof LOCAL_MCP_TRANSPORTS_BRIDGE)[number];
  enabled: boolean;
  command?: string;
  args: string[];
  url?: string;
  envKeys: string[];
  maskedEnv: Array<{ key: string; masked: '••••••••'; sensitive: boolean }>;
  hasEnvSecrets: boolean;
  headerKeys: string[];
  hasHeaderSecrets: boolean;
}

interface WorkspaceLocalMcpInspectionView {
  workspaceRoot: string;
  sourcePath: '.acf/mcp.json' | '.mcp.json' | null;
  status: (typeof LOCAL_HOOK_CONFIG_STATUSES)[number];
  sizeBytes: number;
  servers: LocalMcpServerBridgeView[];
  issues: LocalHookValidationIssueView[];
  inspectedAt: string;
}

interface WorkspaceHooksAndMcpSnapshotView {
  hooks: LoadedLocalHooksConfigView;
  mcp: WorkspaceLocalMcpInspectionView;
}

interface LocalHookMatchedRuleView {
  ruleId: string;
  ruleName?: string;
  event: (typeof LOCAL_HOOK_EVENTS_BRIDGE)[number];
  action: (typeof LOCAL_HOOK_ACTIONS_BRIDGE)[number];
  severity: (typeof LOCAL_HOOK_SEVERITIES_BRIDGE)[number];
  reason?: string;
  message?: string;
}

interface LocalHookNoticeView {
  ruleId: string;
  ruleName?: string;
  event: (typeof LOCAL_HOOK_EVENTS_BRIDGE)[number];
  severity: (typeof LOCAL_HOOK_SEVERITIES_BRIDGE)[number];
  message: string;
}

interface DryRunHookResultView {
  event: (typeof LOCAL_HOOK_EVENTS_BRIDGE)[number];
  toolName: string;
  path?: string;
  decision: (typeof LOCAL_HOOK_DECISIONS_BRIDGE)[number];
  reason?: string;
  matchedRules: LocalHookMatchedRuleView[];
  notices: LocalHookNoticeView[];
  redactedOutput?: string;
  redactionCount: number;
  appliedRedactionRuleIds: string[];
}

function projectHookIssues(raw: unknown): LocalHookValidationIssueView[] {
  if (!Array.isArray(raw)) return [];
  const out: LocalHookValidationIssueView[] = [];
  for (const item of raw.slice(0, 64)) {
    if (!isLocalRecord(item)) continue;
    const code = boundedText(item.code, 64);
    const message = safeLocalText(item.message, 320);
    if (!code || !message) continue;
    const ruleId = boundedText(item.ruleId, 128);
    const field = boundedText(item.field, 128);
    const ruleIndex = typeof item.ruleIndex === 'number' && Number.isInteger(item.ruleIndex) && item.ruleIndex >= 0
      ? item.ruleIndex
      : undefined;
    out.push({
      code,
      message,
      ...(ruleIndex !== undefined ? { ruleIndex } : {}),
      ...(ruleId ? { ruleId } : {}),
      ...(field ? { field } : {}),
    });
  }
  return out;
}

function projectHookRules(raw: unknown): LocalHookRuleView[] {
  if (!Array.isArray(raw)) return [];
  const out: LocalHookRuleView[] = [];
  for (const item of raw.slice(0, 64)) {
    if (!isLocalRecord(item)) continue;
    const id = boundedText(item.id, 128);
    if (!id) continue;
    const mRaw = isLocalRecord(item.matcher) ? item.matcher : {};
    const tool = boundedText(mRaw.tool, 256);
    const pathPrefix = boundedText(mRaw.pathPrefix, 512);
    const pathGlob = boundedText(mRaw.pathGlob, 256);
    const argRegex = boundedText(mRaw.argRegex, 256);
    const name = boundedText(item.name, 160);
    const description = boundedText(item.description, 320);
    const reason = boundedText(item.reason, 320);
    const message = boundedText(item.message, 320);
    const pattern = boundedText(item.pattern, 256);
    const flags = boundedText(item.flags, 16);
    const replacement = boundedText(item.replacement, 128);
    const sessionStatuses = Array.isArray(item.sessionStatuses)
      ? item.sessionStatuses
        .filter((s): s is (typeof LOCAL_HOOK_STOP_STATUSES_BRIDGE)[number] =>
          typeof s === 'string' && (LOCAL_HOOK_STOP_STATUSES_BRIDGE as readonly string[]).includes(s))
        .slice(0, 8)
      : undefined;
    out.push({
      id,
      ...(name ? { name } : {}),
      ...(description ? { description } : {}),
      event: oneOf(item.event, LOCAL_HOOK_EVENTS_BRIDGE, 'PreToolUse'),
      enabled: item.enabled !== false,
      action: oneOf(item.action, LOCAL_HOOK_ACTIONS_BRIDGE, 'notify_banner'),
      matcher: {
        ...(tool ? { tool } : {}),
        ...(pathPrefix ? { pathPrefix } : {}),
        ...(pathGlob ? { pathGlob } : {}),
        ...(argRegex ? { argRegex } : {}),
      },
      ...(reason ? { reason } : {}),
      ...(message ? { message } : {}),
      severity: oneOf(item.severity, LOCAL_HOOK_SEVERITIES_BRIDGE, 'info'),
      ...(pattern ? { pattern } : {}),
      ...(item.literal === true ? { literal: true } : {}),
      ...(flags ? { flags } : {}),
      ...(replacement ? { replacement } : {}),
      ...(sessionStatuses && sessionStatuses.length > 0 ? { sessionStatuses } : {}),
    });
  }
  return out;
}

function projectWorkspaceHooksAndMcpSnapshot(raw: unknown): WorkspaceHooksAndMcpSnapshotView | null {
  if (!isLocalRecord(raw) || !isLocalRecord(raw.hooks) || !isLocalRecord(raw.mcp)) return null;
  const nonNeg = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0;
  const h = raw.hooks;
  const m = raw.mcp;

  const servers: LocalMcpServerBridgeView[] = [];
  if (Array.isArray(m.servers)) {
    for (const item of m.servers.slice(0, 64)) {
      if (!isLocalRecord(item)) continue;
      const name = boundedText(item.name, 120);
      if (!name) continue;
      const command = boundedText(item.command, 200);
      const url = boundedText(item.url, 512);
      const args = Array.isArray(item.args)
        ? item.args.slice(0, 48).map((a) => boundedText(a, 240)).filter(Boolean)
        : [];
      const envKeys = Array.isArray(item.envKeys)
        ? item.envKeys.slice(0, 64).map((k) => boundedText(k, 128)).filter(Boolean)
        : [];
      const maskedEnv: LocalMcpServerBridgeView['maskedEnv'] = [];
      if (Array.isArray(item.maskedEnv)) {
        for (const entry of item.maskedEnv.slice(0, 64)) {
          if (!isLocalRecord(entry)) continue;
          const key = boundedText(entry.key, 128);
          if (!key) continue;
          // Constant mask literal: never propagate any raw env value or secret metadata across IPC.
          maskedEnv.push({
            key,
            masked: MASKED_MCP_ENV_CONSTANT,
            sensitive: entry.sensitive === true,
          });
        }
      }
      const headerKeys = Array.isArray(item.headerKeys)
        ? item.headerKeys.slice(0, 32).map((k) => boundedText(k, 128)).filter(Boolean)
        : [];
      servers.push({
        name,
        transport: oneOf(item.transport, LOCAL_MCP_TRANSPORTS_BRIDGE, 'unknown'),
        enabled: item.enabled !== false,
        ...(command ? { command } : {}),
        args,
        ...(url ? { url } : {}),
        envKeys,
        maskedEnv,
        hasEnvSecrets: item.hasEnvSecrets === true,
        headerKeys,
        hasHeaderSecrets: item.hasHeaderSecrets === true,
      });
    }
  }

  const sourcePath: '.acf/mcp.json' | '.mcp.json' | null =
    m.sourcePath === '.acf/mcp.json' || m.sourcePath === '.mcp.json' ? m.sourcePath : null;

  return {
    hooks: {
      // Never echo raw absolute workspaceRoot back through preload.
      workspaceRoot: '',
      configPath: boundedText(h.configPath, 128) || '.acf/hooks.json',
      status: oneOf(h.status, LOCAL_HOOK_CONFIG_STATUSES, 'missing'),
      version: nonNeg(h.version) || 1,
      sizeBytes: nonNeg(h.sizeBytes),
      rules: projectHookRules(h.rules),
      issues: projectHookIssues(h.issues),
      loadedAt: boundedText(h.loadedAt, 64),
    },
    mcp: {
      workspaceRoot: '',
      sourcePath,
      status: oneOf(m.status, LOCAL_HOOK_CONFIG_STATUSES, 'missing'),
      sizeBytes: nonNeg(m.sizeBytes),
      servers,
      issues: projectHookIssues(m.issues),
      inspectedAt: boundedText(m.inspectedAt, 64),
    },
  };
}

function projectDryRunHookResult(raw: unknown): DryRunHookResultView | null {
  if (!isLocalRecord(raw)) return null;
  const nonNeg = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0;
  const matchedRules: LocalHookMatchedRuleView[] = [];
  if (Array.isArray(raw.matchedRules)) {
    for (const item of raw.matchedRules.slice(0, 64)) {
      if (!isLocalRecord(item)) continue;
      const ruleId = boundedText(item.ruleId, 128);
      if (!ruleId) continue;
      const ruleName = boundedText(item.ruleName, 160);
      const reason = boundedText(item.reason, 320);
      const message = boundedText(item.message, 320);
      matchedRules.push({
        ruleId,
        ...(ruleName ? { ruleName } : {}),
        event: oneOf(item.event, LOCAL_HOOK_EVENTS_BRIDGE, 'PreToolUse'),
        action: oneOf(item.action, LOCAL_HOOK_ACTIONS_BRIDGE, 'notify_banner'),
        severity: oneOf(item.severity, LOCAL_HOOK_SEVERITIES_BRIDGE, 'info'),
        ...(reason ? { reason } : {}),
        ...(message ? { message } : {}),
      });
    }
  }
  const notices: LocalHookNoticeView[] = [];
  if (Array.isArray(raw.notices)) {
    for (const item of raw.notices.slice(0, 16)) {
      if (!isLocalRecord(item)) continue;
      const ruleId = boundedText(item.ruleId, 128);
      const message = boundedText(item.message, 320);
      if (!ruleId || !message) continue;
      const ruleName = boundedText(item.ruleName, 160);
      notices.push({
        ruleId,
        ...(ruleName ? { ruleName } : {}),
        event: oneOf(item.event, LOCAL_HOOK_EVENTS_BRIDGE, 'PreToolUse'),
        severity: oneOf(item.severity, LOCAL_HOOK_SEVERITIES_BRIDGE, 'info'),
        message,
      });
    }
  }
  const relPath = boundedText(raw.path, 1024);
  const reason = boundedText(raw.reason, 320);
  const appliedRedactionRuleIds = Array.isArray(raw.appliedRedactionRuleIds)
    ? raw.appliedRedactionRuleIds.slice(0, 64).map((id) => boundedText(id, 128)).filter(Boolean)
    : [];
  return {
    event: oneOf(raw.event, LOCAL_HOOK_EVENTS_BRIDGE, 'PreToolUse'),
    toolName: boundedText(raw.toolName, 256),
    ...(relPath ? { path: relPath } : {}),
    decision: oneOf(raw.decision, LOCAL_HOOK_DECISIONS_BRIDGE, 'allow'),
    ...(reason ? { reason } : {}),
    matchedRules,
    notices,
    ...(typeof raw.redactedOutput === 'string'
      ? { redactedOutput: raw.redactedOutput.slice(0, 256 * 1024) }
      : {}),
    redactionCount: nonNeg(raw.redactionCount),
    appliedRedactionRuleIds,
  };
}

// 中台连接状态/本机程序：字段白名单投影。凭据字段在此处被结构性丢弃。
const CONNECTION_STATE_VALUES = ['unconfigured', 'connecting', 'connected', 'unreachable', 'auth_invalid'] as const;
const CONNECTION_REASON_VALUES = ['unconfigured', 'not_probed', 'ok', 'network', 'unauthorized', 'version', 'timeout'] as const;

function projectConnectionStatus(raw: unknown): {
  state: typeof CONNECTION_STATE_VALUES[number];
  reason: typeof CONNECTION_REASON_VALUES[number];
  message: string;
  checkedAt: string;
  baseUrlMasked: string;
  version: string;
} {
  const rec = isLocalRecord(raw) ? raw : {};
  return {
    state: oneOf(rec.state, CONNECTION_STATE_VALUES, 'connecting'),
    reason: oneOf(rec.reason, CONNECTION_REASON_VALUES, 'network'),
    message: boundedText(rec.message, 240),
    checkedAt: boundedText(rec.checkedAt, 40),
    baseUrlMasked: boundedText(rec.baseUrlMasked, 240),
    version: boundedText(rec.version, 64),
  };
}

function projectLocalPrograms(raw: unknown): Array<{ id: string; name: string; status: string; address: string }> {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 100).map((item) => {
    const rec = isLocalRecord(item) ? item : {};
    return {
      id: boundedText(rec.id, 120),
      name: boundedText(rec.name, 160),
      status: boundedText(rec.status, 60),
      address: boundedText(rec.address, 240),
    };
  }).filter((item) => item.name.length > 0 || item.address.length > 0);
}

// ── 工作台本机部署程序：复用既有 apps:* / executor:status 通道，只加白名单投影 ──
interface LocalDeployedAppView {
  appId: string;
  appName: string | null;
  deploymentId: string;
  version: string | null;
  releaseKey: string;
  isCurrent: boolean;
  hasLog: boolean;
  runMode: string | null;
}
type LocalRunningMapView = Record<string, { pid?: number; running?: boolean }>;
interface LocalAppLogView {
  lines: string[];
  totalLines?: number;
  missing?: boolean;
  error?: string;
  truncated?: boolean;
}
// 与 local-app-control-view.ts 的同名接口同形；retryable 只在 503 停机拒绝时出现。
interface LocalAppControlResultView { ok: boolean; error?: string; retryable?: true }

function projectLocalDeployedApps(raw: unknown): LocalDeployedAppView[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 200).map((item): LocalDeployedAppView | null => {
    if (!isLocalRecord(item)) return null;
    const appId = boundedText(item.appId, 120);
    if (!appId) return null;
    const appName = boundedText(item.appName, 160) || null;
    const version = boundedText(item.version, 80) || null;
    const runMode = boundedText(item.runMode, 40) || null;
    return {
      appId,
      appName,
      deploymentId: boundedText(item.deploymentId, 120),
      version,
      releaseKey: boundedText(item.releaseKey, 240),
      isCurrent: item.isCurrent === true,
      hasLog: item.hasLog === true,
      runMode,
    };
  }).filter((item): item is LocalDeployedAppView => item !== null);
}

function projectLocalRunningApps(raw: unknown): LocalRunningMapView {
  if (!isLocalRecord(raw)) return {};
  const out: LocalRunningMapView = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= 200 || key.length === 0 || key.length > 120) break;
    if (!isLocalRecord(value)) continue;
    const pid = typeof value.pid === 'number' && Number.isFinite(value.pid) && value.pid >= 0
      ? Math.trunc(value.pid)
      : undefined;
    out[key] = {
      running: value.running === true,
      ...(pid !== undefined ? { pid } : {}),
    };
    count += 1;
  }
  return out;
}

function projectLocalAppLog(raw: unknown): LocalAppLogView {
  const rec = isLocalRecord(raw) ? raw : {};
  const lines = Array.isArray(rec.lines)
    ? rec.lines.slice(0, 300).map((line) => boundedText(line, 4096)).filter(Boolean)
    : [];
  const totalLines = typeof rec.totalLines === 'number' && Number.isFinite(rec.totalLines)
    ? Math.trunc(rec.totalLines)
    : undefined;
  return {
    lines,
    ...(totalLines !== undefined ? { totalLines } : {}),
    ...(rec.missing === true ? { missing: true } : {}),
    ...(typeof rec.error === 'string' ? { error: safeLocalText(rec.error, 240) } : {}),
    ...(rec.truncated === true ? { truncated: true } : {}), // mutation-residue-ok: 条件投影仅在原值为 true 时透出，不是把派生字段钉成常量
  };
}

// retryable 投影外提：投影逻辑零依赖（消毒函数注入），裸 node 可驱动真分支——
// 「字段在中途被吃掉」这类缺陷靠源码文本锚点抓不到（源码里字还在、值没透出去）。
// 字段契约（只认严格 true，`"false"` 不得真值化）见该文件头注。
const projectLocalAppControlView = (raw: unknown): LocalAppControlResultView =>
  projectLocalAppControl(raw, safeLocalText, 240);

/** apps:* 是裸返回值（非 localAgent 信封）：这里统一补信封，错误码不泄漏原文。 */
async function invokeLocalAppBridge<T>(
  invoke: () => Promise<unknown>,
  project: (data: unknown) => T,
): Promise<LocalAgentResult<T>> {
  try {
    const raw = await invoke();
    // 失败面同样要透 retryable（503 停机拒绝）：这一层此前把整个 raw 丢掉，
    // 只剩 error ⇒ 后面三跳再怎么投影都拿不到字段。形状在 view 模块里，可裸 node 驱动。
    if (isLocalRecord(raw) && raw.ok === false) {
      return localAppFailureEnvelope(raw, safeLocalText, 240);
    }
    return { ok: true, data: project(raw) };
  } catch {
    return { ok: false, error: 'local_app_failed' };
  }
}

function localAppLocator(raw: unknown): { appId: string; releaseKey: string } | null {
  if (!isLocalRecord(raw)) return null;
  const appId = asString(raw.appId);
  const releaseKey = asString(raw.releaseKey);
  return appId && releaseKey ? { appId, releaseKey } : null;
}

/** logPath 只在 preload 内从 apps:list 反查；renderer 永远拿不到绝对路径。 */
function localAppLogEntry(raw: unknown, appId: string, releaseKey: string): string {
  if (!Array.isArray(raw)) return '';
  for (const item of raw.slice(0, 200)) {
    if (!isLocalRecord(item)) continue;
    if (
      item.appId === appId
      && item.releaseKey === releaseKey
      && typeof item.logPath === 'string'
      && item.logPath.length > 0
      && item.logPath.length <= MAX_STRING_ARG
    ) return item.logPath;
  }
  return '';
}

async function invokeLocalAppLog(
  listInvoke: () => Promise<unknown>,
  readInvoke: (logPath: string) => Promise<unknown>,
  appId: string,
  releaseKey: string,
): Promise<LocalAgentResult<LocalAppLogView>> {
  try {
    const raw = await listInvoke();
    const logPath = localAppLogEntry(raw, appId, releaseKey);
    if (!logPath) return { ok: false, error: 'local_app_log_missing' };
    return { ok: true, data: projectLocalAppLog(await readInvoke(logPath)) };
  } catch {
    return { ok: false, error: 'local_app_failed' };
  }
}

contextBridge.exposeInMainWorld('electronAPI', {
  // 配置
  getConfig: () => ipcRenderer.invoke('config:get'),
  // ⑤ 首帧防闪同步快照（值域已收窄，theme-init 直接读；不是函数，不需要 IPC 往返）
  bootTheme: bootTheme,
  saveConfig: (cfg: Record<string, unknown>) => ipcRenderer.invoke('config:save', cfg),
  saveAndCloseWizard: (cfg: Record<string, unknown>) =>
    ipcRenderer.invoke('config:save-and-close-wizard', cfg),
  testConnection: (url: string) =>
    ipcRenderer.invoke('config:test-connection', asString(url)),
  // 首启向导「解释器下载源」步：并行探测官方源与国内镜像的连通性（收到任一
  // HTTP 应答即算可达），供页内展示与自动推荐。探测语义见 ipc-handlers。
  testInterpreterSource: () => ipcRenderer.invoke('config:test-interpreter-source'),
  // 重新运行初始化向导（配置页入口）：唤出/聚焦向导窗口；向导保存走既有
  // config:save-and-close-wizard 链路，未保存前关闭不改动任何配置。
  openWizard: () => ipcRenderer.invoke('config:open-wizard'),
  // 阶段 A（ADR-044）：打开业务工作台（独立 partition，不带执行器凭据）。
  openWorkbench: () => ipcRenderer.invoke('workbench:open'),
  // Agent 托管实时事件（工作台与状态页共用同一份推流，桥上只做最小透传）。
  onAgentLiveEvent: (cb: (event: unknown) => void) => {
    const handler = (_: Electron.IpcRendererEvent, event: unknown) => cb(event);
    ipcRenderer.on('agent:live-event', handler);
    return () => ipcRenderer.removeListener('agent:live-event', handler);
  },
  // B-8：host 透传——端口可用性检测必须按调用方表单的 executorHost 监听
  // （与执行器实际 bind 的 host 同源），缺省仍回落 0.0.0.0（主进程归一化）。
  checkPort: (port: number, host?: string) => ipcRenderer.invoke('config:check-port', port, host),
  // python_task_multiversion：设置页诊断——回报**实际生效**的 uv 与解释器池
  // （纯读、不 spawn 进程），让"配置没生效"这类问题当场可见。
  getPythonEnvStatus: () => ipcRenderer.invoke('config:python-env-status'),

  // 配置导出 / 导入（拓展包）：主进程 saveDialog/openDialog + 文件读写都在
  // 主进程侧完成，渲染层只传回结果。导出内容是 getAllMasked() 的掩码配置
  // （token 不落明文）；导入走 config:save 同一条消毒+保存链路。
  exportConfig: () => ipcRenderer.invoke('config:export'),
  importConfig: () => ipcRenderer.invoke('config:import'),
  // Wave 55 DESKTOP-2 (R9 #6): 加密便携备份保险箱（scrypt + AES-256-GCM + SHA-256 清单）。
  exportVault: (input: {
    passphrase: string;
    localState?: Record<string, unknown>;
    entries?: Record<string, unknown>;
    note?: string;
  }) => {
    const raw = localAgentInput(input);
    const passphrase = typeof raw.passphrase === 'string' ? raw.passphrase : '';
    const localState = isLocalRecord(raw.localState) ? raw.localState : undefined;
    const entries = isLocalRecord(raw.entries) ? raw.entries : undefined;
    const note = typeof raw.note === 'string' ? raw.note.slice(0, 500) : undefined;
    return ipcRenderer.invoke('vault:export', {
      passphrase,
      ...(localState ? { localState } : {}),
      ...(entries ? { entries } : {}),
      ...(note ? { note } : {}),
    });
  },
  inspectVault: () => ipcRenderer.invoke('vault:inspect'),
  importVault: (input: {
    passphrase: string;
    selectionId?: string;
    applyConfig?: boolean;
  }) => {
    const raw = localAgentInput(input);
    const passphrase = typeof raw.passphrase === 'string' ? raw.passphrase : '';
    const selectionId = typeof raw.selectionId === 'string' ? raw.selectionId.trim().slice(0, 64) : undefined;
    const applyConfig = raw.applyConfig === false ? false : true;
    return ipcRenderer.invoke('vault:import', {
      passphrase,
      ...(selectionId ? { selectionId } : {}),
      applyConfig,
    });
  },
  // Wave 55 DESKTOP-3: 本地文件监听自动化触发器（list / sync / simulate / clearHistory / pickDirectory + 事件推送）。
  fileTriggers: {
    list: () => ipcRenderer.invoke('fileTriggers:list'),
    sync: (rules: unknown[]) =>
      ipcRenderer.invoke('fileTriggers:sync', Array.isArray(rules) ? rules.slice(0, 64) : []),
    simulate: (input: {
      ruleId: string;
      relativePath: string;
      eventType: 'create' | 'change' | 'delete';
      overrideRule?: unknown;
    }) => {
      const raw = localAgentInput(input);
      const ruleId = typeof raw.ruleId === 'string' ? raw.ruleId.trim().slice(0, 128) : '';
      const relativePath = typeof raw.relativePath === 'string' ? raw.relativePath.slice(0, 2048) : '';
      const eventType =
        raw.eventType === 'create' || raw.eventType === 'change' || raw.eventType === 'delete'
          ? raw.eventType
          : 'change';
      return ipcRenderer.invoke('fileTriggers:simulate', {
        ruleId,
        relativePath,
        eventType,
        ...(isLocalRecord(raw.overrideRule) ? { overrideRule: raw.overrideRule } : {}),
      });
    },
    clearHistory: () => ipcRenderer.invoke('fileTriggers:clearHistory'),
    pickDirectory: () => ipcRenderer.invoke('fileTriggers:pickDirectory'),
    onFired: (cb: (payload: unknown) => void) => {
      if (typeof cb !== 'function') return () => {};
      const listener = (_event: unknown, payload: unknown): void => cb(payload);
      ipcRenderer.on('fileTriggers:fired', listener);
      return () => {
        ipcRenderer.removeListener('fileTriggers:fired', listener);
      };
    },
    onHistoryUpdated: (cb: (entry: unknown) => void) => {
      if (typeof cb !== 'function') return () => {};
      const listener = (_event: unknown, entry: unknown): void => cb(entry);
      ipcRenderer.on('fileTriggers:history-updated', listener);
      return () => {
        ipcRenderer.removeListener('fileTriggers:history-updated', listener);
      };
    },
  },
  // PLAN-EXECUTOR-DESKTOP-UX 5.2：诊断报告导出——把环境/配置(脱敏)/健康/
  // 工作目录/最近日志拼成**单一 JSON 包**经 saveDialog 落盘。载荷由主进程的
  // 纯函数 buildDiagnosticReport() 组装（凭据恒掩码，见 export-flows.ts），
  // 渲染层只收结果路径，永远拿不到报告内容本身。
  exportDiagnosticReport: () => ipcRenderer.invoke('diagnostics:export'),
  // PLAN-EXECUTOR-DESKTOP-UX 5.1：健康检查面板的只读取数。主进程内部走
  // **同一个** collectDiagnosticInputs + buildDiagnosticReport，只投影
  // runtime / health / workDir 三段（不带 config 与 recentLogs）；渲染层
  // 因此不必自己探 /health 或 statfs（那会形成第二套真值源）。
  getHealthPanel: () => ipcRenderer.invoke('diagnostics:health-panel'),
  /** Wave 56 DESKTOP-1：7 项本地工作站环境体检（脱敏报告，不含凭据）。 */
  runLocalDoctor: () => ipcRenderer.invoke('diagnostics:local-doctor'),
  /**
   * W31-C2/C3（Wave 31）：本机执行器 /health 的只读白名单投影
   * （CPU/内存/磁盘/worker 池 / 409 冲突态 / 权威 runningCount）。
   * 渲染层不自己发 HTTP：唯一真值源仍是主进程（health-panel.ts 头注纪律）。
   */
  getExecutorHealth: () => ipcRenderer.invoke('diagnostics:executor-health'),
  // Wave 25 C12：诊断包导出（脱敏 zip，本地保存，不上传）。
  exportDiagnosticsBundle: () => ipcRenderer.invoke('acfConsole:diagnosticsExportBundle'),
  // TR-08：最近一次系统通知不可用的原因（isSupported=false / show() 抛错）。
  // 只读布尔级状态；设置页据此在「系统通知」下方显示应用内降级提示。
  getNotifierFailure: () => ipcRenderer.invoke('notifier:get-last-failure'),
  // P1 #8：主进程专注/勿扰模式读取与同步（all / critical_only / silent_digest + 可选过期毫秒时间戳）。
  getFocusMode: () => ipcRenderer.invoke('notifier:get-focus-mode'),
  onFocusModeChanged: (
    cb: (state: { mode: 'all' | 'critical_only' | 'silent_digest'; untilMs: number | null }) => void,
  ) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_event: unknown, raw: unknown): void => {
      if (!isLocalRecord(raw)) return;
      const mode =
        raw.mode === 'all' || raw.mode === 'critical_only' || raw.mode === 'silent_digest'
          ? raw.mode
          : null;
      if (!mode) return;
      const untilMs =
        typeof raw.untilMs === 'number' && Number.isFinite(raw.untilMs)
          ? Math.trunc(raw.untilMs)
          : null;
      cb({ mode, untilMs });
    };
    ipcRenderer.on('notifier:focus-mode-changed', listener);
    return () => {
      ipcRenderer.removeListener('notifier:focus-mode-changed', listener);
    };
  },
  setFocusMode: (input: {
    mode: 'all' | 'critical_only' | 'silent_digest';
    untilMs: number | null;
  }) => {
    const raw = localAgentInput(input);
    const mode =
      raw.mode === 'all' || raw.mode === 'critical_only' || raw.mode === 'silent_digest'
        ? raw.mode
        : null;
    if (!mode) return Promise.resolve({ ok: false, error: 'invalid_focus_mode' });
    const untilMs =
      raw.untilMs === null || raw.untilMs === undefined
        ? null
        : typeof raw.untilMs === 'number' && Number.isFinite(raw.untilMs)
          ? Math.trunc(raw.untilMs)
          : undefined;
    if (untilMs === undefined) return Promise.resolve({ ok: false, error: 'invalid_focus_until' });
    return ipcRenderer.invoke('notifier:set-focus-mode', { mode, untilMs });
  },

  // Agent 托管状态（P7b，只读）——设置页 Agent 组的状态行；旧版 preload
  // 未暴露时渲染层容错降级为不显示（同 getAutoLaunch 先例）。
  getAgentStatus: () => ipcRenderer.invoke('agent:get-status'),

  // 执行器控制
  startExecutor: () => ipcRenderer.invoke('executor:start'),
  stopExecutor: () => ipcRenderer.invoke('executor:stop'),
  getStatus: () => ipcRenderer.invoke('executor:status'),

  // 开机自启
  getAutoLaunch: () => ipcRenderer.invoke('autolaunch:get'),
  // R102-A1：布尔只认严格 true——'false' 这类真值串不得把"开机自启"打开。
  setAutoLaunch: (enable: boolean) => ipcRenderer.invoke('autolaunch:set', asBool(enable)),

  // 系统通知开关（DSK-04：随 config:get/config:save 走，notifyEnabled 是
  // AppConfig 常规布尔字段，无独立通道——preload 仅透传，不加新 IPC 面）

  // 网络工具
  getLocalIPs: () => ipcRenderer.invoke('network:local-ips'),

  // 无边框窗口控制
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  getWindowState: () => ipcRenderer.invoke('window:get-state'),
  toggleMaximizeWindow: () => ipcRenderer.invoke('window:toggle-maximize'),
  onWindowMaximizeChange: (cb: (maximized: boolean) => void) => {
    const handler = (_: Electron.IpcRendererEvent, maximized: boolean) => cb(maximized);
    ipcRenderer.on('window:maximize-change', handler);
    return () => ipcRenderer.removeListener('window:maximize-change', handler);
  },
  closeWindow: () => ipcRenderer.invoke('window:close'),
  // ⑤ 暗色分面：渲染层上报已解析主题（light/dark），主进程镜像到窗口底色。
  applyTheme: (theme: 'light' | 'dark') => ipcRenderer.invoke('theme:apply', asString(theme)),
  // ⑤ 主题后端镜像：三态模式落盘 config.theme（不经执行器重启决策）。
  saveTheme: (mode: string) => ipcRenderer.invoke('theme:save', asString(mode)),

  // 历史记录 & 日志文件读取
  getHistory: () => ipcRenderer.invoke('history:get'), getHistoryBefore: (before: number | string) => ipcRenderer.invoke('history:get', { before }),
  // getHistory 推送化：meta 目录变更哨（主进程 fs.watch+debounce）→ 单向
  // 推送「有变化」，页面据此刷新一次；10s 轮询退役（60s 兜底保留）。
  onHistoryChanged: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on('history:changed', handler);
    return () => ipcRenderer.removeListener('history:changed', handler);
  },
  // P1-1：配置被外部改写（向导保存落盘）→ 单向推送「配置已变更」，配置页
  // 据此重取 getConfig 合并表单基线（防止陈旧表单整表回写覆盖向导新值）。
  // 形态与 onHistoryChanged 同款：主进程广播、无载荷、返回取消订阅函数。
  onConfigChanged: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on('config:changed', handler);
    return () => ipcRenderer.removeListener('config:changed', handler);
  },
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  readLog: (executionId: string, fromLine?: number) =>
    ipcRenderer.invoke('log:read', asString(executionId), asLineNumber(fromLine)),
  // 用户报障：历史执行记录体验差——此前只能看/复制 executionId，日志落在哪个
  // 文件、能不能直接拿到手都无从得知。
  revealExecLog: (executionId: string) =>
    ipcRenderer.invoke('history:reveal-log', asString(executionId)),
  openTaskLogFolder: () => ipcRenderer.invoke('history:open-log-folder'),
  // 拓展包：导出某次执行的日志文件（主进程 copyFile 到用户选择的路径；
  // 大文件返回 tooLarge，由 UI 引导走「打开日志文件夹」手动复制）。
  exportExecLog: (executionId: string) =>
    ipcRenderer.invoke('history:export-log', asString(executionId)),
  // R381 LV-02：通用「保存文本」——状态/应用日志无 executionId，走原生保存对话框。
  // content 是内容不是标识：5MB 上限 + 超限诚实失败（不静默变空串）；
  // suggestedFilename 只作命名建议，basename 消毒在主进程再做一遍。
  exportTextFile: (input: { content: string; suggestedFilename: string }) => {
    const value = localAgentInput(input);
    const content = typeof value.content === 'string' ? value.content : '';
    const suggestedFilename = typeof value.suggestedFilename === 'string' ? value.suggestedFilename : '';
    if (content.length > 5 * 1024 * 1024) return Promise.resolve({ ok: false, tooLarge: true, error: 'tooLarge' });
    return ipcRenderer.invoke('file:export-text', {
      content: asString(content, 5 * 1024 * 1024),
      suggestedFilename: asString(suggestedFilename, 200),
    });
  },

  // 当天日志（主进程日志，用于主窗口启动时加载历史）——此前 StatusWindow
  // 误用 window.electronAPI.invoke('logs:getToday')，而 preload 从未暴露 invoke，
  // 导致主窗口 useEffect 同步抛异常 → React 卸载整棵树 → 窗口只有背景色黑屏。
  getTodayLogs: () => ipcRenderer.invoke('logs:getToday'),

  // 日志文件列表、只读加载 & 打开
  listLogFiles: () => ipcRenderer.invoke('log:list-files'),
  // P0 #2：按路径只读加载历史日志文件（主进程与 log:open-file 同源域校验 + .log 扩展名闸）。
  readLogFile: (filePath: string, fromLine?: number) =>
    ipcRenderer.invoke('log:read-file', asString(filePath), asLineNumber(fromLine)),
  // R102-A1：路径是渲染层可控入参——过桥前归一成字符串（空串/超长一律拒绝，
  // 主进程的 path-domain 再做真正的路径域校验，这里只是不让"任意形状"过桥）。
  openLogFile: (filePath: string) =>
    ipcRenderer.invoke('log:open-file', asString(filePath)),

  // 已部署应用
  listApps: () => ipcRenderer.invoke('apps:list'),
  readAppLog: (logPath: string, fromLine?: number) =>
    ipcRenderer.invoke('apps:log:read', asString(logPath), asLineNumber(fromLine)),
  // 用户报障：客户端本地无法查看部署的应用文件夹 / 无法撤销部署(删除)。
  // 打开目录走主进程 shell（渲染层拿不到 Electron API），删除走主进程的
  // 白名单+containment 校验——渲染层只传 apps:list 给的 appId/releaseKey。
  openAppFolder: (appId: string) => ipcRenderer.invoke('apps:open-folder', asString(appId)),
  openReleaseFolder: (appId: string, releaseKey: string) =>
    ipcRenderer.invoke('apps:open-release-folder', asString(appId), asString(releaseKey)),
  uninstallApp: (appId: string) => ipcRenderer.invoke('apps:uninstall', asString(appId)),
  deleteAppRelease: (appId: string, releaseKey: string, deploymentId: string) =>
    ipcRenderer.invoke('apps:delete-release', asString(appId), asString(releaseKey), asString(deploymentId)),
  getRunningApps: () => ipcRenderer.invoke('apps:running'),
  // B-BRIDGE：应用启停。只传 appId+releaseKey 定位；deploymentId 由主进程
  // 从权威清单（listDeployedApps + app.json）反查，渲染层的值一概不信。
  startApp: (appId: string, releaseKey: string) =>
    ipcRenderer.invoke('apps:start', asString(appId), asString(releaseKey)),
  stopApp: (appId: string, releaseKey: string) =>
    ipcRenderer.invoke('apps:stop', asString(appId), asString(releaseKey)),

  // 写剪贴板（走主进程 Electron clipboard，不受安全上下文/权限限制）
  // 正文上限放宽到 1MiB：复制日志行可能很长，但仍是**有界**的（否则一次
  // 过桥就能把任意大的载荷塞进主进程）。
  // P3-3：超长载荷**诚实失败**——此前 asString 把超长值归一成空串仍返回
  // ok:true，UI 显示「已复制」、用户粘贴为空。现在 preload 侧先判长，超限
  // 返回 {ok:false, error:'tooLarge'}，渲染层映射「内容过大，复制失败」。
  writeClipboardText: (text: string) => {
    const normalized = asString(text, MAX_CLIPBOARD_ARG);
    if (text.length > MAX_CLIPBOARD_ARG) {
      return Promise.resolve({ ok: false, error: 'tooLarge' });
    }
    return ipcRenderer.invoke('clipboard:write-text', normalized);
  },

  // W42 DESK-1 & UX-F8：Spotlight 式快捷提问窗的窄桥（剪贴板文本/截图 / 拖放摘录 / Pin / 隐藏 / 展开回主窗）。
  quickAsk: {
    clipboardRead: () =>
      invokeAcfConsole(
        () => ipcRenderer.invoke('acfConsole:quickAskClipboardRead'),
        (data) => data,
      ),
    readClipboardImage: () =>
      invokeAcfConsole(
        () => ipcRenderer.invoke('quickAsk:readClipboardImage'),
        (data) => {
          if (data === null) return null;
          if (!isLocalRecord(data)) return null;
          const dataUrl = typeof data.dataUrl === 'string' ? data.dataUrl : '';
          if (!dataUrl.startsWith('data:image/png;base64,') || dataUrl.length > 2 * 1024 * 1024) {
            return null;
          }
          const bytes = typeof data.bytes === 'number' && Number.isFinite(data.bytes) && data.bytes >= 0
            ? Math.trunc(data.bytes) : 0;
          const width = typeof data.width === 'number' && Number.isFinite(data.width) && data.width >= 0
            ? Math.trunc(data.width) : 0;
          const height = typeof data.height === 'number' && Number.isFinite(data.height) && data.height >= 0
            ? Math.trunc(data.height) : 0;
          return { dataUrl, bytes, width, height };
        },
      ),
    readDroppedFileExcerpt: (input: unknown) => {
      // BUG-PLAT-01：仅接受真实 OS 拖放 File 经 Electron webUtils.getPathForFile 解析出的路径，
      // 严禁接受原始字符串 input / input.filePath / input.path 兜底回落（fail-closed）。
      let resolvedPath = '';
      const candidateFile = isLocalRecord(input) && 'file' in input ? input.file : input;
      if (
        candidateFile &&
        typeof candidateFile === 'object' &&
        !Array.isArray(candidateFile) &&
        typeof webUtils?.getPathForFile === 'function'
      ) {
        try {
          const fromWebUtils = webUtils.getPathForFile(candidateFile as File);
          if (typeof fromWebUtils === 'string') resolvedPath = fromWebUtils;
        } catch {
          resolvedPath = '';
        }
      }
      const safePath = asString(resolvedPath, MAX_STRING_ARG).trim();
      if (!safePath || safePath.includes('\u0000')) {
        return Promise.resolve({ ok: false as const, error: 'dropped file path unavailable' });
      }
      return invokeAcfConsole(
        () => ipcRenderer.invoke('quickAsk:readDroppedFileExcerpt', { filePath: safePath }),
        (data) => {
          if (!isLocalRecord(data)) return null;
          const name = typeof data.name === 'string' ? data.name.slice(0, 160) : '';
          const text = typeof data.text === 'string' ? data.text.slice(0, 16_384) : '';
          if (!name || !text) return null;
          return { name, text, truncated: data.truncated === true };
        },
      );
    },
    togglePin: () =>
      invokeAcfConsole(
        () => ipcRenderer.invoke('acfConsole:quickAskTogglePin'),
        (data) => data,
      ),
    hide: () =>
      invokeAcfConsole(
        () => ipcRenderer.invoke('acfConsole:quickAskHide'),
        () => null,
      ),
    expand: (input: {
      target?: unknown;
      sessionId?: unknown;
      employeeId?: unknown;
      prompt?: unknown;
      tab?: unknown;
      playbookId?: unknown;
    }) => {
      const raw = isLocalRecord(input) ? input : {};
      let tab: string | undefined;
      if (raw.tab !== undefined) {
        if (typeof raw.tab !== 'string' || !QUICK_ASK_EXPAND_TABS_BRIDGE.has(raw.tab.trim())) {
          return Promise.resolve({ ok: false, error: 'invalid quick ask expand payload' });
        }
        tab = raw.tab.trim();
      }
      let playbookId: string | undefined;
      if (raw.playbookId !== undefined) {
        if (typeof raw.playbookId !== 'string' || !QUICK_ASK_PLAYBOOK_ID_RE.test(raw.playbookId.trim())) {
          return Promise.resolve({ ok: false, error: 'invalid quick ask expand payload' });
        }
        playbookId = raw.playbookId.trim();
      }
      let target: 'employee' | 'local' | null = null;
      if (raw.target === 'employee' || raw.target === 'local') {
        target = raw.target;
      } else if (raw.target === undefined && (tab !== undefined || playbookId !== undefined)) {
        target = tab === 'employee' ? 'employee' : 'local';
      }
      if (!target) return Promise.resolve({ ok: false, error: 'invalid quick ask expand payload' });
      const payload: Record<string, unknown> = { target };
      if (typeof raw.sessionId === 'string' && raw.sessionId.trim()) {
        payload.sessionId = raw.sessionId.trim().slice(0, 128);
      }
      if (target === 'employee' && typeof raw.employeeId === 'string' && raw.employeeId.trim()) {
        payload.employeeId = raw.employeeId.trim().slice(0, 128);
      }
      if (typeof raw.prompt === 'string' && raw.prompt.trim()) {
        payload.prompt = raw.prompt.trim().slice(0, 2000);
      }
      if (tab) payload.tab = tab;
      if (playbookId) payload.playbookId = playbookId;
      return invokeAcfConsole(
        () => ipcRenderer.invoke('acfConsole:quickAskExpand', payload),
        (data) => data,
      );
    },
    onExpand: (cb: (payload: unknown) => void) => {
      return quickAskExpandBuffer.subscribe((payload) => cb(payload));
    },
  },

  // 日志流（主进程 → 渲染进程，单向推送）
  onLogLine: (cb: (line: string) => void) => {
    const handler = (_: Electron.IpcRendererEvent, line: string) => cb(line);
    ipcRenderer.on('executor:log-line', handler);
    // 返回取消订阅函数
    return () => ipcRenderer.removeListener('executor:log-line', handler);
  },

  // 执行器状态变更通知
  onStatusChange: (cb: (status: string) => void) => {
    const handler = (_: Electron.IpcRendererEvent, status: string) => cb(status);
    ipcRenderer.on('executor:status-change', handler);
    return () => ipcRenderer.removeListener('executor:status-change', handler);
  },

  // 主进程请求切换 tab（托盘菜单 / 任务通知点击）
  // T1/T3：对象载荷只透传白名单字段，App 转 DOM CustomEvent 给 HistoryPage。
  onSwitchTab: (cb: (payload: string | {
    tab: string;
    historyExecutionId?: string;
    historyTaskQuery?: string;
    historyStatusFilter?: string;
    executorId?: string;
    workbenchSessionId?: string;
    employeeSessionId?: string;
    employeeId?: string;
  }) => void) => {
    // R23：订阅前的消息由 switchTabBuffer 暂存，subscribe 时同步补投并清空；
    // 实时消息直接分发。订阅/退订不再各自挂 ipcRenderer 监听。
    return switchTabBuffer.subscribe((raw) => cb(normalizeSwitchTabPayload(raw)));
  },

  // 自动更新（DSK-03，主进程 → 渲染进程，单向推送；生产环境才启用）
  checkForUpdate: () => ipcRenderer.invoke('updater:check'),
  // EXEC-03：只读快照——当前安装形态是否支持应用内自更新（未签名 mac / 非
  // AppImage / 开发态回 ok:false + 哨兵）。设置页据此禁用按钮并给持久降级提示。
  getUpdateSupport: () => ipcRenderer.invoke('updater:support'),
  // DSK-05：autoDownload=false 下的显式下载入口（用户点「下载」后调用）
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  // F-37（UIUX 审计）：取消在途下载（downloading 态的「取消下载」钮）。
  cancelUpdateDownload: () => ipcRenderer.invoke('updater:cancel-download'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  // B-3②：previouslyDownloaded——main 侧 update-available 实发（同一版本此前
  // 已下载过、待装缓存应复用），渲染层 UpdateBanner 据此切换展示形态；此前
  // 本契约漏了该字段，渲染层只能各自补声明（类型漂移）。
  // 4.2：releaseNotes 由主进程**归一化成纯文本并封顶**（updater.ts 的
  // normalizeReleaseNotes）——这里原样透传，渲染层只做文本渲染，绝不把它
  // 当 HTML/Markdown 解析（内容来自 GitHub Releases，是不可信外部输入）。
  onUpdateAvailable: (cb: (payload: { version: string; current: string; previouslyDownloaded: boolean; releaseNotes: string }) => void) => {
    const handler = (_: Electron.IpcRendererEvent, payload: { version: string; current: string; previouslyDownloaded: boolean; releaseNotes: string }) => cb(payload);
    ipcRenderer.on('updater:available', handler);
    return () => ipcRenderer.removeListener('updater:available', handler);
  },
  onUpdateProgress: (cb: (payload: { percent: number; transferred: number; total: number; bytesPerSecond: number }) => void) => {
    const handler = (_: Electron.IpcRendererEvent, payload: { percent: number; transferred: number; total: number; bytesPerSecond: number }) => cb(payload);
    ipcRenderer.on('updater:progress', handler);
    return () => ipcRenderer.removeListener('updater:progress', handler);
  },
  onUpdateDownloaded: (cb: (payload: { version: string }) => void) => {
    const handler = (_: Electron.IpcRendererEvent, payload: { version: string }) => cb(payload);
    ipcRenderer.on('updater:downloaded', handler);
    return () => ipcRenderer.removeListener('updater:downloaded', handler);
  },
  onUpdateError: (cb: (payload: { message: string }) => void) => {
    const handler = (_: Electron.IpcRendererEvent, payload: { message: string }) => cb(payload);
    ipcRenderer.on('updater:error', handler);
    return () => ipcRenderer.removeListener('updater:error', handler);
  },
  // TR-05：无更新终态（背景检查也会发；渲染层可按需订阅，不默认弹界面）。
  onUpdateNotAvailable: (cb: (payload: { version: string }) => void) => {
    const handler = (_: Electron.IpcRendererEvent, payload: { version?: unknown }) =>
      cb({ version: typeof payload?.version === 'string' ? payload.version : '' });
    ipcRenderer.on('updater:not-available', handler);
    return () => ipcRenderer.removeListener('updater:not-available', handler);
  },

  // ── 本地 Agent 工作台 ──────────────────────────────────
  // 所有返回值先过 invokeLocalAgent 的 envelope + 字段白名单投影；
  // 绝对路径只在 pickWorkspace 成功后作为用户明确选择的 path 出现。
  listSessions: (options?: { includeDeleted?: boolean }) => invokeLocalAgent(
    () => options?.includeDeleted
      ? ipcRenderer.invoke('localAgent:listSessionsWithDeleted', true)
      : ipcRenderer.invoke('localAgent:listSessions'),
    (data) =>
      Array.isArray(data)
        ? data.map(projectLocalSessionSummary).filter((session): session is LocalSessionSummaryView => session !== null)
        : [],
  ),
  searchSessions: (query: string) => invokeLocalAgent(
    () => ipcRenderer.invoke('localAgent:searchSessions', asString(query, 200)),
    (data) => projectLocalSearchHits(data),
  ),
  getSession: (id: string) =>
    invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:getSession', asString(id)),
      (data) => (data === null ? null : projectLocalSession(data)),
    ),
  createSession: (input: {
    goal: string;
    workspaceRoot: string;
    model: string;
    parentId?: string;
    originStepId?: string;
  }) => {
    const value = localAgentInput(input);
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:createSession', {
        goal: asString(value.goal, MAX_CLIPBOARD_ARG),
        workspaceRoot: asString(value.workspaceRoot, MAX_STRING_ARG),
        model: asString(value.model, 256),
        ...(typeof value.parentId === 'string' ? { parentId: asString(value.parentId, 128) } : {}),
        ...(typeof value.originStepId === 'string'
          ? { originStepId: asString(value.originStepId, MAX_STRING_ARG) }
          : {}),
      }),
      (data) => projectLocalSession(data),
    );
  },
  sendMessage: (input: { id: string; message: string; injectedMessages?: string[] }) => {
    const value = localAgentInput(input);
    const injected = Array.isArray(value.injectedMessages)
      ? value.injectedMessages
          .filter((item): item is string => typeof item === 'string')
          .slice(0, 200)
          .map((item) => asString(item, MAX_CLIPBOARD_ARG))
      : [];
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:sendMessage', {
        id: asString(value.id),
        message: asString(value.message, MAX_CLIPBOARD_ARG),
        ...(injected.length > 0 ? { injectedMessages: injected } : {}),
      }),
      (data) => projectLocalSession(data),
    );
  },
  cancel: (id: string) =>
    invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:cancel', asString(id)),
      (data) => projectLocalSession(data),
    ),
  decideApproval: (input: {
    id: string;
    key: string;
    decision: 'grant' | 'deny';
    scope?: 'once' | 'session' | 'workspace';
    reason?: string;
  }) => {
    const value = localAgentInput(input);
    // 审批范围与驳回理由必须过桥：主进程 handler 已支持 scope/reason，
    // 此前只透传 id/key/decision 会让 UI 选的 workspace/session 授权与理由静默丢失。
    const scope = value.scope === 'once' || value.scope === 'session' || value.scope === 'workspace'
      ? value.scope
      : undefined;
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:decideApproval', {
        id: asString(value.id),
        key: asString(value.key),
        decision: value.decision === 'grant' ? 'grant' : 'deny',
        ...(scope ? { scope } : {}),
        ...(typeof value.reason === 'string' ? { reason: asString(value.reason, 2_000) } : {}),
      }),
      (data) => projectLocalSession(data),
    );
  },
  deleteSession: (id: string) =>
    invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:deleteSession', asString(id)),
      (data) => ({ deleted: isLocalRecord(data) && data.deleted === true }),
    ),
  // 兼容两种调用形态：renderer/api.ts 传单对象 {id,title}；老调用方传两个位置参数。
  // 上轮只认位置参数导致真机 UI 改名落盘失败（对象被 asString 成空 → invalid id）。
  renameSession: (idOrInput: string | { id?: unknown; title?: unknown }, maybeTitle?: string) => {
    const input = typeof idOrInput === 'string'
      ? { id: idOrInput, title: maybeTitle }
      : { id: idOrInput?.id, title: idOrInput?.title };
    const value = localAgentInput(input);
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:renameSession', {
        id: asString(value.id), title: asString(value.title, 200),
      }),
      (data) => (data === null ? null : projectLocalSession(data)),
    );
  },
  setSessionPermissionMode: (input: { id: string; permissionMode: SessionPermissionMode }) => {
    const value = localAgentInput(input);
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:setPermissionMode', {
        id: asString(value.id),
        permissionMode: asString(value.permissionMode, 32),
      }),
      (data) => projectLocalSession(data),
    );
  },
  approveScopedPlan: (input: {
    sessionId: string;
    steps: ReadonlyArray<{
      id: string;
      text: string;
      tools?: readonly string[];
      pathPrefixes?: readonly string[];
      estimatedSideEffects?: number;
    }>;
    planDigest: string;
    approvedStepIds: readonly string[];
    targetMode: 'guarded' | 'full_access';
    allowedScope?: {
      tools?: readonly string[];
      pathPrefixes?: readonly string[];
      maxSideEffects?: number;
    };
  }) => {
    const value = localAgentInput(input);
    const steps = Array.isArray(value.steps)
      ? value.steps.slice(0, 200).filter(isLocalRecord).map((step) => ({
        id: asString(step.id, 128),
        text: asString(step.text, 4_000),
        ...(Array.isArray(step.tools)
          ? { tools: step.tools.slice(0, 64).map((t) => asString(t, 64)).filter(Boolean) }
          : {}),
        ...(Array.isArray(step.pathPrefixes)
          ? { pathPrefixes: step.pathPrefixes.slice(0, 64).map((p) => asString(p, 512)).filter(Boolean) }
          : {}),
        ...(typeof step.estimatedSideEffects === 'number' && Number.isFinite(step.estimatedSideEffects)
          ? { estimatedSideEffects: Math.trunc(step.estimatedSideEffects) }
          : {}),
      }))
      : [];
    const approvedStepIds = Array.isArray(value.approvedStepIds)
      ? value.approvedStepIds.slice(0, 200).map((id) => asString(id, 128)).filter(Boolean)
      : [];
    const allowedScope = isLocalRecord(value.allowedScope)
      ? {
        ...(Array.isArray(value.allowedScope.tools)
          ? { tools: value.allowedScope.tools.slice(0, 128).map((t) => asString(t, 64)).filter(Boolean) }
          : {}),
        ...(Array.isArray(value.allowedScope.pathPrefixes)
          ? { pathPrefixes: value.allowedScope.pathPrefixes.slice(0, 128).map((p) => asString(p, 512)).filter(Boolean) }
          : {}),
        ...(typeof value.allowedScope.maxSideEffects === 'number' && Number.isFinite(value.allowedScope.maxSideEffects)
          ? { maxSideEffects: Math.trunc(value.allowedScope.maxSideEffects) }
          : {}),
      }
      : undefined;
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:approveScopedPlan', {
        sessionId: asString(value.sessionId ?? value.id, 128),
        steps,
        planDigest: asString(value.planDigest, 128),
        approvedStepIds,
        targetMode: value.targetMode === 'full_access' ? 'full_access' : 'guarded',
        ...(allowedScope ? { allowedScope } : {}),
      }),
      (data) => {
        if (!isLocalRecord(data)) return { grant: null, session: null };
        return {
          grant: projectLocalPlanGrant(data.grant),
          session: projectLocalSession(data.session),
        };
      },
    );
  },
  setSessionThoughtLevel: (id: string, thoughtLevel?: string) => {
    // 超长/非字符串不能经 asString 折成空串（那会变成「清除覆盖」的静默成功）。
    if (thoughtLevel !== undefined && (typeof thoughtLevel !== 'string' || thoughtLevel.length > 32)) {
      return Promise.resolve({ ok: false as const, error: 'invalid_input' });
    }
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:setSessionThoughtLevel', {
        id: asString(id),
        thoughtLevel: thoughtLevel ?? '',
      }),
      (data) => projectLocalSession(data),
    );
  },
  markSessionRead: (id: string, onlyAt?: string | null) =>
    invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:markSessionRead', {
        id: asString(id),
        ...(onlyAt === null || onlyAt === undefined ? {} : { onlyAt: asString(onlyAt, 64) }),
      }),
      (data) => projectLocalSession(data),
    ),
  setSessionPinned: (id: string, pinned: boolean) =>
    invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:setSessionPinned', {
        id: asString(id), pinned: pinned === true,
      }),
      (data) => projectLocalSession(data),
    ),
  setSessionArchived: (id: string, archived: boolean) =>
    invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:setSessionArchived', {
        id: asString(id), archived: archived === true,
      }),
      (data) => projectLocalSession(data),
    ),
  setSessionGroup: (id: string, groupId: string | null) =>
    invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:setSessionGroup', {
        id: asString(id),
        ...(groupId === null || groupId === undefined ? {} : { groupId: asString(groupId, 128) }),
      }),
      (data) => projectLocalSession(data),
    ),
  reorderSession: (id: string, beforeId: string | null) =>
    invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:reorderSession', {
        id: asString(id),
        ...(beforeId === null || beforeId === undefined ? {} : { beforeId: asString(beforeId, 128) }),
      }),
      (data) => projectLocalSession(data),
    ),
  softDeleteSession: (id: string) =>
    invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:softDeleteSession', asString(id)),
      (data) => ({ deleted: isLocalRecord(data) && data.deleted === true }),
    ),
  restoreSession: (id: string) =>
    invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:restoreSession', asString(id)),
      (data) => ({ restored: isLocalRecord(data) && data.restored === true }),
    ),
  purgeSession: (id: string) =>
    invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:purgeSession', asString(id)),
      (data) => ({ deleted: isLocalRecord(data) && data.deleted === true }),
    ),
  exportSession: (id: string) =>
    invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:exportSession', asString(id)),
      (data) => (data === null ? null : projectLocalSessionExport(data)),
    ),
  forkSession: (input: { id: string; targetStepId: string; messageOverride?: string }) => {
    const value = localAgentInput(input);
    // 仅非空 string 才附带 messageOverride；缺省/空串保持旧 payload 形状（编辑语义由 service 校验）。
    const messageOverride = typeof value.messageOverride === 'string' && value.messageOverride.length > 0
      ? value.messageOverride
      : undefined;
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:forkSession', {
        id: asString(value.id), targetStepId: asString(value.targetStepId),
        ...(messageOverride !== undefined ? { messageOverride } : {}),
      }),
      (data) => (data === null ? null : projectLocalSession(data)),
    );
  },
  revertFile: async (input: { sessionId: string; seq: number }) => {
    const value = localAgentInput(input);
    try {
      const res: unknown = await ipcRenderer.invoke('localAgent:revertFile', {
        sessionId: asString(value.sessionId), seq: Number(value.seq),
      });
      if (!isLocalRecord(res) || res.ok !== true) {
        const rawErr = isLocalRecord(res) && typeof res.error === 'string'
          ? res.error.trim().slice(0, 64)
          : '';
        const errCode = rawErr || 'invalid_input';
        return { ok: false as const, error: errCode, reason: errCode };
      }
      const data = res.data;
      if (!isLocalRecord(data)) {
        return { ok: false as const, error: 'invalid_input', reason: 'invalid_input' };
      }
      if (data.ok === true) return { ok: true as const, data: { ok: true as const } };
      const rawCode = typeof data.reason === 'string' && data.reason.trim()
        ? data.reason.trim().slice(0, 64)
        : typeof data.error === 'string' && data.error.trim()
          ? data.error.trim().slice(0, 64)
          : 'invalid_input';
      return { ok: false as const, error: rawCode, reason: rawCode };
    } catch {
      return { ok: false as const, error: 'invalid_input', reason: 'invalid_input' };
    }
  },
  rewindToCheckpoint: (input: {
    id: string;
    targetStepId: string;
    scope: 'conversation' | 'workspace' | 'both';
  }) => {
    const value = localAgentInput(input);
    const scope = value.scope === 'conversation' || value.scope === 'workspace' || value.scope === 'both'
      ? value.scope
      : 'conversation';
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:rewindToCheckpoint', {
        id: asString(value.id), targetStepId: asString(value.targetStepId), scope,
      }),
      (data) => {
        if (!isLocalRecord(data)) return { ok: false, failed: [] };
        const restored = Array.isArray(data.restored) ? data.restored.slice(0, 200) : [];
        return {
          ok: data.ok === true,
          strategy: typeof data.strategy === 'string' ? data.strategy.slice(0, 64) : undefined,
          scope: typeof data.scope === 'string' ? data.scope.slice(0, 32) : undefined,
          sessionId: typeof data.sessionId === 'string' ? asString(data.sessionId) : undefined,
          restored,
          restoredCount: typeof data.restoredCount === 'number' && Number.isFinite(data.restoredCount)
            ? Math.max(0, Math.floor(data.restoredCount)) : restored.length,
          failed: Array.isArray(data.failed) ? data.failed.slice(0, 200) : [],
          error: typeof data.error === 'string' ? data.error.slice(0, 64) : undefined,
        };
      },
    );
  },
  // W42 DESK-2：影子 git 工作区检查点（隔离 GIT_DIR，不碰用户 .git/index）。
  listGitCheckpoints: (input: { sessionId: string }) => {
    const value = localAgentInput(input);
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:listCheckpoints', { sessionId: asString(value.sessionId) }),
      (data) => (Array.isArray(data) ? data.filter(isLocalRecord) : []),
    );
  },
  diffGitCheckpoint: (input: { sessionId: string; ref: string }) => {
    const value = localAgentInput(input);
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:diffCheckpoint', {
        sessionId: asString(value.sessionId), ref: asString(value.ref),
      }),
      (data) => (isLocalRecord(data) && Array.isArray(data.files)
        ? { files: data.files.filter(isLocalRecord), ...(data.truncated === true ? { truncated: true } : {}) } // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
        : { files: [] }),
    );
  },
  restoreGitCheckpoint: (input: { sessionId: string; ref: string; force?: boolean }) => {
    const value = localAgentInput(input);
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:restoreCheckpoint', {
        sessionId: asString(value.sessionId), ref: asString(value.ref), force: value.force === true,
      }),
      (data) => (isLocalRecord(data) ? data : { ok: false, conflicts: [] }),
    );
  },
  getProviders: () => invokeLocalAgent(
    () => ipcRenderer.invoke('localAgent:getProviders'),
    (data) =>
      Array.isArray(data)
        ? data.map(projectLocalProvider).filter((provider): provider is LocalProviderView => provider !== null)
        : [],
  ),
  saveProvider: (input: { id: string; config: LocalProviderConfigLike }) => {
    const value = localAgentInput(input);
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:saveProvider', {
        id: asString(value.id), config: localAgentProviderConfigInput(value.config),
      }),
      (data) => ({ saved: isLocalRecord(data) && data.saved === true }),
    );
  },
  testProvider: (input: { id?: string; baseUrl?: string; apiKey?: string; apiFormat?: string; headers?: Record<string, string> }) => {
    const value = localAgentInput(input);
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:testProvider', {
        id: typeof value.id === 'string' ? asString(value.id, 128) : undefined,
        baseUrl: typeof value.baseUrl === 'string' ? asString(value.baseUrl, MAX_STRING_ARG) : undefined,
        apiKey: typeof value.apiKey === 'string' ? asString(value.apiKey, MAX_STRING_ARG) : undefined,
        apiFormat: typeof value.apiFormat === 'string' ? asString(value.apiFormat, 64) : undefined,
        headers: isLocalRecord(value.headers) ? value.headers : undefined,
      }),
      (data) => ({
        ok: isLocalRecord(data) && data.ok === true,
        latencyMs: isLocalRecord(data) && typeof data.latencyMs === 'number' ? data.latencyMs : 0,
        message: isLocalRecord(data) && typeof data.message === 'string' ? safeLocalText(data.message, 512) : '',
        models: isLocalRecord(data) && Array.isArray(data.models)
          ? data.models.map((m) => safeLocalText(m, 200)).filter((m): m is string => Boolean(m)).slice(0, 64)
          : undefined,
      }),
    );
  },
  pickWorkspace: () => invokeLocalAgent(
    () => ipcRenderer.invoke('localAgent:pickWorkspace'),
    (data) => ({
      path: isLocalRecord(data) && typeof data.path === 'string' && data.path.length <= MAX_STRING_ARG
        ? data.path
        : null,
    }),
  ),

  // 中台连接：状态只读、探活由按钮显式触发、程序列表只读刷新。
  getConnectionStatus: () => invokeLocalAgent(
    () => ipcRenderer.invoke('localAgent:getConnectionStatus'),
    (data) => projectConnectionStatus(data),
  ),
  probeConnection: () => invokeLocalAgent(
    () => ipcRenderer.invoke('localAgent:probeConnection'),
    (data) => projectConnectionStatus(data),
  ),
  listLocalPrograms: () => invokeLocalAgent(
    () => ipcRenderer.invoke('localAgent:listLocalPrograms'),
    (data) => projectLocalPrograms(data),
  ),

  // 工作台本机部署程序：复用 apps:list / apps:running / apps:log:read /
  // apps:start / apps:stop / executor:status，只在这里做白名单投影；不新增 IPC。
  localAgentListDeployedApps: () => invokeLocalAppBridge(
    () => ipcRenderer.invoke('apps:list'),
    (data) => projectLocalDeployedApps(data),
  ),
  localAgentGetRunningApps: () => invokeLocalAppBridge(
    () => ipcRenderer.invoke('apps:running'),
    (data) => projectLocalRunningApps(data),
  ),
  localAgentReadAppLog: (input: { appId: string; releaseKey: string; fromLine?: number }) => {
    const locator = localAppLocator(input);
    if (!locator) return Promise.resolve({ ok: false, error: 'invalid_input' });
    const fromLine = asLineNumber(input.fromLine);
    return invokeLocalAppLog(
      () => ipcRenderer.invoke('apps:list'),
      (logPath) => ipcRenderer.invoke('apps:log:read', asString(logPath), fromLine),
      locator.appId,
      locator.releaseKey,
    );
  },
  localAgentStartApp: (appId: string, releaseKey: string) => {
    const id = asString(appId);
    const key = asString(releaseKey);
    if (!id || !key) return Promise.resolve({ ok: false, error: 'invalid_input' });
    return invokeLocalAppBridge(
      () => ipcRenderer.invoke('apps:start', id, key),
      (data) => projectLocalAppControlView(data),
    );
  },
  localAgentStopApp: (appId: string, releaseKey: string) => {
    const id = asString(appId);
    const key = asString(releaseKey);
    if (!id || !key) return Promise.resolve({ ok: false, error: 'invalid_input' });
    return invokeLocalAppBridge(
      () => ipcRenderer.invoke('apps:stop', id, key),
      (data) => projectLocalAppControlView(data),
    );
  },
  /** 只回 executor 进程是否运行；executor:status 的 config 字段绝不进入此通道。 */
  localAgentGetExecutorStatus: () => invokeLocalAppBridge(
    () => ipcRenderer.invoke('executor:status'),
    (data) => ({ running: isLocalRecord(data) && data.running === true }),
  ),

  onLocalAgentEvent: (cb: (event: LocalAgentEventView) => void) => {
    const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
      const event = projectLocalAgentEvent(raw);
      if (event) cb(event);
    };
    ipcRenderer.on('localAgent:event', handler);
    return () => ipcRenderer.removeListener('localAgent:event', handler);
  },

  /**
   * R26-B：工作区文件变化旁路信号。payload 严格只有 {sessionId}；
   * 缺通道的旧 preload 不会调用这里，渲染层 typeof 守卫静默降级。
   */
  onWorkspaceFilesChanged: (cb: (event: { sessionId: string }) => void) => {
    const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
      // 字段白名单：只取有界的 sessionId；path / filename / root 等一律不过桥。
      const sessionId = isLocalRecord(raw) ? boundedText(raw.sessionId) : '';
      if (sessionId) cb({ sessionId });
    };
    ipcRenderer.on('localAgent:workspaceFilesChanged', handler);
    return () => ipcRenderer.removeListener('localAgent:workspaceFilesChanged', handler);
  },

  // 终端 PTY：只传 sessionId + 白名单输入；cwd/env/token 绝不进 renderer。
  createTerminalSession: async (input: { sessionId: string; workspaceRoot: string }) => {
    const value = localAgentInput(input);
    try {
      const res: unknown = await ipcRenderer.invoke('localAgent:createTerminalSession', {
        sessionId: asString(value.sessionId, 256),
        workspaceRoot: asString(value.workspaceRoot, MAX_STRING_ARG),
      });
      if (!isLocalRecord(res) || res.ok !== true) {
        const error = isLocalRecord(res) ? safeLocalText(res.error, 240) : '';
        return { ok: false, error: error || 'local_agent_failed' };
      }
      const data = res.data;
      if (!isLocalRecord(data)) return { ok: false, error: 'invalid_input' };
      if (data.ok !== true) {
        const error = typeof data.error === 'string' ? safeLocalText(data.error, 240) : '';
        return { ok: false, error: error || 'terminal_create_failed' };
      }
      return {
        ok: true,
        ...(typeof data.sessionId === 'string'
          ? { sessionId: boundedText(data.sessionId, 256) }
          : {}),
      };
    } catch {
      return { ok: false, error: 'local_agent_failed' };
    }
  },
  writeTerminal: async (sessionId: string, data: string) => {
    try {
      const res: unknown = await ipcRenderer.invoke('localAgent:writeTerminal', {
        sessionId: asString(sessionId, 256),
        data: asString(data, 64 * 1024),
      });
      if (!isLocalRecord(res) || res.ok !== true) {
        const error = isLocalRecord(res) ? safeLocalText(res.error, 240) : '';
        return { ok: false, error: error || 'local_agent_failed' };
      }
      const raw = res.data;
      if (!isLocalRecord(raw)) return { ok: false, error: 'invalid_input' };
      if (raw.written === true) return { ok: true };
      const error = typeof raw.error === 'string' ? safeLocalText(raw.error, 240) : '';
      return { ok: false, error: error || 'terminal_write_failed' };
    } catch {
      return { ok: false, error: 'local_agent_failed' };
    }
  },
  resizeTerminal: async (sessionId: string, cols: number, rows: number) => {
    try {
      const res: unknown = await ipcRenderer.invoke('localAgent:resizeTerminal', {
        sessionId: asString(sessionId, 256),
        cols: Number(cols), rows: Number(rows),
      });
      if (!isLocalRecord(res) || res.ok !== true) {
        const error = isLocalRecord(res) ? safeLocalText(res.error, 240) : '';
        return { ok: false, error: error || 'local_agent_failed' };
      }
      const raw = res.data;
      if (!isLocalRecord(raw)) return { ok: false, error: 'invalid_input' };
      if (raw.resized === true) return { ok: true };
      const error = typeof raw.error === 'string' ? safeLocalText(raw.error, 240) : '';
      return { ok: false, error: error || 'terminal_resize_failed' };
    } catch {
      return { ok: false, error: 'local_agent_failed' };
    }
  },
  killTerminal: async (sessionId: string) => {
    try {
      const res: unknown = await ipcRenderer.invoke('localAgent:killTerminal', asString(sessionId, 256));
      if (!isLocalRecord(res) || res.ok !== true) {
        const error = isLocalRecord(res) ? safeLocalText(res.error, 240) : '';
        return { ok: false, error: error || 'local_agent_failed' };
      }
      const raw = res.data;
      if (!isLocalRecord(raw)) return { ok: false, error: 'invalid_input' };
      if (raw.killed === true) return { ok: true };
      const error = typeof raw.error === 'string' ? safeLocalText(raw.error, 240) : '';
      return { ok: false, error: error || 'terminal_kill_failed' };
    } catch {
      return { ok: false, error: 'local_agent_failed' };
    }
  },
  onTerminalData: (cb: (payload: { sessionId: string; data: string }) => void) => {
    const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
      if (!isLocalRecord(raw)) return;
      const sessionId = boundedText(raw.sessionId, 256);
      const data = typeof raw.data === 'string' ? raw.data.slice(0, 64 * 1024) : '';
      if (sessionId && data) cb({ sessionId, data });
    };
    ipcRenderer.on('localAgent:terminalData', handler);
    return () => ipcRenderer.removeListener('localAgent:terminalData', handler);
  },
  terminalBlocks: (sessionId: string) =>
    invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:terminalBlocks', { sessionId: asString(sessionId, 256) }),
      (data) => (Array.isArray(data)
        ? data.map(projectTerminalCommandBlock).filter((b): b is TerminalCommandBlockView => b !== null)
        : []),
    ),
  terminalLastFailedBlock: (sessionId: string) =>
    invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:terminalLastFailedBlock', { sessionId: asString(sessionId, 256) }),
      (data) => (data === null ? null : projectTerminalCommandBlock(data)),
    ),

  // Wave 57 DESKTOP-2：本地可分离后台作业受保护桥（顶层与 localAgent 子命名空间均可用）。
  startJob: (input: {
    sessionId: string;
    command: string;
    args?: readonly string[];
    cwd?: string;
    label?: string;
    env?: Readonly<Record<string, string>>;
  }) => {
    const value = localAgentInput(input);
    const args = Array.isArray(value.args)
      ? value.args.slice(0, 64).filter((a): a is string => typeof a === 'string').map((a) => a.slice(0, 8 * 1024))
      : undefined;
    let env: Record<string, string> | undefined;
    if (isLocalRecord(value.env)) {
      const clean: Record<string, string> = {};
      for (const [k, v] of Object.entries(value.env).slice(0, 64)) {
        if (typeof v === 'string' && k.length <= 128 && v.length <= 4_096) clean[k] = v;
      }
      if (Object.keys(clean).length > 0) env = clean;
    }
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:startJob', {
        sessionId: asString(value.sessionId, 128),
        command: asString(value.command, 512),
        ...(args ? { args } : {}),
        ...(typeof value.cwd === 'string' && value.cwd.trim() ? { cwd: asString(value.cwd, 4_096) } : {}),
        ...(typeof value.label === 'string' && value.label.trim() ? { label: asString(value.label, 160) } : {}),
        ...(env ? { env } : {}),
      }),
      (data) => projectLocalJobSnapshot(data),
    );
  },
  getJobStatus: (jobId: string) =>
    invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:getJobStatus', { jobId: asString(jobId, 128) }),
      (data) => (data === null ? null : projectLocalJobSnapshot(data)),
    ),
  listJobs: (sessionId?: string | { sessionId?: string }) => {
    const sid = typeof sessionId === 'string'
      ? asString(sessionId, 128)
      : isLocalRecord(sessionId) && typeof sessionId.sessionId === 'string'
        ? asString(sessionId.sessionId, 128)
        : undefined;
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:listJobs', sid ? { sessionId: sid } : undefined),
      (data) => (Array.isArray(data)
        ? data.map(projectLocalJobSnapshot).filter((j): j is LocalJobSnapshotView => j !== null)
        : []),
    );
  },
  readJobOutput: (input: { jobId: string; cursor?: number; maxBytes?: number }) => {
    const value = localAgentInput(input);
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:readJobOutput', {
        jobId: asString(value.jobId, 128),
        ...(typeof value.cursor === 'number' && Number.isFinite(value.cursor) && value.cursor >= 0
          ? { cursor: Math.floor(value.cursor) }
          : {}),
        ...(typeof value.maxBytes === 'number' && Number.isFinite(value.maxBytes) && value.maxBytes > 0
          ? { maxBytes: Math.floor(value.maxBytes) }
          : {}),
      }),
      (data) => projectLocalJobReadOutput(data),
    );
  },
  stopJob: (input: string | { jobId: string; force?: boolean; graceMs?: number }) => {
    const payload = typeof input === 'string'
      ? { jobId: asString(input, 128) }
      : {
        jobId: asString(localAgentInput(input).jobId, 128),
        ...(localAgentInput(input).force === true ? { force: true } : {}),
        ...(typeof localAgentInput(input).graceMs === 'number' && Number.isFinite(localAgentInput(input).graceMs)
          ? { graceMs: Math.max(0, Math.trunc(localAgentInput(input).graceMs as number)) }
          : {}),
      };
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:stopJob', payload),
      (data) => projectLocalJobStopResult(data),
    );
  },
  onJobChanged: (cb: (snapshot: LocalJobSnapshotView) => void) => {
    const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
      const snapshot = projectLocalJobSnapshot(raw);
      if (snapshot) cb(snapshot);
    };
    ipcRenderer.on('localAgent:jobChanged', handler);
    return () => ipcRenderer.removeListener('localAgent:jobChanged', handler);
  },

  /** Wave 57：结构化 localAgent 子命名空间（Plan Exit / 后台作业 / OSC 133 命令块）。 */
  localAgent: {
    approveScopedPlan: (input: {
      sessionId: string;
      steps: ReadonlyArray<{
        id: string;
        text: string;
        tools?: readonly string[];
        pathPrefixes?: readonly string[];
        estimatedSideEffects?: number;
      }>;
      planDigest: string;
      approvedStepIds: readonly string[];
      targetMode: 'guarded' | 'full_access';
      allowedScope?: {
        tools?: readonly string[];
        pathPrefixes?: readonly string[];
        maxSideEffects?: number;
      };
    }) => {
      const value = localAgentInput(input);
      const steps = Array.isArray(value.steps)
        ? value.steps.slice(0, 200).filter(isLocalRecord).map((step) => ({
          id: asString(step.id, 128),
          text: asString(step.text, 4_000),
          ...(Array.isArray(step.tools)
            ? { tools: step.tools.slice(0, 64).map((t) => asString(t, 64)).filter(Boolean) }
            : {}),
          ...(Array.isArray(step.pathPrefixes)
            ? { pathPrefixes: step.pathPrefixes.slice(0, 64).map((p) => asString(p, 512)).filter(Boolean) }
            : {}),
          ...(typeof step.estimatedSideEffects === 'number' && Number.isFinite(step.estimatedSideEffects)
            ? { estimatedSideEffects: Math.trunc(step.estimatedSideEffects) }
            : {}),
        }))
        : [];
      const approvedStepIds = Array.isArray(value.approvedStepIds)
        ? value.approvedStepIds.slice(0, 200).map((id) => asString(id, 128)).filter(Boolean)
        : [];
      const allowedScope = isLocalRecord(value.allowedScope)
        ? {
          ...(Array.isArray(value.allowedScope.tools)
            ? { tools: value.allowedScope.tools.slice(0, 128).map((t) => asString(t, 64)).filter(Boolean) }
            : {}),
          ...(Array.isArray(value.allowedScope.pathPrefixes)
            ? { pathPrefixes: value.allowedScope.pathPrefixes.slice(0, 128).map((p) => asString(p, 512)).filter(Boolean) }
            : {}),
          ...(typeof value.allowedScope.maxSideEffects === 'number' && Number.isFinite(value.allowedScope.maxSideEffects)
            ? { maxSideEffects: Math.trunc(value.allowedScope.maxSideEffects) }
            : {}),
        }
        : undefined;
      return invokeLocalAgent(
        () => ipcRenderer.invoke('localAgent:approveScopedPlan', {
          sessionId: asString(value.sessionId ?? value.id, 128),
          steps,
          planDigest: asString(value.planDigest, 128),
          approvedStepIds,
          targetMode: value.targetMode === 'full_access' ? 'full_access' : 'guarded',
          ...(allowedScope ? { allowedScope } : {}),
        }),
        (data) => {
          if (!isLocalRecord(data)) return { grant: null, session: null };
          return {
            grant: projectLocalPlanGrant(data.grant),
            session: projectLocalSession(data.session),
          };
        },
      );
    },
    startJob: (input: {
      sessionId: string;
      command: string;
      args?: readonly string[];
      cwd?: string;
      label?: string;
      env?: Readonly<Record<string, string>>;
    }) => {
      const value = localAgentInput(input);
      const args = Array.isArray(value.args)
        ? value.args.slice(0, 64).filter((a): a is string => typeof a === 'string').map((a) => a.slice(0, 8 * 1024))
        : undefined;
      let env: Record<string, string> | undefined;
      if (isLocalRecord(value.env)) {
        const clean: Record<string, string> = {};
        for (const [k, v] of Object.entries(value.env).slice(0, 64)) {
          if (typeof v === 'string' && k.length <= 128 && v.length <= 4_096) clean[k] = v;
        }
        if (Object.keys(clean).length > 0) env = clean;
      }
      return invokeLocalAgent(
        () => ipcRenderer.invoke('localAgent:startJob', {
          sessionId: asString(value.sessionId, 128),
          command: asString(value.command, 512),
          ...(args ? { args } : {}),
          ...(typeof value.cwd === 'string' && value.cwd.trim() ? { cwd: asString(value.cwd, 4_096) } : {}),
          ...(typeof value.label === 'string' && value.label.trim() ? { label: asString(value.label, 160) } : {}),
          ...(env ? { env } : {}),
        }),
        (data) => projectLocalJobSnapshot(data),
      );
    },
    getJobStatus: (jobId: string) =>
      invokeLocalAgent(
        () => ipcRenderer.invoke('localAgent:getJobStatus', { jobId: asString(jobId, 128) }),
        (data) => (data === null ? null : projectLocalJobSnapshot(data)),
      ),
    listJobs: (sessionId?: string | { sessionId?: string }) => {
      const sid = typeof sessionId === 'string'
        ? asString(sessionId, 128)
        : isLocalRecord(sessionId) && typeof sessionId.sessionId === 'string'
          ? asString(sessionId.sessionId, 128)
          : undefined;
      return invokeLocalAgent(
        () => ipcRenderer.invoke('localAgent:listJobs', sid ? { sessionId: sid } : undefined),
        (data) => (Array.isArray(data)
          ? data.map(projectLocalJobSnapshot).filter((j): j is LocalJobSnapshotView => j !== null)
          : []),
      );
    },
    readJobOutput: (input: { jobId: string; cursor?: number; maxBytes?: number }) => {
      const value = localAgentInput(input);
      return invokeLocalAgent(
        () => ipcRenderer.invoke('localAgent:readJobOutput', {
          jobId: asString(value.jobId, 128),
          ...(typeof value.cursor === 'number' && Number.isFinite(value.cursor) && value.cursor >= 0
            ? { cursor: Math.floor(value.cursor) }
            : {}),
          ...(typeof value.maxBytes === 'number' && Number.isFinite(value.maxBytes) && value.maxBytes > 0
            ? { maxBytes: Math.floor(value.maxBytes) }
            : {}),
        }),
        (data) => projectLocalJobReadOutput(data),
      );
    },
    stopJob: (input: string | { jobId: string; force?: boolean; graceMs?: number }) => {
      const payload = typeof input === 'string'
        ? { jobId: asString(input, 128) }
        : {
          jobId: asString(localAgentInput(input).jobId, 128),
          ...(localAgentInput(input).force === true ? { force: true } : {}),
          ...(typeof localAgentInput(input).graceMs === 'number' && Number.isFinite(localAgentInput(input).graceMs)
            ? { graceMs: Math.max(0, Math.trunc(localAgentInput(input).graceMs as number)) }
            : {}),
        };
      return invokeLocalAgent(
        () => ipcRenderer.invoke('localAgent:stopJob', payload),
        (data) => projectLocalJobStopResult(data),
      );
    },
    onJobChanged: (cb: (snapshot: LocalJobSnapshotView) => void) => {
      const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
        const snapshot = projectLocalJobSnapshot(raw);
        if (snapshot) cb(snapshot);
      };
      ipcRenderer.on('localAgent:jobChanged', handler);
      return () => ipcRenderer.removeListener('localAgent:jobChanged', handler);
    },
    terminalBlocks: (sessionId: string) =>
      invokeLocalAgent(
        () => ipcRenderer.invoke('localAgent:terminalBlocks', { sessionId: asString(sessionId, 256) }),
        (data) => (Array.isArray(data)
          ? data.map(projectTerminalCommandBlock).filter((b): b is TerminalCommandBlockView => b !== null)
          : []),
      ),
    terminalLastFailedBlock: (sessionId: string) =>
      invokeLocalAgent(
        () => ipcRenderer.invoke('localAgent:terminalLastFailedBlock', { sessionId: asString(sessionId, 256) }),
        (data) => (data === null ? null : projectTerminalCommandBlock(data)),
      ),
    // Wave 58 DESKTOP-1：本地协同浏览快照与只读 Console/DOM 检查器（仅本地/显式白名单 + 字段白名单投影）。
    captureBrowserSnapshot: async (input: {
      url: string;
      allowlist?: readonly string[];
      timeoutMs?: number;
    }): Promise<
      | { ok: true; data: LocalBrowserSnapshotView }
      | { ok: false; error: string; errorCode?: string }
    > => {
      const value = localAgentInput(input);
      const url = asString(value.url, 2048);
      const allowlist = Array.isArray(value.allowlist)
        ? projectBrowserAllowlist(value.allowlist)
        : undefined;
      const timeoutMs =
        typeof value.timeoutMs === 'number' && Number.isFinite(value.timeoutMs)
          ? Math.min(15_000, Math.max(100, Math.trunc(value.timeoutMs)))
          : undefined;
      try {
        const res: unknown = await ipcRenderer.invoke('localAgent:captureBrowserSnapshot', {
          url,
          ...(allowlist && allowlist.length > 0 ? { allowlist } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        });
        if (!isLocalRecord(res) || res.ok !== true) {
          const errorCode = isLocalRecord(res) ? boundedText(res.errorCode, 64) : '';
          const error = isLocalRecord(res) && typeof res.error === 'string'
            ? res.error.slice(0, 240)
            : 'local_browser_capture_failed';
          return { ok: false, error, ...(errorCode ? { errorCode } : {}) };
        }
        const projected = projectLocalBrowserSnapshot(res.data);
        if (!projected) {
          return { ok: false, error: 'invalid_browser_snapshot', errorCode: 'fetch_failed' };
        }
        return { ok: true, data: projected };
      } catch {
        return { ok: false, error: 'local_browser_capture_failed', errorCode: 'fetch_failed' };
      }
    },
    validateBrowserUrl: (input: string | { url: string; allowlist?: readonly string[] }) => {
      const payload = typeof input === 'string'
        ? { url: asString(input, 2048) }
        : {
          url: asString(localAgentInput(input).url, 2048),
          ...(Array.isArray(localAgentInput(input).allowlist)
            ? { allowlist: projectBrowserAllowlist(localAgentInput(input).allowlist) }
            : {}),
        };
      return invokeLocalAgent(
        () => ipcRenderer.invoke('localAgent:validateBrowserUrl', payload),
        (data) => projectLocalBrowserUrlValidation(data),
      );
    },
    getBrowserAllowlist: () =>
      invokeLocalAgent(
        () => ipcRenderer.invoke('localAgent:getBrowserAllowlist'),
        (data) => projectBrowserAllowlist(data),
      ),
    setBrowserAllowlist: (entries: readonly string[]) =>
      invokeLocalAgent(
        () => ipcRenderer.invoke('localAgent:setBrowserAllowlist', projectBrowserAllowlist(entries)),
        (data) => projectBrowserAllowlist(data),
      ),
    formatBrowserErrorsPrompt: (input: {
      snapshot?: LocalBrowserSnapshotView;
      locale?: 'zh' | 'en';
      maxBytes?: number;
      includeDomSummary?: boolean;
    }) => {
      const value = localAgentInput(input);
      const snapshot = isLocalRecord(value.snapshot)
        ? projectLocalBrowserSnapshot(value.snapshot)
        : null;
      return invokeLocalAgent(
        () => ipcRenderer.invoke('localAgent:formatBrowserErrorsPrompt', {
          ...(snapshot ? { snapshot } : {}),
          locale: value.locale === 'en' ? 'en' : 'zh',
          ...(typeof value.maxBytes === 'number' && Number.isFinite(value.maxBytes)
            ? { maxBytes: Math.min(4096, Math.max(256, Math.trunc(value.maxBytes))) }
            : {}),
          ...(typeof value.includeDomSummary === 'boolean'
            ? { includeDomSummary: value.includeDomSummary }
            : {}),
        }),
        (data) => (typeof data === 'string' ? data.slice(0, 4096) : ''),
      );
    },
    // Wave 58 DESKTOP-2：工作区声明式 Hooks 与脱敏本地 MCP 检查/演练（强制常量掩码，零明文密钥）。
    inspectWorkspaceHooksAndMcp: (input: {
      sessionId?: string;
      workspaceRoot?: string;
      root?: string;
    }) => {
      const value = localAgentInput(input);
      return invokeLocalAgent(
        () => ipcRenderer.invoke('localAgent:inspectWorkspaceHooksAndMcp', {
          ...(typeof value.sessionId === 'string' && value.sessionId.trim()
            ? { sessionId: asString(value.sessionId, 256) }
            : {}),
          ...(typeof value.workspaceRoot === 'string' && value.workspaceRoot.trim()
            ? { workspaceRoot: asString(value.workspaceRoot, MAX_STRING_ARG) }
            : {}),
          ...(typeof value.root === 'string' && value.root.trim()
            ? { root: asString(value.root, MAX_STRING_ARG) }
            : {}),
        }),
        (data) => projectWorkspaceHooksAndMcpSnapshot(data),
      );
    },
    dryRunWorkspaceHooks: (input: {
      sessionId?: string;
      workspaceRoot?: string;
      root?: string;
      event?: (typeof LOCAL_HOOK_EVENTS_BRIDGE)[number];
      toolName: string;
      path?: string;
      argsText?: string;
      sampleOutput?: string;
      sessionStatus?: (typeof LOCAL_HOOK_STOP_STATUSES_BRIDGE)[number];
    }) => {
      const value = localAgentInput(input);
      const event = oneOf(value.event, LOCAL_HOOK_EVENTS_BRIDGE, 'PreToolUse');
      return invokeLocalAgent(
        () => ipcRenderer.invoke('localAgent:dryRunWorkspaceHooks', {
          ...(typeof value.sessionId === 'string' && value.sessionId.trim()
            ? { sessionId: asString(value.sessionId, 256) }
            : {}),
          ...(typeof value.workspaceRoot === 'string' && value.workspaceRoot.trim()
            ? { workspaceRoot: asString(value.workspaceRoot, MAX_STRING_ARG) }
            : {}),
          ...(typeof value.root === 'string' && value.root.trim()
            ? { root: asString(value.root, MAX_STRING_ARG) }
            : {}),
          event,
          toolName: typeof value.toolName === 'string' ? value.toolName.slice(0, 256) : '',
          ...(typeof value.path === 'string' && value.path.trim()
            ? { path: value.path.slice(0, 1024) }
            : {}),
          ...(typeof value.argsText === 'string' && value.argsText.length > 0
            ? { argsText: value.argsText.slice(0, 16 * 1024) }
            : {}),
          ...(typeof value.sampleOutput === 'string'
            ? { sampleOutput: value.sampleOutput.slice(0, 256 * 1024) }
            : {}),
          ...(typeof value.sessionStatus === 'string'
            && (LOCAL_HOOK_STOP_STATUSES_BRIDGE as readonly string[]).includes(value.sessionStatus)
            ? { sessionStatus: value.sessionStatus }
            : {}),
        }),
        (data) => projectDryRunHookResult(data),
      );
    },
  },

  // C-CORE 文件上下文：只回有界相对路径 / 有界内容，绝对路径与主进程 size 不进 renderer。
  listWorkspaceFiles: (
    input: { sessionId: string; root?: string; workspaceRoot?: string; showHidden?: boolean },
  ) => {
    // R34 P2-8：旧 string=workspaceRoot 契约已删除（主进程在 resolve/walk 前即拒 string）。
    // 只透传白名单键：sessionId 必填，root/workspaceRoot 仍由主进程与 session root 比对。
    const value = localAgentInput(input);
    return invokeLocalAgent(
      () =>
        ipcRenderer.invoke('localAgent:listWorkspaceFiles', {
          ...(typeof value.sessionId === 'string'
            ? { sessionId: asString(value.sessionId, 256) }
            : {}),
          ...(typeof value.root === 'string'
            ? { root: asString(value.root, MAX_STRING_ARG) }
            : {}),
          ...(typeof value.workspaceRoot === 'string'
            ? { workspaceRoot: asString(value.workspaceRoot, MAX_STRING_ARG) }
            : {}),
          // R20：白名单只透传严格布尔 true；缺省/false 不发该键，旧契约不变。
          ...(value.showHidden === true ? { showHidden: true } : {}),
        }),
      (data) => projectWorkspaceFileList(data),
    );
  },
  /**
   * R29：按目录懒加载（只读）。relDir 为空串 = 根目录；单层 ≤200 项、只回相对路径。
   * 旧 renderer 不调用此方法；缺桥的新 renderer 会退回 listWorkspaceFiles 全量。
   */
  listWorkspaceDir: (input: {
    sessionId?: string;
    relDir?: string;
    root?: string;
    workspaceRoot?: string;
    showHidden?: boolean;
  }) => {
    const value = localAgentInput(input);
    return invokeLocalAgent(
      () =>
        ipcRenderer.invoke('localAgent:listWorkspaceDir', {
          ...(typeof value.sessionId === 'string' ? { sessionId: asString(value.sessionId, 256) } : {}),
          relDir: asString(typeof value.relDir === 'string' ? value.relDir : '', WORKSPACE_PATH_MAX),
          ...(typeof value.root === 'string' ? { root: asString(value.root, MAX_STRING_ARG) } : {}),
          ...(typeof value.workspaceRoot === 'string'
            ? { workspaceRoot: asString(value.workspaceRoot, MAX_STRING_ARG) }
            : {}),
          ...(value.showHidden === true ? { showHidden: true } : {}),
        }),
      (data) => projectWorkspaceDirListing(data),
    );
  },
  readWorkspaceFile: (input: {
    workspaceRoot?: string;
    root?: string;
    relPath?: string;
    path?: string;
    sessionId?: string;
  }) => {
    const value = localAgentInput(input);
    return invokeLocalAgent(
      () =>
        ipcRenderer.invoke('localAgent:readWorkspaceFile', {
          ...(typeof value.workspaceRoot === 'string'
            ? { workspaceRoot: asString(value.workspaceRoot, MAX_STRING_ARG) }
            : {}),
          ...(typeof value.root === 'string'
            ? { root: asString(value.root, MAX_STRING_ARG) }
            : {}),
          ...(typeof value.relPath === 'string'
            ? { relPath: asString(value.relPath, WORKSPACE_PATH_MAX) }
            : {}),
          ...(typeof value.path === 'string'
            ? { path: asString(value.path, WORKSPACE_PATH_MAX) }
            : {}),
          ...(typeof value.sessionId === 'string'
            ? { sessionId: asString(value.sessionId, 256) }
            : {}),
        }),
      (data) => projectWorkspaceFile(data),
    );
  },
  getWorkspaceGitStatus: (input: { workspaceRoot?: string; sessionId?: string }) => {
    const value = localAgentInput(input);
    return invokeLocalAgent(
      () =>
        ipcRenderer.invoke('localAgent:getWorkspaceGitStatus', {
          ...(typeof value.workspaceRoot === 'string'
            ? { workspaceRoot: asString(value.workspaceRoot, MAX_STRING_ARG) }
            : {}),
          ...(typeof value.sessionId === 'string'
            ? { sessionId: asString(value.sessionId, 256) }
            : {}),
        }),
      (data) => projectWorkspaceGitStatus(data),
    );
  },
  /** 单文件 diff 只读桥：只传 sessionId + 相对路径，不泄漏 root/env/token。 */
  getWorkspaceGitDiff: async (input: { sessionId: string; path: string; staged?: boolean }) => {
    const value = localAgentInput(input);
    try {
      const res: unknown = await ipcRenderer.invoke('localAgent:getWorkspaceGitDiff', {
        sessionId: asString(value.sessionId, 256),
        path: asString(value.path, WORKSPACE_PATH_MAX),
        ...(value.staged === true ? { staged: true } : {}),
      });
      if (!isLocalRecord(res) || res.ok !== true) {
        const error = isLocalRecord(res) ? safeLocalText(res.error, 240) : '';
        return { ok: false as const, error: error || 'local_agent_failed' };
      }
      const data = res.data;
      if (!isLocalRecord(data) || typeof data.path !== 'string' || typeof data.diff !== 'string') {
        return { ok: false as const, error: 'invalid_input' };
      }
      return {
        ok: true as const,
        data: {
          path: safeLocalText(data.path, WORKSPACE_PATH_MAX),
          diff: data.diff.length <= GIT_DIFF_MAX_BRIDGE_BYTES ? data.diff : '',
          ...(data.truncated === true ? { truncated: true } : {}),
          ...(typeof data.totalLines === 'number' && Number.isFinite(data.totalLines)
            ? { totalLines: Math.max(0, Math.trunc(data.totalLines)) }
            : {}),
        },
      };
    } catch {
      return { ok: false as const, error: 'local_agent_failed' };
    }
  },
  /** R9/R10/R12/R14 Git 写操作：push/switchBranch/hunk 只透传最小字段；不接受自报 root。 */
  gitWrite: (input: {
    sessionId: string;
    action: GitWriteActionView;
    paths?: string[];
    message?: string;
    branch?: string;
    remote?: string;
    path?: string;
    patch?: string;
  }) => {
    const value = localAgentInput(input);
    if (!isGitWriteActionView(value.action)) {
      return Promise.resolve({ ok: false as const, error: 'invalid_action' });
    }
    const sessionId = asString(value.sessionId, 256).trim();
    if (!sessionId) return Promise.resolve({ ok: false as const, error: 'invalid_session' });
    const payload: Record<string, unknown> = { sessionId, action: value.action };
    if (value.action === 'push') {
      const extra = Object.keys(value).find((key) => (
        key !== 'sessionId' && key !== 'action' && key !== 'remote' && key !== 'branch'
      ));
      if (extra) return Promise.resolve({ ok: false as const, error: 'invalid_input' });
      const hasRemote = value.remote !== undefined;
      const hasBranch = value.branch !== undefined;
      if (hasRemote !== hasBranch) return Promise.resolve({ ok: false as const, error: 'invalid_input' });
      if (hasRemote) {
        const remote = projectGitWriteRemoteTarget(value.remote);
        const branch = projectGitWriteBranchTarget(value.branch);
        if (!remote || !branch) return Promise.resolve({ ok: false as const, error: 'invalid_input' });
        payload.remote = remote;
        payload.branch = branch;
      }
    } else if (value.action === 'switchBranch') {
      const extra = Object.keys(value).find((key) => key !== 'sessionId' && key !== 'action' && key !== 'branch');
      if (extra) return Promise.resolve({ ok: false as const, error: 'invalid_input' });
      const branch = projectGitWriteBranchTarget(value.branch);
      if (!branch) return Promise.resolve({ ok: false as const, error: 'invalid_branch' });
      payload.branch = branch;
    } else if (
      value.action === 'stageHunk'
      || value.action === 'unstageHunk'
      || value.action === 'revertHunk'
    ) {
      const extra = Object.keys(value).find((key) => (
        key !== 'sessionId' && key !== 'action' && key !== 'path' && key !== 'patch'
      ));
      if (extra) return Promise.resolve({ ok: false as const, error: 'invalid_input' });
      if (
        typeof value.path !== 'string'
        || value.path.length === 0
        || value.path.length > WORKSPACE_PATH_MAX
        || value.path.startsWith('/')
        || value.path.includes('\\')
        || value.path.includes('\u0000')
      ) {
        return Promise.resolve({ ok: false as const, error: 'invalid_path' });
      }
      if (
        typeof value.patch !== 'string'
        || value.patch.length === 0
        || value.patch.includes('\u0000')
        || new TextEncoder().encode(value.patch).byteLength > GIT_HUNK_PATCH_MAX_BRIDGE_BYTES
      ) {
        return Promise.resolve({ ok: false as const, error: 'invalid_patch' });
      }
      payload.path = value.path;
      payload.patch = value.patch;
    } else if (value.action === 'commit') {
      if (typeof value.message !== 'string') {
        return Promise.resolve({ ok: false as const, error: 'invalid_message' });
      }
      const message = value.message.trim();
      if (!message || Array.from(message).length > 200) {
        return Promise.resolve({ ok: false as const, error: 'invalid_message' });
      }
      payload.message = value.message;
    } else {
      if (!Array.isArray(value.paths) || value.paths.length === 0 || value.paths.length > 100) {
        return Promise.resolve({ ok: false as const, error: 'invalid_paths' });
      }
      const paths: string[] = [];
      for (const raw of value.paths) {
        if (typeof raw !== 'string' || raw.length === 0 || raw.length > WORKSPACE_PATH_MAX) {
          return Promise.resolve({ ok: false as const, error: 'invalid_paths' });
        }
        paths.push(raw);
      }
      payload.paths = paths;
    }
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:gitWrite', payload),
      (data) => projectGitWriteResult(data),
    );
  },
  /** R31：Git worktree（list / create / remove）。只透传白名单字段，不接受自报 root。 */
  gitWorktree: (input: {
    sessionId: string;
    action: 'list' | 'create' | 'remove';
    name?: string;
    branch?: string;
    path?: string;
  }) => {
    const value = localAgentInput(input);
    const action = value.action;
    if (action !== 'list' && action !== 'create' && action !== 'remove') {
      return Promise.resolve({ ok: false as const, error: 'invalid_action' });
    }
    const sessionId = asString(value.sessionId, 256).trim();
    if (!sessionId) return Promise.resolve({ ok: false as const, error: 'invalid_session' });
    const payload: Record<string, unknown> = { sessionId, action };
    if (action === 'list') {
      const extra = Object.keys(value).find((key) => key !== 'sessionId' && key !== 'action');
      if (extra) return Promise.resolve({ ok: false as const, error: 'invalid_input' });
    } else if (action === 'create') {
      const extra = Object.keys(value).find((key) => (
        key !== 'sessionId' && key !== 'action' && key !== 'name' && key !== 'branch'
      ));
      if (extra) return Promise.resolve({ ok: false as const, error: 'invalid_input' });
      payload.name = asString(value.name, 64);
      payload.branch = asString(value.branch, 200);
    } else {
      const extra = Object.keys(value).find((key) => (
        key !== 'sessionId' && key !== 'action' && key !== 'name' && key !== 'path'
      ));
      if (extra) return Promise.resolve({ ok: false as const, error: 'invalid_input' });
      if (typeof value.name === 'string') payload.name = asString(value.name, 64);
      if (typeof value.path === 'string') payload.path = asString(value.path, WORKSPACE_PATH_MAX);
    }
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:gitWorktree', payload),
      (data) => projectGitWorktreeResult(data),
    );
  },
  // 结果可用性：文件项「打开所在目录」。只传 sessionId + 相对路径；
  // 权威 workspaceRoot / containment / shell.openPath 全在主进程，失败回稳定错误码。
  revealWorkspacePath: (input: { sessionId: string; relPath: string }) => {
    const value = localAgentInput(input);
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:revealWorkspacePath', {
        sessionId: asString(value.sessionId, 256),
        relPath: asString(value.relPath, WORKSPACE_PATH_MAX),
      }),
      (data) => {
        if (!isLocalRecord(data)) return { ok: false, error: 'invalid_input' };
        if (data.ok === true) return { ok: true };
        return { ok: false, error: typeof data.error === 'string' ? data.error.slice(0, 64) : 'invalid_input' };
      },
    );
  },
  /** R31：用系统默认应用打开工作区普通文件；只传 sessionId + 相对路径。 */
  openWorkspaceFileExternal: (input: { sessionId: string; relPath: string }) => {
    const value = localAgentInput(input);
    return invokeLocalAgent(
      () => ipcRenderer.invoke('localAgent:openWorkspaceFileExternal', {
        sessionId: asString(value.sessionId, 256),
        relPath: asString(value.relPath ?? value.path, WORKSPACE_PATH_MAX),
      }),
      (data) => {
        if (!isLocalRecord(data)) return { opened: false, error: 'invalid_input' };
        if (data.opened === true) return { opened: true };
        return {
          opened: false,
          error: typeof data.error === 'string' ? data.error.slice(0, 64) : 'invalid_input',
        };
      },
    );
  },

  readRecentWorkspaces: () => invokeLocalAgent(
    () => ipcRenderer.invoke('localAgent:readRecentWorkspaces'),
    (data) => (Array.isArray(data)
      ? data.filter((p): p is string => typeof p === 'string' && p.length <= MAX_STRING_ARG).slice(0, 10)
      : []),
  ),
  openWorkspaceFolder: (input: { workspaceRoot: string }) => invokeLocalAgent(
    () => ipcRenderer.invoke('localAgent:openWorkspaceFolder', {
      workspaceRoot: asString(input?.workspaceRoot, MAX_STRING_ARG),
    }),
    (data) => {
      if (!isLocalRecord(data)) return { ok: false, error: 'invalid_input' };
      if (data.ok === true) return { ok: true };
      return { ok: false, error: typeof data.error === 'string' ? data.error.slice(0, 64) : 'open_failed' };
    },
  ),
  removeRecentWorkspace: (input: { workspaceRoot: string }) => invokeLocalAgent(
    () => ipcRenderer.invoke('localAgent:removeRecentWorkspace', {
      workspaceRoot: asString(input?.workspaceRoot, MAX_STRING_ARG),
    }),
    (data) => (Array.isArray(data)
      ? data.filter((p): p is string => typeof p === 'string' && p.length <= MAX_STRING_ARG).slice(0, 10)
      : []),
  ),
  probeLocalProviders: () => invokeLocalAgent(
    () => ipcRenderer.invoke('localAgent:probeLocalProviders'),
    (data) => {
      if (!isLocalRecord(data)) return { candidates: [], failures: [] };
      const candidates = Array.isArray(data.candidates) ? data.candidates.slice(0, 32) : [];
      const failures = Array.isArray(data.failures) ? data.failures.slice(0, 32) : [];
      return { candidates, failures };
    },
  ),
  // W42 DESK-4：混合模型快照（已配置本机 / 探测本机 / 企业中继只读模型表）。
  listHybridModels: () => invokeLocalAgent(
    () => ipcRenderer.invoke('localAgent:listHybridModels'),
    (data) => {
      if (!isLocalRecord(data)) {
        return { localConfigured: [], localDiscovered: [], enterpriseRelayModels: [], probedAt: '' };
      }
      return {
        localConfigured: Array.isArray(data.localConfigured)
          ? data.localConfigured.filter(isLocalRecord)
          : [],
        localDiscovered: Array.isArray(data.localDiscovered)
          ? data.localDiscovered.filter(isLocalRecord)
          : [],
        enterpriseRelayModels: Array.isArray(data.enterpriseRelayModels)
          ? data.enterpriseRelayModels.filter(isLocalRecord)
          : [],
        probedAt: typeof data.probedAt === 'string' ? data.probedAt : '',
      };
    },
  ),

  // C1（R361）& UX-F8：本机 personal 节点状态（只读 / 重连 / 中止在跑云端任务）。载荷是白名单投影：
  // 全量指纹 / 设备令牌 / 原始错误串永不跨桥。
  personalNode: {
    getStatus: () => invokeAcfConsole(
      () => ipcRenderer.invoke('personalNode:getStatus'),
      (data) => projectPersonalNodeStatus(data),
    ),
    reconnect: () => invokeAcfConsole(
      () => ipcRenderer.invoke('personalNode:reconnect'),
      (data) => projectPersonalNodeStatus(data),
    ),
    abortExecution: (executionId: string) => invokeAcfConsole(
      () => ipcRenderer.invoke('personalNode:abortExecution', {
        executionId: asString(executionId, 256),
      }),
      (data) => ({ aborted: isLocalRecord(data) && data.aborted === true }),
    ),
    cancelAssignment: (assignmentId?: string) => invokeAcfConsole(
      () => ipcRenderer.invoke(
        'personalNode:cancelAssignment',
        typeof assignmentId === 'string' && assignmentId.trim()
          ? { assignmentId: asString(assignmentId, 256) }
          : {},
      ),
      (data) => ({ cancelled: isLocalRecord(data) && data.cancelled === true }),
    ),
    onChanged: (cb: (status: PersonalNodeStatusView) => void) => {
      const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
        const view = projectPersonalNodeStatus(raw);
        if (view) cb(view);
      };
      ipcRenderer.on('personalNode:changed', handler);
      return () => ipcRenderer.removeListener('personalNode:changed', handler);
    },
  },

  // A-BRIDGE：连接中台高级操作。嵌套命名空间，避开 localAgent 的
  // getSession/decideApproval 与 config 的 testConnection 同名冲突。
  acfConsole: {
    login: (input: { username: string; password: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:login', {
            username: asString(value.username, 256),
            password: asString(value.password, 1024),
          }),
        (data) => projectAcfSession(data),
      );
    },
    logout: () =>
      invokeAcfConsole(() => ipcRenderer.invoke('acfConsole:logout'), () => null),
    getSession: () =>
      invokeAcfConsole(
        () => ipcRenderer.invoke('acfConsole:getSession'),
        (data) => projectAcfSession(data),
      ),
    listPendingApprovals: (limit?: number) =>
      invokeAcfConsole(
        () =>
          ipcRenderer.invoke(
            'acfConsole:listPendingApprovals',
            typeof limit === 'number' && Number.isFinite(limit)
              ? Math.min(200, Math.max(1, Math.trunc(limit)))
              : undefined,
          ),
        (data) => data,
      ),
    decideApproval: (input: {
      sessionId: string;
      key: string;
      decision: 'grant' | 'deny';
      reason?: string;
    }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:decideApproval', {
            sessionId: asString(value.sessionId, 256),
            key: asString(value.key, 256),
            decision: value.decision === 'grant' ? 'grant' : 'deny',
            ...(typeof value.reason === 'string'
              ? { reason: asString(value.reason, 2048) }
              : {}),
          }),
        (data) => data,
      );
    },
    listSopDrafts: () =>
      invokeAcfConsole(() => ipcRenderer.invoke('acfConsole:listSopDrafts'), (data) => data),
    publishSop: (input: {
      id: string;
      bump?: boolean | 'patch' | 'minor' | 'major';
      changelog?: string;
    }) => {
      const value = acfInput(input);
      const bump =
        value.bump === true || value.bump === false
          ? value.bump
          : value.bump === 'patch' || value.bump === 'minor' || value.bump === 'major'
            ? value.bump
            : undefined;
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:publishSop', {
            id: asString(value.id, 256),
            ...(bump === undefined ? {} : { bump }),
            ...(typeof value.changelog === 'string'
              ? { changelog: asString(value.changelog, 4096) }
              : {}),
          }),
        (data) => data,
      );
    },
    assignSop: (input: {
      id: string;
      version?: string;
      executorId?: string;
      executorAddress?: string;
    }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:assignSop', {
            id: asString(value.id, 256),
            ...(typeof value.version === 'string'
              ? { version: asString(value.version, 128) }
              : {}),
            ...(typeof value.executorId === 'string'
              ? { executorId: asString(value.executorId, 256) }
              : {}),
            ...(typeof value.executorAddress === 'string'
              ? { executorAddress: asString(value.executorAddress, 512) }
              : {}),
          }),
        (data) => data,
      );
    },
    listExecutors: () =>
      invokeAcfConsole(() => ipcRenderer.invoke('acfConsole:listExecutors'), (data) => data),
    listProjects: () =>
      invokeAcfConsole(() => ipcRenderer.invoke('acfConsole:listProjects'), (data) => data),
    getSystemConfig: (key: string) =>
      invokeAcfConsole(
        () => ipcRenderer.invoke('acfConsole:getSystemConfig', asString(key, 256)),
        (data) => data,
      ),
    testConnection: () =>
      invokeAcfConsole(() => ipcRenderer.invoke('acfConsole:testConnection'), (data) => data),

    // ── Round3：设备-用户关联（registerForUser / mine / binding-request）──
    // channel 字面量写在调用点（R102-A1/C）；source 恒由主进程钉死为 login，
    // 渲染层传来的 source 不进 IPC；字符串/数组全部有界。
    registerForUser: (input: {
      appName: string;
      address: string;
      deviceFingerprint?: string;
      type?: string;
      version?: string;
      capabilities?: string[];
      runtime?: string[];
    }) => {
      const value = acfInput(input);
      const stringList = (raw: unknown, maxItems: number): string[] =>
        Array.isArray(raw)
          ? raw.slice(0, maxItems).map((item) => asString(item, 200)).filter(Boolean)
          : [];
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:registerForUser', {
            appName: asString(value.appName, 255),
            address: asString(value.address, 255),
            ...(typeof value.deviceFingerprint === 'string'
              ? { deviceFingerprint: asString(value.deviceFingerprint, 255) }
              : {}),
            ...(typeof value.type === 'string' ? { type: asString(value.type, 64) } : {}),
            ...(typeof value.version === 'string' ? { version: asString(value.version, 64) } : {}),
            ...(Array.isArray(value.capabilities) ? { capabilities: stringList(value.capabilities, 32) } : {}),
            ...(Array.isArray(value.runtime) ? { runtime: stringList(value.runtime, 16) } : {}),
          }),
        (data) => data,
      );
    },
    listMyExecutors: () =>
      invokeAcfConsole(() => ipcRenderer.invoke('acfConsole:listMyExecutors'), (data) => data),
    requestBinding: (input: { executorId: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () => ipcRenderer.invoke('acfConsole:requestBinding', { executorId: asString(value.executorId, 64) }),
        (data) => data,
      );
    },
    // 员工会话：刻意不接受 nodeId；全量 nodeId 只在主进程 personal-node 绑定里。
    startEmployeeSession: (input: { employeeId: string; prompt: string; title?: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:startEmployeeSession', {
            employeeId: asString(value.employeeId, 120),
            prompt: asString(value.prompt, 4000),
            ...(typeof value.title === 'string' ? { title: asString(value.title, 120) } : {}),
          }),
        (data) => data,
      );
    },

    // 数字员工模块数据面（ADR-054 切片 B）：channel 字面量写在调用点；
    // 分页只透传有限数字，字符串全部有界，枚举在此归一、主进程再校验。
    employeeList: (input?: { page?: number; pageSize?: number }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeList', {
            ...(typeof value.page === 'number' && Number.isFinite(value.page)
              ? { page: Math.trunc(value.page) }
              : {}),
            ...(typeof value.pageSize === 'number' && Number.isFinite(value.pageSize)
              ? { pageSize: Math.trunc(value.pageSize) }
              : {}),
          }),
        (data) => data,
      );
    },
    employeeDirectory: (input?: { q?: string; page?: number; pageSize?: number }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeDirectory', {
            ...(typeof value.q === 'string' ? { q: asString(value.q, 100) } : {}),
            ...(typeof value.page === 'number' && Number.isFinite(value.page)
              ? { page: Math.trunc(value.page) }
              : {}),
            ...(typeof value.pageSize === 'number' && Number.isFinite(value.pageSize)
              ? { pageSize: Math.trunc(value.pageSize) }
              : {}),
          }),
        (data) => data,
      );
    },
    employeeSetFavorite: (input: { employeeId: string; favorite: boolean }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSetFavorite', {
            employeeId: asString(value.employeeId, 120),
            favorite: value.favorite === true,
          }),
        (data) => data,
      );
    },
    employeeListAccessRequests: (input?: { page?: number; pageSize?: number }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeListAccessRequests', {
            ...(typeof value.page === 'number' && Number.isFinite(value.page)
              ? { page: Math.trunc(value.page) }
              : {}),
            ...(typeof value.pageSize === 'number' && Number.isFinite(value.pageSize)
              ? { pageSize: Math.trunc(value.pageSize) }
              : {}),
          }),
        (data) => data,
      );
    },
    employeeCreateAccessRequest: (input: { employeeId: string; reason?: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeCreateAccessRequest', {
            employeeId: asString(value.employeeId, 120),
            ...(typeof value.reason === 'string'
              ? { reason: asString(value.reason, 500) }
              : {}),
          }),
        (data) => data,
      );
    },
    employeeCancelAccessRequest: (input: { requestId: string; reason?: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeCancelAccessRequest', {
            requestId: asString(value.requestId, 120),
            ...(typeof value.reason === 'string'
              ? { reason: asString(value.reason, 200) }
              : {}),
          }),
        (data) => data,
      );
    },
    employeeListSessions: (input: { employeeId: string; page?: number; pageSize?: number }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeListSessions', {
            employeeId: asString(value.employeeId, 120),
            ...(typeof value.page === 'number' && Number.isFinite(value.page)
              ? { page: Math.trunc(value.page) }
              : {}),
            ...(typeof value.pageSize === 'number' && Number.isFinite(value.pageSize)
              ? { pageSize: Math.trunc(value.pageSize) }
              : {}),
          }),
        (data) => data,
      );
    },
    employeeTaskBoard: (input: { employeeId: string; page?: number; pageSize?: number }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeTaskBoard', {
            employeeId: asString(value.employeeId, 120),
            ...(typeof value.page === 'number' && Number.isFinite(value.page)
              ? { page: Math.trunc(value.page) }
              : {}),
            ...(typeof value.pageSize === 'number' && Number.isFinite(value.pageSize)
              ? { pageSize: Math.trunc(value.pageSize) }
              : {}),
          }),
        (data) => data,
      );
    },
    employeeSessionArtifacts: (input: { sessionId: string; page?: number; pageSize?: number }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSessionArtifacts', {
            sessionId: asString(value.sessionId, 120),
            ...(typeof value.page === 'number' && Number.isFinite(value.page)
              ? { page: Math.trunc(value.page) }
              : {}),
            ...(typeof value.pageSize === 'number' && Number.isFinite(value.pageSize)
              ? { pageSize: Math.trunc(value.pageSize) }
              : {}),
          }),
        (data) => data,
      );
    },
    employeeMemories: (input: {
      employeeId: string;
      scope?: 'private' | 'team' | 'role' | 'task';
      page?: number;
      pageSize?: number;
    }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeMemories', {
            employeeId: asString(value.employeeId, 120),
            ...(value.scope === 'private' || value.scope === 'team' || value.scope === 'role'
            || value.scope === 'task'
              ? { scope: value.scope }
              : {}),
            ...(typeof value.page === 'number' && Number.isFinite(value.page)
              ? { page: Math.trunc(value.page) }
              : {}),
            ...(typeof value.pageSize === 'number' && Number.isFinite(value.pageSize)
              ? { pageSize: Math.trunc(value.pageSize) }
              : {}),
          }),
        (data) => data,
      );
    },
    employeeSessionDetail: (input: { sessionId: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSessionDetail', {
            sessionId: asString(value.sessionId, 120),
          }),
        (data) => data,
      );
    },
    // R81-V1（D-8）：会话级 read-cursor 读/写（透传，不缓存）。
    employeeReadCursorGet: (input: { sessionId: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeReadCursorGet', {
            sessionId: asString(value.sessionId, 120),
          }),
        (data) => data,
      );
    },
    employeeReadCursorAck: (input: { sessionId: string; seq: number }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeReadCursorAck', {
            sessionId: asString(value.sessionId, 120),
            ...(typeof value.seq === 'number' && Number.isFinite(value.seq)
              ? { seq: value.seq }
              : {}),
          }),
        (data) => data,
      );
    },
    employeeSendMessage: (input: {
      sessionId: string;
      content: string;
      mode?: 'followup' | 'steer';
    }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSendMessage', {
            sessionId: asString(value.sessionId, 120),
            content: asString(value.content, 4000),
            ...(value.mode === 'followup' || value.mode === 'steer'
              ? { mode: value.mode }
              : {}),
          }),
        (data) => data,
      );
    },
    employeeCancelSession: (input: { sessionId: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeCancelSession', {
            sessionId: asString(value.sessionId, 120),
          }),
        (data) => data,
      );
    },
    employeeSteerSession: (input: { sessionId: string; content: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSteerSession', {
            sessionId: asString(value.sessionId, 120),
            content: asString(value.content, 4000),
          }),
        (data) => data,
      );
    },
    employeeDecideApproval: (input: {
      sessionId: string;
      key: string;
      decision: 'grant' | 'deny';
      scope?: 'once' | 'session';
      reason?: string;
    }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeDecideApproval', {
            sessionId: asString(value.sessionId, 120),
            key: asString(value.key, 200),
            decision: value.decision === 'grant' ? 'grant' : 'deny',
            ...(value.scope === 'once' || value.scope === 'session'
              ? { scope: value.scope }
              : {}),
            ...(typeof value.reason === 'string'
              ? { reason: asString(value.reason, 500) }
              : {}),
          }),
        (data) => data,
      );
    },
    employeeApprovalPhrase: (input: { sessionId: string; key: string; phrase: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeApprovalPhrase', {
            sessionId: asString(value.sessionId, 120),
            key: asString(value.key, 200),
            phrase: asString(value.phrase, 64),
          }),
        (data) => data,
      );
    },
     // C2（Wave 22）：员工会话产物预览 / 保存到本机（主进程流式落盘 + 原生对话框）。
    employeeArtifactPreview: (input: { sessionId?: string; executionId: string; name: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeArtifactPreview', {
            sessionId: asString(value.sessionId, 120),
            executionId: asString(value.executionId, 120),
            name: asString(value.name, 255),
          }),
        (data) => data,
      );
    },
    employeeArtifactSave: (input: {
      sessionId?: string;
      executionId: string;
      name: string;
      sizeBytes?: number;
    }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeArtifactSave', {
            sessionId: asString(value.sessionId, 120),
            executionId: asString(value.executionId, 120),
            name: asString(value.name, 255),
            ...(typeof value.sizeBytes === 'number' && Number.isFinite(value.sizeBytes)
              ? { sizeBytes: Math.max(0, Math.trunc(value.sizeBytes)) }
              : {}),
          }),
        (data) => data,
      );
    },
    // C4（Wave 22）：员工会话 SSE 订阅（主进程 → 渲染层帧推送）。
    // C14（Wave 26）：已保存产物的「在本机定位」。只传标识，绝不传路径。
    employeeArtifactReveal: (input: { sessionId?: string; executionId: string; name: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeArtifactReveal', {
            sessionId: asString(value.sessionId, 120),
            executionId: asString(value.executionId, 120),
            name: asString(value.name, 255),
          }),
        (data) => data,
      );
    },
    employeeStreamStart: (input: { sessionId: string; fromSeq?: number }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeStreamStart', {
            sessionId: asString(value.sessionId, 120),
            ...(typeof value.fromSeq === 'number' && Number.isFinite(value.fromSeq)
              ? { fromSeq: Math.max(0, Math.trunc(value.fromSeq)) }
              : {}),
          }),
        () => null,
      );
    },
    employeeStreamStop: (input: { sessionId: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeStreamStop', {
            sessionId: asString(value.sessionId, 120),
          }),
        () => null,
      );
    },
    onEmployeeStreamFrame: (cb: (payload: { sessionId: string; frame: unknown }) => void) => {
      const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
        if (!raw || typeof raw !== 'object') return;
        const value = raw as { sessionId?: unknown; frame?: unknown };
        if (typeof value.sessionId !== 'string' || value.sessionId.length > 120) return;
        cb({ sessionId: value.sessionId, frame: value.frame });
      };
      ipcRenderer.on('acfConsole:employeeStreamFrame', handler);
      return () => ipcRenderer.removeListener('acfConsole:employeeStreamFrame', handler);
    },
    // C1（Wave 22）：员工待办角标（主进程轮询后推送计数，渲染层不发 HTTP）。
    employeeAttention: {
      get: () =>
        invokeAcfConsole(() => ipcRenderer.invoke('acfConsole:employeeAttentionGet'), (data) => data),
      remember: (input: { employeeName?: string; sessionIds?: string[] }) => {
        const value = acfInput(input);
        const sessionIds = Array.isArray(value.sessionIds)
          ? value.sessionIds
              .filter((item): item is string => typeof item === 'string')
              .slice(0, 500)
              .map((item) => asString(item, 120))
              .filter((item) => item.length > 0)
          : [];
        return invokeAcfConsole(
          () =>
            ipcRenderer.invoke('acfConsole:employeeAttentionRemember', {
              ...(typeof value.employeeName === 'string'
                ? { employeeName: asString(value.employeeName, 120) }
                : {}),
              sessionIds,
            }),
          (data) => data,
        );
      },
      onChanged: (cb: (view: unknown) => void) => {
        const handler = (_: Electron.IpcRendererEvent, view: unknown) => cb(view);
        ipcRenderer.on('acfConsole:employeeAttentionChanged', handler);
        return () => ipcRenderer.removeListener('acfConsole:employeeAttentionChanged', handler);
      },
    },
    // C3（Wave 22）：员工主动汇报读面 + 静音开关。
    employeeProactiveReports: (input: {
      employeeId: string;
      page?: number;
      pageSize?: number;
      status?: 'sent' | 'suppressed_rate_limited' | 'suppressed_muted';
    }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeProactiveReports', {
            employeeId: asString(value.employeeId, 120),
            ...(typeof value.page === 'number' && Number.isFinite(value.page)
              ? { page: Math.trunc(value.page) }
              : {}),
            ...(typeof value.pageSize === 'number' && Number.isFinite(value.pageSize)
              ? { pageSize: Math.trunc(value.pageSize) }
              : {}),
            ...(value.status === 'sent' ||
            value.status === 'suppressed_rate_limited' ||
            value.status === 'suppressed_muted'
              ? { status: value.status }
              : {}),
          }),
        (data) => data,
      );
    },
    employeeProactiveMuteGet: (input: { employeeId: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeProactiveMuteGet', {
            employeeId: asString(value.employeeId, 120),
          }),
        (data) => data,
      );
    },
    employeeProactiveMuteSet: (input: { employeeId: string; muted: boolean }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeProactiveMuteSet', {
            employeeId: asString(value.employeeId, 120),
            muted: value.muted === true,
          }),
        (data) => data,
      );
    },
    // C12（Wave 22）：本机个人节点只读（node/mine，含 capabilityProfile）。
    listMyNodes: () => invokeAcfConsole(() => ipcRenderer.invoke('acfConsole:listMyNodes'), (data) => data),
    // C5（Wave 23）：原生员工模块本地文件问答（票据/选择/确认/读取全在主进程）。
    employeeLocalFileAsk: (input: { sessionId: string; question: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeLocalFileAsk', {
            sessionId: asString(value.sessionId, 64),
            question: asString(value.question, 4000),
          }),
        (data) => data,
      );
    },
    // C9（Wave 26）：任务板就地更新（只更新既有行；entityType/entityId 不截断，主进程严格校验）。
    employeeTaskBoardUpsert: (input: {
      employeeId: string;
      entityType: string;
      entityId: string;
      patch: { state: Record<string, unknown>; expectedVersion: number };
    }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeTaskBoardUpsert', {
            employeeId: value.employeeId,
            entityType: value.entityType,
            entityId: value.entityId,
            patch: value.patch,
          }),
        (data) => data,
      );
    },
    // C6（Wave 26）：通知中心三源聚合（审批 / 主动汇报 / 待办计数）。
    employeeNotificationFeed: (input: { employeeId?: string } = {}) => {
      const value = acfInput(input);
      const employeeId = asString(value.employeeId, 64);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke(
            'acfConsole:employeeNotificationFeed',
            employeeId ? { employeeId } : {},
          ),
        (data) => data,
      );
    },
    // C10（Wave 26）：系统级热键状态/开关（默认关闭；失败带 reason，不丢）。
    globalShortcutStatus: () =>
      invokeAcfConsole(
        () => ipcRenderer.invoke('acfConsole:globalShortcutStatus'),
        (data) => data,
      ),
    globalShortcutSet: async (input: { enabled: boolean }) => {
      try {
        const res: unknown = await ipcRenderer.invoke('acfConsole:globalShortcutSet', {
          enabled: (input as { enabled?: unknown })?.enabled === true,
        });
        if (isLocalRecord(res) && res.ok === true) return { ok: true, data: res.data };
        const rec = isLocalRecord(res) ? res : {};
        return {
          ok: false,
          error: safeLocalText(rec.error, 300) || 'acf_console_failed',
          ...(rec.reason === 'unsupported' || rec.reason === 'conflict' || rec.reason === 'invalid'
            ? { reason: rec.reason }
            : {}),
          ...(rec.data === undefined ? {} : { data: rec.data }),
        };
      } catch {
        return { ok: false, error: 'acf_console_failed' };
      }
    },
    // W42 DESK-1：快捷提问窗的全局快捷键槽位（默认关闭，设置页 opt-in）。
    quickAskShortcutStatus: () =>
      invokeAcfConsole(
        () => ipcRenderer.invoke('acfConsole:quickAskShortcutStatus'),
        (data) => data,
      ),
    quickAskShortcutSet: async (input: { enabled: boolean }) => {
      try {
        const res: unknown = await ipcRenderer.invoke('acfConsole:quickAskShortcutSet', {
          enabled: (input as { enabled?: unknown })?.enabled === true,
        });
        if (isLocalRecord(res) && res.ok === true) return { ok: true, data: res.data };
        const rec = isLocalRecord(res) ? res : {};
        return {
          ok: false,
          error: safeLocalText(rec.error, 300) || 'acf_console_failed',
          ...(rec.reason === 'unsupported' || rec.reason === 'conflict' || rec.reason === 'invalid'
            ? { reason: rec.reason }
            : {}),
          ...(rec.data === undefined ? {} : { data: rec.data }),
        };
      } catch {
        return { ok: false, error: 'acf_console_failed' };
      }
    },
    // Wave 25 C1：员工会话全文检索（跨会话命中 + seq 定位）。
    employeeSessionSearch: (input: {
      q: string;
      role?: string;
      tool?: string;
      from?: string;
      to?: string;
      cursor?: string;
      limit?: number;
    }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSessionSearch', {
            q: asString(value.q, 100),
            ...(typeof value.role === 'string' ? { role: asString(value.role, 40) } : {}),
            ...(typeof value.tool === 'string' ? { tool: asString(value.tool, 120) } : {}),
            ...(typeof value.from === 'string' ? { from: asString(value.from, 64) } : {}),
            ...(typeof value.to === 'string' ? { to: asString(value.to, 64) } : {}),
            ...(typeof value.cursor === 'string' ? { cursor: asString(value.cursor, 512) } : {}),
            ...(typeof value.limit === 'number' && Number.isFinite(value.limit)
              ? { limit: Math.max(1, Math.min(50, Math.trunc(value.limit))) }
              : {}),
          }),
        (data) => data,
      );
    },
    // Wave 25 C2：员工会话归档（创建/列表/详情；后端无撤销端点）。
    employeeSessionArchiveCreate: (input: { threadId: string; summary?: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSessionArchiveCreate', {
            threadId: asString(value.threadId, 64),
            ...(typeof value.summary === 'string' ? { summary: asString(value.summary, 4000) } : {}),
          }),
        (data) => data,
      );
    },
    employeeSessionArchiveList: (input?: {
      employeeId?: string;
      page?: number;
      pageSize?: number;
    }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSessionArchiveList', {
            ...(typeof value.employeeId === 'string'
              ? { employeeId: asString(value.employeeId, 64) }
              : {}),
            ...(typeof value.page === 'number' && Number.isFinite(value.page)
              ? { page: Math.trunc(value.page) }
              : {}),
            ...(typeof value.pageSize === 'number' && Number.isFinite(value.pageSize)
              ? { pageSize: Math.trunc(value.pageSize) }
              : {}),
          }),
        (data) => data,
      );
    },
    employeeSessionArchiveGet: (input: { id: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSessionArchiveGet', {
            id: asString(value.id, 64),
          }),
        (data) => data,
      );
    },
    employeeSessionArchiveDelete: (input: { id: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSessionArchiveDelete', {
            id: asString(value.id, 64),
          }),
        (data) => data,
      );
    },
    // C3（Wave 28）：会话重命名（PATCH）与重新生成自动标题（POST）。
    employeeSessionTitleSet: (input: { sessionId: string; title: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSessionTitleSet', {
            sessionId: asString(value.sessionId, 64),
            title: asString(value.title, 255),
          }),
        (data) => data,
      );
    },
    employeeSessionTitleRegenerate: (input: { sessionId: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSessionTitleRegenerate', {
            sessionId: asString(value.sessionId, 64),
          }),
        (data) => data,
      );
    },
    // C8（Wave 30）：通知已读水位（主进程单一存储；变更由主进程广播，两窗口同水位）。
    employeeNotificationSeenGet: (input: { employeeId: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeNotificationSeenGet', {
            employeeId: asString(value.employeeId, 64),
          }),
        (data) => data,
      );
    },
    employeeNotificationSeenSet: (input: {
      employeeId: string;
      keys?: string[];
      seenBefore?: string;
      clear?: boolean;
    }) => {
      const value = acfInput(input);
      const keys = Array.isArray(value.keys)
        ? value.keys.filter((k): k is string => typeof k === 'string').map((k) => asString(k, 200)).filter(Boolean).slice(0, 500)
        : undefined;
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeNotificationSeenSet', {
            employeeId: asString(value.employeeId, 64),
            ...(keys ? { keys } : {}),
            ...(typeof value.seenBefore === 'string' ? { seenBefore: asString(value.seenBefore, 40) } : {}),
            ...(value.clear === true ? { clear: true } : {}),
          }),
        (data) => data,
      );
    },
    // 主进程 → 渲染层：已读水位变更广播（返回退订函数）。
    onEmployeeNotificationSeenChanged: (handler: (payload: unknown) => void) => {
      if (typeof handler !== 'function') return () => {};
      const listener = (_event: unknown, payload: unknown): void => handler(payload);
      ipcRenderer.on('acfConsole:employeeNotificationSeenChanged', listener);
      return () => {
        ipcRenderer.removeListener('acfConsole:employeeNotificationSeenChanged', listener);
      };
    },
    // W42 DESK-3：本机文件夹 → 知识库同步（列表/选目录添加/移除/暂停/立即同步/状态广播）。
    kbSyncList: () =>
      invokeAcfConsole(() => ipcRenderer.invoke('acfConsole:kbSyncList'), (data) => data),
    kbSyncPickAndAdd: (input: { kbFolder?: string; visibility?: 'private' | 'team' | 'authenticated' }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:kbSyncPickAndAdd', {
            ...(typeof value.kbFolder === 'string' && value.kbFolder.trim()
              ? { kbFolder: asString(value.kbFolder, 500) }
              : {}),
            ...(typeof value.visibility === 'string'
              ? { visibility: asString(value.visibility, 32) }
              : {}),
          }),
        (data) => data,
      );
    },
    kbSyncRemove: (input: { id: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () => ipcRenderer.invoke('acfConsole:kbSyncRemove', { id: asString(value.id, 80) }),
        (data) => data,
      );
    },
    kbSyncTogglePause: (input: { id: string; paused?: boolean }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:kbSyncTogglePause', {
            id: asString(value.id, 80),
            ...(typeof value.paused === 'boolean' ? { paused: value.paused } : {}),
          }),
        (data) => data,
      );
    },
    kbSyncNow: (input?: { id?: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke(
            'acfConsole:kbSyncNow',
            typeof value.id === 'string' && value.id.trim() ? { id: asString(value.id, 80) } : {},
          ),
        (data) => data,
      );
    },
    onKbSyncStatusChanged: (handler: (payload: unknown) => void) => {
      if (typeof handler !== 'function') return () => {};
      const listener = (_event: unknown, payload: unknown): void => handler(payload);
      ipcRenderer.on('acfConsole:kbSyncStatusChanged', listener);
      return () => {
        ipcRenderer.removeListener('acfConsole:kbSyncStatusChanged', listener);
      };
    },
    // W32（Wave 32）：会话三条只读事实（队列成因 / 折叠账本 / 交付物分组）。
    employeeSessionQueue: (input: { sessionId: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSessionQueue', {
            sessionId: asString(value.sessionId, 64),
          }),
        (data) => data,
      );
    },
    employeeSessionContextFolds: (input: { sessionId: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSessionContextFolds', {
            sessionId: asString(value.sessionId, 64),
          }),
        (data) => data,
      );
    },
    employeeSessionDeliverables: (input: { sessionId: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSessionDeliverables', {
            sessionId: asString(value.sessionId, 64),
          }),
        (data) => data,
      );
    },
    // C12（Wave 29）：把当前员工会话开到独立窗口（主进程单例窗 + 深链）。
    employeeSessionPopout: (input: { sessionId: string; employeeId?: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSessionPopout', {
            sessionId: asString(value.sessionId, 64),
            ...(typeof value.employeeId === 'string' && value.employeeId.trim()
              ? { employeeId: asString(value.employeeId, 64) }
              : {}),
          }),
        (data) => data,
      );
    },
    // C9（Wave 28）：本会话全部审批行（含已决）；USER 仅本人会话。
    employeeSessionApprovals: (input: { sessionId: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSessionApprovals', {
            sessionId: asString(value.sessionId, 64),
          }),
        (data) => data,
      );
    },
    // Wave 25 C3：员工/授权维度审计时间线（只读；403 独立态）。
    employeeAuditResource: (input: {
      resource: 'employee' | 'employee_grant' | 'employee_grant_request';
      resourceId: string;
      page?: number;
      pageSize?: number;
      action?: string;
      result?: 'success' | 'failure';
    }) => {
      const value = acfInput(input);
      const resource =
        value.resource === 'employee' ||
        value.resource === 'employee_grant' ||
        value.resource === 'employee_grant_request'
          ? value.resource
          : '';
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeAuditResource', {
            resource,
            resourceId: asString(value.resourceId, 64),
            ...(typeof value.page === 'number' && Number.isFinite(value.page)
              ? { page: Math.trunc(value.page) }
              : {}),
            ...(typeof value.pageSize === 'number' && Number.isFinite(value.pageSize)
              ? { pageSize: Math.trunc(value.pageSize) }
              : {}),
            ...(typeof value.action === 'string' ? { action: asString(value.action, 120) } : {}),
            ...(value.result === 'success' || value.result === 'failure'
              ? { result: value.result }
              : {}),
          }),
        (data) => data,
      );
    },
    // Wave 25 C8：员工在岗时段只读。
    employeeWorkScheduleGet: (input: { employeeId: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeWorkScheduleGet', {
            employeeId: asString(value.employeeId, 64),
          }),
        (data) => data,
      );
    },
    // C5-A（Wave 27）：本机文本摘录（建票/原生确认/decision → 返回摘录；不调模型）。
    employeeLocalFileExcerpt: (input: { sessionId: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeLocalFileExcerpt', {
            sessionId: asString(value.sessionId, 64),
          }),
        (data) => data,
      );
    },
    // Wave 24 C6：原生员工模块本地目录问答（票据/目录选择/确认/读取全在主进程）。
    employeeLocalDirectoryAsk: (input: { sessionId: string; question: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeLocalDirectoryAsk', {
            sessionId: asString(value.sessionId, 64),
            question: asString(value.question, 4000),
          }),
        (data) => data,
      );
    },
    // C14（Wave 23）：产物 → 本机执行日志只读查找。
    employeeLocalExecutionLookup: (input: { executionId: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeLocalExecutionLookup', {
            executionId: asString(value.executionId, 64),
          }),
        (data) => data,
      );
    },
    // C13（Wave 23）：员工会话离线缓存（主进程 userData 持久化）。
    employeeSessionCacheGet: (input: { sessionId: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSessionCacheGet', {
            sessionId: asString(value.sessionId, 120),
          }),
        (data) => data,
      );
    },
    employeeSessionCachePut: (input: { detail: unknown }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () => ipcRenderer.invoke('acfConsole:employeeSessionCachePut', { detail: value.detail }),
        (data) => data,
      );
    },
    employeeSessionCacheClear: (input?: { sessionId?: string }) => {
      const value = acfInput(input);
      return invokeAcfConsole(
        () =>
          ipcRenderer.invoke('acfConsole:employeeSessionCacheClear', {
            ...(typeof value.sessionId === 'string'
              ? { sessionId: asString(value.sessionId, 120) }
              : {}),
          }),
        (data) => data,
      );
    },
  },

  // ── S9-BRIDGE：设置资源（S9 UI BridgeMethod 一一对应；target 为可选尾参）──
  listSettingsTargets: () =>
    invokeSettings(() => ipcRenderer.invoke('settings:listTargets')),
  listMcpServers: (target?: string) =>
    invokeSettings(() => ipcRenderer.invoke('settings:list', 'mcp', boundedText(target, 512))),
  saveMcpServer: (payload?: unknown, target?: string) =>
    invokeSettings(() => ipcRenderer.invoke(
      'settings:save', 'mcp', settingsPayload(payload), boundedText(target, 512),
    )),
  deleteMcpServer: (id?: string, target?: string) =>
    invokeSettings(() => ipcRenderer.invoke(
      'settings:delete', 'mcp', boundedText(id, 2_000), boundedText(target, 512),
    )),
  listPlugins: (target?: string) =>
    invokeSettings(() => ipcRenderer.invoke('settings:list', 'plugins', boundedText(target, 512))),
  setPluginEnabled: (id?: string, enabled?: boolean, target?: string) =>
    invokeSettings(() => ipcRenderer.invoke(
      'settings:setEnabled', 'plugins', boundedText(id, 2_000), enabled === true, boundedText(target, 512),
    )),
  listSkills: (target?: string) =>
    invokeSettings(() => ipcRenderer.invoke('settings:list', 'skills', boundedText(target, 512))),
  saveSkill: (payload?: unknown, target?: string) =>
    invokeSettings(() => ipcRenderer.invoke(
      'settings:save', 'skills', settingsPayload(payload), boundedText(target, 512),
    )),
  deleteSkill: (id?: string, target?: string) =>
    invokeSettings(() => ipcRenderer.invoke(
      'settings:delete', 'skills', boundedText(id, 2_000), boundedText(target, 512),
    )),
  listCommands: (target?: string) =>
    invokeSettings(() => ipcRenderer.invoke('settings:list', 'commands', boundedText(target, 512))),
  saveCommand: (payload?: unknown, target?: string) =>
    invokeSettings(() => ipcRenderer.invoke(
      'settings:save', 'commands', settingsPayload(payload), boundedText(target, 512),
    )),
  deleteCommand: (id?: string, target?: string) =>
    invokeSettings(() => ipcRenderer.invoke(
      'settings:delete', 'commands', boundedText(id, 2_000), boundedText(target, 512),
    )),
  listHooks: (target?: string) =>
    invokeSettings(() => ipcRenderer.invoke('settings:list', 'hooks', boundedText(target, 512))),
  saveHook: (payload?: unknown, target?: string) =>
    invokeSettings(() => ipcRenderer.invoke(
      'settings:save', 'hooks', settingsPayload(payload), boundedText(target, 512),
    )),
  deleteHook: (id?: string, target?: string) =>
    invokeSettings(() => ipcRenderer.invoke(
      'settings:delete', 'hooks', boundedText(id, 2_000), boundedText(target, 512),
    )),
  /** 工作区 hook 信任的真实事实源（替代 UI 的 localStorage 占位）。 */
  listHookTrust: (target?: string) =>
    invokeSettings(() => ipcRenderer.invoke('settings:listHookTrust', boundedText(target, 512))),
  setHookTrust: (target?: string, id?: string, trusted?: boolean) =>
    invokeSettings(() => ipcRenderer.invoke(
      'settings:setHookTrust', boundedText(target, 512), boundedText(id, 2_000), trusted === true,
    )),
  /** R31：本地数据占用扫描（只读）与明确缓存目录清理（仅 caches）。 */
  getStorageUsage: () =>
    invokeSettings(() => ipcRenderer.invoke('settings:storageUsage')),
  clearStorageCache: () =>
    invokeSettings(() => ipcRenderer.invoke('settings:clearCache')),
});

// ─────────────────────────────────────────────────────────────────────────────
// R16 净室借鉴：本地凭据保险库窄桥（acfCredentialVault）。
// renderer 只能传「引用 + 请求 id + 会话 id」，永远拿不到明文；明文消费只在
// 主进程已声明的固定 sink 回调里发生。入参先在桥上归一（非串/超长 → 空串），
// 主进程侧再按白名单 schema 校验并回统一信封。
// ─────────────────────────────────────────────────────────────────────────────
contextBridge.exposeInMainWorld('acfCredentialVault', {
  status: () => ipcRenderer.invoke('credential-vault:status'),
  list: () => ipcRenderer.invoke('credential-vault:list'),
  sinks: () => ipcRenderer.invoke('credential-vault:sinks'),
  beginUse: (input?: unknown) => {
    const value = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    return ipcRenderer.invoke('credential-vault:use-begin', {
      requestId: asString(value.requestId, 128),
      credentialRef: asString(value.credentialRef, 128),
      sinkId: asString(value.sinkId, 128),
      actor: asString(value.actor, 128),
      sessionId: asString(value.sessionId, 128),
    });
  },
  prepare: (useId?: unknown) =>
    ipcRenderer.invoke('credential-vault:use-prepare', asString(useId, 128)),
  submit: (useId?: unknown) =>
    ipcRenderer.invoke('credential-vault:use-submit', asString(useId, 128)),
  recordOutcome: (input?: unknown) => {
    const value = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    return ipcRenderer.invoke('credential-vault:use-outcome', {
      useId: asString(value.useId, 128),
      eventId: asString(value.eventId, 128),
      outcome: value.outcome === 'failed' ? 'failed' : value.outcome === 'ok' ? 'ok' : '',
    });
  },
  settle: (useId?: unknown) =>
    ipcRenderer.invoke('credential-vault:use-settle', asString(useId, 128)),
  cancel: (useId?: unknown) =>
    ipcRenderer.invoke('credential-vault:use-cancel', asString(useId, 128)),
  useStatus: (useId?: unknown) =>
    ipcRenderer.invoke('credential-vault:use-status', asString(useId, 128)),
  useList: (input?: unknown) => {
    const value = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const payload: Record<string, unknown> = {};
    if (value.sessionId !== undefined) payload.sessionId = asString(value.sessionId, 128);
    if (value.limit !== undefined) payload.limit = value.limit;
    return ipcRenderer.invoke('credential-vault:use-list', payload);
  },
});
