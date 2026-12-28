/**
 * Wave 42 · Slice CLI-2 — `acf watch` 的纯呈现层与按键状态机。
 *
 * 本文件不发请求、不碰 process/终端：输入服务端响应快照 + 终端宽高，
 * 输出逐行字符串。命令层（commands/watch.ts）只负责轮询、raw-mode 输入、
 * 审批/拒绝调用与屏幕重绘。
 *
 * 端点字段口径（已逐条对照 controller/DTO）：
 * - GET /agent/approvals/pending → PendingApprovalsResponse
 *   （items[].approvalKey/sessionId/sessionTitle/toolName/reason/createdAt/expiresAt/preview）
 * - GET /agent/sessions → { items: AgentSessionItem[], total }
 *   （items[].id/kind/status/title/contextJson.employeeId/startedAt/finishedAt/updatedAt）
 * - GET /executors → ExecutorItem[]
 *   （status: online|offline, executorVersion, runningTaskCount, maxConcurrentTasks, lastHeartbeat）
 *
 * 设计要点：
 * - 所有服务端文本先清洗（去 ANSI/OSC/C0 控制字符）再排版，防终端转义注入；
 * - 按显示宽度（CJK 宽字符计 2 列）做截断/padding，窄终端下逐级收列而不是换行错位；
 * - 面板框线自身占宽，正文一定精确铺满内宽，避免旧帧残留；
 * - 高度不足时优先保留顶部标题与底部按键栏，列表行做「+N more」截断。
 */
import chalk from 'chalk';
import { statusColor } from '../ui.js';

// ---------------------------------------------------------------------------
// 服务端响应形状（只声明看板用到的字段）
// ---------------------------------------------------------------------------

export interface PendingApprovalItem {
  approvalKey: string;
  sessionId: string;
  sessionTitle?: string | null;
  toolName: string;
  reason?: string | null;
  createdAt?: string;
  expiresAt?: string;
  preview?: string | null;
}

export interface PendingApprovalsResponse {
  items?: PendingApprovalItem[];
  total?: number | null;
  sessionTotal?: number | null;
  returned?: number;
  truncated?: boolean;
  degraded?: boolean;
}

export interface AgentSessionItem {
  id: string;
  kind?: string;
  status?: string;
  title?: string | null;
  contextJson?: Record<string, unknown> | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  waitingFor?: string | null;
}

export interface AgentSessionsResponse {
  items?: AgentSessionItem[];
  total?: number;
}

export interface ExecutorItem {
  id: string;
  appName?: string;
  address?: string;
  status?: string;
  executorVersion?: string | null;
  runningTaskCount?: number;
  maxConcurrentTasks?: number | null;
  lastHeartbeat?: string | null;
}

export interface WatchSnapshot {
  approvals: PendingApprovalsResponse | null;
  sessions: AgentSessionsResponse | null;
  executors: ExecutorItem[] | null;
  errors: {
    approvals?: string;
    sessions?: string;
    executors?: string;
  };
  fetchedAt: string;
}

// ---------------------------------------------------------------------------
// 归一化看板模型
// ---------------------------------------------------------------------------

export interface ApprovalRow {
  approvalKey: string;
  sessionId: string;
  sessionTitle: string | null;
  sessionLabel: string;
  employeeId: string | null;
  employeeLabel: string | null;
  toolName: string;
  createdAt: string | null;
  expiresAt: string | null;
  ageMs: number;
  ageLabel: string;
  detail: string | null;
  preview: string | null;
  reason: string | null;
}

export interface SessionRow {
  id: string;
  kind: string;
  status: string;
  active: boolean;
  title: string;
  employeeId: string | null;
  employeeLabel: string | null;
  createdAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string | null;
  elapsedMs: number | null;
  updatedMs: number | null;
  timeLabel: string;
}

export interface ExecutorRow {
  id: string;
  appName: string;
  address: string;
  status: string;
  version: string;
  occupiedSlots: number;
  maxConcurrentTasks: number | null;
  lastHeartbeat: string | null;
  heartbeatLabel: string;
}

export interface ExecutorSummary {
  total: number;
  online: number;
  offline: number;
  activeSlots: number;
  capacity: number | null;
}

export interface ApprovalPanelModel {
  loaded: boolean;
  rows: ApprovalRow[];
  total: number | null;
  sessionTotal: number | null;
  truncated: boolean;
  degraded: boolean;
  error: string | null;
}

export interface SessionPanelModel {
  loaded: boolean;
  rows: SessionRow[];
  activeCount: number;
  total: number;
  error: string | null;
}

export interface ExecutorPanelModel {
  loaded: boolean;
  rows: ExecutorRow[];
  summary: ExecutorSummary;
  error: string | null;
}

export interface WatchModel {
  generatedAt: number;
  employeeId: string | null;
  approvalsOnly: boolean;
  approvals: ApprovalPanelModel;
  sessions: SessionPanelModel;
  executors: ExecutorPanelModel;
}

// ---------------------------------------------------------------------------
// 按键解码与状态 reducer
// ---------------------------------------------------------------------------

export type WatchKey = 'up' | 'down' | 'approve' | 'deny' | 'refresh' | 'quit' | 'interrupt';

type WatchEffect = 'none' | 'approve' | 'deny' | 'refresh' | 'quit' | 'interrupt';
type WatchTone = 'info' | 'ok' | 'error';

export interface WatchState {
  cursor: number;
  status: { text: string; tone: WatchTone } | null;
}

const ARROW_UP = ['\u001b[A', '\u001bOA'];
const ARROW_DOWN = ['\u001b[B', '\u001bOB'];

/**
 * 增量解码 stdin 数据块（raw-mode）。返回完整识别出的按键 + 尚未闭合的
 * 转义序列尾巴（例如此块以 `\x1b[` 结尾，方向键键码跨 chunk 到达）。
 */
export function decodeWatchInput(buffer: string): { keys: WatchKey[]; rest: string } {
  const keys: WatchKey[] = [];
  let i = 0;
  while (i < buffer.length) {
    const ch = buffer.charAt(i);
    if (ch === '\u001b') {
      const rest = buffer.slice(i);
      if (ARROW_UP.some((seq) => rest.startsWith(seq))) {
        keys.push('up');
        i += 3;
        continue;
      }
      if (ARROW_DOWN.some((seq) => rest.startsWith(seq))) {
        keys.push('down');
        i += 3;
        continue;
      }
      if (rest === '\u001b' || rest === '\u001b[' || rest === '\u001bO') {
        return { keys, rest };
      }
      // 其它未知转义序列：整段跳过，别把其参数误认成热键。
      i += 1;
      if (buffer.charAt(i) === '[') {
        while (i < buffer.length && !/[A-Za-z~]/.test(buffer.charAt(i))) i += 1;
        if (i < buffer.length) i += 1;
      }
      continue;
    }
    i += 1;
    switch (ch) {
      case 'k':
        keys.push('up');
        break;
      case 'j':
        keys.push('down');
        break;
      case 'a':
        keys.push('approve');
        break;
      case 'd':
        keys.push('deny');
        break;
      case 'r':
        keys.push('refresh');
        break;
      case 'q':
        keys.push('quit');
        break;
      case '\u0003':
        keys.push('interrupt');
        break;
      default:
        break;
    }
  }
  return { keys, rest: '' };
}

export function createInitialWatchState(): WatchState {
  return { cursor: 0, status: null };
}

/** 新快照到达后把光标钳回合法范围（列表缩短时不会悬空）。 */
export function clampWatchCursor(state: WatchState, approvalCount: number): WatchState {
  const max = Math.max(0, Math.trunc(approvalCount) - 1);
  const cursor = Math.min(Math.max(0, state.cursor), max);
  return cursor === state.cursor ? state : { ...state, cursor };
}

export function setWatchStatus(
  state: WatchState,
  text: string,
  tone: WatchTone = 'info',
): WatchState {
  const trimmed = text.trim();
  return { ...state, status: trimmed ? { text: trimmed, tone } : null };
}

/**
 * 轮询成功后清掉**上一轮轮询**留下的错误条，但绝不吞掉审批动作（a/d）
 * 自己的失败提示 —— 动作失败后命令层会立刻 refresh，若不区分来源，错误
 * 刚画出来就被这次刷新成功抹掉。
 */
export function clearRefreshError(state: WatchState): WatchState {
  if (state.status?.tone === 'error' && state.status.text.startsWith('Refresh failed')) {
    return setWatchStatus(state, '', 'info');
  }
  return state;
}

/**
 * 纯 reducer：按键 → 新状态 + 需要命令层执行的副作用标识。
 * 审批/拒绝在 `busy`（上一次决策请求在途）或队列为空时不产生副作用。
 */
export function reduceWatchState(
  state: WatchState,
  key: WatchKey,
  ctx: { approvalCount: number; busy?: boolean },
): { state: WatchState; effect: WatchEffect } {
  const count = Math.max(0, Math.trunc(ctx.approvalCount));
  switch (key) {
    case 'quit':
      return { state, effect: 'quit' };
    case 'interrupt':
      return { state, effect: 'interrupt' };
    case 'refresh':
      return { state, effect: 'refresh' };
    case 'up':
      return {
        state: clampWatchCursor({ ...state, cursor: state.cursor - 1 }, count),
        effect: 'none',
      };
    case 'down':
      return {
        state: clampWatchCursor({ ...state, cursor: state.cursor + 1 }, count),
        effect: 'none',
      };
    case 'approve':
      if (ctx.busy) return { state, effect: 'none' };
      if (count === 0) {
        return { state: setWatchStatus(state, 'No pending approvals to approve', 'info'), effect: 'none' };
      }
      return { state: setWatchStatus(state, 'Approving selected approval…', 'info'), effect: 'approve' };
    case 'deny':
      if (ctx.busy) return { state, effect: 'none' };
      if (count === 0) {
        return { state: setWatchStatus(state, 'No pending approvals to deny', 'info'), effect: 'none' };
      }
      return { state: setWatchStatus(state, 'Denying selected approval…', 'info'), effect: 'deny' };
  }
}

// ---------------------------------------------------------------------------
// 文本宽度 / 截断 / 列布局（CJK 宽字符按 2 列）
// ---------------------------------------------------------------------------

const ANSI_OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const ANSI_CSI = /\u001b\[[0-?]*[ -/]*[@-~]/g;

/** 清洗服务端文本：剥离终端转义并把控制字符折叠为空格。 */
function sanitizeCell(value: unknown): string {
  return String(value ?? '')
    .replace(ANSI_OSC, ' ')
    .replace(ANSI_CSI, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function codePointWidth(cp: number): number {
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if (cp >= 0x300 && cp <= 0x36f) return 0;
  if (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1f64f) ||
      (cp >= 0x1f900 && cp <= 0x1f9ff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  ) {
    return 2;
  }
  return 1;
}

function textWidth(text: string): number {
  let width = 0;
  for (const ch of text) width += codePointWidth(ch.codePointAt(0) ?? 0);
  return width;
}

function clipText(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (textWidth(text) <= maxWidth) return text;
  if (maxWidth === 1) return '…';
  let out = '';
  let used = 0;
  for (const ch of text) {
    const w = codePointWidth(ch.codePointAt(0) ?? 0);
    if (used + w > maxWidth - 1) break;
    out += ch;
    used += w;
  }
  return `${out}…`;
}

function fitCell(text: string, width: number, align: 'left' | 'right' = 'left'): string {
  const clipped = clipText(text, width);
  const pad = Math.max(0, width - textWidth(clipped));
  return align === 'right' ? `${' '.repeat(pad)}${clipped}` : `${clipped}${' '.repeat(pad)}`;
}

interface ColumnSpec {
  fixed?: number;
  grow?: boolean;
  align?: 'left' | 'right';
}

function resolveColumnWidths(specs: ColumnSpec[], inner: number): number[] {
  const gaps = Math.max(0, specs.length - 1);
  let fixedTotal = 0;
  let growCount = 0;
  for (const spec of specs) {
    if (spec.grow) growCount += 1;
    else fixedTotal += spec.fixed ?? 0;
  }
  const growTotal = Math.max(growCount, inner - gaps - fixedTotal);
  return specs.map((spec) => {
    if (!spec.grow) return spec.fixed ?? 0;
    if (growCount <= 1) return growTotal;
    return Math.max(1, Math.floor(growTotal / growCount));
  });
}

function formatCompactDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const minutes = Math.floor(totalSec / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function shortId(id: string, length = 8): string {
  return id.length > length ? id.slice(0, length) : id;
}

// ---------------------------------------------------------------------------
// 快照 → 模型（纯函数）
// ---------------------------------------------------------------------------

const ACTIVE_SESSION_STATUSES = new Set(['pending', 'running', 'waiting_input']);

function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : value;
}

function toMs(value: string | null): number | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : t;
}

function contextEmployeeId(ctx: unknown): string | null {
  if (!ctx || typeof ctx !== 'object') return null;
  const rec = ctx as Record<string, unknown>;
  const direct = rec['employeeId'];
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  // workbench 形状：contextJson.extra.employeeId（与后端交付物归属同口径：
  // 顶层优先，其次 extra）。
  const extra = rec['extra'];
  if (extra && typeof extra === 'object') {
    const nested = (extra as Record<string, unknown>)['employeeId'];
    if (typeof nested === 'string' && nested.trim()) return nested.trim();
  }
  return null;
}

interface NormalizedSession extends SessionRow {
  lastActivityMs: number;
}

function normalizeSession(raw: AgentSessionItem, now: number): NormalizedSession {
  const id = sanitizeCell(raw.id);
  const status = sanitizeCell(raw.status ?? 'unknown').toLowerCase() || 'unknown';
  const active = ACTIVE_SESSION_STATUSES.has(status);
  const employeeId = contextEmployeeId(raw.contextJson);
  const createdAt = isoOrNull(raw.createdAt);
  const startedAt = isoOrNull(raw.startedAt);
  const finishedAt = isoOrNull(raw.finishedAt);
  const updatedAt = isoOrNull(raw.updatedAt) ?? finishedAt;
  const startMs = toMs(startedAt) ?? toMs(createdAt);
  const updateMs = toMs(updatedAt) ?? toMs(finishedAt) ?? toMs(createdAt);
  const elapsedMs = active && startMs !== null ? Math.max(0, now - startMs) : null;
  const updatedMs = updateMs !== null ? Math.max(0, now - updateMs) : null;
  let timeLabel = '-';
  if (active && elapsedMs !== null) timeLabel = formatCompactDuration(elapsedMs);
  else if (updatedMs !== null) timeLabel = `${formatCompactDuration(updatedMs)} ago`;
  return {
    id,
    kind: sanitizeCell(raw.kind ?? 'session') || 'session',
    status,
    active,
    title: sanitizeCell(raw.title) || '(untitled session)',
    employeeId,
    employeeLabel: employeeId ? `emp:${shortId(employeeId)}` : null,
    createdAt,
    startedAt,
    finishedAt,
    updatedAt,
    elapsedMs,
    updatedMs,
    timeLabel,
    lastActivityMs: updateMs ?? startMs ?? 0,
  };
}

function normalizeExecutor(raw: ExecutorItem, now: number): ExecutorRow {
  const id = sanitizeCell(raw.id);
  const status = sanitizeCell(raw.status ?? 'offline').toLowerCase() || 'offline';
  const appName = sanitizeCell(raw.appName) || shortId(id) || 'executor';
  const occupied =
    typeof raw.runningTaskCount === 'number' && Number.isFinite(raw.runningTaskCount)
      ? Math.max(0, raw.runningTaskCount)
      : 0;
  const max =
    typeof raw.maxConcurrentTasks === 'number' && Number.isFinite(raw.maxConcurrentTasks)
      ? Math.max(0, raw.maxConcurrentTasks)
      : null;
  const lastHeartbeat = isoOrNull(raw.lastHeartbeat);
  const heartbeatMs = toMs(lastHeartbeat);
  const heartbeatLabel =
    heartbeatMs === null ? '-' : `hb ${formatCompactDuration(Math.max(0, now - heartbeatMs))}`;
  return {
    id,
    appName,
    address: sanitizeCell(raw.address) || '-',
    status,
    version: sanitizeCell(raw.executorVersion) || '-',
    occupiedSlots: occupied,
    maxConcurrentTasks: max,
    lastHeartbeat,
    heartbeatLabel,
  };
}

function summarizeExecutors(rows: ExecutorRow[]): ExecutorSummary {
  let online = 0;
  let offline = 0;
  let activeSlots = 0;
  let capacitySum = 0;
  let capacityKnown = true;
  for (const row of rows) {
    if (row.status === 'online') online += 1;
    else offline += 1;
    activeSlots += row.occupiedSlots;
    if (row.maxConcurrentTasks === null) capacityKnown = false;
    else capacitySum += row.maxConcurrentTasks;
  }
  return {
    total: rows.length,
    online,
    offline,
    activeSlots,
    capacity: rows.length > 0 && capacityKnown ? capacitySum : null,
  };
}

/**
 * 把一次 API 快照归一成可渲染/可 JSON 化的模型：
 * - `--employee` 过滤会话（contextJson.employeeId）与审批单（所属会话的 employeeId）；
 * - 会话排序：活动态在前，其余按最近更新时间降序；
 * - 审批单保持服务端顺序（最久等待的在前），年龄基于 `now` 计算。
 */
export function buildWatchModel(
  snapshot: WatchSnapshot,
  opts: { now: number; employeeId?: string | null; approvalsOnly?: boolean },
): WatchModel {
  const now = opts.now;
  const employeeId = opts.employeeId?.trim() || null;
  const approvalsOnly = Boolean(opts.approvalsOnly);

  const rawSessions = snapshot.sessions?.items ?? [];
  const normalizedSessions = rawSessions.map((s) => normalizeSession(s, now));
  const sessionById = new Map<string, NormalizedSession>();
  for (const s of normalizedSessions) {
    if (s.id) sessionById.set(s.id, s);
  }

  let sessionRows: NormalizedSession[] = normalizedSessions;
  if (employeeId) {
    sessionRows = sessionRows.filter((s) => s.employeeId === employeeId);
  }
  sessionRows = [...sessionRows].sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    if (a.lastActivityMs !== b.lastActivityMs) return b.lastActivityMs - a.lastActivityMs;
    return a.id.localeCompare(b.id);
  });
  const activeCount = sessionRows.filter((s) => s.active).length;

  const approvalsLoaded = snapshot.approvals !== null || Boolean(snapshot.errors.approvals);
  let approvalItems = snapshot.approvals?.items ?? [];
  if (employeeId) {
    approvalItems = approvalItems.filter(
      (item) => sessionById.get(sanitizeCell(item.sessionId))?.employeeId === employeeId,
    );
  }
  const approvalRows: ApprovalRow[] = approvalItems.map((item) => {
    const sessionId = sanitizeCell(item.sessionId);
    const linked = sessionById.get(sessionId);
    const sessionTitle = sanitizeCell(item.sessionTitle) || null;
    const linkedEmployeeId = linked?.employeeId ?? null;
    const createdAt = isoOrNull(item.createdAt);
    const createdMs = toMs(createdAt);
    const ageMs = createdMs === null ? 0 : Math.max(0, now - createdMs);
    const preview = sanitizeCell(item.preview) || null;
    const reason = sanitizeCell(item.reason) || null;
    const employeeLabel = employeeId
      ? `emp:${shortId(employeeId)}`
      : linkedEmployeeId
        ? `emp:${shortId(linkedEmployeeId)}`
        : null;
    return {
      approvalKey: sanitizeCell(item.approvalKey),
      sessionId,
      sessionTitle,
      sessionLabel: sessionTitle ?? linked?.title ?? '(untitled session)',
      employeeId: linkedEmployeeId ?? (employeeId || null),
      employeeLabel,
      toolName: sanitizeCell(item.toolName) || '(tool)',
      createdAt,
      expiresAt: isoOrNull(item.expiresAt),
      ageMs,
      ageLabel: formatCompactDuration(ageMs),
      detail: preview ?? reason,
      preview,
      reason,
    };
  });

  const executorRows = (snapshot.executors ?? []).map((e) => normalizeExecutor(e, now));
  const sessionsLoaded = snapshot.sessions !== null || Boolean(snapshot.errors.sessions);
  const executorsLoaded = snapshot.executors !== null || Boolean(snapshot.errors.executors);
  // fail-closed：--employee 用会话的 contextJson.employeeId 给审批单做归属映射。
  // 会话列表读不到时映射不可知，绝不能把「归不到员工」渲染成「该员工没有待审批」。
  const employeeFilterError =
    employeeId && snapshot.errors.sessions
      ? `employee filter unavailable: sessions ${snapshot.errors.sessions}`
      : null;
  const approvalsError = snapshot.errors.approvals ?? employeeFilterError;
  const approvalTotal = employeeId
    ? approvalRows.length
    : (snapshot.approvals?.total ?? null);
  const approvalSessionTotal = employeeId
    ? new Set(approvalRows.map((row) => row.sessionId).filter(Boolean)).size
    : (snapshot.approvals?.sessionTotal ?? null);

  return {
    generatedAt: now,
    employeeId,
    approvalsOnly,
    approvals: {
      loaded: approvalsLoaded,
      rows: approvalRows,
      total: approvalTotal,
      sessionTotal: approvalSessionTotal,
      truncated: Boolean(snapshot.approvals?.truncated),
      degraded: Boolean(snapshot.approvals?.degraded),
      error: approvalsError,
    },
    sessions: {
      loaded: sessionsLoaded,
      rows: sessionRows,
      activeCount,
      total: employeeId ? sessionRows.length : (snapshot.sessions?.total ?? sessionRows.length),
      error: snapshot.errors.sessions ?? null,
    },
    executors: {
      loaded: executorsLoaded,
      rows: executorRows,
      summary: summarizeExecutors(executorRows),
      error: snapshot.errors.executors ?? null,
    },
  };
}

// ---------------------------------------------------------------------------
// 渲染（纯函数）
// ---------------------------------------------------------------------------

type PanelBody = (inner: number, maxRows: number) => string[];

function wrapPanel(title: string, body: string[], width: number): string[] {
  const titleClipped = clipText(sanitizeCell(title), Math.max(0, width - 8));
  const fill = Math.max(0, width - 5 - textWidth(titleClipped));
  const top =
    chalk.gray('┌─ ') + chalk.bold(titleClipped) + ' ' + chalk.gray(`${'─'.repeat(fill)}┐`);
  const lines = body.map((content) => chalk.gray('│ ') + content + chalk.gray(' │'));
  return [top, ...lines, chalk.gray(`└${'─'.repeat(width - 2)}┘`)];
}

function approvalPanelTitle(m: ApprovalPanelModel): string {
  const count = m.total === null || m.total === undefined ? (m.error ? '?' : String(m.rows.length)) : String(m.total);
  const parts = [`Pending approvals · ${count}`];
  if (m.sessionTotal !== null && m.sessionTotal !== undefined) {
    parts.push(`${m.sessionTotal} session${m.sessionTotal === 1 ? '' : 's'}`);
  }
  if (m.truncated) parts.push('truncated');
  if (m.degraded) parts.push('degraded');
  return parts.join(' · ');
}

function renderApprovalBody(m: ApprovalPanelModel, state: WatchState, inner: number, maxRows: number): string[] {
  if (m.error) return [chalk.yellow(fitCell(`⚠ unavailable: ${m.error}`, inner))];
  if (m.rows.length === 0) return [chalk.gray(fitCell('No pending approvals', inner))];

  const cursor = Math.min(Math.max(0, state.cursor), m.rows.length - 1);
  const selected = m.rows[cursor];
  let budget = Math.max(1, maxRows);
  let detailLine: string | null = null;
  if (selected?.detail && budget >= 2) {
    detailLine = chalk.gray(fitCell(`  ↳ ${selected.detail}`, inner));
    budget -= 1;
  }

  const cols: ColumnSpec[] =
    inner >= 72
      ? [{ fixed: 1 }, { fixed: 20 }, { grow: true }, { fixed: 6, align: 'right' }]
      : inner >= 48
        ? [{ fixed: 1 }, { fixed: 14 }, { grow: true }, { fixed: 6, align: 'right' }]
        : [{ fixed: 1 }, { fixed: 10 }, { grow: true }, { fixed: 5, align: 'right' }];
  const widths = resolveColumnWidths(cols, inner);
  const showRows = m.rows.length > budget ? Math.max(0, budget - 1) : m.rows.length;
  // 光标滚窗：选中行始终留在可见窗口内（列表长于面板高度时可继续下移选择）。
  const maxStart = Math.max(0, m.rows.length - showRows);
  const start = showRows > 0 ? Math.min(Math.max(0, cursor - showRows + 1), maxStart) : 0;
  const end = Math.min(m.rows.length, start + showRows);
  const lines: string[] = [];
  for (let i = start; i < end; i += 1) {
    const row = m.rows[i]!;
    const isSelected = i === cursor;
    const marker = isSelected ? chalk.cyan('▸') : ' ';
    const tool = fitCell(row.toolName, widths[1]!);
    const sessionText = row.employeeLabel ? `${row.employeeLabel} · ${row.sessionLabel}` : row.sessionLabel;
    const session = fitCell(sessionText, widths[2]!);
    const age = fitCell(row.ageLabel, widths[3]!, 'right');
    lines.push(
      `${marker} ${isSelected ? chalk.bold(tool) : tool} ${isSelected ? chalk.bold(session) : session} ${chalk.gray(age)}`,
    );
  }
  if (start > 0 || end < m.rows.length) {
    const parts: string[] = [];
    if (start > 0) parts.push(`${start} above`);
    if (end < m.rows.length) parts.push(`+${m.rows.length - end} more`);
    lines.push(chalk.gray(fitCell(`  … ${parts.join(' · ')}`, inner)));
  }
  if (detailLine) lines.push(detailLine);
  return lines.length > 0 ? lines : [chalk.gray(fitCell('No pending approvals', inner))];
}

function sessionPanelTitle(m: SessionPanelModel): string {
  return `Sessions · ${m.activeCount} active / ${m.total} total`;
}

function renderSessionBody(m: SessionPanelModel, inner: number, maxRows: number): string[] {
  if (m.error) return [chalk.yellow(fitCell(`⚠ unavailable: ${m.error}`, inner))];
  if (m.rows.length === 0) return [chalk.gray(fitCell('No active sessions', inner))];

  const cols: ColumnSpec[] =
    inner >= 64
      ? [{ fixed: 15 }, { grow: true }, { fixed: 9, align: 'right' }]
      : inner >= 44
        ? [{ fixed: 13 }, { grow: true }, { fixed: 8, align: 'right' }]
        : [{ fixed: 12 }, { grow: true }, { fixed: 7, align: 'right' }];
  const widths = resolveColumnWidths(cols, inner);
  const budget = Math.max(1, maxRows);
  const showRows = m.rows.length > budget ? Math.max(0, budget - 1) : m.rows.length;
  const lines: string[] = [];
  for (let i = 0; i < showRows; i += 1) {
    const row = m.rows[i]!;
    const statusCell = statusColor('agent_session', row.status)(fitCell(row.status, widths[0]!));
    const labelText = row.employeeLabel ? `${row.employeeLabel} · ${row.title}` : row.title;
    const title = fitCell(labelText, widths[1]!);
    const time = fitCell(row.timeLabel, widths[2]!, 'right');
    lines.push(`${statusCell} ${row.active ? title : chalk.gray(title)} ${chalk.gray(time)}`);
  }
  if (showRows < m.rows.length) {
    lines.push(chalk.gray(fitCell(`  … +${m.rows.length - showRows} more`, inner)));
  }
  return lines.length > 0 ? lines : [chalk.gray(fitCell('No active sessions', inner))];
}

function executorPanelTitle(m: ExecutorPanelModel): string {
  const s = m.summary;
  const slots = `${s.activeSlots}${s.capacity !== null ? `/${s.capacity}` : ''}`;
  return `Executor fleet · ${s.online} online / ${s.offline} offline · slots ${slots}`;
}

function renderExecutorBody(m: ExecutorPanelModel, inner: number, maxRows: number): string[] {
  if (m.error) return [chalk.yellow(fitCell(`⚠ unavailable: ${m.error}`, inner))];
  if (m.rows.length === 0) return [chalk.gray(fitCell('No executors registered', inner))];

  const cols: ColumnSpec[] =
    inner >= 68
      ? [{ grow: true }, { fixed: 12 }, { fixed: 9, align: 'right' }, { fixed: 7, align: 'right' }]
      : inner >= 46
        ? [{ grow: true }, { fixed: 9 }, { fixed: 8, align: 'right' }, { fixed: 6, align: 'right' }]
        : [{ grow: true }, { fixed: 7 }, { fixed: 7, align: 'right' }];
  const widths = resolveColumnWidths(cols, inner);
  const budget = Math.max(1, maxRows);
  const showRows = m.rows.length > budget ? Math.max(0, budget - 1) : m.rows.length;
  const lines: string[] = [];
  for (let i = 0; i < showRows; i += 1) {
    const row = m.rows[i]!;
    const dot = row.status === 'online' ? '●' : '○';
    const name = statusColor('executor', row.status)(fitCell(`${dot} ${row.appName}`, widths[0]!));
    const version = fitCell(row.version, widths[1]!);
    const slotsText = `${row.occupiedSlots}/${row.maxConcurrentTasks === null ? '∞' : row.maxConcurrentTasks}`;
    const slots = fitCell(slotsText, widths[2]!, 'right');
    if (widths.length === 4) {
      const beat = fitCell(row.heartbeatLabel, widths[3]!, 'right');
      lines.push(`${name} ${version} ${slots} ${chalk.gray(beat)}`);
    } else {
      lines.push(`${name} ${version} ${slots}`);
    }
  }
  if (showRows < m.rows.length) {
    lines.push(chalk.gray(fitCell(`  … +${m.rows.length - showRows} more`, inner)));
  }
  return lines.length > 0 ? lines : [chalk.gray(fitCell('No executors registered', inner))];
}

function renderHeaderLine(model: WatchModel, width: number, now: number, intervalSec?: number): string {
  const leftPlain = 'acf watch · Mission Control';
  const clock = `${new Date(now).toISOString().slice(11, 19)}Z`;
  const metaParts = [`↻ ${clock}`];
  if (intervalSec && intervalSec > 0) {
    const label = Number.isInteger(intervalSec) ? String(intervalSec) : intervalSec.toFixed(1);
    metaParts.push(`every ${label}s`);
  }
  if (model.employeeId) metaParts.push(`employee ${shortId(model.employeeId)}`);
  if (model.approvalsOnly) metaParts.push('approvals only');
  const rightPlain = metaParts.join(' · ');
  const leftWidth = textWidth(leftPlain);
  const rightWidth = textWidth(rightPlain);
  if (leftWidth + 1 + rightWidth <= width) {
    return chalk.bold(leftPlain) + ' '.repeat(width - leftWidth - rightWidth) + chalk.gray(rightPlain);
  }
  const metaBudget = width - leftWidth - 2;
  if (metaBudget >= 8) {
    const right = clipText(rightPlain, metaBudget);
    return (
      chalk.bold(leftPlain) +
      ' '.repeat(Math.max(1, width - leftWidth - textWidth(right))) +
      chalk.gray(right)
    );
  }
  return chalk.bold(clipText(leftPlain, width));
}

function renderStatusLine(status: NonNullable<WatchState['status']>, width: number): string {
  const icon = status.tone === 'ok' ? '✔' : status.tone === 'error' ? '✗' : '•';
  const plain = clipText(`${icon} ${sanitizeCell(status.text)}`, width);
  if (status.tone === 'ok') return chalk.green(plain);
  if (status.tone === 'error') return chalk.red(plain);
  return chalk.gray(plain);
}

function renderFooterLine(width: number): string {
  const full = '↑/↓ select · [a] approve · [d] deny · [r] refresh · [q] quit';
  const compact = '↑/↓ · [a] approve · [d] deny · [r] refresh · [q] quit';
  const tiny = '↑/↓ a approve d deny r refresh q quit';
  const chosen = textWidth(full) <= width ? full : textWidth(compact) <= width ? compact : tiny;
  return chalk.gray(clipText(chosen, width));
}

function allocateRows(total: number, weights: number[]): number[] {
  const n = weights.length;
  const out = weights.map(() => 1);
  const remaining = Math.max(0, total - n);
  const sumWeights = weights.reduce((a, b) => a + b, 0) || 1;
  let used = n;
  weights.forEach((w, i) => {
    const share = Math.floor(remaining * (w / sumWeights));
    out[i] = out[i]! + share;
    used += share;
  });
  let idx = 0;
  while (used < n + remaining) {
    out[idx % n] = out[idx % n]! + 1;
    used += 1;
    idx += 1;
  }
  return out;
}

/**
 * 渲染整帧仪表盘（逐行，不含尾部换行）。调用方负责光标归位 + 清行/清屏。
 * 传入 `height` 时按可用行数分配三个面板的列表行数，并保证 footer 留在最后一行。
 */
export function renderWatchDashboard(input: {
  model: WatchModel;
  state: WatchState;
  width: number;
  height?: number;
  intervalSec?: number;
  approvalsOnly?: boolean;
  now?: number;
}): string[] {
  const { model, state } = input;
  const width = Math.max(40, Math.floor(input.width || 100));
  const height = input.height && input.height > 0 ? Math.floor(input.height) : null;
  const now = input.now ?? model.generatedAt;
  const approvalsOnly = Boolean(input.approvalsOnly ?? model.approvalsOnly);
  const inner = width - 4;

  const panels: Array<{ title: string; body: PanelBody }> = [
    {
      title: approvalPanelTitle(model.approvals),
      body: (i, maxRows) => renderApprovalBody(model.approvals, state, i, maxRows),
    },
  ];
  if (!approvalsOnly) {
    panels.push({
      title: sessionPanelTitle(model.sessions),
      body: (i, maxRows) => renderSessionBody(model.sessions, i, maxRows),
    });
    panels.push({
      title: executorPanelTitle(model.executors),
      body: (i, maxRows) => renderExecutorBody(model.executors, i, maxRows),
    });
  }

  let budgets: number[];
  if (height === null) {
    budgets = approvalsOnly ? [12] : [8, 10, 8];
  } else {
    const statusReserve = state.status ? 1 : 0;
    const overhead = 1 + 1 + 1 + statusReserve + panels.length * 2 + Math.max(0, panels.length - 1);
    const available = Math.max(panels.length, height - overhead);
    budgets = approvalsOnly ? [available] : allocateRows(available, [0.45, 0.33, 0.22]);
  }

  const lines: string[] = [renderHeaderLine(model, width, now, input.intervalSec), ''];
  panels.forEach((panel, idx) => {
    if (idx > 0) lines.push('');
    const body = panel.body(inner, budgets[idx] ?? 4);
    lines.push(...wrapPanel(panel.title, body, width));
  });
  if (state.status) lines.push(renderStatusLine(state.status, width));
  const footer = renderFooterLine(width);
  lines.push(footer);

  if (height !== null && lines.length > height) {
    const keep = Math.max(0, height - 1);
    return [...lines.slice(0, keep), footer];
  }
  return lines;
}

/** `--json` NDJSON 快照（脚本消费面）。 */
export function toJsonSnapshot(
  model: WatchModel,
  meta: { intervalSec?: number } = {},
): Record<string, unknown> {
  const ok =
    !model.approvals.error && !model.sessions.error && !model.executors.error;
  return {
    ok,
    generatedAt: new Date(model.generatedAt).toISOString(),
    employeeId: model.employeeId,
    approvalsOnly: model.approvalsOnly,
    ...(meta.intervalSec ? { intervalSec: meta.intervalSec } : {}),
    approvals: {
      loaded: model.approvals.loaded,
      total: model.approvals.total,
      sessionTotal: model.approvals.sessionTotal,
      truncated: model.approvals.truncated,
      degraded: model.approvals.degraded,
      error: model.approvals.error,
      items: model.approvals.rows.map((row) => ({
        approvalKey: row.approvalKey,
        sessionId: row.sessionId,
        sessionTitle: row.sessionTitle,
        sessionLabel: row.sessionLabel,
        employeeId: row.employeeId,
        employee: row.employeeLabel,
        toolName: row.toolName,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        ageSeconds: Math.round(row.ageMs / 1000),
        preview: row.preview,
        reason: row.reason,
      })),
    },
    sessions: model.sessions.loaded
      ? {
          active: model.sessions.activeCount,
          total: model.sessions.total,
          error: model.sessions.error,
          items: model.sessions.rows.map((row) => ({
            id: row.id,
            kind: row.kind,
            status: row.status,
            active: row.active,
            title: row.title,
            employeeId: row.employeeId,
            employee: row.employeeLabel,
            createdAt: row.createdAt,
            startedAt: row.startedAt,
            finishedAt: row.finishedAt,
            updatedAt: row.updatedAt,
            elapsedMs: row.elapsedMs,
            updatedMs: row.updatedMs,
          })),
        }
      : null,
    executors: model.executors.loaded
      ? {
          summary: model.executors.summary,
          error: model.executors.error,
          items: model.executors.rows.map((row) => ({
            id: row.id,
            appName: row.appName,
            address: row.address,
            status: row.status,
            version: row.version,
            occupiedSlots: row.occupiedSlots,
            maxConcurrentTasks: row.maxConcurrentTasks,
            lastHeartbeat: row.lastHeartbeat,
          })),
        }
      : null,
  };
}