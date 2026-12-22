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
  LocalFailureCode,
  LocalFailureStage,
  LocalProviderView,
  LocalSession,
  LocalSessionStatus,
  LocalSessionSummary,
  LocalSendMessageInput,
  LocalStep,
  LocalToolPart,
  MessageViewMeta, AskMessagePayload,
  WorkspaceFileEntry,
} from './types';
import { RELAY_MODEL_ID } from './types';
import {
  type InjectedFile,
  removeCandidate,
  rebalanceCandidates,
  upsertCandidate,
} from './context-budget';
import { tFollow } from './followup-texts';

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
    id: session.id, title: session.title, goal: session.goal, workspaceRoot: session.workspaceRoot,
    status: session.status, createdAt: session.createdAt, updatedAt: session.updatedAt,
    model: session.model, error: session.error,
    ...(typeof session.parentId === 'string' && session.parentId.trim() ? { parentId: session.parentId.trim().slice(0, 128) } : {}),
    ...(typeof session.originStepId === 'string' && session.originStepId.trim() ? { originStepId: session.originStepId.trim().slice(0, 128) } : {}),
    ...(session.resumeState === 'queued' ? { resumeState: 'queued' as const } : {}),
    ...(typeof session.resumeQueuePosition === 'number' && Number.isFinite(session.resumeQueuePosition) && session.resumeQueuePosition >= 1 ? { resumeQueuePosition: Math.floor(session.resumeQueuePosition) } : {}),
    ...(typeof session.resumeQueueTotal === 'number' && Number.isFinite(session.resumeQueueTotal) && session.resumeQueueTotal >= 1 ? { resumeQueueTotal: Math.floor(session.resumeQueueTotal) } : {}),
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
export function mergeSessionIntoList(sessions: readonly LocalSessionSummary[], session: LocalSession): LocalSessionSummary[] {
  const summary = sessionSummaryOf(session);
  const rest = sessions.filter((item) => item.id !== session.id);
  return sortSessionsByUpdatedAt([summary, ...rest]);
}

/** 全部审批记录：pending 在前、decided 在后；两组内各自按 createdAt 升序，老审批先处理。 */
export function allApprovals(session: LocalSession | null): LocalApproval[] {
  if (!session || !Array.isArray(session.approvals)) return [];
  const rank = (item: LocalApproval): number => (item?.status === 'pending' ? 0 : 1);
  return [...session.approvals]
    .filter((item) => Boolean(item?.status))
    .sort((a, b) => rank(a) - rank(b) || timeOf(a.createdAt) - timeOf(b.createdAt));
}

/** 只留 pending 审批；按创建时间升序，老审批先处理。 */
export function pendingApprovals(session: LocalSession | null): LocalApproval[] {
  return allApprovals(session).filter((item) => item.status === 'pending');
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

/**
 * 绝对路径 → 短 hash（FNV-1a 32bit 前 6 位 hex）。主进程/preload 投影时计算并随
 * session 带出 `workspaceHash`；renderer 只拿到 basename，无法自行算绝对路径 hash。
 * 纯函数，无 Node 依赖，selftest 可直接驱动同名目录的分组判据。
 */
export function projectHashOf(absolutePath: string | undefined): string {
  if (typeof absolutePath !== 'string' || absolutePath.trim() === '') return '';
  let hash = 0x811c9dc5;
  const text = absolutePath.trim();
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0').slice(0, 6);
}

/** 合法 workspaceHash 判据：6 位 hex，大小写不敏感；非法值退回无 hash（旧行为）。 */
function validProjectHash(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  return /^[0-9a-f]{6}$/.test(text) ? text : null;
}

/**
 * 项目分组键 = basename + '#' + 短 hash。同名目录（不同绝对路径）不合并；
 * 缺 workspaceHash 的历史会话退化为纯 basename，仍与旧行为一致。
 * UI 展示名请另用 workspaceBasename()，不要把 key 直接上屏。
 */
export function projectKeyOf(session: {
  workspaceRoot?: string;
  workspaceHash?: string;
} | null | undefined): string {
  const name = workspaceBasename(session?.workspaceRoot, '—');
  const hash = validProjectHash(session?.workspaceHash);
  return hash ? `${name}#${hash}` : name;
}

export interface SessionProjectGroup<T> {
  key: string; /** 只给 UI 展示：basename，绝不带 hash/绝对路径。 */
  label: string; sessions: T[];
}

/**
 * 会话按 projectKey 分组；组间顺序按输入首次出现（调用方通常已按 updatedAt 倒序），
 * 组内保持输入顺序。筛选/搜索由调用方先做（传进来的是 visibleSessions），分组不再二次过滤。
 */
export function groupSessionsByProject<T extends { workspaceRoot?: string; workspaceHash?: string }>(
  sessions: readonly T[],
): SessionProjectGroup<T>[] {
  const groups: SessionProjectGroup<T>[] = [];
  const byKey = new Map<string, SessionProjectGroup<T>>();
  for (const item of Array.isArray(sessions) ? sessions : []) {
    const key = projectKeyOf(item);
    let group = byKey.get(key);
    if (!group) {
      group = { key, label: workspaceBasename(item?.workspaceRoot, '—'), sessions: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.sessions.push(item);
  }
  return groups;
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
  // queued 是「等待续跑」而非空闲：取消按钮、会话分组、卡顿提示都按活跃态处理。
  return status === 'queued' || status === 'running' || status === 'waiting_approval';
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

/**
 * 可能卡住：仅 running、没有 pending 审批、且超过阈值无任何活动（只提示，不改状态）。
 * 等待审批是「在等人」而非卡住，由 dock 讲述；queued 有独立排队提示。
 */
export function isPossiblyStalled(
  session: (Pick<LocalSession, 'status' | 'updatedAt'> & Partial<Pick<LocalSession, 'approvals'>>) | null | undefined,
  nowMs: number = Date.now(),
  staleMs = 10 * 60 * 1000,
): boolean {
  if (!session || session.status !== 'running') return false;
  if (Array.isArray(session.approvals) && session.approvals.some((item) => item.status === 'pending')) return false;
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
  session: (Pick<LocalSession, 'status' | 'error' | 'updatedAt'> & Partial<Pick<LocalSession, 'approvals'>>) | null | undefined,
  nowMs?: number,
): 'interrupted' | 'stalled' | null {
  if (isInterruptedFailure(session)) return 'interrupted';
  if (isPossiblyStalled(session, nowMs)) return 'stalled';
  return null;
}

/** 视图层阶段反推（不 import 主进程）：最后一条非结论步骤决定阶段。 */
function viewStageOf(steps: readonly LocalStep[]): LocalFailureStage {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (!step || step.kind === 'assistant') continue;
    if (step.kind === 'trial' || (step.kind === 'tool' && step.toolName === 'local.trialRun')) return 'trial';
    if (step.kind === 'verify') return 'verify';
    if (step.kind === 'plan') return 'plan';
    if (step.kind === 'tool') return step.toolName === 'local.preflight' ? 'preflight' : 'trial';
  }
  return 'run';
}

// ─────────────────────────────────────────────────────────────────────────────
// FV-05 运行期阶段：working 行只显示「阶段 · 已耗时」，阶段由最后一条非对话 step 派生。
// 纯函数、无 React/Electron 依赖；文案键集中在 texts-diag.ts（diag.runStage.*）。
// ─────────────────────────────────────────────────────────────────────────────

/** working 行展示的稳定阶段枚举；data-stage 与 selftest 均以它为准。 */
export type RunStageKind =
  | 'queued' | 'waiting_approval' | 'plan' | 'read' | 'tool' | 'write' | 'trial' | 'verify' | 'file' | 'processing';

export interface RunStageView {
  kind: RunStageKind;
  /** texts-diag.ts 的文案键，调用方用 tDiag(labelKey) 取本地化阶段名。 */
  labelKey: string;
  /** 当前阶段起点（updatedAt / 最后一条 step 时间，取较近者）；非法时间缺省=只显示阶段。 */
  sinceMs?: number;
}

const RUN_STAGE_LABEL_KEY: Record<RunStageKind, string> = {
  queued: 'diag.runStage.queued',
  waiting_approval: 'diag.runStage.waitingApproval',
  plan: 'diag.runStage.plan',
  read: 'diag.runStage.read',
  tool: 'diag.runStage.tool',
  write: 'diag.runStage.write',
  trial: 'diag.runStage.trial',
  verify: 'diag.runStage.verify',
  file: 'diag.runStage.file',
  processing: 'diag.runStage.processing',
};

/** 只读类工具名（预检/浏览/搜索）→「正在读取工作区」；其余工具 →「正在调用工具」。 */
const READ_TOOL_RE = /(read|list|glob|grep|search|find|preflight|\bls\b|\bcat\b)/i;

function runStageOfTool(step: LocalStep): RunStageKind {
  // 有结构化 change 就是写盘：新建文件 before='' 同样命中（见 hasChange 的空串语义）。
  if (hasChange(step)) return 'write';
  const name = `${step.toolName ?? ''} ${step.toolPart?.tool ?? ''}`.trim();
  if (name === '') return 'tool';
  if (/trial/i.test(name)) return 'trial';
  return READ_TOOL_RE.test(name) ? 'read' : 'tool';
}

function runStageSinceMs(
  session: Pick<LocalSession, 'updatedAt'>,
  last: LocalStep | null,
): number | undefined {
  const times = [timeOf(session.updatedAt), last ? timeOf(last.timestamp) : 0].filter((ms) => ms > 0);
  return times.length > 0 ? Math.max(...times) : undefined;
}

/**
 * 从会话状态与最后一条非 user/assistant step 派生运行阶段：
 * queued / waiting_approval 优先；plan/tool/trial/verify/file 依次映射；
 * 无 step 或 system 等未知 kind 兜底 processing；终态/空闲返回 null（working 行不渲染）。
 */
export function deriveRunStage(
  session: Pick<LocalSession, 'status' | 'steps' | 'updatedAt'> | null | undefined,
): RunStageView | null {
  if (!session) return null;
  const { status } = session;
  if (status !== 'queued' && status !== 'waiting_approval' && status !== 'running') return null;
  const steps = Array.isArray(session.steps) ? session.steps : [];
  let last: LocalStep | null = null;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step && step.kind !== 'user' && step.kind !== 'assistant') {
      last = step;
      break;
    }
  }
  let kind: RunStageKind;
  if (status === 'queued') kind = 'queued';
  else if (status === 'waiting_approval') kind = 'waiting_approval';
  else if (!last) kind = 'processing';
  else if (last.kind === 'plan') kind = 'plan';
  else if (last.kind === 'tool') kind = runStageOfTool(last);
  else if (last.kind === 'trial') kind = 'trial';
  else if (last.kind === 'verify') kind = 'verify';
  else if (last.kind === 'file') kind = 'file';
  else kind = 'processing';
  const sinceMs = runStageSinceMs(session, last);
  return { kind, labelKey: RUN_STAGE_LABEL_KEY[kind], ...(sinceMs !== undefined ? { sinceMs } : {}) };
}

/** 运行耗时显示：<60s 为「12s」，≥60s 为「1m 05s」；非法/负数返回空串。 */
export function formatRunElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const total = Math.round(ms / 1000);
  const seconds = total % 60;
  if (total < 60) return `${seconds}s`;
  return `${Math.floor(total / 60)}m ${String(seconds).padStart(2, '0')}s`;
}

export type FailureCta = 'config' | 'relaunch' | null;

export interface FailureCardView {
  code: LocalFailureCode;
  stage: LocalFailureStage;
  stageKey: string;
  hintKey: string;
  /** 卡片主文案：lastFailure.hint（固定可行动短句）；缺字段时回落 error 首行。 */
  hint: string;
  /** 原始错误正文，只进技术细节；缺 lastFailure 时才作为主文案兜底。 */
  rootCause: string;
  stepCount: number;
  stepSeq?: number;
  cta: FailureCta;
  retryable: boolean;
}

/**
 * 失败码 → 可执行 CTA 的稳定矩阵（纯函数，文案不参与分类）：
 * 配置类去配置；审批拒绝只提示；preflight 的工作区/权限提示走各自出口。
 * 返回 null 表示卡片不渲染按钮，而不是造一个无回调的空按钮。
 */
export function failureCtaOf(
  code: LocalFailureCode,
  stage: LocalFailureStage,
  hint: string,
): FailureCta {
  if (code === 'llm_unauthorized' || code === 'llm_unreachable') return 'config';
  if (code === 'approval_denied') return null;
  if (code === 'aborted') return 'relaunch';
  if (stage === 'preflight' || code === 'tool_failed') {
    if (/工作区|workspace|目录.*(?:不可写|只读)|EACCES|EPERM|read-only/i.test(hint)) return 'relaunch';
    if (/权限|permission|codeExecution|沙箱/i.test(hint)) return 'config';
  }
  return 'relaunch';
}

/** 失败卡纯函数：只有 failed 会话出卡；主文案用 hint，原始 error 只进技术细节。 */
export function failureCardOf(
  session: Pick<LocalSession, 'status' | 'error' | 'steps' | 'lastFailure'> | null | undefined,
): FailureCardView | null {
  if (!session || session.status !== 'failed') return null;
  const steps = sortSteps(Array.isArray(session.steps) ? session.steps : []);
  const stepCount = steps.filter((step) => step.kind !== 'assistant').length;
  const failure = session.lastFailure;
  const code: LocalFailureCode = failure?.code ?? 'unknown';
  const stage: LocalFailureStage = failure?.stage ?? viewStageOf(steps);
  const hint = typeof failure?.hint === 'string' ? failure.hint.trim() : '';
  const error = typeof session.error === 'string' ? session.error.trim().slice(0, 200) : '';
  return {
    code,
    stage,
    stageKey: `diag.stage.${stage}`,
    hintKey: `diag.hint.${code}`,
    hint: hint || error || tFollow('followup.failure.unknown'),
    rootCause: error || hint,
    stepCount,
    ...(typeof failure?.stepSeq === 'number' && failure.stepSeq >= 1 ? { stepSeq: failure.stepSeq } : {}),
    cta: failureCtaOf(code, stage, hint),
    retryable: failure?.retryable ?? true,
  };
}

export interface StallHintView {
  cta: 'cancel';
  minutes: number;
  status: 'running';
}

/** 卡住逃生：判据同 isPossiblyStalled（等审批永不出现）；返回「取消重发」CTA，只提示。 */
export function stallHintOf(
  session: (Pick<LocalSession, 'status' | 'updatedAt'> & Partial<Pick<LocalSession, 'approvals'>>) | null | undefined,
  nowMs: number = Date.now(),
  staleMs = 10 * 60 * 1000,
): StallHintView | null {
  if (!isPossiblyStalled(session, nowMs, staleMs)) return null;
  return {
    cta: 'cancel',
    minutes: Math.max(1, Math.floor(staleMs / 60_000)),
    status: 'running',
  };
}

export function statusTone(status: LocalSessionStatus | undefined): string {
  if (status === 'succeeded') return 'ok';
  if (status === 'failed') return 'fail';
  if (status === 'queued') return 'warn';
  if (status === 'waiting_approval') return 'warn';
  if (status === 'running') return 'live';
  if (status === 'cancelled') return 'muted';
  return 'idle';
}

export interface ResumeQueueHintView {
  /** 直接上屏的短句；无位置时为「待恢复」，有序号时为「待恢复（第 N 位）」。 */
  text: string;
  /** 有效排队序号（1 起）；缺字段时为 0。 */
  position: number;
  /** 入队时可见总数；缺字段时为 0。 */
  total: number;
}

/**
 * queued 会话的排队提示：主进程并发闸落盘 resumeState/position 后，
 * 列表与详情必须明示「没丢、在排队」，而不是只显示一个静态 queued。
 * 旧数据只有 status=queued 时仍回落为「待恢复」，不伪造序号。
 */
export function resumeQueueHint(
  session: Pick<LocalSession, 'status' | 'resumeState' | 'resumeQueuePosition' | 'resumeQueueTotal'> | null | undefined,
): ResumeQueueHintView | null {
  if (!session || session.status !== 'queued') return null;
  const position = typeof session.resumeQueuePosition === 'number' && Number.isFinite(session.resumeQueuePosition) && session.resumeQueuePosition >= 1
    ? Math.floor(session.resumeQueuePosition)
    : 0;
  const total = typeof session.resumeQueueTotal === 'number' && Number.isFinite(session.resumeQueueTotal) && session.resumeQueueTotal >= 1
    ? Math.floor(session.resumeQueueTotal)
    : 0;
  return {
    text: position > 0
      ? tFollow('followup.resume.position', position)
      : tFollow('followup.resume.waiting'),
    position,
    total,
  };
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
 *
 * R20：`allowHidden=true` 只放行「以 `.` 开头的普通文件 / 目录段」（`.env`、
 * `.github/config.yml`），`.git` / `node_modules` / `dist` / `build` 与 `..` 仍然拒收；
 * 缺省 false 时与 R20 之前逐字同口径（隐藏项一律丢弃）。
 */
export function normalizeWorkspaceFiles(raw: unknown, max = 200, allowHidden = false): WorkspaceFileEntry[] {
  const source = Array.isArray(raw)
    ? raw
    : (isRecord(raw) && Array.isArray(raw.files) ? raw.files : []);
  const hiddenAllowed = allowHidden === true;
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
    const rejected = parts.some((p) => p === '..'
      || FILE_IGNORED_DIRS.has(p)
      || (!hiddenAllowed && p.startsWith('.')));
    if (rejected) continue;
    seen.add(path);
    out.push({ path, type: 'file' });
    if (out.length >= max) break;
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 文件正文注入：正文只能由主进程 IPC 读取后进入 renderer 缓存，这里负责有界打包。
// 纯判据（码点截断 / 二进制识别 / 预算分配 / 候选集增删）外提 context-budget.ts；
// 本文件只持有「当前会话的原始候选集 + 已发布快照」，移除文件后从原始集重跑预算。

export { CTX_FILE_MAX_CHARS, CTX_TOTAL_MAX_CHARS, truncateInjectedContent } from './context-budget';
export type { InjectedFile } from './context-budget';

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
/**
 * 原始候选集（未过预算）。预算裁剪只改 applyBudget 的返回值，绝不写回这里；
 * 移除文件后从这份集合重跑，释放的预算让此前 omitted 的文件按原优先级恢复。
 */
let ctxCandidates: InjectedFile[] = [];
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
  ctxCandidates = [];
  publishInjectedContext({ ...EMPTY_INJECTED_CONTEXT, sessionId, files: [] });
}

export function clearInjectedFiles(sessionId: string | null): void {
  if (injectedContext.sessionId !== sessionId) return;
  ctxCandidates = [];
  publishInjectedContext({ ...injectedContext, files: [], totalChars: 0 });
}

export function setInjectedFile(sessionId: string | null, file: InjectedFile): void {
  if (sessionId === null || injectedContext.sessionId !== sessionId) return;
  ctxCandidates = upsertCandidate(ctxCandidates, file);
  const { files, totalChars } = rebalanceCandidates(ctxCandidates);
  publishInjectedContext({ ...injectedContext, files, totalChars });
}

export function removeInjectedFile(sessionId: string | null, path: string): void {
  if (injectedContext.sessionId !== sessionId) return;
  ctxCandidates = removeCandidate(ctxCandidates, path);
  const { files, totalChars } = rebalanceCandidates(ctxCandidates);
  publishInjectedContext({ ...injectedContext, files, totalChars });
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
      out.push(tFollow('followup.inject.prefix', path, tFollow('followup.inject.notLoaded')));
    } else if (file.failed) {
      out.push(tFollow('followup.inject.prefix', path, tFollow('followup.inject.readFailed')));
    } else if (file.binary || file.omittedReason === 'binary') {
      // 二进制正文绝不进 prompt；必须先于 omitted/预算分支判，否则文案会说成「超总量」。
      out.push(tFollow('followup.inject.prefix', path, tFollow('followup.inject.binary')));
    } else if (file.omitted) {
      out.push(tFollow('followup.inject.prefix', path, tFollow('followup.inject.overLimit')));
    } else {
      const flag = file.truncated ? tFollow('followup.inject.truncated') : '';
      out.push(
        `${tFollow('followup.inject.prefix', path, tFollow('followup.inject.injected', file.chars, flag))}\n` +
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

/**
 * edit 结构化 diff 判据：path/before/after 三字段**都是字符串**才渲染「查看变更」。
 * before/after 允许空串——新建文件 before=''、删除文件 after=''，空串是值不是缺字段；
 * 两者都为空串（新建空文件/清空文件）同样算有变更（文件系统确实变了），diff 面板
 * 会显示空原文/空新文，比把这次变更整个藏起来更诚实。非字符串才算无效。
 */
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

/**
 * relay 选项解锁判据（取代「adminApiUrl 非空即 ready」）：
 * 读 config:get 的脱敏视图里真实中继四元组——URL、token 掩码、地址、工作目录。
 * token 明文绝不过桥，但掩码非空即证明主进程已有可用 token 信封。
 * 任一项缺失，UI 不展示 relay，避免用户选中后会话秒 failed。
 */
export function relayConfigReady(config: unknown): boolean {
  if (!isRecord(config)) return false;
  const text = (value: unknown): string => typeof value === 'string' && value.trim() ? value.trim() : '';
  if (!text(config.adminApiUrl) || !text(config.executorToken) || !text(config.workDir)) {
    return false;
  }
  const publicAddress = text(config.executorAddressPublic);
  if (publicAddress) return true;
  const host = text(config.executorHost);
  const port = config.executorPort;
  return Boolean(host && typeof port === 'number' && Number.isFinite(port) && port > 0);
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

// ─────────────────────────────────────────────────────────────────────────────
// 结果可用性：一键复制结论 / Markdown 报告 / 仅本次改动筛选。
// 纯函数、无 Electron/React 依赖；文本复用 render 层既有脱敏口径，
// 报告只取 session 白名单字段，绝不读取 provider/apiKey/绝对路径。
// ─────────────────────────────────────────────────────────────────────────────

const RESULT_ABS_RE = /(^|[\s("'=:：，,；;])(?:\/|[A-Za-z]:[\\/])[^\s,;"'）)]+/g;

function clipResultText(value: unknown, max: number): string {
  const text = typeof value === 'string' ? value : '';
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

/**
 * 报告/剪贴板正文的纵深防御：令牌与键值掩码 + 绝对路径收口 + 有界截取。
 * 相对路径（src/a.ts）保留，绝对路径与盘符路径一律替换为 [path]。
 */
export function redactResultText(value: unknown, max = 2_000): string {
  return clipResultText(value, max)
    .replace(TOOL_TOKEN_RE, '[redacted]')
    .replace(TOOL_FIELD_RE, '$1=[redacted]')
    .replace(RESULT_ABS_RE, (_match, prefix: string) => `${prefix}[path]`);
}

/** 与 normalizeWorkspaceFiles 同源的相对路径判据，挡住 [path]/[redacted] 占位符。 */
function isResultRelativePath(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const path = raw.trim().replace(/\\/g, '/').slice(0, 512);
  if (!path || path.startsWith('/') || path.includes('[path]') || path.includes('[redacted]')) return '';
  if (/^[A-Za-z]:[\\/]/.test(path)) return '';
  const parts = path.split('/').filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === '..' || p.startsWith('.') || FILE_IGNORED_DIRS.has(p))) return '';
  return parts.join('/');
}

/** 结构化 writtenFiles（若上游新增该字段）：step / toolPart 两层都收，白名单后再去重。 */
export function structuredWrittenFiles(steps: readonly LocalStep[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const step of Array.isArray(steps) ? steps : []) {
    const record = step as unknown as Record<string, unknown>;
    const candidates: unknown[] = [];
    if (Array.isArray(record.writtenFiles)) candidates.push(...record.writtenFiles);
    const part = record.toolPart;
    if (isRecord(part) && Array.isArray(part.writtenFiles)) candidates.push(...part.writtenFiles);
    for (const raw of candidates) {
      const path = isResultRelativePath(raw);
      if (!path || seen.has(path)) continue;
      seen.add(path);
      out.push(path);
      if (out.length >= 24) return out;
    }
  }
  return out;
}

/** 结论 detail 的产物清单（runner 文案「已创建/修改 N 个文件：a、b」），仅展示用。 */
export function conclusionFileList(detail: unknown): string[] {
  if (typeof detail !== 'string') return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const match of detail.matchAll(/个文件：([^；。\n]+)/g)) {
    for (const raw of match[1].split(/[、,;；]/)) {
      const path = isResultRelativePath(raw);
      if (!path || seen.has(path)) continue;
      seen.add(path);
      out.push(path);
      if (out.length >= 24) return out;
    }
  }
  return out;
}

export interface CompletionCounts {
  changedFiles: number;
  artifacts: number;
}

/**
 * 会话级 token 总量：只累加真实存在的有限 totalTokens；一条都没有返回 null，不补 0
 * （顶栏据此显示「—」而不是伪造 0 或上下文窗口占比）。
 */
export function usageTotalTokensOf(steps: readonly LocalStep[]): number | null {
  const values = (Array.isArray(steps) ? steps : []).map((step) => step.usage?.totalTokens)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) : null;
}

/**
 * 完成页计数：真正编辑过的文件只取 toolPart.change.path；产物 = 改动集（含 writtenFiles /
 * 结论清单）去重后剔除已改动路径的剩余量。两项均来自现有 steps，互不重复计数。
 * 等待审批、尚未执行的 running toolPart 不算「已改动」：写入没发生前不制造改动事实。
 */
export function completionCountsOf(steps: readonly LocalStep[]): CompletionCounts {
  const active = Array.isArray(steps) ? steps.filter((step) => step.toolPart?.status !== 'running') : [];
  const changed = new Set(active.filter(hasChange).map((step) => isResultRelativePath(step.toolPart?.change?.path)).filter(Boolean));
  const total = changedPathsOf(active).length;
  return { changedFiles: changed.size, artifacts: Math.max(0, total - changed.size) };
}

/**
 * 本次改动集（含产物）：toolPart.change.path + 结构化 writtenFiles + 结论 detail 的产物清单。
 * 第三项是 preload 白名单尚未投影 step.writtenFiles 时的端到端兼容口径（runner 结论
 * detail 本身由已落盘事实生成）；改动文件树筛选与「本会话改动」展示共用此函数。
 * 完成页的「改动 X 个文件 · 产物 Y 个」请用 completionCountsOf，不要用本函数的长度。
 * running toolPart（等待审批/仍在执行）不纳入：未执行的写入不得提前出现在改动清单。
 */
export function changedPathsOf(steps: readonly LocalStep[]): string[] {
  const active = Array.isArray(steps) ? steps.filter((step) => step.toolPart?.status !== 'running') : [];
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: unknown): void => { const path = isResultRelativePath(raw); if (!path || seen.has(path)) return; seen.add(path); out.push(path); };
  for (const step of active) {
    if (hasChange(step)) push(step.toolPart?.change?.path);
  }
  for (const path of structuredWrittenFiles(active)) push(path);
  for (const step of active) {
    if (step.kind !== 'assistant') continue;
    for (const path of conclusionFileList(step.detail)) push(path);
  }
  return out;
}

/**
 * 失败卡正文直出根因：只取首行并截断到 120 字，完整错误仍留在技术细节折叠区。
 * 不把 hint 混进来——hint 由 tDiag(hintKey) 单独负责，避免同义反复。
 */
export function failureRootCauseExcerpt(rootCause: string | undefined, max = 120): string {
  const text = typeof rootCause === 'string' ? rootCause.trim() : '';
  if (!text) return '';
  const firstLine = (text.split(/\r?\n/, 1)[0] ?? '').trim();
  if (!firstLine) return '';
  return firstLine.length > max ? `${firstLine.slice(0, max)}…` : firstLine;
}

/** 失败会话的错误码/原因：结论 detail 以前段为先，缺段时回落 session.error。 */
export function errorCodeOf(detail: unknown, sessionError?: string): string {
  const text = typeof detail === 'string' ? detail : '';
  const fromDetail = /错误：([^；。\n]+)/.exec(text)?.[1] ?? '';
  return redactResultText(fromDetail || sessionError || '', 600);
}

/** 一键复制正文：summary + detail + 产物清单 + 错误码（若有）。 */
export function conclusionCopyText(step: LocalStep, sessionError?: string): string {
  if (!step) return '';
  const summary = redactResultText(step.summary, 300);
  const detail = redactResultText(step.detail, 2_000);
  const files = conclusionFileList(step.detail);
  const error = errorCodeOf(step.detail, sessionError);
  return [
    tFollow('followup.copy.summary', summary || '—'),
    tFollow('followup.copy.detail', detail || '—'),
    tFollow('followup.copy.files', files.length > 0
      ? `\n${files.map((p) => `- ${p}`).join('\n')}`
      : tFollow('followup.copy.none')),
    ...(error ? [tFollow('followup.copy.error', error)] : []),
  ].join('\n');
}

function mdCell(value: unknown): string {
  return redactResultText(value, 2_000).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function mdBlock(value: unknown): string {
  const text = redactResultText(value, 4_000);
  return text.split('\n').map((line) => `> ${line}`).join('\n');
}

function usageCell(usage: LocalStep['usage']): string {
  if (!usage) return '—';
  const num = (v: number | undefined): string =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? String(v) : '—';
  const tokens = `${num(usage.promptTokens)}/${num(usage.completionTokens)}/${num(usage.totalTokens)}`;
  const cost = typeof usage.costUsd === 'number' && Number.isFinite(usage.costUsd)
    ? ` · $${usage.costUsd}` : '';
  return `${tokens}${cost}`;
}

/**
 * Markdown 报告：目标/时间/模型/结论/步骤时间线（usage+cost）/审批/改动 diff/产物清单。
 * 只吃 renderer 已投影的白名单字段；工作区只写 basename，正文统一走 redactResultText。
 */
export function buildMarkdownReport(session: LocalSession, exportedAt: string = new Date().toISOString()): string {
  const steps = sortSteps(session?.steps ?? []);
  const conclusion = [...steps].reverse().find((s) => isConclusionStep(s)) ?? null;
  const files = [...new Set([...conclusionFileList(conclusion?.detail), ...changedPathsOf(steps)])];
  const error = errorCodeOf(conclusion?.detail, session?.error);
  const lines: string[] = [
    tFollow('followup.report.title'),
    '',
    tFollow('followup.report.exportedAt', mdCell(exportedAt)),
    '',
    tFollow('followup.report.basicInfo'),
    '',
    tFollow('followup.report.goal', mdCell(session?.goal)),
    tFollow('followup.report.status', mdCell(session?.status)),
    tFollow('followup.report.createdAt', mdCell(session?.createdAt)),
    tFollow('followup.report.updatedAt', mdCell(session?.updatedAt)),
    tFollow('followup.report.model', mdCell(session?.model)),
    tFollow('followup.report.workspace', mdCell(workspaceBasename(session?.workspaceRoot))),
    '',
    tFollow('followup.report.conclusion'),
    '',
    conclusion
      ? `${tFollow('followup.report.summary', mdCell(conclusion.summary))}\n${tFollow('followup.report.time', mdCell(conclusion.timestamp))}\n\n${mdBlock(conclusion.detail || '—')}`
      : tFollow('followup.report.noConclusion'),
    '',
    tFollow('followup.report.timeline'),
    '',
    tFollow('followup.report.tableHead'),
    tFollow('followup.report.tableDivider'),
  ];
  for (const step of steps) {
    lines.push(`| ${step.seq} | ${mdCell(step.timestamp)} | ${mdCell(step.kind)} | ${mdCell(step.summary)} | ${usageCell(step.usage)} |`);
    if (typeof step.detail === 'string' && step.detail.trim()) lines.push('', mdBlock(step.detail));
  }
  lines.push('', tFollow('followup.report.approvals'), '');
  const approvals = Array.isArray(session?.approvals) ? session.approvals : [];
  if (approvals.length === 0) lines.push(tFollow('followup.report.noApprovals'));
  else {
    lines.push(tFollow('followup.report.approvalHead'), tFollow('followup.report.tableDivider'));
    for (const item of approvals) {
      lines.push(`| ${mdCell(item.key)} | ${mdCell(item.title)} | ${mdCell(item.status)} | ${mdCell(item.createdAt)} | ${mdCell(item.detail || item.reason)} |`);
    }
  }
  lines.push('', tFollow('followup.report.changes'), '');
  const changed = steps.filter(hasChange);
  if (changed.length === 0) lines.push(tFollow('followup.report.noChanges'));
  else {
    for (const step of changed) {
      const diff = formatDiff(step.toolPart?.change);
      lines.push(
        `### #${step.seq} ${mdCell(diff.path)}`,
        '',
        tFollow('followup.report.before'),
        '```text',
        sanitizeToolText(diff.before, 4_000) || tFollow('followup.report.empty'),
        '```',
        tFollow('followup.report.after'),
        '```text',
        sanitizeToolText(diff.after, 4_000) || tFollow('followup.report.empty'),
        '```',
      );
      if (diff.truncated) lines.push(tFollow('followup.report.truncated'));
      if (diff.redacted) lines.push(tFollow('followup.report.redacted'));
      lines.push('');
    }
  }
  lines.push(tFollow('followup.report.artifacts'), '');
  if (files.length === 0) lines.push(tFollow('followup.report.none'));
  else for (const file of files) lines.push(`- \`${file}\``);
  lines.push('', tFollow('followup.report.error'), '', error ? mdBlock(error) : tFollow('followup.report.none'));
  lines.push('', '---', '', tFollow('followup.report.redactionNote'));
  return `${lines.join('\n')}\n`;
}

/* P1 S3：聊天三类消息派生（紧凑，size-caps 900 行闸内）。 */
const ASK_MARKER = /^\[\[ask\|decisionId=([^\]|\s]+)\]\]/;
export function messageViewOf(step: Pick<LocalStep, 'kind' | 'summary' | 'detail'>, explicit?: MessageViewMeta | null): MessageViewMeta {
  if (explicit?.displayKind) return explicit;
  const raw = typeof step.summary === 'string' ? step.summary : '';
  const i = raw.indexOf('[[ask|decisionId='); const m = i >= 0 ? ASK_MARKER.exec(raw.slice(i)) : null;
  if (m?.[1]) { const tail = raw.slice(i + m[0].length).trim(); let ask: AskMessagePayload | undefined;
    if (tail.startsWith('{')) try { const o: unknown = JSON.parse(tail); if (o && typeof o === 'object' && !Array.isArray(o)) { const r = o as Record<string, unknown>;
      const opt = Array.isArray(r.options) ? r.options.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object').map((x) => ({ key: typeof x.key === 'string' ? x.key : undefined, label: typeof x.label === 'string' ? x.label : undefined })) : undefined;
      ask = { decisionId: typeof r.decisionId === 'string' ? r.decisionId : undefined, question: typeof r.question === 'string' ? r.question : undefined, options: opt, status: typeof r.status === 'string' ? r.status : undefined, slaAt: typeof r.slaAt === 'string' ? r.slaAt : null };
    } } catch { /* 坏 JSON 只保留 id */ }
    return { displayKind: 'ask', decisionId: ask?.decisionId || m[1], ask };
  }
  return isConclusionStep(step) ? { displayKind: 'receipt' } : { displayKind: 'text' };
}
export function visibleMessageText(raw: string, meta: MessageViewMeta): string { if (meta.displayKind !== 'ask') return raw; const i = raw.indexOf('[[ask|decisionId='); return i === 0 ? '' : raw.slice(0, i).trimEnd(); }
export function askStatusOf(meta: MessageViewMeta): string | undefined { return meta.ask?.status; }
export function decisionDeepLink(id: string): string { return `/employee-decisions?decisionId=${encodeURIComponent(typeof id === 'string' ? id.trim() : '')}`; }
