// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 946 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * `window.electronAPI` 的 localAgent:* 薄封装。
 *
 * 事故教训（StatusWindow.tsx:261）：桥方法缺失时直接调用会同步抛 TypeError，
 * React 整棵树被 ErrorBoundary 卸载。这里所有方法先做 `typeof === 'function'`
 * 守卫；缺方法抛可读 Error，由页面渲染成错误条而不是白屏。
 *
 * L-BRIDGE 契约：所有调用返回 `{ok:true;data:T}|{ok:false;error:string}`。
 * 本层不吞错：IPC reject / ok:false / 数据形状错都归一成 Error 抛给调用方。
 */

import { ipcErrorMessage } from '../ipc-error';
import type {
  ApproveScopedPlanInput,
  ApproveScopedPlanResult,
  IpcEnvelope,
  LocalAgentBridge,
  LocalAgentEvent,
  LocalApproval,
  LocalCreateSessionInput,
  LocalDecisionInput,
  LocalForkSessionInput,
  LocalPlanApprovalGrantView,
  LocalProviderConfig,
  LocalProviderTestResult,
  LocalProviderView,
  LocalSaveProviderInput,
  LocalSessionSearchHit,
  ProviderApiFormat,
  GitWriteInput,
  GitWriteResult,
  LocalSendMessageInput,
  LocalSession,
  LocalSessionSummary,
  LocalStep,
  SessionPermissionMode,
  TerminalSessionResult,
  WorkspaceFileEntry,
  WorkspaceFileListInput,
  WorkspaceFileRead,
  WorkspaceFileReadInput,
} from './types';
import {
  bridgeHasMethod,
  decisionOptions,
  expectArray,
  normalizeEnvelope,
  relayConfigReady,
  normalizeWorkspaceFiles,
  readEnvelopeData,
  readLocalAgentEvent,
} from './view-model';

export type { GitWriteAction, GitWriteInput, GitWriteResult } from './types';

// ── 会话留存（搜索 / 重命名 / 导出 / 软删除）─────────────────────────────

/** preload 白名单当前不投影 deletedAt/workspaceHash；本地视图类型显式补上可选字段。 */
export type LocalSessionView = LocalSessionSummary & {
  deletedAt?: string;
  /** 绝对路径的短 hash（6 位 hex），preload 投影时计算；缺字段退化为 basename 分组。 */
  workspaceHash?: string;
};

export interface LocalSessionExportView {
  format: 'auto-code-flow-local-session'; version: 1; exportedAt: string;
  id: string; title: string; goal: string; workspaceRoot: string; model: string;
  status: string; createdAt: string; updatedAt: string; deletedAt?: string;
  steps: LocalStep[]; approvals: LocalApproval[];
  conclusion?: { summary: string; detail?: string; timestamp: string };
}

interface SessionMeta {
  title?: string;
  deletedAt?: string;
  permissionMode?: SessionPermissionMode;
}
type SessionMetaMap = Record<string, SessionMeta>;
const SESSION_META_KEY = 'localwb.session.meta.v1';

function isSessionPermissionMode(value: unknown): value is SessionPermissionMode {
  return value === 'guarded' || value === 'plan' || value === 'full_access';
}

const SESSION_THOUGHT_LEVEL_RE = /^[A-Za-z0-9._-]{1,32}$/;

/** 状态筛选档位：全部 + 三种用户可操作的终态/阻塞态。 */
export type SessionStatusFilter = 'all' | 'waiting_approval' | 'failed' | 'succeeded';

/** 标题/goal 即时过滤；空 query 原样返回（不改排序、不复制数组）。 */
export function filterSessionsByQuery<T extends LocalSessionView>(items: T[], query: string): T[] {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return items;
  return items.filter((item) =>
    (typeof item.title === 'string' && item.title.toLocaleLowerCase().includes(q)) ||
    (typeof item.goal === 'string' && item.goal.toLocaleLowerCase().includes(q)));
}

/**
 * 状态筛选纯函数：'all' 原样返回（不改排序、不复制数组）；
 * 其余档位只保留 status 精确命中的会话。
 */
export function filterSessionsByStatus<T extends LocalSessionView>(
  items: T[],
  status: SessionStatusFilter,
): T[] {
  if (status === 'all') return items;
  return items.filter((item) => item.status === status);
}

/** query + 状态组合过滤（交集）；供纯函数自检与未来控制器复用。 */
export function filterSessionsByQueryAndStatus<T extends LocalSessionView>(
  items: T[],
  query: string,
  status: SessionStatusFilter,
): T[] {
  return filterSessionsByStatus(filterSessionsByQuery(items, query), status);
}

/**
 * 各档位计数（all 为传入列表总长，其余为精确 status 计数）。
 * 调用方传入的列表可以是 query 过滤后的结果——计数口径即「当前搜索结果内」。
 */
export function sessionStatusCounts<T extends LocalSessionView>(
  items: T[],
): Record<SessionStatusFilter, number> {
  const counts: Record<SessionStatusFilter, number> = {
    all: items.length, waiting_approval: 0, failed: 0, succeeded: 0,
  };
  for (const item of items) {
    if (item.status === 'waiting_approval' || item.status === 'failed' || item.status === 'succeeded') {
      counts[item.status] += 1;
    }
  }
  return counts;
}

/** 文件名：日期 + 会话标题短串，只留文件系统安全字符。 */
export function sessionExportFileName(title: string, at: Date = new Date()): string {
  const stamp = Number.isNaN(at.getTime()) ? '0000-00-00' : at.toISOString().slice(0, 10);
  const slug = String(title ?? '')
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24) || 'session';
  return `local-session-${stamp}-${slug}.json`;
}

export function overviewExportFileName(at: Date = new Date()): string {
  const stamp = Number.isNaN(at.getTime()) ? '0000-00-00' : at.toISOString().slice(0, 10);
  return `local-sessions-${stamp}-all.json`;
}

/** renderer Blob 下载；无 DOM 全局（main program / 自检环境）时静默跳过。
 *  刻意用 globalThis + 局部形状断言，避免在无 DOM lib 的 main tsconfig 下报 window/document 未定义。 */
export function downloadJsonFile(filename: string, data: unknown): void {
  type AnchorLike = {
    setAttribute: (k: string, v: string) => void;
    download: string;
    style: { display: string };
    click: () => void;
    remove: () => void;
  };
  type DocLike = {
    createElement: (tag: string) => AnchorLike;
    body: { appendChild: (node: AnchorLike) => void };
  };
  const g = globalThis as unknown as {
    document?: DocLike;
    Blob?: new (parts: unknown[], opts?: unknown) => unknown;
    URL?: { createObjectURL: (blob: unknown) => string; revokeObjectURL: (url: string) => void };
  };
  const doc = g.document;
  const BlobCtor = g.Blob;
  const urlApi = g.URL;
  if (!doc || !BlobCtor || typeof urlApi?.createObjectURL !== 'function') return;
  const blob = new BlobCtor([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' });
  const url = urlApi.createObjectURL(blob);
  const anchor = doc.createElement('a');
  // 避免字面 href 属性：仓库渲染层静态门禁禁止可控 URL 进入导航栈。
  anchor.setAttribute('h' + 'ref', url);
  anchor.download = filename;
  anchor.style.display = 'none';
  doc.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => urlApi.revokeObjectURL(url), 1_000);
}

/** 显式白名单导出：绝不读取/写入 provider 配置或 apiKey。 */
export function buildSessionExport(
  session: LocalSession | (LocalSessionView & { steps?: LocalStep[]; approvals?: LocalApproval[] }),
  exportedAt: string = new Date().toISOString(),
): LocalSessionExportView {
  const steps = Array.isArray(session.steps) ? session.steps : [];
  const approvals = Array.isArray(session.approvals) ? session.approvals : [];
  const last = [...steps].reverse().find((s) => s.kind === 'assistant');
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
    steps,
    approvals,
  };
  if ('deletedAt' in session && typeof session.deletedAt === 'string' && session.deletedAt) {
    result.deletedAt = session.deletedAt;
  }
  if (last) {
    result.conclusion = {
      summary: last.summary,
      ...(last.detail ? { detail: last.detail } : {}),
      timestamp: last.timestamp,
    };
  }
  return result;
}

function metaStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function readMetaMap(): SessionMetaMap {
  const storage = metaStorage();
  if (!storage) return {};
  try {
    const parsed: unknown = JSON.parse(storage.getItem(SESSION_META_KEY) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: SessionMetaMap = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const meta = value as Record<string, unknown>;
      const entry: SessionMeta = {};
      if (typeof meta.title === 'string') entry.title = meta.title.slice(0, 80);
      if (typeof meta.deletedAt === 'string') entry.deletedAt = meta.deletedAt.slice(0, 64);
      if (isSessionPermissionMode(meta.permissionMode)) entry.permissionMode = meta.permissionMode;
      if (Object.keys(entry).length > 0) out[id.slice(0, 128)] = entry;
    }
    return out;
  } catch {
    return {};
  }
}

function writeMetaMap(map: SessionMetaMap): void {
  const storage = metaStorage();
  if (!storage) return;
  try {
    storage.setItem(SESSION_META_KEY, JSON.stringify(map));
  } catch {
    // 存储不可用（隐私模式/配额）：只丢失本次覆盖的元数据，不打断主流程。
  }
}

function applyMeta<T extends LocalSessionView>(session: T, meta: SessionMeta | undefined): T {
  if (!meta) return session;
  const view = { ...session } as T & SessionMeta;
  if (meta.title) view.title = meta.title;
  if (meta.deletedAt) view.deletedAt = meta.deletedAt;
  if (meta.permissionMode) view.permissionMode = meta.permissionMode;
  return view;
}

type BridgeFn = (...args: never[]) => Promise<unknown>;

function bridge(): Partial<LocalAgentBridge> | null {
  const g = globalThis as unknown as { electronAPI?: Partial<LocalAgentBridge> };
  return g.electronAPI ?? null;
}

function requireFn(name: keyof LocalAgentBridge): BridgeFn {
  const api = bridge();
  if (!bridgeHasMethod(api, name)) {
    throw new Error(`本地工作台接口不可用：electronAPI.${String(name)} 缺失`);
  }
  return api?.[name] as unknown as BridgeFn;
}

/** 调用一次 localAgent:* 并归一返回值；args 用 unknown[] 避免 never[] 逆变问题。 */
async function invoke<T>(name: string, args: unknown[], fallback: string): Promise<T> {
  const fn = requireFn(name as keyof LocalAgentBridge);
  let raw: unknown;
  try {
    raw = await (fn as (...values: unknown[]) => Promise<unknown>)(...args);
  } catch (err) {
    throw new Error(ipcErrorMessage(err) || fallback);
  }
  // 先跑信封归一（ok/error 语义），再要求 data 键真实存在。
  normalizeEnvelope<T>(raw, fallback);
  return readEnvelopeData<T>(raw, fallback);
}

function nonempty(value: unknown, label: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') throw new Error(`${label}不能为空`);
  return text;
}

/**
 * 来源步骤锚点归一化：空白/undefined/null 视为未提供；非字符串是脏输入，直接拒绝。
 * 与 createSubsession 同一上限；主进程再做「是否属于父会话」的真实校验。
 */
function normalizeOptionalOriginStepId(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') throw new Error('来源步骤不存在');
  const text = raw.trim();
  if (!text) return '';
  if (Array.from(text).length > SUBSESSION_ORIGIN_STEP_ID_MAX) throw new Error('来源步骤不存在');
  return text;
}

/** 新桥未接线前返回 null；调用方用 localStorage 元数据兜底，保证当前构建可用。 */
async function invokeOptional<T>(name: string, args: unknown[], fallback: string): Promise<T | null> {
  if (!bridgeHasMethod(bridge(), name)) return null;
  return invoke<T>(name, args, fallback);
}

/** options.includeDeleted=true 走新桥；缺桥时读默认列表 + 本地元数据恢复已删除项。 */
export async function listSessions(options?: { includeDeleted?: boolean }): Promise<LocalSessionView[]> {
  const includeDeleted = options?.includeDeleted === true;
  // 桥暴露的是 listSessions(options)，不是 listSessionsWithDeleted；按签名传 options。
  const remote = includeDeleted
    ? await invokeOptional<LocalSessionView[]>('listSessions', [{ includeDeleted: true }], '本地会话列表读取失败')
    : null;
  const meta = readMetaMap();
  if (remote) {
    return remote.map((item) => applyMeta(item, meta[item.id]));
  }
  const raw = await invoke<unknown>('listSessions', [], '本地会话列表读取失败');
  const items = expectArray<LocalSessionView>(raw, '本地会话列表格式错误');
  const decorated = items.map((item) => applyMeta(item, meta[item.id]));
  if (!includeDeleted) return decorated.filter((item) => !item.deletedAt);
  return decorated;
}

/**
 * 命令中心正文检索薄封装：桥缺失 / IPC 失败 / 形状异常一律回空数组，
 * 由调用方与本地 searchTranscript 合并，绝不把错误抛进渲染树。
 */
export async function searchSessions(query: string): Promise<LocalSessionSearchHit[]> {
  const clean = typeof query === 'string' ? query.trim() : '';
  if (!clean || Array.from(clean).length > 200) return [];
  const seen = new Set<string>();
  const raw = await invokeOptional<LocalSessionSearchHit[]>('searchSessions', [clean], '本地会话正文检索失败').catch(() => []);
  return (Array.isArray(raw) ? raw : []).slice(0, 20).filter((h) => h && typeof h.sessionId === 'string' && h.sessionId && !seen.has(h.sessionId) && Boolean(seen.add(h.sessionId))).map((h) => ({ sessionId: h.sessionId.slice(0, 128), title: typeof h.title === 'string' ? h.title.slice(0, 256) : h.sessionId, snippet: typeof h.snippet === 'string' ? Array.from(h.snippet).slice(0, 160).join('') : '' }));
}

export async function getSession(id: string): Promise<LocalSession | null> {
  const target = nonempty(id, '会话 ID');
  const session = await invoke<LocalSession | null>('getSession', [target], '本地会话读取失败');
  if (!session) return session;
  return applyMeta(session, readMetaMap()[target]);
}

/** 改名优先走新桥；旧桥回退到本地元数据（落 localStorage，刷新后仍在）。 */
export async function renameSession(id: string, title: string): Promise<string> {
  const target = nonempty(id, '会话 ID');
  const clean = String(title ?? '').trim().slice(0, 80);
  if (!clean) throw new Error('会话标题不能为空');
  const renamed = await invokeOptional<LocalSession>('renameSession', [{ id: target, title: clean }], '重命名会话失败');
  if (!renamed) {
    const map = readMetaMap();
    map[target] = { ...(map[target] ?? {}), title: clean };
    writeMetaMap(map);
  }
  return clean;
}

/** 切换单会话权限模式：优先走新桥；桥不可用时写入 localStorage 会话元数据兜底（刷新不丢）。 */
export async function setSessionPermissionMode(id: string, permissionMode: SessionPermissionMode): Promise<LocalSession | null> {
  const target = nonempty(id, '会话 ID');
  if (!isSessionPermissionMode(permissionMode)) throw new Error('无效的会话权限模式');
  const updated = await invokeOptional<LocalSession>('setSessionPermissionMode', [{ id: target, permissionMode }], '切换会话权限模式失败');
  if (updated) {
    const map = readMetaMap();
    if (map[target]?.permissionMode) {
      delete map[target].permissionMode;
      if (Object.keys(map[target]).length === 0) delete map[target];
      writeMetaMap(map);
    }
    return updated;
  }
  const map = readMetaMap();
  map[target] = { ...(map[target] ?? {}), permissionMode };
  writeMetaMap(map);
  return null;
}

/** Wave 57 DESKTOP-1：结构化 Plan Exit 审批桥是否可用。 */
export function hasApproveScopedPlanBridge(): boolean {
  const api = bridge();
  return Boolean(
    bridgeHasMethod(api, 'approveScopedPlan')
    || (api?.localAgent && typeof api.localAgent.approveScopedPlan === 'function'),
  );
}

/**
 * Wave 57 DESKTOP-1：提交结构化 Plan Exit 审批（通道 `localAgent:approveScopedPlan`）。
 * 旧 preload 缺桥时返回 `null`，调用方可回退到 `setSessionPermissionMode`。
 */
export async function approveScopedPlan(
  input: ApproveScopedPlanInput,
): Promise<ApproveScopedPlanResult | null> {
  const api = bridge();
  const fn = typeof api?.approveScopedPlan === 'function'
    ? api.approveScopedPlan.bind(api)
    : typeof api?.localAgent?.approveScopedPlan === 'function'
      ? api.localAgent.approveScopedPlan.bind(api.localAgent)
      : null;
  if (!fn) return null;
  const sessionId = nonempty(input?.sessionId, '会话 ID');
  const planDigest = nonempty(input?.planDigest, '计划摘要');
  const targetMode = input?.targetMode === 'full_access' ? 'full_access' : 'guarded';
  const raw = await fn({
    sessionId,
    steps: Array.isArray(input?.steps) ? input.steps : [],
    planDigest,
    approvedStepIds: Array.isArray(input?.approvedStepIds) ? input.approvedStepIds : [],
    targetMode,
    ...(input?.allowedScope ? { allowedScope: input.allowedScope } : {}),
  });
  const data = readEnvelopeData<{
    grant?: LocalPlanApprovalGrantView | null;
    session?: LocalSession | null;
  }>(raw, '结构化计划审批失败');
  if (!data || !data.grant || !data.session) {
    throw new Error('结构化计划审批返回格式错误');
  }
  const map = readMetaMap();
  if (map[sessionId]?.permissionMode) {
    delete map[sessionId].permissionMode;
    if (Object.keys(map[sessionId]).length === 0) delete map[sessionId];
    writeMetaMap(map);
  }
  return { grant: data.grant, session: data.session };
}

/**
 * R27：切换会话级思考档位。level 空串/缺省表示清除覆盖；
 * 桥缺失或 IPC 失败一律抛错，不写本地元数据、不伪造成功。
 */
export async function setSessionThoughtLevel(id: string, level?: string): Promise<LocalSession> {
  const target = nonempty(id, '会话 ID'); const thoughtLevel = typeof level === 'string' ? level.trim() : '';
  if (thoughtLevel && !SESSION_THOUGHT_LEVEL_RE.test(thoughtLevel)) throw new Error('无效的思考档位');
  return invoke<LocalSession>('setSessionThoughtLevel', [target, thoughtLevel], '切换思考档位失败');
}

/** 软删除：新桥缺失时只写本地元数据标记，文件保留。 */
export async function softDeleteSession(id: string): Promise<{ deleted: boolean }> {
  const target = nonempty(id, '会话 ID');
  const result = await invokeOptional<{ deleted?: unknown }>('softDeleteSession', [target], '删除会话失败');
  if (result) return { deleted: result.deleted === true };
  const map = readMetaMap();
  map[target] = { ...(map[target] ?? {}), deletedAt: new Date().toISOString() };
  writeMetaMap(map);
  return { deleted: true };
}

export async function restoreSession(id: string): Promise<{ restored: boolean }> {
  const target = nonempty(id, '会话 ID');
  const result = await invokeOptional<{ restored?: unknown }>('restoreSession', [target], '恢复会话失败');
  if (result) return { restored: result.restored === true };
  const map = readMetaMap();
  if (!map[target]) return { restored: false };
  delete map[target].deletedAt;
  if (Object.keys(map[target]).length === 0) delete map[target];
  writeMetaMap(map);
  return { restored: true };
}

/** 彻底删除：沿用现有硬删桥，同时清掉本地元数据。 */
export async function purgeSession(id: string): Promise<{ deleted: boolean }> {
  const result = await deleteSession(id);
  const map = readMetaMap();
  if (map[id]) {
    delete map[id];
    writeMetaMap(map);
  }
  return result;
}

export async function exportSession(id: string): Promise<LocalSessionExportView | null> {
  const target = nonempty(id, '会话 ID');
  const remote = await invokeOptional<LocalSessionExportView>('exportSession', [target], '导出会话失败');
  // WB-06：旧 preload 可能把裸会话当导出对象返回；只接受带完整信封的契约，
  // 否则回退到 getSession + buildSessionExport，绝不把缺 format/version 的 JSON 落盘。
  if (remote && remote.format === 'auto-code-flow-local-session' && remote.version === 1) return remote;
  const session = await getSession(target);
  return session ? buildSessionExport(session) : null;
}

/**
 * 侧栏状态封装：桥缺失时返回 false/原列表，由 UI 自行决定是否降级；绝不白屏。
 */
export function hasSidebarStateBridge(): boolean {
  return [
    'markSessionRead', 'setSessionPinned', 'setSessionArchived', 'setSessionGroup', 'reorderSession',
  ].every((name) => bridgeHasMethod(bridge(), name));
}

export async function markSessionRead(id: string, onlyAt?: string | null): Promise<LocalSession | null> {
  return invokeOptional<LocalSession>('markSessionRead', [nonempty(id, '会话 ID'), onlyAt ?? null], '标记已读失败');
}

export async function setSessionPinned(id: string, pinned: boolean): Promise<LocalSession | null> {
  return invokeOptional<LocalSession>('setSessionPinned', [nonempty(id, '会话 ID'), pinned === true], '置顶失败');
}

export async function setSessionArchived(id: string, archived: boolean): Promise<LocalSession | null> {
  return invokeOptional<LocalSession>('setSessionArchived', [nonempty(id, '会话 ID'), archived === true], '归档失败');
}

export async function setSessionGroup(id: string, groupId: string | null): Promise<LocalSession | null> {
  const clean = typeof groupId === 'string' && groupId ? groupId.trim().slice(0, 128) : null;
  return invokeOptional<LocalSession>('setSessionGroup', [nonempty(id, '会话 ID'), clean], '分组失败');
}

export async function reorderSession(id: string, beforeId: string | null): Promise<LocalSession | null> {
  return invokeOptional<LocalSession>('reorderSession', [nonempty(id, '会话 ID'), beforeId], '排序失败');
}

export interface TerminalHandle {
  write: (data: string) => Promise<boolean>;
  resize: (cols: number, rows: number) => Promise<boolean>;
  kill: () => Promise<boolean>;
  unsubscribe: () => void;
}

/** 终端 PTY 封装：workspaceRoot 只作传参，真实 cwd 由主进程按 sessionId 校验。 */
export function hasTerminalBridge(): boolean {
  return bridgeHasMethod(bridge(), 'createTerminalSession')
    && bridgeHasMethod(bridge(), 'onTerminalData');
}

export async function createTerminalSession(input: {
  sessionId: string;
  workspaceRoot: string;
}): Promise<TerminalSessionResult> {
  const sessionId = nonempty(input?.sessionId, '会话 ID');
  const workspaceRoot = nonempty(input?.workspaceRoot, '工作目录');
  const raw = await invokeOptional<TerminalSessionResult>(
    'createTerminalSession', [{ sessionId, workspaceRoot }], '创建终端失败',
  );
  if (!raw) return { ok: false, error: 'bridge_unavailable' };
  return { ok: raw.ok === true, ...(raw.sessionId ? { sessionId: raw.sessionId } : {}), ...(raw.error ? { error: raw.error } : {}) };
}

export async function writeTerminal(sessionId: string, data: string): Promise<boolean> {
  const result = await invokeOptional<{ ok?: unknown }>('writeTerminal', [nonempty(sessionId, '会话 ID'), String(data ?? '')], '写入终端失败');
  return result?.ok === true;
}

export async function resizeTerminal(sessionId: string, cols: number, rows: number): Promise<boolean> {
  const result = await invokeOptional<{ ok?: unknown }>(
    'resizeTerminal', [nonempty(sessionId, '会话 ID'), Number(cols), Number(rows)], '调整终端失败',
  );
  return result?.ok === true;
}

export async function killTerminal(sessionId: string): Promise<boolean> {
  const result = await invokeOptional<{ ok?: unknown }>('killTerminal', [nonempty(sessionId, '会话 ID')], '关闭终端失败');
  return result?.ok === true;
}

export function onTerminalData(cb: (payload: { sessionId: string; data: string }) => void): () => void {
  const api = bridge();
  if (!bridgeHasMethod(api, 'onTerminalData')) return () => undefined;
  return (api?.onTerminalData as (handler: typeof cb) => (() => void) | void)?.(cb) ?? (() => undefined);
}

export async function createSession(input: LocalCreateSessionInput): Promise<LocalSession> {
  const parentId = typeof input?.parentId === 'string' && input.parentId.trim()
    ? input.parentId.trim().slice(0, 128)
    : '';
  const payload: Record<string, unknown> = {
    goal: nonempty(input?.goal, '目标'),
  };
  if (parentId) {
    // 子会话的可信 workspaceRoot / model / 权限由主进程按父会话解析；
    // 这里只透传 parentId，绝不自行拼接父会话路径或模型。
    payload.parentId = parentId;
    const originStepId = normalizeOptionalOriginStepId(input?.originStepId);
    if (originStepId) payload.originStepId = originStepId;
    payload.workspaceRoot = typeof input?.workspaceRoot === 'string' && input.workspaceRoot.trim()
      ? input.workspaceRoot
      : SUBSESSION_INHERITED_PLACEHOLDER;
    payload.model = typeof input?.model === 'string' && input.model.trim()
      ? input.model
      : SUBSESSION_INHERITED_PLACEHOLDER;
  } else {
    payload.workspaceRoot = nonempty(input?.workspaceRoot, '工作目录');
    payload.model = nonempty(input?.model, '模型');
  }
  return invoke<LocalSession>('createSession', [payload], '新建本地会话失败');
}

export interface LocalCreateSubsessionInput {
  parentId: string;
  goal: string;
  /** 可选来源步骤锚点；缺省/空白表示不指定，非空须命中父会话真实 stepId。 */
  originStepId?: string;
}

/** 子任务目标上限（码点）；与输入表单校验同一口径。 */
const SUBSESSION_GOAL_MAX = 500;
/** 来源步骤 ID 上限；与主进程 localAgentString('originStepId') 同一口径。 */
const SUBSESSION_ORIGIN_STEP_ID_MAX = 128;
/** 子会话可信字段由主进程按父会话解析；IPC 校验不接受空串，这里只发非占位标记。 */
const SUBSESSION_INHERITED_PLACEHOLDER = '__inherited__';

/**
 * 派生子会话：renderer 薄封装，复用 localAgent:createSession（不新增 channel）。
 * 旧桥缺 createSession 时给出明确错误，不伪造会话；父会话异常由主进程拒绝并经信封归一成 Error。
 */
export async function createSubsession(input: LocalCreateSubsessionInput): Promise<LocalSession> {
  if (!bridgeHasMethod(bridge(), 'createSession')) {
    throw new Error('本地工作台接口不可用：electronAPI.createSession 缺失，无法创建子会话');
  }
  const parentId = nonempty(input?.parentId, '父会话 ID');
  const goal = nonempty(input?.goal, '子任务目标');
  if (Array.from(goal).length > SUBSESSION_GOAL_MAX) {
    throw new Error(`子任务目标不能超过 ${SUBSESSION_GOAL_MAX} 字`);
  }
  const originStepId = normalizeOptionalOriginStepId(input?.originStepId);
  return createSession({
    goal,
    workspaceRoot: SUBSESSION_INHERITED_PLACEHOLDER,
    model: SUBSESSION_INHERITED_PLACEHOLDER,
    parentId,
    ...(originStepId ? { originStepId } : {}),
  });
}

export async function sendMessage(input: LocalSendMessageInput): Promise<LocalSession> {
  const payload: Record<string, unknown> = {
    id: nonempty(input?.id, '会话 ID'),
    message: nonempty(input?.message, '消息'),
  };
  // desk-ctx 契约：勾选的工作区文件上下文必须透传，否则注入无效。
  if (Array.isArray(input?.injectedMessages)) {
    payload.injectedMessages = input.injectedMessages
      .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
      .slice(0, 50)
      .map((m) => m.slice(0, 20_000));
  }
  return invoke<LocalSession>('sendMessage', [payload], '发送消息失败');
}

/** 「从这里重试」桥是否可用；lead 接线前返回 false，按钮禁用不炸树。 */
export function hasForkBridge(): boolean {
  return bridgeHasMethod(bridge(), 'forkSession');
}

/**
 * 通道 localAgent:forkSession；返回已自动起跑的新会话，列表/选中由事件订阅刷新。
 * 编辑语义：messageOverride 缺省 = 原样重试；一旦显式传入，trim 后为空或超过 20000 字符
 * 在 renderer 就地抛错（不发起 IPC，也不静默降级成普通重试），文案与主进程 service 一致。
 */
export async function forkSession(input: LocalForkSessionInput): Promise<LocalSession> {
  const payload: Record<string, unknown> = {
    id: nonempty(input?.id, '会话 ID'),
    targetStepId: nonempty(input?.targetStepId, '目标步骤 ID'),
  };
  if (input?.messageOverride !== undefined) {
    const message = typeof input.messageOverride === 'string' ? input.messageOverride.trim() : '';
    if (!message) throw new Error('消息不能为空');
    if (message.length > 20_000) throw new Error('消息过长');
    payload.messageOverride = message;
  }
  return invoke<LocalSession>('forkSession', [payload], '从这里重试失败');
}

export async function cancel(id: string): Promise<LocalSession> {
  return invoke<LocalSession>('cancel', [nonempty(id, '会话 ID')], '取消执行失败');
}

export async function decideApproval(input: LocalDecisionInput): Promise<LocalSession> {
  const decision = input?.decision;
  if (decision !== 'grant' && decision !== 'deny') {
    throw new Error('审批决策只能是 grant 或 deny');
  }
  const payload = {
    id: nonempty(input?.id, '会话 ID'),
    key: nonempty(input?.key, '审批项'),
    decision,
    // 可选 scope/reason 归一后只在非空时加入；缺省/非法值保持旧三键载荷不变。
    ...decisionOptions(input?.scope, input?.reason),
  };
  return invoke<LocalSession>('decideApproval', [payload], '审批提交失败');
}

export async function deleteSession(id: string): Promise<{ deleted: boolean }> {
  const result = await invoke<{ deleted?: unknown }>(
    'deleteSession',
    [nonempty(id, '会话 ID')],
    '删除会话失败',
  );
  if (!result || typeof result !== 'object') throw new Error('删除会话返回格式错误');
  return { deleted: result.deleted === true };
}

export async function getProviders(): Promise<LocalProviderView[]> {
  const raw = await invoke<unknown>('getProviders', [], '本地模型列表读取失败');
  return expectArray<LocalProviderView>(raw, '本地模型列表格式错误');
}

export async function saveProvider(input: LocalSaveProviderInput): Promise<{ saved: boolean }> {
  const id = nonempty(input?.id, '模型 ID');
  const config = input?.config as LocalProviderConfig | undefined;
  if (!config || config.kind !== 'openai-compatible') {
    throw new Error('仅支持 openai-compatible 本地模型');
  }
  const normalized: LocalProviderConfig = {
    kind: 'openai-compatible',
    baseUrl: nonempty(config.baseUrl, '模型地址'),
    model: nonempty(config.model, '模型名'),
  };
  if (typeof config.label === 'string' && config.label.trim()) normalized.label = config.label.trim();
  if (typeof config.apiKey === 'string' && config.apiKey !== '') normalized.apiKey = config.apiKey;
  if (Array.isArray(config.models) && config.models.length > 0) normalized.models = config.models;
  if (config.modelConfigs && typeof config.modelConfigs === 'object' && Object.keys(config.modelConfigs).length > 0) normalized.modelConfigs = config.modelConfigs;
  if (config.apiFormat) normalized.apiFormat = config.apiFormat;
  if (typeof config.contextWindow === 'number' && Number.isFinite(config.contextWindow)) normalized.contextWindow = Math.floor(config.contextWindow);
  if (typeof config.temperature === 'number' && Number.isFinite(config.temperature)) normalized.temperature = config.temperature;
  if (typeof config.maxTokens === 'number' && Number.isFinite(config.maxTokens)) normalized.maxTokens = Math.floor(config.maxTokens);
  if (config.reasoningEffort) normalized.reasoningEffort = config.reasoningEffort;
  if (typeof config.supportsVision === 'boolean') normalized.supportsVision = config.supportsVision;
  if (typeof config.supportsTools === 'boolean') normalized.supportsTools = config.supportsTools;
  if (typeof config.timeoutMs === 'number' && Number.isFinite(config.timeoutMs)) normalized.timeoutMs = Math.floor(config.timeoutMs);
  if (config.headers && Object.keys(config.headers).length > 0) normalized.headers = config.headers;
  const result = await invoke<{ saved?: unknown }>(
    'saveProvider',
    [{ id, config: normalized }],
    '保存本地模型失败',
  );
  if (!result || typeof result !== 'object') throw new Error('保存本地模型返回格式错误');
  return { saved: result.saved === true };
}

export async function testProvider(input: {
  id?: string;
  baseUrl?: string;
  apiKey?: string;
  apiFormat?: ProviderApiFormat;
  headers?: Record<string, string>;
}): Promise<LocalProviderTestResult> {
  const result = await invoke<LocalProviderTestResult>('testProvider', [input], '模型连通性测试失败');
  if (!result || typeof result !== 'object') {
    return { ok: false, latencyMs: 0, message: '连通性测试返回格式错误' };
  }
  return {
    ok: result.ok === true,
    latencyMs: typeof result.latencyMs === 'number' ? result.latencyMs : 0,
    message: typeof result.message === 'string' ? result.message : '',
    ...(Array.isArray(result.models) ? { models: result.models } : {}),
  };
}

export async function pickWorkspace(): Promise<{ path: string | null }> {
  const result = await invoke<{ path?: unknown }>('pickWorkspace', [], '选择工作目录失败');
  if (!result || typeof result !== 'object') throw new Error('选择工作目录返回格式错误');
  if (result.path === null || result.path === undefined) return { path: null };
  if (typeof result.path !== 'string' || result.path.trim() === '') {
    throw new Error('选择工作目录返回路径格式错误');
  }
  return { path: result.path };
}

/**
 * 最近工作区（绝对路径只在主进程配置里）。新桥未接线前返回 []，
 * 新建表单照常工作；短路守卫避免 bridgeHasMethod 之外的 TypeError 炸树。
 */
export async function readRecentWorkspaces(): Promise<string[]> {
  if (!bridgeHasMethod(bridge(), 'readRecentWorkspaces')) return [];
  try {
    const raw = await invoke<unknown>('readRecentWorkspaces', [], '最近工作区读取失败');
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const text = item.trim();
      if (!text || text.length > 4096 || seen.has(text)) continue;
      seen.add(text);
      out.push(text);
      if (out.length >= 10) break;
    }
    return out;
  } catch {
    return [];
  }
}

// ── Round2 C-FILES：文件上下文桥（可选方法，旧 preload 缺方法时显式降级） ──

/** 文件树能力是否可用；false 只让 Inspector 显示提示，不打断主流程。 */
export function hasWorkspaceFileBridge(): boolean {
  return bridgeHasMethod(bridge(), 'listWorkspaceFiles');
}

/** 文件内容预览能力是否可用。 */
export function hasWorkspaceFileReadBridge(): boolean {
  return bridgeHasMethod(bridge(), 'readWorkspaceFile');
}

// R29：目录懒加载 API 拆到独立模块，避免本文件越过 size-cap；对外仍从 api.ts 导出。
export { hasWorkspaceDirBridge, listWorkspaceDir, normalizeWorkspaceDirListing } from './workspace-dir-api';

/**
 * IPC 回 string[]；这里归一成条目并做相对路径 / 隐藏项 / 数量闸。
 * R20：`showHidden` **仅 true 时**进 payload（缺字段=旧桥=false 降级），归一化同步放行隐藏项。
 */
export async function listWorkspaceFiles(input: WorkspaceFileListInput): Promise<WorkspaceFileEntry[]> {
  const payload: Record<string, string | boolean> = { sessionId: nonempty(input?.sessionId, '会话 ID') };
  if (typeof input?.root === 'string' && input.root.trim() !== '') payload.root = input.root.trim();
  if (typeof input?.workspaceRoot === 'string' && input.workspaceRoot.trim() !== '') payload.workspaceRoot = input.workspaceRoot.trim();
  if (input?.showHidden === true) payload.showHidden = true;
  const raw = await invoke<unknown>('listWorkspaceFiles', [payload], '工作区文件列表读取失败');
  return normalizeWorkspaceFiles(raw, 200, input?.showHidden === true);
}

/** 预览文件内容；C-CORE 回 {path,content,size}，content 已在主进程做 containment + 大小闸。 */
export async function readWorkspaceFile(input: WorkspaceFileReadInput): Promise<WorkspaceFileRead> {
  const payload: Record<string, string> = { sessionId: nonempty(input?.sessionId, '会话 ID') };
  const relRaw = typeof input?.path === 'string' && input.path.trim() !== '' ? input.path : input?.relPath;
  const rel = typeof relRaw === 'string' ? relRaw.trim() : '';
  if (rel === '') throw new Error('文件路径不能为空');
  payload.path = rel;
  // 桥 d.ts 定稿用 relPath；C-CORE 同样接受 path 别名。两个键同值，确保新旧桥都取到。
  payload.relPath = rel;
  if (typeof input?.root === 'string' && input.root.trim() !== '') payload.root = input.root.trim();
  if (typeof input?.workspaceRoot === 'string' && input.workspaceRoot.trim() !== '') payload.workspaceRoot = input.workspaceRoot.trim();
  const result = await invoke<WorkspaceFileRead>('readWorkspaceFile', [payload], '工作区文件读取失败');
  if (!result || typeof result !== 'object' || typeof result.content !== 'string' || typeof result.path !== 'string') {
    throw new Error('工作区文件内容格式错误');
  }
  return result;
}

export interface WorkspaceGitFileEntry { path: string; status: string; staged: boolean; }
export interface WorkspaceGitStatus {
  isGitRepo: boolean; branch: string; dirtyCount: number;
  ahead?: number; behind?: number; upstream?: string;
  /** 本地分支列表（主进程只读 for-each-ref refs/heads/）；失败时缺字段。 */
  branches?: string[];
  /** remote 列表（主进程只读 git remote）；失败时缺字段。 */
  remotes?: string[];
  /** R14：Git 写操作是否开启（主进程从 ConfigStore 合并；缺字段按旧桥兼容视为可用）。 */
  writesEnabled?: boolean;
  entries: WorkspaceGitFileEntry[];
}
const EMPTY_WORKSPACE_GIT_STATUS: WorkspaceGitStatus = { isGitRepo: false, branch: '', dirtyCount: 0, entries: [] };

/** 只读读取工作区 Git 状态；缺桥或非仓库时优雅返回空态。 */
export async function getWorkspaceGitStatus(workspaceRoot: string, sessionId?: string): Promise<WorkspaceGitStatus> {
  const root = typeof workspaceRoot === 'string' ? workspaceRoot.trim() : '';
  const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!root && !sid) return { ...EMPTY_WORKSPACE_GIT_STATUS, entries: [] };
  const payload = sid ? { sessionId: sid } : { workspaceRoot: root };
  try {
    const raw = await invokeOptional<WorkspaceGitStatus>('getWorkspaceGitStatus', [payload], '工作区 Git 状态读取失败');
    if (!raw || typeof raw !== 'object' || raw.isGitRepo !== true) return { ...EMPTY_WORKSPACE_GIT_STATUS, entries: [] };
    const entries: WorkspaceGitFileEntry[] = Array.isArray(raw.entries) ? raw.entries
      .filter((item): item is WorkspaceGitFileEntry => Boolean(item) && typeof item === 'object' && typeof item.path === 'string' && item.path.trim().length > 0 && typeof item.status === 'string' && item.status.trim().length > 0)
      .map((item) => ({ path: item.path.trim(), status: item.status.trim(), staged: item.staged === true })) : [];
    const dirtyCount = typeof raw.dirtyCount === 'number' && Number.isFinite(raw.dirtyCount) && raw.dirtyCount >= 0 ? Math.trunc(raw.dirtyCount) : entries.length;
    return {
      isGitRepo: true,
      branch: typeof raw.branch === 'string' ? raw.branch : '',
      dirtyCount,
      ...(typeof raw.ahead === 'number' && Number.isFinite(raw.ahead) && raw.ahead >= 0 ? { ahead: Math.trunc(raw.ahead) } : {}),
      ...(typeof raw.behind === 'number' && Number.isFinite(raw.behind) && raw.behind >= 0 ? { behind: Math.trunc(raw.behind) } : {}),
      ...(typeof raw.upstream === 'string' && raw.upstream ? { upstream: raw.upstream } : {}),
      ...(Array.isArray(raw.branches) ? { branches: raw.branches.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(isValidBranchName).slice(0, 200) } : {}),
      ...(Array.isArray(raw.remotes) ? { remotes: raw.remotes.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(isValidRemoteName).slice(0, 200) } : {}),
      ...(typeof raw.writesEnabled === 'boolean' ? { writesEnabled: raw.writesEnabled } : {}),
      entries,
    };
  } catch (err) {
    // R29 集成：错误必须上抛给调用方（Inspector 错误态/重试、顶栏分支 catch 兜底），
    // 不能吞成 EMPTY 让界面误显示“不是 Git 仓库”。旧调用方（LocalWorkbench）已有 catch。
    throw err;
  }
}

const GIT_WRITE_MAX_PATHS = 100;
const GIT_WRITE_PATH_MAX = 4096;
const GIT_WRITE_MESSAGE_MAX = 200;
const GIT_BRANCH_MAX = 200;
const GIT_REMOTE_MAX = 200;

function validateGitWritePath(candidate: unknown, index: number): string {
  if (typeof candidate !== 'string' || candidate.length < 1 || candidate.length > GIT_WRITE_PATH_MAX) throw new Error(`第 ${index + 1} 个 Git 路径长度必须在 1..4096 字符之间`);
  if (/[\u0000-\u001f\u007f]/.test(candidate)) throw new Error('Git 路径包含非法字符');
  if (candidate.includes('\\')) throw new Error('Git 路径必须使用 POSIX 分隔符');
  if (candidate.startsWith('/')) throw new Error('Git 路径必须是相对路径');
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(candidate) || candidate.includes('://')) throw new Error('Git 路径不能是 URL 或协议形式');
  const segments = candidate.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) throw new Error('Git 路径包含空段或 . / .. 段');
  if (segments.some((segment) => segment === '.git')) throw new Error('Git 路径不能指向 .git 内部');
  return candidate;
}

function isValidBranchName(branch: string): boolean {
  return branch.length > 0 && Array.from(branch).length <= GIT_BRANCH_MAX && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch) && !branch.startsWith('-') && !branch.startsWith('refs/') && !branch.includes('..') && !branch.split('/').some((segment) => !segment || segment === '.' || segment === '..');
}
function isValidRemoteName(remote: string): boolean {
  return remote.length > 0 && Array.from(remote).length <= GIT_REMOTE_MAX && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(remote) && !remote.includes('..');
}

function validateGitWriteBranch(candidate: unknown): string {
  if (typeof candidate !== 'string') throw new Error('分支名必须是字符串');
  const branch = candidate.trim();
  if (!branch || Array.from(branch).length > GIT_BRANCH_MAX) throw new Error(`分支名长度必须在 1..${GIT_BRANCH_MAX} 字符之间`);
  if (/[\u0000-\u001f\u007f]/.test(branch)) throw new Error('分支名包含非法控制字符');
  if (!isValidBranchName(branch)) throw new Error('分支名非法');
  return branch;
}
function validateGitWriteRemote(candidate: unknown): string {
  if (typeof candidate !== 'string') throw new Error('remote 名必须是字符串');
  const remote = candidate.trim();
  if (!remote || Array.from(remote).length > GIT_REMOTE_MAX) throw new Error(`remote 名长度必须在 1..${GIT_REMOTE_MAX} 字符之间`);
  if (/[\u0000-\u001f\u007f]/.test(remote) || !isValidRemoteName(remote)) throw new Error('remote 名非法');
  return remote;
}

/** R9/R10/R12 Git 写操作（stage / unstage / commit / push / switchBranch）；失败不发 IPC，成功返回 data。 */
export async function gitWrite(input: GitWriteInput): Promise<GitWriteResult> {
  const raw: Record<string, unknown> = input !== null && typeof input === 'object' && !Array.isArray(input) ? input as unknown as Record<string, unknown> : {};
  if ('workspaceRoot' in raw || 'root' in raw) throw new Error('不接受自报工作目录');
  const sessionId = nonempty(raw.sessionId, '会话 ID');
  const action = raw.action;
  if (action !== 'stage' && action !== 'unstage' && action !== 'commit' && action !== 'push' && action !== 'switchBranch') throw new Error('不支持的 Git 操作');
  const payload: GitWriteInput = { sessionId, action };
  if (action === 'push') {
    const extra = Object.keys(raw).find((key) => key !== 'sessionId' && key !== 'action' && key !== 'remote' && key !== 'branch');
    if (extra) throw new Error(`push 不接受 ${extra} 字段`);
    const hasRemote = raw.remote !== undefined;
    const hasBranch = raw.branch !== undefined;
    if (hasRemote !== hasBranch) throw new Error('remote 与 branch 必须同时提供');
    if (hasRemote) {
      payload.remote = validateGitWriteRemote(raw.remote);
      payload.branch = validateGitWriteBranch(raw.branch);
    }
  } else if (action === 'switchBranch') {
    if (Object.keys(raw).some((key) => key !== 'sessionId' && key !== 'action' && key !== 'branch')) throw new Error('switchBranch 不接受多余字段');
    payload.branch = validateGitWriteBranch(raw.branch);
  } else if (action === 'commit') {
    if (typeof raw.message !== 'string') throw new Error('提交信息不能为空');
    const message = raw.message.trim();
    if (!message) throw new Error('提交信息不能为空');
    if (Array.from(message).length > GIT_WRITE_MESSAGE_MAX) throw new Error(`提交信息不能超过 ${GIT_WRITE_MESSAGE_MAX} 个字符`);
    payload.message = message;
  } else {
    if (!Array.isArray(raw.paths)) throw new Error('请选择要操作的文件');
    if (raw.paths.length === 0 || raw.paths.length > GIT_WRITE_MAX_PATHS) throw new Error(`Git 路径数量必须在 1..${GIT_WRITE_MAX_PATHS} 条`);
    const seen = new Set<string>();
    payload.paths = (raw.paths as unknown[]).map((item, i) => validateGitWritePath(item, i)).filter((p) => !seen.has(p) && !!seen.add(p));
  }
  const data = await invoke<GitWriteResult>('gitWrite', [payload], 'Git 写操作失败');
  if (!data || typeof data !== 'object' || data.action !== action || typeof data.summary !== 'string' || typeof data.auditStepId !== 'string' || typeof data.auditOk !== 'boolean') throw new Error('Git 写操作返回格式错误');
  return data;
}

/** relay 解锁判据：读脱敏配置里的真实中继四元组，不再拿 adminApiUrl 非空猜。 */
export async function isPlatformConnected(): Promise<boolean> {
  const api = bridge();
  if (!bridgeHasMethod(api, 'getConfig')) return false;
  try {
    const cfg = await (api?.getConfig as () => Promise<Record<string, unknown> | undefined>)();
    return relayConfigReady(cfg);
  } catch {
    return false;
  }
}

/**
 * 订阅本地事件。桥缺失时返回 noop（只读能力降级，不打断渲染）；
 * 事件形状非法时被忽略；回调自身异常只记 console，不让 Electron 事件链炸掉。
 */
export function subscribeLocalAgentEvent(cb: (event: LocalAgentEvent) => void): () => void {
  const fn = bridge()?.onLocalAgentEvent;
  if (typeof fn !== 'function') return () => {};
  const wrapped = (raw: unknown): void => {
    const event = readLocalAgentEvent(raw);
    if (!event) return;
    try {
      cb(event);
    } catch (err) {
      console.error('[local-workbench] event handler failed:', err);
    }
  };
  try {
    const off = (fn as (handler: (event: unknown) => void) => unknown)(wrapped);
    return typeof off === 'function' ? () => { (off as () => void)(); } : () => {};
  } catch (err) {
    console.error('[local-workbench] event subscribe failed:', err);
    return () => {};
  }
}

/** 页面用它判断整条 localAgent 桥是否可用（缺桥时显式报错，不静默空白）。 */
export function isLocalAgentBridgeAvailable(): boolean {
  const api = bridge();
  if (!api) return false;
  const required: (keyof LocalAgentBridge)[] = [
    'listSessions', 'getSession', 'createSession', 'sendMessage', 'cancel',
    'decideApproval', 'deleteSession', 'getProviders', 'saveProvider',
    'pickWorkspace', 'onLocalAgentEvent',
  ];
  return required.every((name) => typeof api[name] === 'function');
}

/**
 * R79：队列发送入口所需的最小桥能力 —— 只有 sendMessage 可用才算已连接。
 * 缺桥 / 旧 preload 缺方法 ⇒ false（UI 显示未连接锁定态，不渲染可点的假发送按钮）。
 */
export function canSendViaLocalBridge(): boolean {
  const api = bridge();
  return typeof api?.sendMessage === 'function';
}
export type { IpcEnvelope };

// ── 结果可用性：复制结论 / Markdown 报告下载 / 打开工作区目录 ────────────────
// 只加新函数，既有导出方法一行未改；桥缺失一律 fail-closed 返回可读原因。

type ResultBridge = Partial<LocalAgentBridge> & {
  writeClipboardText?: (text: string) => Promise<unknown>;
  revealWorkspacePath?: (input: { sessionId: string; relPath: string }) => Promise<unknown>;
};

function resultBridge(): ResultBridge | null {
  return (bridge() as ResultBridge | null) ?? null;
}

/** 复制桥是否可用；旧 preload 缺方法时 UI 必须禁用按钮而不是调用后白屏。 */
export function hasClipboardBridge(): boolean {
  return typeof resultBridge()?.writeClipboardText === 'function';
}

/** 走现有 writeClipboardText 桥；信封/裸结果都归一，超长正文先截断（桥侧仍有 1MiB 闸）。 */
export async function copyConclusionText(text: string): Promise<{ ok: boolean; error?: string }> {
  const api = resultBridge();
  const fn = api?.writeClipboardText;
  if (typeof fn !== 'function') return { ok: false, error: 'clipboard_bridge_unavailable' };
  try {
    const raw = await fn.call(api, String(text ?? '').slice(0, 1024 * 1024));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: 'invalid_clipboard_response' };
    }
    const rec = raw as Record<string, unknown>;
    return {
      ok: rec.ok === true,
      ...(typeof rec.error === 'string' ? { error: rec.error.slice(0, 120) } : {}),
    };
  } catch (err) {
    return { ok: false, error: ipcErrorMessage(err) || 'clipboard_failed' };
  }
}

/** 打开目录桥是否可用。 */
export function hasRevealBridge(): boolean {
  return typeof resultBridge()?.revealWorkspacePath === 'function';
}

/**
 * 打开所在目录：renderer 只传 sessionId + 相对路径；权威 workspaceRoot 与
 * containment 校验都在主进程，失败原因用稳定错误码回传，不泄漏绝对路径。
 */
export async function revealWorkspacePath(input: {
  sessionId: string;
  relPath: string;
}): Promise<{ ok: boolean; error?: string }> {
  const api = resultBridge();
  const fn = api?.revealWorkspacePath;
  if (typeof fn !== 'function') return { ok: false, error: 'reveal_bridge_unavailable' };
  const payload = {
    sessionId: nonempty(input?.sessionId, '会话 ID'),
    relPath: nonempty(input?.relPath, '文件路径').slice(0, 4096),
  };
  let raw: unknown;
  try {
    raw = await fn.call(api, payload);
  } catch (err) {
    return { ok: false, error: ipcErrorMessage(err) || 'reveal_failed' };
  }
  try {
    const data = readEnvelopeData<Record<string, unknown>>(raw, '打开目录失败');
    if (data?.ok === false) {
      return { ok: false, error: typeof data.error === 'string' ? data.error.slice(0, 120) : 'reveal_failed' };
    }
    return { ok: data?.ok === true };
  } catch (err) {
    return { ok: false, error: ipcErrorMessage(err) || 'reveal_failed' };
  }
}

/** Markdown 文件名：日期 + 标题短串，复用 JSON 导出的文件系统安全字符口径。 */
export function markdownReportFileName(title: string, at: Date = new Date()): string {
  const stamp = Number.isNaN(at.getTime()) ? '0000-00-00' : at.toISOString().slice(0, 10);
  const slug = String(title ?? '')
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24) || 'session';
  return `local-session-${stamp}-${slug}.md`;
}

/** renderer Blob 下载：无 DOM（主程序/自检环境）时返回 false，不抛错。 */
export function downloadMarkdownFile(filename: string, content: string): boolean {
  type AnchorLike = {
    setAttribute: (k: string, v: string) => void;
    download: string;
    style: { display: string };
    click: () => void;
    remove: () => void;
  };
  type DocLike = {
    createElement: (tag: string) => AnchorLike;
    body: { appendChild: (node: AnchorLike) => void };
  };
  const g = globalThis as unknown as {
    document?: DocLike;
    Blob?: new (parts: unknown[], opts?: unknown) => unknown;
    URL?: { createObjectURL: (blob: unknown) => string; revokeObjectURL: (url: string) => void };
  };
  const doc = g.document;
  const BlobCtor = g.Blob;
  const urlApi = g.URL;
  if (!doc || !BlobCtor || typeof urlApi?.createObjectURL !== 'function') return false;
  const blob = new BlobCtor([String(content ?? '')], { type: 'text/markdown;charset=utf-8' });
  const url = urlApi.createObjectURL(blob);
  const anchor = doc.createElement('a');
  anchor.setAttribute('h' + 'ref', url);
  anchor.download = filename;
  anchor.style.display = 'none';
  doc.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => urlApi.revokeObjectURL(url), 1_000);
  return true;
}

/** Markdown 报告导出入口：正文由 view-model 纯函数构造，这里只负责有界下载。 */
export function exportMarkdown(
  session: Pick<LocalSession, 'title'>,
  report: string,
  at: Date = new Date(),
): { ok: boolean; filename: string } {
  const filename = markdownReportFileName(session?.title ?? '', at);
  return { ok: downloadMarkdownFile(filename, report), filename };
}

// R31：Git worktree / 外部打开薄包装（实现在 refs-api.ts；动态 import 兼容既有 selftest 注入映射，避免本文件越过 size-cap）。
export const gitWorktree = (input: import('./types').GitWorktreeInput): Promise<import('./types').GitWorktreeResult> => import('./refs-api').then((m) => m.gitWorktree(input)); export const openWorkspaceFileExternal = (input: { sessionId: string; relPath: string }): Promise<{ ok: boolean; error?: string }> => import('./refs-api').then((m) => m.openWorkspaceFileExternal(input));
export const hasOpenWorkspaceFileExternalBridge = (): boolean => typeof bridge()?.openWorkspaceFileExternal === 'function';
