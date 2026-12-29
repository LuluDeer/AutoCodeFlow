/**
 * Wave 42 DESK-1：Quick-Ask 渲染层桥封装 + 会话轮次控制助手。
 *
 * 独立于 preload/index.ts 与 electron-api.d.ts 的接线进度：通过
 * `(window as unknown as { electronAPI?: { quickAsk?: unknown } }).electronAPI?.quickAsk`
 * 做运行时形状守卫，缺失/坏信封/异常一律归一为可渲染的结果对象（绝不炸整棵树）。
 * 等 lead 把 preload 的 `quickAsk` 与 electron-api.d.ts 类型接上后，本文件无需改动。
 *
 * 轮次控制（数字员工 SSE 流 / 本地 Agent 事件 + 兜底轮询）也收在这里，让
 * QuickAskOverlay.tsx 只剩渲染与交互，单函数体/文件体量保持在仓内守卫阈值内。
 */
import {
  getSessionDetail,
  sendMessage as sendEmployeeMessage,
  startSession as startEmployeeSession,
} from './employee/api';
import {
  EMPLOYEE_ATTACHMENT_DRAFT_MAX,
  appendExcerptToDraft,
  attachmentFileName,
} from './employee/employee-local-attachment';
import type { SessionDetailView } from './employee/model';
import {
  subscribeEmployeeSessionStream,
  type EmployeeStreamClientSubscription,
} from './employee/employee-stream-client';
import {
  reduceEmployeeStreamFrame,
  type EmployeeStreamFrame,
  type EmployeeStreamState,
} from './employee/employee-stream-merge';
import {
  createSession as createLocalSession,
  getProviders,
  getSession as getLocalSession,
  readRecentWorkspaces,
  sendMessage as sendLocalMessage,
  subscribeLocalAgentEvent,
} from './local-agent/api';
import { RELAY_MODEL_ID, type LocalSession } from './local-agent/types';

export const QUICK_ASK_ROUTE_HASH = '#quick-ask';
export const QUICK_ASK_CLIPBOARD_MAX_BYTES = 8 * 1024;
export const QUICK_ASK_CLIPBOARD_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const QUICK_ASK_DROPPED_FILE_MAX_BYTES = 16 * 1024;
export const QUICK_ASK_MAX_DROPPED_FILES = 3;
export const QUICK_ASK_EMPLOYEE_MESSAGE_MAX_CHARS = EMPLOYEE_ATTACHMENT_DRAFT_MAX;
export const QUICK_ASK_LOCAL_MESSAGE_MAX_CHARS = 12_000;
export const QUICK_ASK_PROMPT_MAX_CHARS = 2000;
const QUICK_ASK_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const QUICK_ASK_PLAYBOOK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export const QUICK_ASK_EXPAND_TABS = [
  'status',
  'logs',
  'history',
  'apps',
  'console',
  'employee',
  'workbench',
  'config',
] as const;
export type QuickAskExpandTab = (typeof QUICK_ASK_EXPAND_TABS)[number];
const QUICK_ASK_EXPAND_TAB_SET: ReadonlySet<string> = new Set(QUICK_ASK_EXPAND_TABS);

export interface QuickAskClipboardResult {
  ok: boolean;
  text: string;
  truncated: boolean;
  error?: string;
}

export interface QuickAskClipboardImageAttachment {
  dataUrl: string;
  bytes: number;
  width: number;
  height: number;
}

export interface QuickAskClipboardImageResult {
  ok: boolean;
  image: QuickAskClipboardImageAttachment | null;
  error?: string;
}

export interface QuickAskDroppedFileAttachment {
  name: string;
  text: string;
  truncated: boolean;
}

export interface QuickAskDroppedFileResult {
  ok: boolean;
  file: QuickAskDroppedFileAttachment | null;
  error?: string;
}

export interface QuickAskPinResult {
  ok: boolean;
  pinned: boolean;
  error?: string;
}

export interface QuickAskExpandPayload {
  target: 'employee' | 'local';
  sessionId?: string;
  employeeId?: string;
  prompt?: string;
  tab?: QuickAskExpandTab;
  playbookId?: string;
}

export interface QuickAskExpandResult {
  ok: boolean;
  delivered?: boolean;
  error?: string;
}

export interface QuickAskCopyResult {
  ok: boolean;
  error?: string;
}

export interface QuickAskClipboardAttachment {
  text: string;
  truncated: boolean;
}

export type QuickAskTargetSelection =
  | { kind: 'local' }
  | { kind: 'employee'; employeeId: string };

export interface QuickAskTurnContext {
  setAnswer: (value: string) => void;
  setStatus: (status: string) => void;
  setRunning: (running: boolean) => void;
  mountedRef: { current: boolean };
  statusRef: { current: string };
  employeeSessionRef: { current: string | null };
  employeeBaselineRef: { current: number };
  employeeStateRef: { current: EmployeeStreamState | null };
  employeeSubRef: { current: EmployeeStreamClientSubscription | null };
  employeePollRef: { current: number | null };
  localSessionRef: { current: string | null };
  localBaselineRef: { current: number };
  localUnsubRef: { current: (() => void) | null };
  localPollRef: { current: number | null };
}

interface QuickAskBridgeSurface {
  clipboardRead?: () => Promise<unknown>;
  readClipboardImage?: () => Promise<unknown>;
  readDroppedFileExcerpt?: (input: unknown) => Promise<unknown>;
  togglePin?: () => Promise<unknown>;
  hide?: () => Promise<unknown>;
  expand?: (input: QuickAskExpandPayload) => Promise<unknown>;
  onExpand?: (listener: (payload: unknown) => void) => (() => void) | void;
}

interface EnvelopeLike {
  ok: boolean;
  data: unknown;
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorText(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback;
}

export function quickAskErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === 'string' && err.trim()) return err.trim();
  return 'request failed';
}

function readQuickAskHost(): unknown {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { electronAPI?: { quickAsk?: unknown } }).electronAPI?.quickAsk;
}

export function resolveQuickAskBridge(source?: unknown): QuickAskBridgeSurface | null {
  const raw = source === undefined ? readQuickAskHost() : source;
  if (!isRecord(raw)) return null;
  const hasMethod =
    typeof raw.clipboardRead === 'function' ||
    typeof raw.readClipboardImage === 'function' ||
    typeof raw.readDroppedFileExcerpt === 'function' ||
    typeof raw.togglePin === 'function' ||
    typeof raw.hide === 'function' ||
    typeof raw.expand === 'function';
  return hasMethod ? (raw as QuickAskBridgeSurface) : null;
}

export function isQuickAskBridgeAvailable(source?: unknown): boolean {
  return resolveQuickAskBridge(source) !== null;
}

/** 路由 hash 判定（兼容带/不带 `#`、前导 `/` 与 query）。 */
export function isQuickAskRouteHash(rawHash: string): boolean {
  if (typeof rawHash !== 'string') return false;
  const noHash = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash;
  const normalized = noHash.startsWith('/') ? noHash.slice(1) : noHash;
  return (
    normalized === 'quick-ask' ||
    normalized.startsWith('quick-ask?') ||
    normalized.startsWith('quick-ask/')
  );
}

function unwrapEnvelope(raw: unknown): EnvelopeLike {
  if (!isRecord(raw)) {
    return { ok: false, data: undefined, error: 'invalid quick ask response' };
  }
  if (raw.ok === true) return { ok: true, data: raw.data };
  if (raw.ok === false) {
    return {
      ok: false,
      data: raw.data,
      error: errorText(raw.error, 'quick ask request failed'),
    };
  }
  return { ok: false, data: undefined, error: 'invalid quick ask response' };
}

/** 白名单归一 expand 载荷；非法形状返回 null（与主进程同口径）。 */
export function normalizeQuickAskExpandPayload(raw: unknown): QuickAskExpandPayload | null {
  if (!isRecord(raw)) return null;
  let tab: QuickAskExpandTab | undefined;
  if (raw.tab !== undefined) {
    if (typeof raw.tab !== 'string') return null;
    const trimmed = raw.tab.trim();
    if (!QUICK_ASK_EXPAND_TAB_SET.has(trimmed)) return null;
    tab = trimmed as QuickAskExpandTab;
  }
  let playbookId: string | undefined;
  if (raw.playbookId !== undefined) {
    if (typeof raw.playbookId !== 'string') return null;
    const trimmed = raw.playbookId.trim();
    if (!QUICK_ASK_PLAYBOOK_ID_RE.test(trimmed)) return null;
    playbookId = trimmed;
  }
  let target: 'employee' | 'local';
  if (raw.target === 'employee' || raw.target === 'local') {
    target = raw.target;
  } else if (raw.target === undefined && (tab !== undefined || playbookId !== undefined)) {
    target = tab === 'employee' ? 'employee' : 'local';
  } else {
    return null;
  }
  const readId = (value: unknown): string | undefined | null => {
    if (value === undefined) return undefined;
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return QUICK_ASK_ID_RE.test(trimmed) ? trimmed : null;
  };
  const sessionId = readId(raw.sessionId);
  if (sessionId === null) return null;
  const employeeId = readId(raw.employeeId);
  if (employeeId === null) return null;
  if (target === 'local' && employeeId !== undefined) return null;
  let prompt: string | undefined;
  if (raw.prompt !== undefined) {
    if (typeof raw.prompt !== 'string') return null;
    const trimmed = raw.prompt.trim();
    if (trimmed.length > QUICK_ASK_PROMPT_MAX_CHARS) return null;
    if (trimmed.length > 0) prompt = trimmed;
  }
  return {
    target,
    ...(sessionId ? { sessionId } : {}),
    ...(employeeId ? { employeeId } : {}),
    ...(prompt ? { prompt } : {}),
    ...(tab ? { tab } : {}),
    ...(playbookId ? { playbookId } : {}),
  };
}

export async function readQuickAskClipboard(source?: unknown): Promise<QuickAskClipboardResult> {
  const bridge = resolveQuickAskBridge(source);
  const fn = bridge?.clipboardRead;
  if (!bridge || typeof fn !== 'function') {
    return { ok: false, text: '', truncated: false, error: 'quick ask bridge unavailable' }; // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
  }
  try {
    const raw = await fn.call(bridge);
    const env = unwrapEnvelope(raw);
    if (!env.ok) return { ok: false, text: '', truncated: false, error: env.error }; // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
    if (!isRecord(env.data)) {
      return { ok: false, text: '', truncated: false, error: 'invalid clipboard response' }; // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
    }
    const text = typeof env.data.text === 'string' ? env.data.text : '';
    // 双重上限：主进程已按 8KB 截断；渲染层再按字符数兜底，避免异常实现撑爆输入框。
    const bounded = text.length > QUICK_ASK_CLIPBOARD_MAX_BYTES
      ? text.slice(0, QUICK_ASK_CLIPBOARD_MAX_BYTES)
      : text;
    return {
      ok: true,
      text: bounded,
      truncated: env.data.truncated === true || bounded.length !== text.length,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      text: '',
      truncated: false, // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
      error: errorText(err instanceof Error ? err.message : err, 'failed to read clipboard'),
    };
  }
}

export async function readQuickAskClipboardImage(
  source?: unknown,
): Promise<QuickAskClipboardImageResult> {
  const bridge = resolveQuickAskBridge(source);
  const fn = bridge?.readClipboardImage;
  if (!bridge || typeof fn !== 'function') {
    return { ok: false, image: null, error: 'quick ask clipboard image bridge unavailable' };
  }
  try {
    const raw = await fn.call(bridge);
    const env = unwrapEnvelope(raw);
    if (!env.ok) return { ok: false, image: null, error: env.error };
    if (env.data === null || env.data === undefined) return { ok: true, image: null };
    if (!isRecord(env.data)) {
      return { ok: false, image: null, error: 'invalid clipboard image response' };
    }
    const dataUrl = typeof env.data.dataUrl === 'string' ? env.data.dataUrl : '';
    if (
      !dataUrl.startsWith('data:image/png;base64,') ||
      dataUrl.length > QUICK_ASK_CLIPBOARD_IMAGE_MAX_BYTES
    ) {
      return { ok: false, image: null, error: 'invalid or oversized clipboard image' };
    }
    const bytes = typeof env.data.bytes === 'number' && Number.isFinite(env.data.bytes) && env.data.bytes >= 0
      ? Math.trunc(env.data.bytes) : 0;
    const width = typeof env.data.width === 'number' && Number.isFinite(env.data.width) && env.data.width >= 0
      ? Math.trunc(env.data.width) : 0;
    const height = typeof env.data.height === 'number' && Number.isFinite(env.data.height) && env.data.height >= 0
      ? Math.trunc(env.data.height) : 0;
    return { ok: true, image: { dataUrl, bytes, width, height } };
  } catch (err: unknown) {
    return {
      ok: false,
      image: null,
      error: errorText(err instanceof Error ? err.message : err, 'failed to read clipboard image'),
    };
  }
}

export async function readQuickAskDroppedFileExcerpt(
  fileOrInput: File | { file?: File; filePath?: string } | string,
  source?: unknown,
): Promise<QuickAskDroppedFileResult> {
  const bridge = resolveQuickAskBridge(source);
  const fn = bridge?.readDroppedFileExcerpt;
  if (!bridge || typeof fn !== 'function') {
    return { ok: false, file: null, error: 'quick ask file drop bridge unavailable' };
  }
  try {
    const raw = await fn.call(bridge, fileOrInput);
    const env = unwrapEnvelope(raw);
    if (!env.ok) return { ok: false, file: null, error: env.error };
    if (!isRecord(env.data)) {
      return { ok: false, file: null, error: 'invalid dropped file response' };
    }
    const name = attachmentFileName(env.data.name);
    const text = typeof env.data.text === 'string' ? env.data.text : '';
    if (!name || !text.trim()) {
      return { ok: false, file: null, error: 'file is empty or unsupported' };
    }
    return {
      ok: true,
      file: {
        name,
        text,
        truncated: env.data.truncated === true,
      },
    };
  } catch (err: unknown) {
    return {
      ok: false,
      file: null,
      error: errorText(err instanceof Error ? err.message : err, 'failed to read dropped file'),
    };
  }
}

export function formatQuickAskBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function clipCodePoints(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const kept: string[] = [];
  let used = 0;
  for (const ch of Array.from(text)) {
    if (used + ch.length > maxChars) break;
    kept.push(ch);
    used += ch.length;
  }
  return kept.join('');
}

/**
 * 安全拼装发给数字员工 / 本地 Agent 的上下文消息：
 *  - 优先保留用户输入；
 *  - 拖放文件走既有 `appendExcerptToDraft` 引用块格式（仅文件名与摘录，绝不含绝对路径）；
 *  - 剪贴板截图附带结构化元信息标签（绝不把 MB 级 base64 塞爆文本接口）；
 *  - 严格收敛在目标上限内（数字员工 ≤ 4000 字符）。
 */
export function composeQuickAskMessage(input: {
  prompt: string;
  clipboard: QuickAskClipboardAttachment | null;
  droppedFiles: readonly QuickAskDroppedFileAttachment[];
  clipboardImage: QuickAskClipboardImageAttachment | null;
  maxChars?: number;
}): string {
  const limit = Math.max(
    256,
    Math.floor(input.maxChars ?? QUICK_ASK_EMPLOYEE_MESSAGE_MAX_CHARS),
  );
  let draft = clipCodePoints(input.prompt.trim(), limit);

  const clipText = input.clipboard?.text.trim() ?? '';
  if (clipText) {
    const sep = draft ? '\n\n' : '';
    const remaining = limit - draft.length - sep.length;
    if (remaining > 0) {
      draft += sep + clipCodePoints(clipText, remaining);
    }
  }

  for (const file of input.droppedFiles) {
    const appended = appendExcerptToDraft(draft, file, limit);
    if (appended.inserted) {
      draft = appended.draft;
    }
  }

  if (input.clipboardImage) {
    const { width, height, bytes } = input.clipboardImage;
    const dims = width > 0 && height > 0 ? `${width}×${height} · ` : '';
    const marker = `【附件截图：clipboard.png · ${dims}${formatQuickAskBytes(bytes)}】`;
    const sep = draft ? '\n\n' : '';
    if (draft.length + sep.length + marker.length <= limit) {
      draft += sep + marker;
    } else if (!draft) {
      draft = clipCodePoints(marker, limit);
    }
  }

  return draft.trim();
}

export async function toggleQuickAskPin(source?: unknown): Promise<QuickAskPinResult> {
  const bridge = resolveQuickAskBridge(source);
  const fn = bridge?.togglePin;
  if (!bridge || typeof fn !== 'function') {
    return { ok: false, pinned: false, error: 'quick ask bridge unavailable' };
  }
  try {
    const raw = await fn.call(bridge);
    const env = unwrapEnvelope(raw);
    if (!env.ok) return { ok: false, pinned: false, error: env.error };
    const record = isRecord(env.data) ? env.data : isRecord(raw) ? raw : null;
    return { ok: true, pinned: record?.pinned === true };
  } catch (err: unknown) {
    return {
      ok: false,
      pinned: false,
      error: errorText(err instanceof Error ? err.message : err, 'failed to toggle pin'),
    };
  }
}

export async function hideQuickAskWindow(source?: unknown): Promise<void> {
  const bridge = resolveQuickAskBridge(source);
  const fn = bridge?.hide;
  if (!bridge || typeof fn !== 'function') return;
  try {
    await fn.call(bridge);
  } catch {
    /* 隐藏失败无可恢复动作；保持静默避免掩盖 Esc 语义 */
  }
}

export async function expandQuickAskInDesk(
  input: QuickAskExpandPayload,
  source?: unknown,
): Promise<QuickAskExpandResult> {
  const payload = normalizeQuickAskExpandPayload(input);
  if (!payload) return { ok: false, error: 'invalid expand payload' };
  const bridge = resolveQuickAskBridge(source);
  const fn = bridge?.expand;
  if (!bridge || typeof fn !== 'function') {
    return { ok: false, error: 'quick ask bridge unavailable' };
  }
  try {
    const raw = await fn.call(bridge, payload);
    const env = unwrapEnvelope(raw);
    if (!env.ok) return { ok: false, error: env.error };
    const record = isRecord(env.data) ? env.data : null;
    return { ok: true, delivered: record?.delivered === true };
  } catch (err: unknown) {
    return {
      ok: false,
      error: errorText(err instanceof Error ? err.message : err, 'failed to expand in desk'),
    };
  }
}

/** 主窗口渲染层订阅「在桌面打开」通知；返回取消订阅函数。 */
export function subscribeQuickAskExpand(
  listener: (payload: QuickAskExpandPayload) => void,
  source?: unknown,
): () => void {
  const bridge = resolveQuickAskBridge(source);
  const subscribe = bridge?.onExpand;
  if (!bridge || typeof subscribe !== 'function') return () => {};
  try {
    const off = subscribe.call(bridge, (raw: unknown) => {
      const payload = normalizeQuickAskExpandPayload(raw);
      if (payload) listener(payload);
    });
    return typeof off === 'function' ? off : () => {};
  } catch {
    return () => {};
  }
}

/** 复制文本（复用既有 clipboard:write-text 桥；缺失时返回失败让 UI 提示）。 */
export async function copyQuickAskText(text: string): Promise<QuickAskCopyResult> {
  if (typeof text !== 'string' || text.trim() === '') {
    return { ok: false, error: 'nothing to copy' };
  }
  if (typeof window === 'undefined') return { ok: false, error: 'clipboard unavailable' };
  const host = (window as unknown as { electronAPI?: { writeClipboardText?: unknown } }).electronAPI;
  const write = host?.writeClipboardText;
  if (typeof write !== 'function') return { ok: false, error: 'clipboard unavailable' };
  try {
    const raw = await (write as (value: string) => Promise<unknown>).call(
      host,
      text.slice(0, 256 * 1024),
    );
    const record = isRecord(raw) ? raw : null;
    if (record && record.ok === false) {
      return { ok: false, error: errorText(record.error, 'copy failed') };
    }
    return { ok: true };
  } catch (err: unknown) {
    return { ok: false, error: errorText(err instanceof Error ? err.message : err, 'copy failed') };
  }
}

/* ============================================================================
 * 会话轮次控制（从 QuickAskOverlay.tsx 下沉；两套目标共用同一组纯助手）
 * ========================================================================== */

const QUICK_ASK_TARGET_STORAGE_KEY = 'acf.ui.quickAsk.target';
const EMPLOYEE_TERMINAL = new Set(['succeeded', 'failed', 'aborted', 'budget_exceeded', 'cancelled']);
const DEFAULT_WORKSPACE_ROOT = '__default_workspace__';
const LOCAL_POLL_MS = 1500;
const EMPLOYEE_POLL_MS = 1500;

export type QuickAskStatusTone = 'accent' | 'success' | 'warning' | 'danger' | 'neutral';

export interface QuickAskStatusLabels {
  running: string;
  waitingApproval: string;
  done: string;
  failed: string;
}

export function describeQuickAskStatus(
  status: string,
  running: boolean,
  labels: QuickAskStatusLabels,
): { label: string; tone: QuickAskStatusTone; pulse: boolean } {
  if (running || status === 'running' || status === 'queued') {
    return { label: labels.running, tone: 'accent', pulse: true };
  }
  if (status === 'waiting_approval') {
    return { label: labels.waitingApproval, tone: 'warning', pulse: false };
  }
  if (status === 'succeeded') return { label: labels.done, tone: 'success', pulse: false };
  if (status === 'failed' || status === 'aborted' || status === 'budget_exceeded' || status === 'cancelled') {
    return { label: labels.failed, tone: 'danger', pulse: false };
  }
  return { label: '', tone: 'neutral', pulse: false };
}

export function readStoredQuickAskTarget(): QuickAskTargetSelection | null {
  try {
    const raw = window.localStorage.getItem(QUICK_ASK_TARGET_STORAGE_KEY);
    if (!raw) return null;
    if (raw === 'local') return { kind: 'local' };
    if (raw.startsWith('employee:') && raw.length > 'employee:'.length) {
      return { kind: 'employee', employeeId: raw.slice('employee:'.length) };
    }
  } catch {
    /* localStorage unavailable → default local */
  }
  return null;
}

export function storeQuickAskTarget(target: QuickAskTargetSelection): void {
  try {
    window.localStorage.setItem(
      QUICK_ASK_TARGET_STORAGE_KEY,
      target.kind === 'employee' ? `employee:${target.employeeId}` : 'local',
    );
  } catch {
    /* best effort */
  }
}

function isEmployeeTerminal(status: string): boolean {
  return EMPLOYEE_TERMINAL.has(status);
}

function isLocalActive(status: string): boolean {
  return status === 'running' || status === 'queued';
}

function maxEmployeeStepSeq(detail: SessionDetailView | null): number {
  if (!detail || detail.steps.length === 0) return 0;
  let maxSeq = 0;
  for (const step of detail.steps) {
    if (typeof step.seq === 'number' && step.seq > maxSeq) maxSeq = step.seq;
  }
  return maxSeq;
}

function employeeAssistantTextSince(detail: SessionDetailView | null, baselineSeq: number): string {
  if (!detail) return '';
  for (let i = detail.steps.length - 1; i >= 0; i -= 1) {
    const step = detail.steps[i];
    if (step.role !== 'assistant' || step.seq <= baselineSeq) continue;
    const text = (step.content ?? step.summary ?? '').trim();
    if (text) return text;
  }
  return '';
}

function maxLocalStepSeq(session: LocalSession): number {
  let maxSeq = 0;
  for (const step of session.steps) {
    if (typeof step.seq === 'number' && step.seq > maxSeq) maxSeq = step.seq;
  }
  return maxSeq;
}

function localAssistantTextSince(session: LocalSession, baselineSeq: number): string {
  for (let i = session.steps.length - 1; i >= 0; i -= 1) {
    const step = session.steps[i];
    if (step.kind !== 'assistant' || step.seq <= baselineSeq) continue;
    const text = (step.detail ?? step.summary ?? '').trim();
    if (text) return text;
  }
  return '';
}

async function resolveLocalWorkspaceRoot(): Promise<string> {
  try {
    const recent = await readRecentWorkspaces();
    const first = recent.find((item) => typeof item === 'string' && item.trim() !== '');
    if (first) return first;
  } catch {
    /* fall through to logical default workspace */
  }
  return DEFAULT_WORKSPACE_ROOT;
}

async function resolveLocalModel(): Promise<string> {
  try {
    const providers = await getProviders();
    const enabled = providers.find((provider) => provider.enabled && provider.model.trim() !== '');
    if (enabled) return enabled.model;
    const anyModel = providers.find((provider) => provider.model.trim() !== '');
    if (anyModel) return anyModel.model;
  } catch {
    /* fall through to relay */
  }
  return RELAY_MODEL_ID;
}

function setTurnStatus(ctx: QuickAskTurnContext, next: string): void {
  ctx.statusRef.current = next;
  ctx.setStatus(next);
}

export function stopEmployeeWatch(ctx: QuickAskTurnContext): void {
  ctx.employeeSubRef.current?.stop();
  ctx.employeeSubRef.current = null;
  if (ctx.employeePollRef.current !== null) {
    window.clearInterval(ctx.employeePollRef.current);
    ctx.employeePollRef.current = null;
  }
}

export function stopLocalWatch(ctx: QuickAskTurnContext): void {
  ctx.localUnsubRef.current?.();
  ctx.localUnsubRef.current = null;
  if (ctx.localPollRef.current !== null) {
    window.clearInterval(ctx.localPollRef.current);
    ctx.localPollRef.current = null;
  }
}

export function resetQuickAskTurn(ctx: QuickAskTurnContext): void {
  stopEmployeeWatch(ctx);
  stopLocalWatch(ctx);
  ctx.employeeSessionRef.current = null;
  ctx.employeeBaselineRef.current = -1;
  ctx.employeeStateRef.current = null;
  ctx.localSessionRef.current = null;
  ctx.localBaselineRef.current = -1;
  ctx.setAnswer('');
  ctx.setRunning(false);
  setTurnStatus(ctx, 'idle');
}

async function refreshEmployeeDetail(
  ctx: QuickAskTurnContext,
  sessionId: string,
  baselineSeq: number,
): Promise<void> {
  try {
    const detail = await getSessionDetail(sessionId);
    if (!ctx.mountedRef.current || ctx.employeeSessionRef.current !== sessionId) return;
    const nextStatus = detail.session.status;
    const text = employeeAssistantTextSince(detail, baselineSeq);
    if (text && !ctx.employeeStateRef.current?.streaming) ctx.setAnswer(text);
    setTurnStatus(ctx, nextStatus);
    if (isEmployeeTerminal(nextStatus)) {
      ctx.setRunning(false);
      ctx.employeeBaselineRef.current = maxEmployeeStepSeq(detail);
      stopEmployeeWatch(ctx);
    }
  } catch {
    /* 兜底轮询静默失败，等下一 tick */
  }
}

async function runEmployeeTurn(
  ctx: QuickAskTurnContext,
  employeeId: string,
  message: string,
): Promise<void> {
  stopEmployeeWatch(ctx);
  ctx.setAnswer('');
  setTurnStatus(ctx, 'running');
  const existing = ctx.employeeSessionRef.current;
  let sessionId: string;
  let baselineSeq = existing ? ctx.employeeBaselineRef.current : -1;
  if (!existing) {
    sessionId = await startEmployeeSession(employeeId, message);
    ctx.employeeSessionRef.current = sessionId;
    baselineSeq = -1;
  } else {
    sessionId = existing;
    await sendEmployeeMessage(sessionId, message);
  }
  if (!ctx.mountedRef.current) return;
  ctx.employeeBaselineRef.current = baselineSeq;

  let detail: SessionDetailView | null = null;
  try {
    detail = await getSessionDetail(sessionId);
  } catch {
    detail = null;
  }
  if (!ctx.mountedRef.current || ctx.employeeSessionRef.current !== sessionId) return;
  if (detail) {
    const initialText = employeeAssistantTextSince(detail, baselineSeq);
    if (initialText) ctx.setAnswer(initialText);
    const initialStatus = detail.session.status;
    setTurnStatus(ctx, initialStatus);
    if (isEmployeeTerminal(initialStatus)) {
      ctx.employeeBaselineRef.current = maxEmployeeStepSeq(detail);
      ctx.setRunning(false);
      return;
    }
  }

  const baseDetail: SessionDetailView = detail ?? {
    session: {
      id: sessionId,
      status: 'running',
      title: null,
      summary: null,
      errorMessage: null,
      waitingFor: null,
    },
    steps: [],
    toolCalls: [],
    childrenCount: 0,
  };
  // 流式状态只装本轮增量 steps；baselineSeq 过滤掉重放的历史 assistant step。
  ctx.employeeStateRef.current = {
    detail: { ...baseDetail, steps: [], toolCalls: [], childrenCount: 0 },
    lastSeq: 0,
    streaming: '',
    readCursor: null,
  };

  const onFrame = (frame: EmployeeStreamFrame): void => {
    if (!ctx.mountedRef.current || ctx.employeeSessionRef.current !== sessionId) return;
    const current = ctx.employeeStateRef.current;
    if (!current) return;
    const merged = reduceEmployeeStreamFrame(current, frame);
    ctx.employeeStateRef.current = merged.state;
    const nextStatus = merged.state.detail?.session.status ?? ctx.statusRef.current;
    const text = merged.state.streaming || employeeAssistantTextSince(merged.state.detail, baselineSeq);
    if (text) ctx.setAnswer(text);
    setTurnStatus(ctx, nextStatus);
    if (isEmployeeTerminal(nextStatus)) {
      ctx.setRunning(false);
      ctx.employeeBaselineRef.current = maxEmployeeStepSeq(merged.state.detail);
      stopEmployeeWatch(ctx);
      return;
    }
    if (merged.resync) void refreshEmployeeDetail(ctx, sessionId, baselineSeq);
  };

  ctx.employeeSubRef.current = subscribeEmployeeSessionStream(sessionId, {
    onFrame,
    onStartError: () => {
      /* 兜底轮询仍会更新状态/答案 */
    },
  });
  ctx.employeePollRef.current = window.setInterval(() => {
    void refreshEmployeeDetail(ctx, sessionId, baselineSeq);
  }, EMPLOYEE_POLL_MS);
}

function applyLocalSession(
  ctx: QuickAskTurnContext,
  session: LocalSession,
  baselineSeq: number,
): void {
  const text = localAssistantTextSince(session, baselineSeq);
  if (text) ctx.setAnswer(text);
  setTurnStatus(ctx, session.status);
  const active = isLocalActive(session.status);
  ctx.setRunning(active);
  if (!active) ctx.localBaselineRef.current = maxLocalStepSeq(session);
}

function startLocalWatch(ctx: QuickAskTurnContext, sessionId: string, baselineSeq: number): void {
  stopLocalWatch(ctx);
  ctx.localUnsubRef.current = subscribeLocalAgentEvent((event) => {
    if (!ctx.mountedRef.current || ctx.localSessionRef.current !== sessionId) return;
    if (event.sessionId !== sessionId) return;
    applyLocalSession(ctx, event.session, baselineSeq);
    if (!isLocalActive(event.session.status)) stopLocalWatch(ctx);
  });
  ctx.localPollRef.current = window.setInterval(() => {
    void getLocalSession(sessionId)
      .then((session) => {
        if (!session || !ctx.mountedRef.current || ctx.localSessionRef.current !== sessionId) return;
        applyLocalSession(ctx, session, baselineSeq);
        if (!isLocalActive(session.status)) stopLocalWatch(ctx);
      })
      .catch(() => {
        /* 兜底轮询静默失败 */
      });
  }, LOCAL_POLL_MS);
}

async function runLocalTurn(ctx: QuickAskTurnContext, message: string): Promise<void> {
  stopLocalWatch(ctx);
  ctx.setAnswer('');
  setTurnStatus(ctx, 'queued');
  const existing = ctx.localSessionRef.current;
  let baselineSeq = existing ? ctx.localBaselineRef.current : -1;
  let session: LocalSession;
  if (!existing) {
    const [workspaceRoot, model] = await Promise.all([
      resolveLocalWorkspaceRoot(),
      resolveLocalModel(),
    ]);
    session = await createLocalSession({ goal: message, workspaceRoot, model });
    ctx.localSessionRef.current = session.id;
    baselineSeq = -1;
  } else {
    session = await sendLocalMessage({ id: existing, message });
  }
  if (!ctx.mountedRef.current || ctx.localSessionRef.current !== session.id) return;
  ctx.localBaselineRef.current = baselineSeq;
  applyLocalSession(ctx, session, baselineSeq);
  if (isLocalActive(session.status)) startLocalWatch(ctx, session.id, baselineSeq);
}

export async function executeQuickAskTurn(
  ctx: QuickAskTurnContext,
  target: QuickAskTargetSelection,
  message: string,
): Promise<void> {
  try {
    if (target.kind === 'employee' && target.employeeId) {
      await runEmployeeTurn(ctx, target.employeeId, message);
    } else {
      await runLocalTurn(ctx, message);
    }
  } catch (err: unknown) {
    if (!ctx.mountedRef.current) return;
    setTurnStatus(ctx, 'failed');
    ctx.setRunning(false);
    throw err;
  }
}