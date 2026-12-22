/**
 * L-BRIDGE：本地 Agent 工作台 ipcMain 注册（契约 §2 全 10 通道 + 单向事件）。
 *
 * 为什么独立成文件：`ipc-handlers.ts` 是 size-caps 基线里「只减不增」的巨型文件，
 * 把 localAgent 的辅助函数 + 10 个 handler 塞进去会让非注释行/最长函数体越界。
 * 这里收拢全部本地 agent 通道，由 `registerIpcHandlers()` 调一行接入。
 *
 * 安全纪律：
 *  - 主进程是唯一能拿完整 workspaceRoot / apiKey 的地方；返回 renderer 前由
 *    preload 再做字段白名单投影，这里只保证错误信息不携带凭据/绝对路径。
 *  - 错误文案一旦命中敏感模式即回落稳定错误码，绝不赌脱敏残留。
 *  - SEC-IPC-SENDER（2026-12-07 主进程安全审计）：本模块的 28 个
 *    `localAgent:*` 通道**必须**注册在 `ipc-handlers.ts` 的
 *    `createGuardedIpcMain` 产物上。此前这里直接 `import { ipcMain } from
 *    'electron'`，全部绕过 sender URL / 主 frame 白名单（能力面含任意
 *    workspace 文件读、`shell.openPath`、provider 凭据写），是唯一的
 *    raw ipcMain 注册模块。故签名强制接收 `GuardedIpcMain`，禁止再从
 *    electron 导入 ipcMain；`ipc-sender-guard.selftest.ts` 有源码锚点反证。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app, dialog, BrowserWindow, shell } from 'electron';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import log from '../logger';
import { shouldEmitLocalSessionAttention } from '../notifier';
import { localAgentService } from './service';
import { revertChangeFragment } from './revert';
import { GitWriteError, gitWriteFromIpc } from './git-write';
import { connectionService } from './connection';
import {
  listWorkspaceFiles, listWorkspaceDir, readWorkspaceFile, readWorkspaceGitDiff,
  readWorkspaceGitStatus, withGitWriteEnabled, type WorkspaceDirListing, type WorkspaceFileList,
} from './workspace';
import {
  collectTrustedWorkspaceRoots, createFileWorkspaceTrustRegistry,
  resolveCreateSessionWorkspaceRootFromSources, resolveIpcWorkspaceRootFromSources,
  type TrustedWorkspaceRootSources, type WorkspaceTrustRegistry,
} from './workspace-root-policy';
import { createSettingsResourcesService, decodeWorkspaceTarget, isSettingsResourceKind, type SettingsBridgeEnvelope, type SettingsResourcesService } from './settings-resources';
import { probeLocalProviders, testLocalProvider } from './provider';
import { ConfigStore } from '../config-store';
import { activeTerminalCount, createTerminalSession, killTerminal, onTerminalData, resizeTerminal, writeTerminal } from './terminal-pty';
import { parseTerminalSessionId } from './terminal-session-id';
import { WORKSPACE_FILE_CHANGE_CHANNEL, WorkspaceFileWatcher } from './workspace-file-watcher';
import { SESSION_PERMISSION_MODES, type SessionPermissionMode, type TerminalSessionResult } from './types';
import { registerR31IpcHandlers } from './r31-ipc';

type LocalAgentResponse<T> = { ok: true; data: T } | { ok: false; error: string };
type LocalAgentProviderConfigLike = {
  kind: 'openai-compatible';
  label?: string;
  baseUrl: string;
  apiKey?: string;
  model: string;
  models?: string[];
  modelConfigs?: Record<string, {
    contextWindow?: number;
    maxTokens?: number;
    temperature?: number;
    reasoningEffort?: string;
    thinkingBudget?: number;
    supportsVision?: boolean;
    supportsTools?: boolean;
    supportsJsonSchema?: boolean;
    supportsWebSearch?: boolean;
  }>;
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

/**
 * R5/R6：本地会话待审批 / 成功 / 失败事件（ipc 事件桥 → notifier 的注入面）。
 * 回调注入而非直接 import index.ts：index.ts 已经 import 本模块注册 IPC，
 * 反向依赖会形成循环；notifier 单例只由 index.ts 注入一次。
 */
export type LocalSessionAttentionEvent = {
  sessionId: string;
  status: 'waiting_approval' | 'succeeded' | 'failed';
  title: string;
  goal: string;
  /** failed 事件的原始失败原因；通知层负责清洗、截断与路径/凭据过滤。 */
  error?: string;
};

let attentionHandler: ((e: LocalSessionAttentionEvent) => void) | null = null;

/**
 * R26-B 旁路哨：按「已过 IPC 白名单的 root」建立一次 fs.watch，切会话即退订旧柄。
 * 跨桥只发 {sessionId}；root / 文件名从不进入 webContents.send 的 payload。
 */
let workspaceFileWatcher: WorkspaceFileWatcher | null = null;

function ensureWorkspaceFileWatcher(sessionId: string, root: string): void {
  if (!workspaceFileWatcher) {
    workspaceFileWatcher = new WorkspaceFileWatcher({
      onChange: (event) => {
        for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(WORKSPACE_FILE_CHANGE_CHANNEL, event);
      },
      watchImpl: (dir, onEvent, onError) => {
        let handle: fs.FSWatcher;
        try { handle = fs.watch(dir, { recursive: true }, onEvent); }
        catch {
          // 平台不支持 recursive（如旧 Linux）时退回根级监听，仍是纯旁路信号。
          handle = fs.watch(dir, onEvent);
        }
        handle.on('error', onError);
        return handle;
      },
    });
  }
  workspaceFileWatcher.start(sessionId, root);
}

/** 注入待审批通知回调（index.ts 接线到 notifier.notifyLocalSessionAttention）。 */
export function setLocalSessionAttentionHandler(
  handler: ((e: LocalSessionAttentionEvent) => void) | null,
): void {
  attentionHandler = handler;
}

/**
 * 各会话最近一次见到的状态：只在「进入 waiting_approval / succeeded / failed」那一次
 * 事件触发。同状态重复事件（runner 每次 persist 都会广播）不重复提醒；
 * 离开后再次进入（同一会话的下一轮审批 / 重试后再终态）会重新提醒。
 */
const lastSessionStatus = new Map<string, string>();

let localAgentEventsBridged = false;

function bridgeLocalAgentEvents(): void {
  if (localAgentEventsBridged) return;
  localAgentEventsBridged = true;
  localAgentService.subscribe((event) => {
    const nextStatus = event.session.status;
    const previousStatus = lastSessionStatus.get(event.sessionId);
    lastSessionStatus.set(event.sessionId, nextStatus);
    if (
      attentionHandler
      && (nextStatus === 'waiting_approval' || nextStatus === 'succeeded' || nextStatus === 'failed')
      && shouldEmitLocalSessionAttention(previousStatus, nextStatus)
    ) {
      attentionHandler({
        sessionId: event.sessionId,
        status: nextStatus,
        title: event.session.title,
        goal: event.session.goal,
        ...(nextStatus === 'failed'
          ? { error: event.session.error ?? event.session.lastFailure?.hint }
          : {}),
      });
    }
    const payload = { sessionId: event.sessionId, type: event.type, session: event.session };
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('localAgent:event', payload);
    }
  });
}

let terminalEventsBridged = false;

/** 终端输出单向广播到所有工作台窗口；只含 sessionId + 有界文本。 */
function bridgeTerminalEvents(): void {
  if (terminalEventsBridged) return;
  terminalEventsBridged = true;
  onTerminalData((payload) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('localAgent:terminalData', payload);
    }
  });
}

function localAgentErrorText(error: unknown): string {
  const raw = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  if (!raw) return 'local_agent_failed';
  const redacted = raw
    .replace(/(api[_-]?key|token|secret|password|authorization|credential|path|file|workspace|cwd)\s*[:=]?\s*[^\s,;}]+/gi, '$1=[redacted]')
    .replace(/(sk-|ghp_|github_pat_|eyJ)[A-Za-z0-9._~+/=-]{8,}/gi, '[redacted]')
    .split(/(\s+)/)
    .map((part) => (
      part.startsWith('/') ||
      (part.length >= 3 && part[1] === ':' && (part[2] === '/' || part[2] === '\\'))
        ? '[path]'
        : part
    ))
    .join('');
  return redacted === raw ? redacted.slice(0, 240) : 'local_agent_failed';
}

function localAgentString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024 * 1024) {
    throw new Error(`invalid ${field}`);
  }
  return value;
}

function localAgentRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid input');
  }
  return value as Record<string, unknown>;
}

export interface IpcWorkspaceRootDeps extends TrustedWorkspaceRootSources {
  getSession: (id: string) => Promise<{ workspaceRoot?: string } | null>;
}

let workspaceTrustRegistryCache: WorkspaceTrustRegistry | null = null;

/**
 * R30 信任登记簿：只由主进程 pick/createSession 过闸后写入；生产路径在
 * `<userData>/local-agent/trusted-roots.json`，读取失败按空表（fail-closed）。
 */
function workspaceTrustRegistry(): WorkspaceTrustRegistry {
  return workspaceTrustRegistryCache ??= createFileWorkspaceTrustRegistry(
    path.join(app.getPath('userData'), 'local-agent', 'trusted-roots.json'),
    (message) => log.warn(message),
  );
}

function resolveRootDeps(deps?: Partial<IpcWorkspaceRootDeps>): IpcWorkspaceRootDeps {
  return {
    getSession: deps?.getSession ?? ((id: string) => localAgentService.getSession(id)),
    getRecentWorkspaces: deps?.getRecentWorkspaces ?? (() => {
      const recent = recentWorkspaceStore()?.getRecentWorkspaces() ?? [];
      return lastPickedWorkspace ? [lastPickedWorkspace, ...recent] : recent;
    }),
    getTrustedSessionRoots: deps?.getTrustedSessionRoots ?? (() => workspaceTrustRegistry().read()),
  };
}

/**
 * workspaceRoot 解析：优先会话记录（权威），renderer 可传 root/workspaceRoot
 * 但必须 resolve 后一致；**无论有无 sessionId 都必须命中可信 root 白名单**
 * （ConfigStore.recentWorkspaces / 本次 pickWorkspace / 已登记的会话 root）。
 * 存量会话里未经登记的 workspaceRoot 一律拒绝，不能自证信任。
 *
 * P2-B（2026-12-07 主进程安全审计）：旧实现无 sessionId 时直接返回 renderer
 * 传入的任意绝对路径，配合 workspace.ts 的调用方自选 root containment，
 * `{workspaceRoot:'/', path:'etc/passwd'}` 可读任意 ≤64KB 文件。
 *
 * `deps` 仅 selftest 注入替身；生产调用不传，走真实 ConfigStore / service。
 */
export async function resolveIpcWorkspaceRoot(value: unknown, deps?: Partial<IpcWorkspaceRootDeps>): Promise<string> {
  return resolveIpcWorkspaceRootFromSources(value, resolveRootDeps(deps));
}

/**
 * R30 createSession 真源：renderer 自报 root 只能命中可信 root；
 * 子会话（parentId）继承父会话 root，父会话本身也必须过同一信任闸。
 * 任一失败都抛可读错误，由 localAgentCall 包成 {ok:false,error}。
 */
export async function resolveCreateSessionWorkspaceRootFromIpc(value: unknown, deps?: Partial<IpcWorkspaceRootDeps>): Promise<string> {
  return resolveCreateSessionWorkspaceRootFromSources(value, resolveRootDeps(deps));
}

/**
 * `localAgent:listWorkspaceFiles` 的主进程真源（handler 与 selftest 共用）。
 *
 * R20：只有对象输入里的**严格布尔** `showHidden === true` 才放行隐藏项；字符串
 * 旧输入、缺字段、`'true'`/`1` 等非布尔值一律按 false，保证旧调用行为不变。
 */
export async function listWorkspaceFilesFromIpc(
  input: unknown,
  deps?: Partial<IpcWorkspaceRootDeps>,
): Promise<WorkspaceFileList> {
  const root = await resolveIpcWorkspaceRoot(input, deps);
  const record = input !== null && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown>
    : null;
  return listWorkspaceFiles(root, undefined, record?.showHidden === true);
}

/**
 * R29 `localAgent:listWorkspaceDir` 主进程真源：sessionId 必填，relDir 只接受字符串
 * （缺省/空串 = 根目录）；showHidden 只有严格布尔 true 才放行隐藏项。root 仍走
 * resolveIpcWorkspaceRoot 的会话权威 + 可信白名单 + 系统目录拒绝。
 */
export async function listWorkspaceDirFromIpc(
  input: unknown,
  deps?: Partial<IpcWorkspaceRootDeps>,
): Promise<WorkspaceDirListing> {
  const value = localAgentRecord(input);
  localAgentString(value.sessionId, 'sessionId');
  if (value.relDir !== undefined && typeof value.relDir !== 'string') {
    throw new Error('invalid relative directory');
  }
  const root = await resolveIpcWorkspaceRoot(value, deps);
  return listWorkspaceDir(root, value.relDir ?? '', undefined, value.showHidden === true);
}

/**
 * 终端创建的主进程真源：先解析 full id，再用 base sessionId 走既有归属校验；
 * PTY 注册表仍用 full id。非法 suffix 映射为既有 `invalid sessionId` 文案。
 * `deps` 仅 selftest 注入替身，生产注册不传。
 */
export async function createTerminalSessionFromIpc(
  input: unknown,
  deps?: Partial<IpcWorkspaceRootDeps>,
): Promise<TerminalSessionResult> {
  const value = localAgentRecord(input);
  const fullId = localAgentString(value.sessionId, 'sessionId');
  const parsed = parseTerminalSessionId(fullId);
  if (!parsed) throw new Error('invalid sessionId');
  const workspaceRoot = await resolveIpcWorkspaceRoot({
    sessionId: parsed.baseSessionId,
    workspaceRoot: value.workspaceRoot,
  }, deps);
  return createTerminalSession({ sessionId: parsed.terminalId, workspaceRoot });
}

function localAgentStringList(
  value: unknown,
  field: string,
  maxItems = 50,
  maxLength = 20_000,
): string[] {
  if (!Array.isArray(value)) throw new Error(`invalid ${field}`);
  return value.slice(0, maxItems).map((item) => localAgentString(item, field).slice(0, maxLength));
}

function localAgentProviderConfig(value: unknown): LocalAgentProviderConfigLike {
  const cfg = localAgentRecord(value);
  const config: LocalAgentProviderConfigLike = {
    kind: 'openai-compatible',
    baseUrl: localAgentString(cfg.baseUrl, 'baseUrl'),
    model: localAgentString(cfg.model, 'model'),
  };
  if (typeof cfg.label === 'string' && cfg.label.trim()) config.label = cfg.label.trim().slice(0, 128);
  if (typeof cfg.apiKey === 'string' && cfg.apiKey.length <= 4096) config.apiKey = cfg.apiKey;
  if (Array.isArray(cfg.models)) {
    config.models = cfg.models
      .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
      .map((m) => m.trim().slice(0, 200))
      .slice(0, 64);
  }
  if (cfg.apiFormat === 'openai-completions' || cfg.apiFormat === 'openai-responses' || cfg.apiFormat === 'anthropic-messages') {
    config.apiFormat = cfg.apiFormat;
  }
  if (typeof cfg.contextWindow === 'number' && Number.isFinite(cfg.contextWindow)) config.contextWindow = cfg.contextWindow;
  if (typeof cfg.temperature === 'number' && Number.isFinite(cfg.temperature)) config.temperature = cfg.temperature;
  if (typeof cfg.maxTokens === 'number' && Number.isFinite(cfg.maxTokens)) config.maxTokens = cfg.maxTokens;
  if (cfg.modelConfigs && typeof cfg.modelConfigs === 'object' && !Array.isArray(cfg.modelConfigs)) {
    const out: NonNullable<LocalAgentProviderConfigLike['modelConfigs']> = {};
    for (const [mId, raw] of Object.entries(cfg.modelConfigs as Record<string, unknown>)) {
      if (!mId.trim() || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const item = raw as Record<string, unknown>;
      out[mId.trim().slice(0, 200)] = {
        ...(typeof item.contextWindow === 'number' && Number.isFinite(item.contextWindow) ? { contextWindow: item.contextWindow } : {}),
        ...(typeof item.maxTokens === 'number' && Number.isFinite(item.maxTokens) ? { maxTokens: item.maxTokens } : {}),
        ...(typeof item.temperature === 'number' && Number.isFinite(item.temperature) ? { temperature: item.temperature } : {}),
        ...(typeof item.reasoningEffort === 'string' && item.reasoningEffort.trim() ? { reasoningEffort: item.reasoningEffort.trim().slice(0, 32) } : {}),
        ...(typeof item.thinkingBudget === 'number' && Number.isFinite(item.thinkingBudget) ? { thinkingBudget: item.thinkingBudget } : {}),
        ...(typeof item.supportsVision === 'boolean' ? { supportsVision: item.supportsVision } : {}),
        ...(typeof item.supportsTools === 'boolean' ? { supportsTools: item.supportsTools } : {}),
        ...(typeof item.supportsJsonSchema === 'boolean' ? { supportsJsonSchema: item.supportsJsonSchema } : {}),
        ...(typeof item.supportsWebSearch === 'boolean' ? { supportsWebSearch: item.supportsWebSearch } : {}),
      };
    }
    if (Object.keys(out).length > 0) config.modelConfigs = out;
  }
  if (typeof cfg.reasoningEffort === 'string' && cfg.reasoningEffort.trim()) {
    config.reasoningEffort = cfg.reasoningEffort.trim().slice(0, 32);
  }
  if (typeof cfg.supportsVision === 'boolean') config.supportsVision = cfg.supportsVision;
  if (typeof cfg.supportsTools === 'boolean') config.supportsTools = cfg.supportsTools;
  if (typeof cfg.timeoutMs === 'number' && Number.isFinite(cfg.timeoutMs)) config.timeoutMs = cfg.timeoutMs;
  if (cfg.headers && typeof cfg.headers === 'object' && !Array.isArray(cfg.headers)) {
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(cfg.headers as Record<string, unknown>)) {
      if (typeof v === 'string' && k.trim() && v.trim()) clean[k.trim().slice(0, 128)] = v.trim().slice(0, 1024);
    }
    if (Object.keys(clean).length > 0) config.headers = clean;
  }
  return config;
}

// ── 结果可用性：打开工作区文件所在目录（fail-closed containment）────────────
export type RevealTargetResult =
  | { ok: true; target: string; dir: string }
  | { ok: false; error: string };

function revealRelativePath(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 4096) return '';
  if (/[\u0000-\u001f\u007f-\u009f]/.test(raw)) return '';
  const value = raw.trim().replace(/\\/g, '/');
  if (value.startsWith('/') || value.startsWith('//') || path.isAbsolute(value) || path.win32.isAbsolute(value)) return '';
  const segments = value.split('/').filter((s) => s.length > 0);
  if (segments.length === 0 || segments.some((s) => s === '.' || s === '..' || s.startsWith('.'))) return '';
  return segments.join('/');
}

function isContained(root: string, target: string): boolean {
  return target === root || target.startsWith(root + path.sep);
}

/**
 * 纯函数：renderer 只给相对路径，workspaceRoot 取会话记录；
 * 形状闸 → 逐段 lstat 拒符号链接 → resolve containment → realpath 二次 containment。
 * 任一失败即返回稳定错误码，绝不把绝对路径交给 renderer。
 */
export function resolveRevealTarget(workspaceRoot: unknown, relPath: unknown): RevealTargetResult {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) return { ok: false, error: 'invalid_workspace' };
  const rel = revealRelativePath(relPath);
  if (!rel) return { ok: false, error: 'invalid_relative_path' };
  const base = path.resolve(workspaceRoot.trim());
  let stat: fs.Stats;
  try {
    stat = fs.statSync(base);
  } catch {
    return { ok: false, error: 'workspace_missing' };
  }
  if (!stat.isDirectory()) return { ok: false, error: 'invalid_workspace' };
  let cursor = base;
  for (const segment of rel.split('/')) {
    cursor = path.join(cursor, segment);
    let entry: fs.Stats;
    try {
      entry = fs.lstatSync(cursor);
    } catch {
      return { ok: false, error: 'file_not_found' };
    }
    if (entry.isSymbolicLink()) return { ok: false, error: 'symlink_not_allowed' };
  }
  const target = path.resolve(base, rel);
  const dir = path.dirname(target);
  if (!isContained(base, target) || !isContained(base, dir)) return { ok: false, error: 'outside_workspace' };
  let realBase: string;
  let realTarget: string;
  let realDir: string;
  try {
    realBase = fs.realpathSync(base);
    realTarget = fs.realpathSync(target);
    realDir = fs.realpathSync(dir);
  } catch {
    return { ok: false, error: 'file_not_found' };
  }
  if (!isContained(realBase, realTarget) || !isContained(realBase, realDir)) {
    return { ok: false, error: 'outside_workspace' };
  }
  return { ok: true, target, dir };
}

async function localAgentCall<T>(
  channel: string,
  fn: () => Promise<T> | T,
): Promise<LocalAgentResponse<T>> {
  try {
    // 惰性订阅：首次用到 localAgent 能力时才实例化 service/ConfigStore，
    // 订阅先于 fn，首轮事件不丢。
    bridgeLocalAgentEvents();
    return { ok: true, data: await fn() };
  } catch (error) {
    const message = localAgentErrorText(error);
    log.warn(`localAgent:${channel} failed: ${message}`);
    return { ok: false, error: message };
  }
}

/**
 * 最近工作区落盘访问器：惰性构造并缓存单个 ConfigStore，保证读/写同一实例；
 * 失败时返回 null（pickWorkspace 仍需成功，配置故障不阻断选目录）。
 */
type RecentWorkspaceStore = {
  getRecentWorkspaces: () => string[];
  touchRecentWorkspace: (picked: string) => string[];
  removeRecentWorkspace: (picked: string) => string[];
  getGitWriteEnabled?: () => boolean;
};
let recentWorkspaceStoreCache: RecentWorkspaceStore | null = null;
let recentWorkspaceStoreResolved = false;
/** 本次进程内 pickWorkspace 的结果：即使 ConfigStore 落盘失败，也属于可信来源。 */
let lastPickedWorkspace = '';

function recentWorkspaceStore(): RecentWorkspaceStore | null {
  if (recentWorkspaceStoreResolved) return recentWorkspaceStoreCache;
  recentWorkspaceStoreResolved = true;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('../config-store') as typeof import('../config-store');
    recentWorkspaceStoreCache = new mod.ConfigStore() as unknown as RecentWorkspaceStore;
  } catch {
    recentWorkspaceStoreCache = null;
  }
  return recentWorkspaceStoreCache;
}

/**
 * R14：Git 写操作总开关。生产从 ConfigStore 读（缺失/非布尔按 true）；
 * ConfigStore 故障也不阻断状态读取（按默认 true，保持既有行为）。
 * 读失败/缺字段按 true 归一，只有显式 false 才关闭。
 */
export function readGitWriteEnabled(read: () => unknown): boolean {
  try {
    return read() !== false;
  } catch {
    return true;
  }
}

function isGitWriteEnabled(): boolean {
  return readGitWriteEnabled(() => {
    const store = recentWorkspaceStore();
    return typeof store?.getGitWriteEnabled === 'function' ? store.getGitWriteEnabled() : undefined;
  });
}

/**
 * S9-BRIDGE：设置资源服务（惰性构造；user 根复用 ConfigStore 的 userData）。
 * workspace target 每次都过既有 resolveIpcWorkspaceRoot 信任闸——renderer
 * 伪造的 ws-<base64url> 只会解析到 null，拿不到任何目录。
 */
let settingsResourcesCache: SettingsResourcesService | null = null;
let settingsResourcesResolved = false;

function settingsResources(): SettingsResourcesService | null {
  if (settingsResourcesResolved) return settingsResourcesCache;
  settingsResourcesResolved = true;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('../config-store') as typeof import('../config-store');
    settingsResourcesCache = createSettingsResourcesService({
      userRoot: path.dirname(mod.ConfigStore.configFilePath()),
      resolveWorkspaceRoot: async (targetId) => {
        const root = decodeWorkspaceTarget(targetId);
        if (!root) return null;
        try {
          return await resolveIpcWorkspaceRoot({ workspaceRoot: root });
        } catch {
          return null;
        }
      },
    });
  } catch {
    settingsResourcesCache = null;
  }
  return settingsResourcesCache;
}

/** S9-BRIDGE：固定错误码信封；异常文本（可能含路径）只进日志、绝不回 renderer。 */
async function settingsCall<T>(
  channel: string,
  fn: () => Promise<SettingsBridgeEnvelope<T>>,
): Promise<SettingsBridgeEnvelope<T>> {
  try {
    return await fn();
  } catch {
    log.warn(`settings:${channel} failed`);
    return { ok: false, error: 'settings_failed' };
  }
}

/**
 * S9-BRIDGE：设置资源通道独立注册段。独立成函数是为了不让
 * registerLocalAgentIpcHandlers 的函数体越过 size-caps 基线（与
 * acf-console/ipc.ts、personal-node/ipc.ts 同样的拆分纪律）。
 */
function registerSettingsIpcHandlers(ipcMain: GuardedIpcMain): void {
  ipcMain.handle('settings:listTargets', () =>
    settingsCall('listTargets', async () => {
      const trusted = await collectTrustedWorkspaceRoots({
        getRecentWorkspaces: () => recentWorkspaceStore()?.getRecentWorkspaces() ?? [],
        getTrustedSessionRoots: () => workspaceTrustRegistry().read(),
      });
      const service = settingsResources();
      return service
        ? service.listTargets(trusted)
        : { ok: false as const, error: 'settings_unavailable' };
    }),
  );

  ipcMain.handle('settings:list', (_event, kind: unknown, target?: unknown) => {
    if (!isSettingsResourceKind(kind)) return { ok: false as const, error: 'invalid_resource_kind' };
    return settingsCall('list', async () => {
      const service = settingsResources();
      return service
        ? service.list(kind, target)
        : { ok: false as const, error: 'settings_unavailable' };
    });
  });

  ipcMain.handle('settings:save', (_event, kind: unknown, payload: unknown, target?: unknown) => {
    if (!isSettingsResourceKind(kind)) return { ok: false as const, error: 'invalid_resource_kind' };
    return settingsCall('save', async () => {
      const service = settingsResources();
      return service
        ? service.save(kind, payload, target)
        : { ok: false as const, error: 'settings_unavailable' };
    });
  });

  ipcMain.handle('settings:delete', (_event, kind: unknown, id: unknown, target?: unknown) => {
    if (!isSettingsResourceKind(kind)) return { ok: false as const, error: 'invalid_resource_kind' };
    return settingsCall('delete', async () => {
      const service = settingsResources();
      return service
        ? service.remove(kind, id, target)
        : { ok: false as const, error: 'settings_unavailable' };
    });
  });

  ipcMain.handle('settings:setEnabled', (
    _event, kind: unknown, id: unknown, enabled: unknown, target?: unknown,
  ) => {
    if (!isSettingsResourceKind(kind)) return { ok: false as const, error: 'invalid_resource_kind' };
    return settingsCall('setEnabled', async () => {
      const service = settingsResources();
      return service
        ? service.setEnabled(kind, id, enabled, target)
        : { ok: false as const, error: 'settings_unavailable' };
    });
  });

  ipcMain.handle('settings:listHookTrust', (_event, target: unknown) =>
    settingsCall('listHookTrust', async () => {
      const service = settingsResources();
      return service
        ? service.listHookTrust(target)
        : { ok: false as const, error: 'settings_unavailable' };
    }),
  );

  ipcMain.handle('settings:setHookTrust', (
    _event, target: unknown, id: unknown, trusted: unknown,
  ) =>
    settingsCall('setHookTrust', async () => {
      const service = settingsResources();
      return service
        ? service.setHookTrust(target, id, trusted)
        : { ok: false as const, error: 'settings_unavailable' };
    }),
  );

}

/**
 * R9：Git 写操作。信任根只能由 resolveIpcWorkspaceRoot({sessionId}) 取；
 * 输入不接受 renderer 自报 root，校验/containment/git/审计全在 git-write.ts。
 */
function registerGitWriteIpcHandler(ipcMain: GuardedIpcMain): void {
  ipcMain.handle('localAgent:gitWrite', async (_event, input: unknown) => {
    // 与 localAgentCall 同构：惰性订阅 + {ok,error} 信封。Git 写错误已按
    // <workspace> / 凭据 / 绝对路径脱敏并截断，这里直接回传，不再套通用脱敏
    // （通用脱敏会把 `<workspace>` 误判成 workspace 字段而降级为 local_agent_failed）。
    bridgeLocalAgentEvents();
    try {
      return {
        ok: true as const,
        data: await gitWriteFromIpc(input, {
          resolveWorkspaceRoot: (sessionId) => resolveIpcWorkspaceRoot({ sessionId }),
          recordAudit: (sessionId, audit) => localAgentService.recordGitWriteAudit(sessionId, audit),
          isWriteEnabled: () => isGitWriteEnabled(),
          log: (message) => log.warn(`localAgent:gitWrite ${message}`),
        }),
      };
    } catch (error) {
      const message = error instanceof GitWriteError ? error.clientMessage : localAgentErrorText(error);
      log.warn(`localAgent:gitWrite failed: ${message}`);
      return { ok: false as const, error: message };
    }
  });
}

function registerSessionIpcHandlers(
  ipcMain: GuardedIpcMain,
  deps?: Partial<IpcWorkspaceRootDeps>,
): void {
  ipcMain.handle('localAgent:listSessions', () => localAgentCall('listSessions', () => localAgentService.listSessions()));

  // 只读正文检索：脏 query 直接回空命中，不把异常文本带回 renderer。
  ipcMain.handle('localAgent:searchSessions', (_event, raw: unknown) => {
    const query = typeof raw === 'string' ? raw.trim() : '';
    if (!query || Array.from(query).length > 200) {
      return Promise.resolve({ ok: true as const, data: [] });
    }
    return localAgentCall('searchSessions', () => localAgentService.searchSessions(query));
  });

  ipcMain.handle('localAgent:listSessionsWithDeleted', (_event, includeDeleted: unknown) =>
    localAgentCall('listSessionsWithDeleted', () =>
      localAgentService.listSessions({ includeDeleted: includeDeleted === true }),
    ),
  );

  ipcMain.handle('localAgent:getSession', (_event, id: unknown) => localAgentCall('getSession', () => localAgentService.getSession(localAgentString(id, 'id'))));

  ipcMain.handle('localAgent:createSession', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    return localAgentCall('createSession', async () => {
      const parentId = typeof value.parentId === 'string' ? localAgentString(value.parentId, 'parentId') : '';
      if (value.originStepId !== undefined && value.originStepId !== null && typeof value.originStepId !== 'string') {
        throw new Error(parentId ? '来源步骤不存在' : 'invalid_input');
      }
      // 信任闸：renderer 自报 root 必须命中 pick/recent/已登记会话 root，否则拒绝。
      const workspaceRoot = await resolveCreateSessionWorkspaceRootFromIpc(value, deps);
      const session = await localAgentService.createSession({
        goal: localAgentString(value.goal, 'goal'),
        workspaceRoot,
        model: localAgentString(value.model, 'model'),
        ...(parentId ? { parentId } : {}),
        ...(typeof value.originStepId === 'string' ? { originStepId: value.originStepId } : {}),
      });
      // 过了闸的 root 才登记；登记失败不回滚会话，但下次启动会重新要求用户 pick。
      workspaceTrustRegistry().remember(workspaceRoot);
      return session;
    });
  });

  ipcMain.handle('localAgent:sendMessage', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    return localAgentCall('sendMessage', () =>
      localAgentService.sendMessage({
        id: localAgentString(value.id, 'id'),
        message: localAgentString(value.message, 'message'),
        ...(value.injectedMessages !== undefined
          ? { injectedMessages: localAgentStringList(value.injectedMessages, 'injectedMessages') }
          : {}),
      }),
    );
  });

  ipcMain.handle('localAgent:cancel', (_event, id: unknown) => localAgentCall('cancel', () => localAgentService.cancel(localAgentString(id, 'id'))));

  ipcMain.handle('localAgent:decideApproval', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    const decision = value.decision === 'grant' || value.decision === 'deny' ? value.decision : 'deny';
    const scope = value.scope === 'once' || value.scope === 'session' || value.scope === 'workspace'
      ? value.scope
      : undefined;
    return localAgentCall('decideApproval', () =>
      localAgentService.decideApproval({
        id: localAgentString(value.id, 'id'),
        key: localAgentString(value.key, 'key'),
        decision,
        ...(scope ? { scope } : {}),
        ...(typeof value.reason === 'string' ? { reason: value.reason.slice(0, 2_000) } : {}),
      }),
    );
  });

  ipcMain.handle('localAgent:deleteSession', (_event, id: unknown) =>
    localAgentCall('deleteSession', () => localAgentService.deleteSession(localAgentString(id, 'id'))),
  );

  // 会话生命周期：重命名 / 权限模式 / 软删 / 恢复 / 彻底删除 / 导出备份。
  ipcMain.handle('localAgent:renameSession', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    return localAgentCall('renameSession', () =>
      localAgentService.renameSession(localAgentString(value.id, 'id'), localAgentString(value.title, 'title').slice(0, 200)),
    );
  });
  ipcMain.handle('localAgent:setPermissionMode', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    const permissionMode = typeof value.permissionMode === 'string'
      && (SESSION_PERMISSION_MODES as readonly string[]).includes(value.permissionMode)
      ? (value.permissionMode as SessionPermissionMode)
      : null;
    if (!permissionMode) return { ok: false as const, error: 'invalid_input' };
    return localAgentCall('setPermissionMode', () =>
      localAgentService.setPermissionMode({
        id: localAgentString(value.id, 'id'),
        permissionMode,
      }),
    );
  });
  ipcMain.handle('localAgent:setSessionThoughtLevel', (_event, input: unknown) => {
    const value = localAgentRecord(input); const raw = value.thoughtLevel;
    if (raw !== undefined && (typeof raw !== 'string' || raw.length > 32)) return { ok: false as const, error: 'invalid_input' };
    return localAgentCall('setSessionThoughtLevel', () => localAgentService.setSessionThoughtLevel(localAgentString(value.id, 'id'), raw));
  });
  ipcMain.handle('localAgent:markSessionRead', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    const marker = value.onlyAt === null || value.onlyAt === undefined
      ? null
      : localAgentString(value.onlyAt, 'onlyAt').slice(0, 64);
    return localAgentCall('markSessionRead', () =>
      localAgentService.markSessionRead(localAgentString(value.id, 'id'), marker),
    );
  });
  ipcMain.handle('localAgent:setSessionPinned', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    return localAgentCall('setSessionPinned', () =>
      localAgentService.setSessionPinned(localAgentString(value.id, 'id'), value.pinned === true),
    );
  });
  ipcMain.handle('localAgent:setSessionArchived', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    return localAgentCall('setSessionArchived', () =>
      localAgentService.setSessionArchived(localAgentString(value.id, 'id'), value.archived === true),
    );
  });
  ipcMain.handle('localAgent:setSessionGroup', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    const groupId = value.groupId === null || value.groupId === undefined
      ? null
      : localAgentString(value.groupId, 'groupId').trim().slice(0, 128) || null;
    return localAgentCall('setSessionGroup', () =>
      localAgentService.setSessionGroup(localAgentString(value.id, 'id'), groupId),
    );
  });
  ipcMain.handle('localAgent:reorderSession', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    const beforeId = value.beforeId === null || value.beforeId === undefined
      ? null
      : localAgentString(value.beforeId, 'beforeId');
    return localAgentCall('reorderSession', () =>
      localAgentService.reorderSession(localAgentString(value.id, 'id'), beforeId),
    );
  });
  ipcMain.handle('localAgent:softDeleteSession', (_event, id: unknown) =>
    localAgentCall('softDeleteSession', () => localAgentService.softDeleteSession(localAgentString(id, 'id'))),
  );
  ipcMain.handle('localAgent:restoreSession', (_event, id: unknown) =>
    localAgentCall('restoreSession', () => localAgentService.restoreSession(localAgentString(id, 'id'))),
  );
  ipcMain.handle('localAgent:purgeSession', (_event, id: unknown) =>
    localAgentCall('purgeSession', () => localAgentService.purgeSession(localAgentString(id, 'id'))),
  );
  ipcMain.handle('localAgent:exportSession', (_event, id: unknown) =>
    localAgentCall('exportSession', () => localAgentService.exportSession(localAgentString(id, 'id'))),
  );
}

function registerRuntimeIpcHandlers(
  ipcMain: GuardedIpcMain,
  deps?: Partial<IpcWorkspaceRootDeps>,
): void {
  /** 终端 PTY：sessionId 归属由 resolveIpcWorkspaceRoot 校验，renderer 不能自选 cwd。 */
  ipcMain.handle('localAgent:createTerminalSession', (_event, input: unknown) =>
    localAgentCall('createTerminalSession', async () => {
      bridgeTerminalEvents();
      return createTerminalSessionFromIpc(input, deps);
    }),
  );
  ipcMain.handle('localAgent:writeTerminal', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    const sessionId = localAgentString(value.sessionId, 'sessionId');
    const data = localAgentString(value.data, 'data').slice(0, 64 * 1024);
    return localAgentCall('writeTerminal', () => ({ written: writeTerminal(sessionId, data) }));
  });
  ipcMain.handle('localAgent:resizeTerminal', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    const sessionId = localAgentString(value.sessionId, 'sessionId');
    const cols = Number(value.cols);
    const rows = Number(value.rows);
    return localAgentCall('resizeTerminal', () => ({
      resized: resizeTerminal(sessionId, cols, rows),
    }));
  });
  ipcMain.handle('localAgent:killTerminal', (_event, sessionId: unknown) =>
    localAgentCall('killTerminal', () => ({
      killed: killTerminal(localAgentString(sessionId, 'sessionId')),
    })),
  );
  ipcMain.handle('localAgent:activeTerminalCount', () =>
    localAgentCall('activeTerminalCount', () => ({ count: activeTerminalCount() })),
  );

  ipcMain.handle('localAgent:getProviders', () =>
    localAgentCall('getProviders', () => localAgentService.getProviders()),
  );

  // relay 按需构造：配置保存后可显式失效（llmFor 也会按配置指纹自动失效）。
  ipcMain.handle('localAgent:refreshRelay', () =>
    localAgentCall('refreshRelay', () => localAgentService.refreshRelay()),
  );

  ipcMain.handle('localAgent:saveProvider', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    return localAgentCall('saveProvider', () =>
      localAgentService.saveProvider({
        id: localAgentString(value.id, 'id'),
        config: localAgentProviderConfig(value.config),
      }),
    );
  });

  ipcMain.handle('localAgent:testProvider', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    const rawHeaders = value.headers && typeof value.headers === 'object' && !Array.isArray(value.headers)
      ? Object.fromEntries(
        Object.entries(value.headers as Record<string, unknown>)
          .filter(([, v]) => typeof v === 'string')
          .map(([k, v]) => [k, String(v)]),
      )
      : undefined;
    return localAgentCall('testProvider', () =>
      testLocalProvider(new ConfigStore(), {
        id: typeof value.id === 'string' ? value.id : undefined,
        baseUrl: typeof value.baseUrl === 'string' ? value.baseUrl : undefined,
        apiKey: typeof value.apiKey === 'string' ? value.apiKey : undefined,
        apiFormat:
          value.apiFormat === 'openai-completions' ||
          value.apiFormat === 'openai-responses' ||
          value.apiFormat === 'anthropic-messages'
            ? value.apiFormat
            : undefined,
        headers: rawHeaders,
      }),
    );
  });

  ipcMain.handle('localAgent:listWorkspaceFiles', (_event, input: unknown) =>
    localAgentCall('listWorkspaceFiles', async () => {
      const files = await listWorkspaceFilesFromIpc(input);
      const value = localAgentRecord(input);
      const sessionId = localAgentString(value.sessionId, 'sessionId');
      // root 由同一权威解析函数给出（可信白名单 + containment 已过闸）。
      if (sessionId) ensureWorkspaceFileWatcher(sessionId, await resolveIpcWorkspaceRoot(value));
      return files;
    }),
  );

  ipcMain.handle('localAgent:listWorkspaceDir', (_event, input: unknown) =>
    localAgentCall('listWorkspaceDir', async () => {
      const listing = await listWorkspaceDirFromIpc(input);
      const value = localAgentRecord(input);
      const sessionId = localAgentString(value.sessionId, 'sessionId');
      // 懒加载首屏（根目录）同样要启动 R26 旁路 watcher，否则展开后永远收不到变更信号。
      if (sessionId) ensureWorkspaceFileWatcher(sessionId, await resolveIpcWorkspaceRoot(value));
      return listing;
    }),
  );

  ipcMain.handle('localAgent:readWorkspaceFile', (_event, input: unknown) =>
    localAgentCall('readWorkspaceFile', async () => {
      const value = localAgentRecord(input);
      const root = await resolveIpcWorkspaceRoot(value);
      const relPath = value.relPath ?? value.path;
      return readWorkspaceFile(root, localAgentString(relPath, 'relPath'));
    }),
  );

  ipcMain.handle('localAgent:getWorkspaceGitStatus', (_event, input: unknown) =>
    localAgentCall('getWorkspaceGitStatus', async () => {
      const root = await resolveIpcWorkspaceRoot(input);
      return withGitWriteEnabled(readWorkspaceGitStatus(root), isGitWriteEnabled());
    }),
  );

  // 单文件 diff 审阅底座：同一会话权威 root + 相对路径 containment，read-only。
  ipcMain.handle('localAgent:getWorkspaceGitDiff', (_event, input: unknown) =>
    localAgentCall('getWorkspaceGitDiff', async () => {
      const value = localAgentRecord(input);
      const root = await resolveIpcWorkspaceRoot(value);
      return readWorkspaceGitDiff(root, value.path, value.staged === true);
    }),
  );
  registerGitWriteIpcHandler(ipcMain);
  registerR31IpcHandlers(ipcMain, {
    resolveWorkspaceRoot: (sessionId) => resolveIpcWorkspaceRoot({ sessionId }), isWriteEnabled: () => isGitWriteEnabled(),
    bridgeEvents: bridgeLocalAgentEvents, localAgentCall, settingsCall, errorText: localAgentErrorText,
  });
}

function registerWorkspaceIpcHandlers(ipcMain: GuardedIpcMain): void {
  // 文件项「打开所在目录」：相对路径 + 会话 id 过桥，真实 root 与 containment 在主进程。
  ipcMain.handle('localAgent:revealWorkspacePath', (_event, input: unknown) =>
    localAgentCall('revealWorkspacePath', async () => {
      const value = localAgentRecord(input);
      const session = await localAgentService.getSession(localAgentString(value.sessionId, 'sessionId'));
      if (!session?.workspaceRoot) return { ok: false, error: 'invalid_session' };
      const resolved = resolveRevealTarget(session.workspaceRoot, value.relPath ?? value.path);
      if (!resolved.ok) return { ok: false, error: resolved.error };
      const failure = await shell.openPath(resolved.dir);
      if (failure) {
        log.warn(`localAgent:revealWorkspacePath open failed: ${failure.slice(0, 120)}`);
        return { ok: false, error: 'open_failed' };
      }
      return { ok: true };
    }),
  );

  ipcMain.handle('localAgent:pickWorkspace', () =>
    localAgentCall('pickWorkspace', async () => {
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null;
      const options = { title: '选择本地工作目录', properties: ['openDirectory' as const] };
      const result = parent
        ? await dialog.showOpenDialog(parent, options)
        : await dialog.showOpenDialog(options);
      const picked = result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
      // 选目录成功即记录到主进程配置；配置故障不阻断 pick 本身。
      if (picked) {
        // 本次 pick 的结果本身就是可信 root（进程内兜底，防 ConfigStore 落盘失败）。
        lastPickedWorkspace = path.resolve(picked);
        workspaceTrustRegistry().remember(lastPickedWorkspace);
        try {
          recentWorkspaceStore()?.touchRecentWorkspace(picked);
        } catch (err) {
          log.warn(`localAgent:pickWorkspace touchRecentWorkspace failed: ${String(err).slice(0, 120)}`);
        }
      }
      return { path: picked };
    }),
  );

  /** 最近工作区读取（绝对路径只在主进程配置里；renderer 下拉只展示 basename）。 */
  ipcMain.handle('localAgent:readRecentWorkspaces', () =>
    localAgentCall('readRecentWorkspaces', () => recentWorkspaceStore()?.getRecentWorkspaces() ?? []),
  );

  ipcMain.handle('localAgent:openWorkspaceFolder', (_event, input: unknown) =>
    localAgentCall('openWorkspaceFolder', async () => {
      const value = localAgentRecord(input);
      const root = await resolveIpcWorkspaceRoot({
        workspaceRoot: localAgentString(value.workspaceRoot, 'workspaceRoot'),
      });
      const failure = await shell.openPath(root);
      if (failure) {
        log.warn(`localAgent:openWorkspaceFolder open failed: ${failure.slice(0, 120)}`);
        return { ok: false, error: 'open_failed' };
      }
      return { ok: true };
    }),
  );

  ipcMain.handle('localAgent:removeRecentWorkspace', (_event, input: unknown) =>
    localAgentCall('removeRecentWorkspace', () => {
      const value = localAgentRecord(input);
      const root = localAgentString(value.workspaceRoot, 'workspaceRoot');
      return recentWorkspaceStore()?.removeRecentWorkspace(root) ?? [];
    }),
  );

  ipcMain.handle('localAgent:forkSession', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    // 只有 string 才透传；非 string 视为未传。空串/超长/非 user 步由 service 统一校验并给出可读错误。
    const messageOverride = typeof value.messageOverride === 'string' ? value.messageOverride : undefined;
    return localAgentCall('forkSession', () =>
      localAgentService.forkSession({
        id: localAgentString(value.id, 'id'),
        targetStepId: localAgentString(value.targetStepId, 'targetStepId'),
        ...(messageOverride !== undefined ? { messageOverride } : {}),
      }),
    );
  });

  // 文件改动撤销：renderer 只传 sessionId+seq，真实 workspaceRoot / 未脱敏 change 在主进程取。
  ipcMain.handle('localAgent:revertFile', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    return localAgentCall('revertFile', async () => {
      const session = await localAgentService.getSession(localAgentString(value.sessionId, 'sessionId'));
      if (!session) return { ok: false, error: 'invalid_input' as const };
      const seq = Number(value.seq);
      const step = Number.isInteger(seq)
        ? session.steps.find((s) => s.seq === seq)
        : undefined;
      const change = step?.toolPart?.change;
      if (!change || !session.workspaceRoot) {
        return { ok: false, error: 'invalid_input' as const };
      }
      return revertChangeFragment({ workspaceRoot: session.workspaceRoot, ...change });
    });
  });

  // checkpoint 原子回退：renderer 只传定位符 + 范围；workspaceRoot / 未脱敏 change 在主进程取。
  ipcMain.handle('localAgent:rewindToCheckpoint', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    const scope = value.scope === 'conversation' || value.scope === 'workspace' || value.scope === 'both'
      ? value.scope
      : null;
    if (!scope) return { ok: false, error: 'invalid_input' };
    return localAgentCall('rewindToCheckpoint', () =>
      localAgentService.rewindToCheckpoint({
        id: localAgentString(value.id, 'id'),
        targetStepId: localAgentString(value.targetStepId, 'targetStepId'),
        scope,
      }),
    );
  });

  // 中台连接：真实探活 / 断连原因 / 本机程序只读列举。
  // relayReady 由 service 现读配置四元组得出（不含 token 明文），renderer 不再拿
  // adminApiUrl 非空当「已连接」；探活态仍由 connectionService 原样返回。
  ipcMain.handle('localAgent:getConnectionStatus', () =>
    localAgentCall('getConnectionStatus', async () => ({
      ...(await connectionService().getStatus()),
      relayReady: localAgentService.getRelayReady(),
    })),
  );

  ipcMain.handle('localAgent:probeConnection', () =>
    localAgentCall('probeConnection', () => connectionService().probe()),
  );

  ipcMain.handle('localAgent:listLocalPrograms', () =>
    localAgentCall('listLocalPrograms', () => connectionService().listPrograms()),
  );

  // 本地模型自动探测：候选只含 baseUrl/model/source，apiKey 绝不过桥。
  ipcMain.handle('localAgent:probeLocalProviders', () =>
    localAgentCall('probeLocalProviders', () => probeLocalProviders()),
  );
}

/**
 * 从 registerIpcHandlers() 调用一次。无副作用直到首个 localAgent:* 调用到达。
 * `ipcMain` 必须是 `createGuardedIpcMain` 的产物——不接受 electron 原生 ipcMain。
 */
export function registerLocalAgentIpcHandlers(
  ipcMain: GuardedIpcMain,
  deps?: Partial<IpcWorkspaceRootDeps>,
): void {
  app.once('before-quit', () => workspaceFileWatcher?.stop());
  registerSessionIpcHandlers(ipcMain, deps);
  registerRuntimeIpcHandlers(ipcMain, deps);
  registerWorkspaceIpcHandlers(ipcMain);
  registerSettingsIpcHandlers(ipcMain);
}
