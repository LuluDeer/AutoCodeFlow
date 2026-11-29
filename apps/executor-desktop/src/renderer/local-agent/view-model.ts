/**
 * 本地工作台纯函数层：无 React / Electron 依赖，selftest 可直接驱动。
 *
 * 这里只做「IPC 结果归一化 + 视图投影 + 排序/筛选」，不持有状态、不发 IPC。
 * L-BRIDGE 约定所有 localAgent:* 返回 `{ok:true;data:T}|{ok:false;error:string}`；
 * 缺字段、错形状、ok 非 true 一律显式抛错，由 api.ts 统一送到页面错误条。
 */

import type {
  ApprovalScope,
  LocalAgentEvent,
  LocalApproval,
  LocalProviderView,
  LocalSession,
  LocalSessionStatus,
  LocalSessionSummary,
  LocalSendMessageInput,
  LocalStep,
  LocalToolPart,
  WorkspaceFileEntry,
} from './types';
import { RELAY_MODEL_ID } from './types';

export interface NormalizedEnvelope<T> {
  ok: true;
  data: T | undefined;
}

/** 归一化 IPC 信封；ok!==true 时抛带主进程 error 的 Error，不吞错。 */
export function normalizeEnvelope<T>(raw: unknown, fallbackMessage: string): NormalizedEnvelope<T> {
  if (!raw || typeof raw !== 'object') throw new Error(fallbackMessage);
  const obj = raw as Record<string, unknown>;
  if (obj.ok !== true) {
    const message = typeof obj.error === 'string' && obj.error.trim() !== ''
      ? obj.error.trim()
      : fallbackMessage;
    throw new Error(message);
  }
  return { ok: true, data: obj.data as T | undefined };
}

/** 读取信封 data；对 getSession 这类合法 data:null 也要求键真实存在。 */
export function readEnvelopeData<T>(raw: unknown, fallbackMessage: string): T {
  const { data } = normalizeEnvelope<T>(raw, fallbackMessage);
  if (data === undefined) throw new Error(fallbackMessage);
  return data as T;
}

/** 数组结果二次守卫：避免把非数组当成会话列表渲染。 */
export function expectArray<T>(value: unknown, fallbackMessage: string): T[] {
  if (!Array.isArray(value)) throw new Error(fallbackMessage);
  return value as T[];
}

/** 全量会话 → 列表摘要（契约：列表不含 steps/approvals）。 */
export function sessionSummaryOf(session: LocalSession): LocalSessionSummary {
  return {
    id: session.id,
    title: session.title,
    goal: session.goal,
    workspaceRoot: session.workspaceRoot,
    status: session.status,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    model: session.model,
    error: session.error,
  };
}

function timeOf(iso: string | undefined): number {
  if (typeof iso !== 'string') return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/** 列表按 updatedAt 倒序；非法时间落底，不抛错。 */
export function sortSessionsByUpdatedAt(sessions: readonly LocalSessionSummary[]): LocalSessionSummary[] {
  return [...sessions].sort((a, b) => timeOf(b.updatedAt) - timeOf(a.updatedAt));
}

/** 事件/操作返回的会话合并进列表：同 id 替换，不同 id 置顶。 */
export function mergeSessionIntoList(
  sessions: readonly LocalSessionSummary[],
  session: LocalSession,
): LocalSessionSummary[] {
  const summary = sessionSummaryOf(session);
  const rest = sessions.filter((item) => item.id !== session.id);
  return sortSessionsByUpdatedAt([summary, ...rest]);
}

/** 只留 pending 审批；按创建时间升序，老审批先处理。 */
export function pendingApprovals(session: LocalSession | null): LocalApproval[] {
  if (!session || !Array.isArray(session.approvals)) return [];
  return session.approvals
    .filter((item) => item?.status === 'pending')
    .sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt));
}

/** 步骤按 seq 升序；非法 seq 按 0 处理，保持后端给出次序。 */
export function sortSteps(steps: readonly LocalStep[]): LocalStep[] {
  return [...(Array.isArray(steps) ? steps : [])].sort((a, b) => {
    const sa = typeof a?.seq === 'number' && Number.isFinite(a.seq) ? a.seq : 0;
    const sb = typeof b?.seq === 'number' && Number.isFinite(b.seq) ? b.seq : 0;
    return sa - sb;
  });
}

/** 工作区只展示末段；L-BRIDGE 投影后的 session.workspaceRoot 本身就是 basename。 */
export function workspaceBasename(value: string | undefined, fallback = '—'): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().replace(/[\\/]+$/, '');
  if (trimmed === '') return fallback;
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : fallback;
}

/** 工具入参只读展示；桥省略 toolArgs 时返回空串，不伪造内容。 */
export function formatStepArgs(args: Record<string, unknown> | undefined): string {
  if (args === undefined || args === null) return '';
  try {
    const text = JSON.stringify(args, null, 2);
    return typeof text === 'string' ? text : '';
  } catch {
    return String(args);
  }
}

export function isActiveStatus(status: LocalSessionStatus | undefined): boolean {
  return status === 'running' || status === 'waiting_approval';
}

export function isTerminalStatus(status: LocalSessionStatus | undefined): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled';
}

/** 失败且错误文案含「重启/中断」（或英文 restart/interrupt）= 执行器重启导致的中断。 */
export function isInterruptedFailure(
  session: Pick<LocalSession, 'status' | 'error'> | null | undefined,
): boolean {
  if (!session || session.status !== 'failed') return false;
  return /重启|中断|restart|interrupt/i.test(typeof session.error === 'string' ? session.error : '');
}

/** 活跃态超过 10 分钟无更新 → 可能已中断（只提示，不改状态）。 */
export function isPossiblyStalled(
  session: Pick<LocalSession, 'status' | 'updatedAt'> | null | undefined,
  nowMs: number = Date.now(),
  staleMs = 10 * 60 * 1000,
): boolean {
  if (!session || !isActiveStatus(session.status)) return false;
  const updated = timeOf(session.updatedAt);
  if (updated === 0) return false;
  return nowMs - updated > staleMs;
}

/** 终态才提供「重新发起」；running / waiting_approval 不重复起跑。 */
export function canRelaunch(session: Pick<LocalSession, 'status'> | null | undefined): boolean {
  return isTerminalStatus(session?.status);
}

/**
 * 「重新发起」请求载荷：复用 sendMessage 开新轮语义（原 goal + 空 injectedMessages），
 * 不新建 fork。桥不可用 / 非终态 / 空 id 或 goal 时返回 null，调用方不得发 IPC。
 */
export function relaunchRequest(
  session: Pick<LocalSession, 'id' | 'goal' | 'status'> | null | undefined,
  bridgeOk = true,
): LocalSendMessageInput | null {
  if (!bridgeOk || !canRelaunch(session)) return null;
  const id = typeof session?.id === 'string' ? session.id.trim() : '';
  const message = typeof session?.goal === 'string' ? session.goal.trim() : '';
  if (id === '' || message === '') return null;
  return { id, message, injectedMessages: [] };
}

/** 提示条判据：重启中断优先于活跃态超时。 */
export function recoveryNotice(
  session: Pick<LocalSession, 'status' | 'error' | 'updatedAt'> | null | undefined,
  nowMs?: number,
): 'interrupted' | 'stalled' | null {
  if (isInterruptedFailure(session)) return 'interrupted';
  if (isPossiblyStalled(session, nowMs)) return 'stalled';
  return null;
}

export function statusTone(status: LocalSessionStatus | undefined): string {
  if (status === 'succeeded') return 'ok';
  if (status === 'failed') return 'fail';
  if (status === 'waiting_approval') return 'warn';
  if (status === 'running') return 'live';
  if (status === 'cancelled') return 'muted';
  return 'idle';
}

/** 模型下拉只列 enabled 且字段齐全的 provider。 */
export function enabledProviders(providers: readonly LocalProviderView[]): LocalProviderView[] {
  if (!Array.isArray(providers)) return [];
  return providers.filter((p) =>
    p?.enabled === true &&
    typeof p.id === 'string' && p.id !== '' &&
    typeof p.model === 'string' && p.model !== '',
  );
}

/** provider 展示标签：有 label 用 label，否则回退 model。 */
export function providerLabel(provider: LocalProviderView): string {
  const label = typeof provider?.label === 'string' ? provider.label.trim() : '';
  return label || (typeof provider?.model === 'string' ? provider.model : '—');
}

/** 事件载荷只接受契约三字段；缺失 sessionId/session 直接忽略。 */
export function readLocalAgentEvent(raw: unknown): LocalAgentEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.sessionId !== 'string' || obj.sessionId === '') return null;
  if (
    obj.type !== 'step' && obj.type !== 'status' && obj.type !== 'approval' &&
    obj.type !== 'error' && obj.type !== 'done'
  ) return null;
  if (!obj.session || typeof obj.session !== 'object') return null;
  const session = obj.session as Partial<LocalSession>;
  if (typeof session.id !== 'string' || session.id === '') return null;
  return {
    sessionId: obj.sessionId,
    type: obj.type,
    session: session as LocalSession,
  };
}

/** 首条 prompt 截断规则：UI 侧兜底，主进程仍以契约 80 字为准。 */
export function titleFromGoal(goal: string, max = 80): string {
  const text = typeof goal === 'string' ? goal.trim().replace(/\s+/g, ' ') : '';
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

/** ISO 时刻 → 本地 HH:mm；非法时间返回 '—'，不显示 Invalid Date。 */
export function formatClock(iso: string | undefined): string {
  const ms = timeOf(iso);
  if (ms === 0) return '—';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 步骤类型 → i18n 键（文案本体在 workbench-texts.ts）。 */
export function stepKindLabelKey(kind: LocalStep['kind']): string {
  return `localWb.step.${kind}`;
}

/** 终态结论判据：runner 只在终态产 assistant step，渲染层按业务词「结论/Result」展示。 */
export function isConclusionStep(step: Pick<LocalStep, 'kind'> | null | undefined): boolean {
  return step?.kind === 'assistant';
}

// ─────────────────────────────────────────────────────────────────────────────
// Round2 C-UI 纯函数：文件上下文 / 工具结构化 / 审批粒度 / 桥守卫。
// 全部无 React、无 Electron 依赖，selftest 直接驱动。
// ─────────────────────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 桥方法守卫：旧 preload 缺方法时返回 false，调用方必须降级而不是崩。 */
export function bridgeHasMethod(api: unknown, name: string): boolean {
  if (!isRecord(api)) return false;
  return typeof api[name] === 'function';
}

const FILE_IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'build']);

/**
 * C-CORE 回传 `string[]`（相对路径），也可能经桥投影成 `{files:string[]}`。
 * 两者都归一成 WorkspaceFileEntry[]；绝对路径 / `..` / 隐藏项 / 大列表全部收敛。
 */
export function normalizeWorkspaceFiles(raw: unknown, max = 200): WorkspaceFileEntry[] {
  const source = Array.isArray(raw)
    ? raw
    : (isRecord(raw) && Array.isArray(raw.files) ? raw.files : []);
  const out: WorkspaceFileEntry[] = [];
  const seen = new Set<string>();
  for (const item of source) {
    const path = typeof item === 'string'
      ? item.trim()
      : (isRecord(item) && typeof item.path === 'string' ? item.path.trim() : '');
    if (!path || path.length > 512 || seen.has(path)) continue;
    if (path.startsWith('/') || path.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(path)) continue;
    const parts = path.split(/[\\/]/).filter(Boolean);
    if (parts.length === 0) continue;
    if (parts.some((p) => p === '..' || p.startsWith('.') || FILE_IGNORED_DIRS.has(p))) continue;
    seen.add(path);
    out.push({ path, type: 'file' });
    if (out.length >= max) break;
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 文件正文注入：正文只能由主进程 IPC 读取后进入 renderer 缓存，这里负责有界打包。

export const CTX_FILE_MAX_CHARS = 8 * 1024;
export const CTX_TOTAL_MAX_CHARS = 32 * 1024;

export interface InjectedFile {
  path: string;
  content: string;
  size: number;
  chars: number;
  truncated: boolean;
  omitted?: boolean;
  failed?: boolean;
  error?: string;
}

export interface InjectedContextSnapshot {
  sessionId: string | null;
  files: InjectedFile[];
  totalChars: number;
  lastSent: { count: number; chars: number; truncatedCount: number } | null;
}

const EMPTY_INJECTED_CONTEXT: InjectedContextSnapshot = {
  sessionId: null, files: [], totalChars: 0, lastSent: null,
};
let injectedContext: InjectedContextSnapshot = EMPTY_INJECTED_CONTEXT;
const ctxListeners = new Set<() => void>();

function publishInjectedContext(next: InjectedContextSnapshot): void {
  injectedContext = next;
  for (const listener of ctxListeners) listener();
}

export function subscribeInjectedContext(listener: () => void): () => void {
  ctxListeners.add(listener);
  return () => { ctxListeners.delete(listener); };
}

export function getInjectedContextSnapshot(): InjectedContextSnapshot {
  return injectedContext;
}

export function resetInjectedContext(sessionId: string | null): void {
  publishInjectedContext({ ...EMPTY_INJECTED_CONTEXT, sessionId, files: [] });
}

export function clearInjectedFiles(sessionId: string | null): void {
  if (injectedContext.sessionId !== sessionId) return;
  publishInjectedContext({ ...injectedContext, files: [], totalChars: 0 });
}

/** 单文件 8KB 上限；超限保留前缀并显式标 truncated，不静默丢尾。 */
export function truncateInjectedContent(
  content: unknown,
  maxChars = CTX_FILE_MAX_CHARS,
): { content: string; truncated: boolean; chars: number } {
  const text = typeof content === 'string' ? content : '';
  if (text.length <= maxChars) return { content: text, truncated: false, chars: text.length };
  return { content: text.slice(0, maxChars), truncated: true, chars: maxChars };
}

/** 总量 32KB 上限：按加入顺序分配预算，超出的文件标 omitted（UI/注入文案都说明未注入）。 */
function applyBudget(files: readonly InjectedFile[]): InjectedFile[] {
  let used = 0;
  return files.map((file) => {
    if (file.failed) return { ...file, content: '', chars: 0, omitted: true };
    const room = Math.max(0, CTX_TOTAL_MAX_CHARS - used);
    const take = Math.min(file.content.length, room);
    used += take;
    return {
      ...file,
      content: file.content.slice(0, take),
      chars: take,
      truncated: file.truncated || take < file.content.length,
      omitted: take === 0,
    };
  });
}

export function setInjectedFile(sessionId: string | null, file: InjectedFile): void {
  if (sessionId === null || injectedContext.sessionId !== sessionId) return;
  const files = injectedContext.files.some((f) => f.path === file.path)
    ? injectedContext.files.map((f) => (f.path === file.path ? file : f))
    : [...injectedContext.files, file];
  const budgeted = applyBudget(files);
  publishInjectedContext({
    ...injectedContext,
    files: budgeted,
    totalChars: budgeted.reduce((n, f) => n + f.chars, 0),
  });
}

export function removeInjectedFile(sessionId: string | null, path: string): void {
  if (injectedContext.sessionId !== sessionId) return;
  const files = injectedContext.files.filter((f) => f.path !== path);
  publishInjectedContext({
    ...injectedContext, files, totalChars: files.reduce((n, f) => n + f.chars, 0),
  });
}

/** 发送瞬间记住实际交付量：controller 随后 clearSelection 也不会抹掉这段事实。 */
export function markInjectedSent(): InjectedContextSnapshot {
  const delivered = injectedContext.files.filter((f) => !f.omitted && !f.failed);
  publishInjectedContext({
    ...injectedContext,
    lastSent: {
      count: delivered.length,
      chars: delivered.reduce((n, f) => n + f.chars, 0),
      truncatedCount: delivered.filter((f) => f.truncated).length,
    },
  });
  return injectedContext;
}

/**
 * 勾选路径 → sendMessage.injectedMessages：去重、保序，正文来自主进程 IPC 预取缓存。
 * 文案自带「已注入 N 字符 / 已截断」标记，runner 原样拼进 SOP prompt。
 */
export function buildInjectedMessages(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of Array.isArray(paths) ? paths : []) {
    if (typeof item !== 'string') continue;
    const path = item.trim();
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const file = injectedContext.files.find((f) => f.path === path);
    if (!file) {
      out.push(`参考工作区文件：${path}（正文尚未载入，本次未注入）`);
    } else if (file.failed) {
      out.push(`参考工作区文件：${path}（读取失败，本次未注入）`);
    } else if (file.omitted) {
      out.push(`参考工作区文件：${path}（超出注入总量上限，本次未注入）`);
    } else {
      const flag = file.truncated ? '，正文已截断' : '';
      out.push(
        `参考工作区文件：${path}（已注入 ${file.chars} 字符${flag}）\n` +
        `<workspace-file path="${path}">\n${file.content}\n</workspace-file>`,
      );
    }
  }
  if (out.length > 0) markInjectedSent();
  return out;
}

/** toolPart 合法判据：字段齐全才走结构化渲染，否则回落旧 detail。 */
export function isToolPart(value: unknown): value is LocalToolPart {
  if (!isRecord(value)) return false;
  return typeof value.tool === 'string' && value.tool.trim() !== ''
    && (value.status === 'running' || value.status === 'ok' || value.status === 'error');
}

/** edit 结构化 diff 判据：path/before/after 三字段齐全才渲染「查看变更」。 */
export function hasChange(
  step: Pick<LocalStep, 'toolPart'> | null | undefined,
): boolean {
  const change = step?.toolPart?.change;
  return !!change
    && typeof change.path === 'string'
    && typeof change.before === 'string'
    && typeof change.after === 'string';
}

export interface FormattedDiff {
  path: string;
  before: string;
  after: string;
  /** before / after 任一超过 DIFF_MAX_LINES 被截断。 */
  truncated: boolean;
  /** before / after 含脱敏标记——展示的不是真实落盘字节，需显式告知用户。 */
  redacted: boolean;
}

/** 单块 diff 的展示行数上限。 */
const DIFF_MAX_LINES = 40;

function clipDiffLines(text: string): { text: string; truncated: boolean } {
  const lines = text.split('\n');
  // 末尾换行只算行分隔符，不制造一个假的空行使 40 行内容误报截断。
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  if (lines.length <= DIFF_MAX_LINES) return { text: lines.join('\n'), truncated: false };
  return { text: lines.slice(0, DIFF_MAX_LINES).join('\n'), truncated: true };
}

/** 结构化 change → 展示文本：长文本按行截断到前 40 行并打标记；无 change 返回空壳。 */
export function formatDiff(
  change: LocalToolPart['change'] | null | undefined,
): FormattedDiff {
  if (!change) return { path: '', before: '', after: '', truncated: false, redacted: false };
  const before = clipDiffLines(typeof change.before === 'string' ? change.before : '');
  const after = clipDiffLines(typeof change.after === 'string' ? change.after : '');
  return {
    path: typeof change.path === 'string' ? change.path.slice(0, 512) : '',
    before: before.text,
    after: after.text,
    truncated: before.truncated || after.truncated,
    // 桥/主进程脱敏会写入 [redacted]/[path] 标记；出现即说明展示内容非真实字节。
    redacted: /\[redacted\]|\[path\]/.test(before.text + after.text),
  };
}

const TOOL_TOKEN_RE = /(sk-|ghp_|github_pat_|eyJ)[A-Za-z0-9._~+/=-]{8,}/gi;
const TOOL_FIELD_RE = /\b(Bearer|api[_-]?key|token|secret|password|authorization|credential)\s*[:=]?\s*[^\s,;}]+/gi;

/** 结构化工具文本的渲染前兜底脱敏 + 截断（C-CORE/桥已脱敏，这里只做纵深防御）。 */
export function sanitizeToolText(value: unknown, max = 2000): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(TOOL_TOKEN_RE, '[redacted]')
    .replace(TOOL_FIELD_RE, '$1=[redacted]')
    .slice(0, Math.max(0, max));
}

/** scope 三态映射：once 与非法值归一为 undefined（保持旧 grant/deny 行为）。 */
export function normalizeApprovalScope(value: unknown): ApprovalScope | undefined {
  return value === 'session' || value === 'workspace' ? value : undefined;
}

/** 拒绝理由校验：trim、限长 500、空值归一为 undefined。 */
export function normalizeReason(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim().slice(0, 500);
  return text === '' ? undefined : text;
}

/** decideApproval 可选字段归一：缺省不带 scope/reason，旧桥行为逐字节不变。 */
export function decisionOptions(
  scope: unknown,
  reason: unknown,
): { scope?: ApprovalScope; reason?: string } {
  const out: { scope?: ApprovalScope; reason?: string } = {};
  const normalizedScope = normalizeApprovalScope(scope);
  const normalizedReason = normalizeReason(reason);
  if (normalizedScope) out.scope = normalizedScope;
  if (normalizedReason) out.reason = normalizedReason;
  return out;
}

/** 仅当 platformConfigured 或 adminApiUrl 非空时视为「已连接中台」。 */
export function isPlatformConfigured(config: unknown): boolean {
  if (!isRecord(config)) return false;
  if (config.platformConfigured === true) return true;
  const url = config.adminApiUrl;
  return typeof url === 'string' && url.trim() !== '';
}

export function isRelayModel(model: string | undefined): boolean {
  return model === RELAY_MODEL_ID;
}

// ─────────────────────────────────────────────────────────────────────────────
// Round21：本地执行权限判据（纯函数；renderer 不 import main 模块）。
// 内联 permission-profile.ts 的最小合法集合，口径与其 resolveLocalPermissions
// 一致：fail-safe 到最保守，显式 codeExecution 覆盖档位。
// ─────────────────────────────────────────────────────────────────────────────

/** permission-profile.ts:87 IMPLEMENTED_PRESETS 的 renderer 镜像。 */
const IMPLEMENTED_PERMISSION_PROFILES = ['minimal', 'standard'] as const;
/** permission-profile.ts:25 CODE_EXECUTION_MODES；host 在主进程钳回 sandbox。 */
const KNOWN_CODE_EXECUTION_MODES = ['off', 'sandbox', 'host'] as const;

export type ExecPermissionConfig = Record<string, unknown> | null | undefined;

/**
 * 当前配置是否「不允许执行代码」——决定新建会话区是否展示警告条。
 *
 * 优先级与主进程 resolveLocalPermissions 一致（permission-profile.ts:197）：
 *   1. 显式 agentCodeExecution='off'             → off；
 *   2. 显式合法 codeExecution（sandbox / host）  → 可执行，覆盖档位；
 *   3. 其余回看 agentPermissionProfile：standard 可执行；
 *      缺省 / 非法 / 未实现（含 minimal）         → off。
 */
export function codeExecutionOff(config: ExecPermissionConfig): boolean {
  if (!isRecord(config)) return true;
  const exec = config.agentCodeExecution;
  if (typeof exec === 'string') {
    const mode = exec.trim();
    if (mode === 'off') return true;
    if ((KNOWN_CODE_EXECUTION_MODES as readonly string[]).includes(mode)) return false;
  }
  const profile = config.agentPermissionProfile;
  if (typeof profile === 'string') {
    const name = profile.trim();
    if ((IMPLEMENTED_PERMISSION_PROFILES as readonly string[]).includes(name)) {
      return name === 'minimal';
    }
  }
  return true;
}

/** codeExecutionOff 的反向：standard（或显式 sandbox）档允许试跑。 */
export function isStandardExecutable(config: ExecPermissionConfig): boolean {
  return !codeExecutionOff(config);
}

/**
 * 新会话自动选中的判据：localAgent 事件带来的 session id 尚未出现在已知列表里。
 *
 * 只比较 id，不依赖侧栏 DOM 位置、窗口尺寸或滚动状态；已见过的会话事件仍走
 * 原语义（只有当前选中会话才刷新 detail），避免打断用户正在看的会话。
 */
export function isUnseenSessionId(
  sessionId: string | undefined,
  knownIds: ReadonlySet<string>,
): boolean {
  return typeof sessionId === 'string' && sessionId.length > 0 && !knownIds.has(sessionId);
}
