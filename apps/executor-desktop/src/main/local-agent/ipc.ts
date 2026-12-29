// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1358 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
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
import { setSkillGuidanceProvider } from './skill-guidance';
import { revertFileFromIpc, rewindToCheckpointFromIpc } from './revert';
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
import {
  activeTerminalCount,
  createTerminalSession,
  disposeAllTerminals,
  getLastFailedTerminalBlock,
  getTerminalBlocks,
  killTerminal,
  onTerminalData,
  resizeTerminal,
  writeTerminal,
} from './terminal-pty';
import { getDefaultLocalJobRegistry, LocalJobRegistryError } from './job-registry';
import {
  LocalPlanScopeError,
  type LocalPlanAllowedScope,
  type LocalPlanStepSpec,
  type LocalPlanTargetMode,
} from './local-plan-exit';
import { parseTerminalSessionId } from './terminal-session-id';
import { WORKSPACE_FILE_CHANGE_CHANNEL, WorkspaceFileWatcher } from './workspace-file-watcher';
import { SESSION_PERMISSION_MODES, type SessionPermissionMode, type TerminalSessionResult } from './types';
import { registerR31IpcHandlers } from './r31-ipc';
import { registerGitCheckpointIpc } from './git-checkpoint-ipc';
import { registerHybridModelsIpc } from './hybrid-models-ipc';
import { openWorkspaceFolderFromIpc, revealWorkspacePathFromIpc } from './workspace-open-external';
import {
  createLocalBrowserBridge,
  formatBrowserErrorsForAgentPrompt,
  type LocalBrowserBridge,
  type LocalBrowserLocale,
  type LocalBrowserSnapshot,
} from './local-browser-bridge';
import {
  dryRunWorkspaceHooks,
  inspectWorkspaceHooksAndMcp,
  LOCAL_HOOK_EVENTS,
  type LocalHookEvent,
  type LocalSessionStopStatus,
} from './local-hooks-engine';

// R33：reveal 的纯路径解析下沉到 workspace-open-external.ts；这里保留命名导出，
// 既服务既有调用方，也避免 ipc.ts 因新增安全接线越过 size-cap。
export { resolveRevealTarget, type RevealTargetResult } from './workspace-open-external';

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

/** P1 #7：可选对话框父窗解析器（由 index.ts 注入，排除隐藏 frameless quickAskWindow）。 */
let dialogParentResolver: (() => BrowserWindow | null) | null = null;

export function setLocalAgentDialogParentResolver(
  resolver: (() => BrowserWindow | null) | null,
): void {
  dialogParentResolver = resolver;
}

export interface DialogParentWindowCandidate {
  isDestroyed(): boolean;
  isVisible(): boolean;
  webContents?: { getURL?: () => string } | null;
}

export function isQuickAskDialogCandidate(win: DialogParentWindowCandidate): boolean {
  try {
    const url = win.webContents?.getURL?.() ?? '';
    const hashIdx = url.indexOf('#');
    if (hashIdx < 0) return false;
    const hash = url.slice(hashIdx);
    return hash === '#quick-ask' || hash.startsWith('#quick-ask?') || hash.startsWith('#quick-ask/');
  } catch {
    return false;
  }
}

/** P1 #7：选择安全可见对话框父窗——优先已聚焦可见非 quickAsk 窗，其次首个可见非 quickAsk 窗，否则 null。 */
export function selectSafeDialogParentWindow<W extends DialogParentWindowCandidate>(input: {
  focused: W | null | undefined;
  all: readonly W[];
  quickAskWindow?: W | null;
}): W | null {
  const quickAsk = input.quickAskWindow ?? null;
  const usable = (win: W | null | undefined): win is W =>
    Boolean(
      win
      && !win.isDestroyed()
      && win.isVisible()
      && win !== quickAsk
      && !isQuickAskDialogCandidate(win),
    );
  if (usable(input.focused)) return input.focused;
  for (const win of input.all) {
    if (usable(win)) return win;
  }
  return null;
}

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

function broadcastToWindows(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
}

/** 终端输出单向广播到所有工作台窗口；只含 sessionId + 有界文本。 */
function bridgeTerminalEvents(): void {
  if (terminalEventsBridged) return;
  terminalEventsBridged = true;
  onTerminalData((payload) => {
    broadcastToWindows('localAgent:terminalData', payload);
  });
}

let localJobEventsBridged = false;

/** Wave 57 DESKTOP-2：后台作业状态变更单向广播到所有工作台窗口（仅序列化快照）。 */
function bridgeLocalJobEvents(): void {
  if (localJobEventsBridged) return;
  localJobEventsBridged = true;
  getDefaultLocalJobRegistry().onJobChanged((snapshot) => {
    broadcastToWindows('localAgent:jobChanged', snapshot);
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
 * R34 P2-8：listWorkspaceFiles 的 root 解析 + 列表真源，返回同一 root 供 handler 复用。
 * 入参必须是含 sessionId 的对象（旧 string=workspaceRoot 契约已删除）：非对象/缺
 * sessionId 在 resolve 与 walk 之前就抛 invalid，不再先 walk 后抛。
 * R20：showHidden 只有严格布尔 true 才放行隐藏项。
 */
export async function listWorkspaceFilesWithRootFromIpc(
  input: unknown,
  deps?: Partial<IpcWorkspaceRootDeps>,
): Promise<{ root: string; files: WorkspaceFileList }> {
  const value = localAgentRecord(input);
  localAgentString(value.sessionId, 'sessionId');
  const root = await resolveIpcWorkspaceRoot(value, deps);
  return { root, files: listWorkspaceFiles(root, undefined, value.showHidden === true) };
}

/** 兼容旧调用方：只回 files；handler 走 WithRoot 变体复用 root。 */
export async function listWorkspaceFilesFromIpc(
  input: unknown,
  deps?: Partial<IpcWorkspaceRootDeps>,
): Promise<WorkspaceFileList> {
  return (await listWorkspaceFilesWithRootFromIpc(input, deps)).files;
}

/**
 * R29 `localAgent:listWorkspaceDir` 主进程真源：sessionId 必填，relDir 只接受字符串
 * （缺省/空串 = 根目录）；showHidden 只有严格布尔 true 才放行隐藏项。root 仍走
 * resolveIpcWorkspaceRoot 的会话权威 + 可信白名单 + 系统目录拒绝。
 * R34 P2-8：同时返回本次解析出的 root，供 handler 复用（不再二次 resolve）。
 */
export async function listWorkspaceDirWithRootFromIpc(
  input: unknown,
  deps?: Partial<IpcWorkspaceRootDeps>,
): Promise<{ root: string; listing: WorkspaceDirListing }> {
  const value = localAgentRecord(input);
  localAgentString(value.sessionId, 'sessionId');
  if (value.relDir !== undefined && typeof value.relDir !== 'string') {
    throw new Error('invalid relative directory');
  }
  const root = await resolveIpcWorkspaceRoot(value, deps);
  return { root, listing: listWorkspaceDir(root, value.relDir ?? '', undefined, value.showHidden === true) };
}

export async function listWorkspaceDirFromIpc(
  input: unknown,
  deps?: Partial<IpcWorkspaceRootDeps>,
): Promise<WorkspaceDirListing> {
  return (await listWorkspaceDirWithRootFromIpc(input, deps)).listing;
}

/**
 * R34 P2-8：两个 listWorkspace* handler 的请求真源：先验对象 + sessionId（非法输入
 * 不 resolve / 不 walk），root 只解析一次并原样交给 watcher（不再二次 resolve）。
 * `startWatcher` 仅 selftest 注入，生产默认 ensureWorkspaceFileWatcher。
 */
export async function listWorkspaceFilesForIpcRequest(
  input: unknown,
  deps?: Partial<IpcWorkspaceRootDeps>,
  startWatcher: (sessionId: string, root: string) => void = ensureWorkspaceFileWatcher,
): Promise<WorkspaceFileList> {
  const value = localAgentRecord(input);
  const sessionId = localAgentString(value.sessionId, 'sessionId');
  const { root, files } = await listWorkspaceFilesWithRootFromIpc(value, deps);
  startWatcher(sessionId, root);
  return files;
}

export async function listWorkspaceDirForIpcRequest(
  input: unknown,
  deps?: Partial<IpcWorkspaceRootDeps>,
  startWatcher: (sessionId: string, root: string) => void = ensureWorkspaceFileWatcher,
): Promise<WorkspaceDirListing> {
  const value = localAgentRecord(input);
  const sessionId = localAgentString(value.sessionId, 'sessionId');
  const { root, listing } = await listWorkspaceDirWithRootFromIpc(value, deps);
  startWatcher(sessionId, root);
  return listing;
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

  ipcMain.handle('localAgent:createSession', (_event, input: unknown) =>
    localAgentCall('createSession', async () => {
      const value = localAgentRecord(input);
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
    }),
  );

  ipcMain.handle('localAgent:sendMessage', (_event, input: unknown) =>
    localAgentCall('sendMessage', () => {
      const value = localAgentRecord(input);
      return localAgentService.sendMessage({
        id: localAgentString(value.id, 'id'),
        message: localAgentString(value.message, 'message'),
        ...(value.injectedMessages !== undefined
          ? { injectedMessages: localAgentStringList(value.injectedMessages, 'injectedMessages') }
          : {}),
      });
    }),
  );

  ipcMain.handle('localAgent:cancel', (_event, id: unknown) => localAgentCall('cancel', () => localAgentService.cancel(localAgentString(id, 'id'))));

  ipcMain.handle('localAgent:decideApproval', (_event, input: unknown) =>
    localAgentCall('decideApproval', () => {
      const value = localAgentRecord(input);
      const decision = value.decision === 'grant' || value.decision === 'deny' ? value.decision : 'deny';
      const scope = value.scope === 'once' || value.scope === 'session' || value.scope === 'workspace'
        ? value.scope
        : undefined;
      return localAgentService.decideApproval({
        id: localAgentString(value.id, 'id'),
        key: localAgentString(value.key, 'key'),
        decision,
        ...(scope ? { scope } : {}),
        ...(typeof value.reason === 'string' ? { reason: value.reason.slice(0, 2_000) } : {}),
      });
    }),
  );

  ipcMain.handle('localAgent:deleteSession', (_event, id: unknown) =>
    localAgentCall('deleteSession', () => localAgentService.deleteSession(localAgentString(id, 'id'))),
  );

  // 会话生命周期：重命名 / 权限模式 / 软删 / 恢复 / 彻底删除 / 导出备份。
  ipcMain.handle('localAgent:renameSession', (_event, input: unknown) =>
    localAgentCall('renameSession', () => {
      const value = localAgentRecord(input);
      return localAgentService.renameSession(
        localAgentString(value.id, 'id'),
        localAgentString(value.title, 'title').slice(0, 200),
      );
    }),
  );
  ipcMain.handle('localAgent:setPermissionMode', (_event, input: unknown) =>
    localAgentCall('setPermissionMode', () => {
      const value = localAgentRecord(input);
      const permissionMode = typeof value.permissionMode === 'string'
        && (SESSION_PERMISSION_MODES as readonly string[]).includes(value.permissionMode)
        ? (value.permissionMode as SessionPermissionMode)
        : null;
      if (!permissionMode) throw new Error('invalid_input');
      return localAgentService.setPermissionMode({
        id: localAgentString(value.id, 'id'),
        permissionMode,
      });
    }),
  );

  // Wave 57 DESKTOP-1：结构化 Plan Exit 审批——校验可信 workspaceRoot、SHA-256 摘要与收窄范围。
  ipcMain.handle('localAgent:approveScopedPlan', async (_event, input: unknown) => {
    bridgeLocalAgentEvents();
    try {
      const value = localAgentRecord(input);
      const sessionId = localAgentString(value.sessionId ?? value.id, 'sessionId');
      const workspaceRoot = await resolveIpcWorkspaceRoot({ sessionId }, deps);
      const targetMode = value.targetMode === 'guarded' || value.targetMode === 'full_access'
        ? (value.targetMode as LocalPlanTargetMode)
        : null;
      if (!targetMode) {
        return { ok: false as const, error: 'invalid_target_mode' };
      }
      if (!Array.isArray(value.approvedStepIds)) {
        return { ok: false as const, error: 'no_approved_steps' };
      }
      const approvedStepIds = value.approvedStepIds
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim().slice(0, 128))
        .slice(0, 200);
      if (!Array.isArray(value.steps) || value.steps.length === 0) {
        return { ok: false as const, error: 'invalid_plan' };
      }
      const steps: LocalPlanStepSpec[] = [];
      for (const rawStep of value.steps.slice(0, 200)) {
        if (!rawStep || typeof rawStep !== 'object' || Array.isArray(rawStep)) {
          return { ok: false as const, error: 'invalid_plan' };
        }
        const rec = rawStep as Record<string, unknown>;
        const stepId = typeof rec.id === 'string' ? rec.id.trim().slice(0, 128) : '';
        const text = typeof rec.text === 'string' ? rec.text.slice(0, 4_000) : '';
        if (!stepId) return { ok: false as const, error: 'invalid_plan' };
        const spec: LocalPlanStepSpec = { id: stepId, text };
        if (Array.isArray(rec.tools)) {
          spec.tools = rec.tools
            .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
            .map((t) => t.trim().slice(0, 64))
            .slice(0, 64);
        }
        if (Array.isArray(rec.pathPrefixes)) {
          spec.pathPrefixes = rec.pathPrefixes
            .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
            .map((p) => p.trim().slice(0, 512))
            .slice(0, 64);
        }
        if (typeof rec.estimatedSideEffects === 'number' && Number.isFinite(rec.estimatedSideEffects)) {
          spec.estimatedSideEffects = rec.estimatedSideEffects;
        }
        steps.push(spec);
      }
      let allowedScope: Partial<LocalPlanAllowedScope> | undefined;
      if (value.allowedScope && typeof value.allowedScope === 'object' && !Array.isArray(value.allowedScope)) {
        const rawScope = value.allowedScope as Record<string, unknown>;
        allowedScope = {
          ...(Array.isArray(rawScope.tools)
            ? {
              tools: rawScope.tools
                .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
                .map((t) => t.trim().slice(0, 64))
                .slice(0, 128),
            }
            : {}),
          ...(Array.isArray(rawScope.pathPrefixes)
            ? {
              pathPrefixes: rawScope.pathPrefixes
                .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
                .map((p) => p.trim().slice(0, 512))
                .slice(0, 128),
            }
            : {}),
          ...(typeof rawScope.maxSideEffects === 'number' && Number.isFinite(rawScope.maxSideEffects)
            ? { maxSideEffects: rawScope.maxSideEffects }
            : {}),
        };
      }
      const planDigest = typeof value.planDigest === 'string'
        ? value.planDigest.trim().toLowerCase().slice(0, 128)
        : undefined;
      const result = await localAgentService.approveScopedPlan({
        id: sessionId,
        steps,
        approvedStepIds,
        targetMode,
        ...(allowedScope ? { allowedScope } : {}),
        ...(planDigest !== undefined ? { planDigest } : {}),
        workspaceRoot,
      });
      return { ok: true as const, data: result };
    } catch (error) {
      if (error instanceof LocalPlanScopeError) {
        log.warn(`localAgent:approveScopedPlan rejected: ${error.code}`);
        return { ok: false as const, error: error.code };
      }
      const message = localAgentErrorText(error);
      log.warn(`localAgent:approveScopedPlan failed: ${message}`);
      return { ok: false as const, error: message };
    }
  });
  ipcMain.handle('localAgent:setSessionThoughtLevel', (_event, input: unknown) =>
    localAgentCall('setSessionThoughtLevel', () => {
      const value = localAgentRecord(input);
      const raw = value.thoughtLevel;
      if (raw !== undefined && (typeof raw !== 'string' || raw.length > 32)) throw new Error('invalid_input');
      return localAgentService.setSessionThoughtLevel(localAgentString(value.id, 'id'), raw);
    }),
  );
  ipcMain.handle('localAgent:markSessionRead', (_event, input: unknown) =>
    localAgentCall('markSessionRead', () => {
      const value = localAgentRecord(input);
      const marker = value.onlyAt === null || value.onlyAt === undefined
        ? null
        : localAgentString(value.onlyAt, 'onlyAt').slice(0, 64);
      return localAgentService.markSessionRead(localAgentString(value.id, 'id'), marker);
    }),
  );
  ipcMain.handle('localAgent:setSessionPinned', (_event, input: unknown) =>
    localAgentCall('setSessionPinned', () => {
      const value = localAgentRecord(input);
      return localAgentService.setSessionPinned(localAgentString(value.id, 'id'), value.pinned === true);
    }),
  );
  ipcMain.handle('localAgent:setSessionArchived', (_event, input: unknown) =>
    localAgentCall('setSessionArchived', () => {
      const value = localAgentRecord(input);
      return localAgentService.setSessionArchived(localAgentString(value.id, 'id'), value.archived === true);
    }),
  );
  ipcMain.handle('localAgent:setSessionGroup', (_event, input: unknown) =>
    localAgentCall('setSessionGroup', () => {
      const value = localAgentRecord(input);
      const groupId = value.groupId === null || value.groupId === undefined
        ? null
        : localAgentString(value.groupId, 'groupId').trim().slice(0, 128) || null;
      return localAgentService.setSessionGroup(localAgentString(value.id, 'id'), groupId);
    }),
  );
  ipcMain.handle('localAgent:reorderSession', (_event, input: unknown) =>
    localAgentCall('reorderSession', () => {
      const value = localAgentRecord(input);
      const beforeId = value.beforeId === null || value.beforeId === undefined
        ? null
        : localAgentString(value.beforeId, 'beforeId');
      return localAgentService.reorderSession(localAgentString(value.id, 'id'), beforeId);
    }),
  );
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
  ipcMain.handle('localAgent:writeTerminal', (_event, input: unknown) =>
    localAgentCall('writeTerminal', () => {
      const value = localAgentRecord(input);
      const sessionId = localAgentString(value.sessionId, 'sessionId');
      const data = localAgentString(value.data, 'data').slice(0, 64 * 1024);
      return { written: writeTerminal(sessionId, data) };
    }),
  );
  ipcMain.handle('localAgent:resizeTerminal', (_event, input: unknown) =>
    localAgentCall('resizeTerminal', () => {
      const value = localAgentRecord(input);
      const sessionId = localAgentString(value.sessionId, 'sessionId');
      const cols = Number(value.cols);
      const rows = Number(value.rows);
      return { resized: resizeTerminal(sessionId, cols, rows) };
    }),
  );
  ipcMain.handle('localAgent:killTerminal', (_event, sessionId: unknown) =>
    localAgentCall('killTerminal', () => ({
      killed: killTerminal(localAgentString(sessionId, 'sessionId')),
    })),
  );
  ipcMain.handle('localAgent:activeTerminalCount', () =>
    localAgentCall('activeTerminalCount', () => ({ count: activeTerminalCount() })),
  );

  // Wave 57 DESKTOP-3：终端 OSC 133 命令块只读查询（校验会话归属，输出已本地脱敏）。
  ipcMain.handle('localAgent:terminalBlocks', (_event, input: unknown) =>
    localAgentCall('terminalBlocks', async () => {
      const rawId = typeof input === 'string'
        ? input
        : localAgentRecord(input).sessionId;
      const fullId = localAgentString(rawId, 'sessionId');
      const parsed = parseTerminalSessionId(fullId);
      if (!parsed) throw new Error('invalid sessionId');
      await resolveIpcWorkspaceRoot({ sessionId: parsed.baseSessionId }, deps);
      return getTerminalBlocks(parsed.terminalId);
    }),
  );
  ipcMain.handle('localAgent:terminalLastFailedBlock', (_event, input: unknown) =>
    localAgentCall('terminalLastFailedBlock', async () => {
      const rawId = typeof input === 'string'
        ? input
        : localAgentRecord(input).sessionId;
      const fullId = localAgentString(rawId, 'sessionId');
      const parsed = parseTerminalSessionId(fullId);
      if (!parsed) throw new Error('invalid sessionId');
      await resolveIpcWorkspaceRoot({ sessionId: parsed.baseSessionId }, deps);
      return getLastFailedTerminalBlock(parsed.terminalId);
    }),
  );

  ipcMain.handle('localAgent:getProviders', () =>
    localAgentCall('getProviders', () => localAgentService.getProviders()),
  );

  // relay 按需构造：配置保存后可显式失效（llmFor 也会按配置指纹自动失效）。
  ipcMain.handle('localAgent:refreshRelay', () =>
    localAgentCall('refreshRelay', () => localAgentService.refreshRelay()),
  );

  ipcMain.handle('localAgent:saveProvider', (_event, input: unknown) =>
    localAgentCall('saveProvider', () => {
      const value = localAgentRecord(input);
      return localAgentService.saveProvider({
        id: localAgentString(value.id, 'id'),
        config: localAgentProviderConfig(value.config),
      });
    }),
  );

  ipcMain.handle('localAgent:testProvider', (_event, input: unknown) =>
    localAgentCall('testProvider', () => {
      const value = localAgentRecord(input);
      const rawHeaders = value.headers && typeof value.headers === 'object' && !Array.isArray(value.headers)
        ? Object.fromEntries(
          Object.entries(value.headers as Record<string, unknown>)
            .filter(([, v]) => typeof v === 'string')
            .map(([k, v]) => [k, String(v)]),
        )
        : undefined;
      return testLocalProvider(new ConfigStore(), {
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
      });
    }),
  );

  ipcMain.handle('localAgent:listWorkspaceFiles', (_event, input: unknown) =>
    localAgentCall('listWorkspaceFiles', () => listWorkspaceFilesForIpcRequest(input, deps)),
  );

  ipcMain.handle('localAgent:listWorkspaceDir', (_event, input: unknown) =>
    localAgentCall('listWorkspaceDir', () => listWorkspaceDirForIpcRequest(input, deps)),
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
  // W42 DESK-2：影子 git 工作区检查点（list / diff / restore，会话经可信 workspace root 二次校验）。
  registerGitCheckpointIpc(ipcMain, {
    resolveWorkspaceRoot: (sessionId) => resolveIpcWorkspaceRoot({ sessionId }),
  });
  registerR31IpcHandlers(ipcMain, {
    resolveWorkspaceRoot: (sessionId) => resolveIpcWorkspaceRoot({ sessionId }), isWriteEnabled: () => isGitWriteEnabled(),
    bridgeEvents: bridgeLocalAgentEvents, localAgentCall, settingsCall, errorText: localAgentErrorText,
  });
}

function registerWorkspaceIpcHandlers(ipcMain: GuardedIpcMain, deps?: Partial<IpcWorkspaceRootDeps>): void {
  // R33：reveal 的 root 统一走 resolveIpcWorkspaceRoot（不再直接信会话记录里的 root）；
  // 打开动作改用 shell.showItemInFolder（只定位、不执行），绝不把 .app 包交给 openPath。
  ipcMain.handle('localAgent:revealWorkspacePath', (_event, input: unknown) =>
    localAgentCall('revealWorkspacePath', () => {
      const value = localAgentRecord(input);
      return revealWorkspacePathFromIpc(
        { sessionId: localAgentString(value.sessionId, 'sessionId'), relPath: value.relPath ?? value.path },
        {
          resolveWorkspaceRoot: (sessionId) => resolveIpcWorkspaceRoot({ sessionId }, deps),
          revealItem: (target) => shell.showItemInFolder(target),
          log: (message) => log.warn(message),
        },
      );
    }),
  );

  ipcMain.handle('localAgent:pickWorkspace', () =>
    localAgentCall('pickWorkspace', async () => {
      const parent = dialogParentResolver
        ? dialogParentResolver()
        : selectSafeDialogParentWindow({
            focused: BrowserWindow.getFocusedWindow(),
            all: BrowserWindow.getAllWindows(),
          });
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
    localAgentCall('openWorkspaceFolder', () => {
      const value = localAgentRecord(input);
      return openWorkspaceFolderFromIpc(
        { workspaceRoot: localAgentString(value.workspaceRoot, 'workspaceRoot') },
        {
          resolveWorkspaceRoot: (rawRoot) => resolveIpcWorkspaceRoot({ workspaceRoot: rawRoot }, deps),
          openPath: (target) => shell.openPath(target),
          log: (message) => log.warn(message),
        },
      );
    }),
  );

  ipcMain.handle('localAgent:removeRecentWorkspace', (_event, input: unknown) =>
    localAgentCall('removeRecentWorkspace', () => {
      const value = localAgentRecord(input);
      const root = localAgentString(value.workspaceRoot, 'workspaceRoot');
      return recentWorkspaceStore()?.removeRecentWorkspace(root) ?? [];
    }),
  );

  ipcMain.handle('localAgent:forkSession', (_event, input: unknown) =>
    localAgentCall('forkSession', () => {
      const value = localAgentRecord(input);
      // 只有 string 才透传；非 string 视为未传。空串/超长/非 user 步由 service 统一校验并给出可读错误。
      const messageOverride = typeof value.messageOverride === 'string' ? value.messageOverride : undefined;
      return localAgentService.forkSession({
        id: localAgentString(value.id, 'id'),
        targetStepId: localAgentString(value.targetStepId, 'targetStepId'),
        ...(messageOverride !== undefined ? { messageOverride } : {}),
      });
    }),
  );

  // 文件改动撤销：renderer 只传 sessionId+seq；root 先过可信闸，真实 change 在主进程取。
  ipcMain.handle('localAgent:revertFile', (_event, input: unknown) =>
    localAgentCall('revertFile', () => {
      const value = localAgentRecord(input);
      return revertFileFromIpc(
        { sessionId: localAgentString(value.sessionId, 'sessionId'), seq: value.seq },
        {
          resolveWorkspaceRoot: (sessionId) => resolveIpcWorkspaceRoot({ sessionId }, deps),
          getSession: (id) => localAgentService.getSession(id),
        },
      );
    }),
  );

  // checkpoint 原子回退：renderer 只传定位符 + 范围；workspaceRoot / 未脱敏 change 在主进程取。
  ipcMain.handle('localAgent:rewindToCheckpoint', (_event, input: unknown) =>
    localAgentCall('rewindToCheckpoint', () => {
      const value = localAgentRecord(input);
      const scope = value.scope === 'conversation' || value.scope === 'workspace' || value.scope === 'both'
        ? value.scope
        : null;
      if (!scope) throw new Error('invalid_input');
      return rewindToCheckpointFromIpc(
        {
          id: localAgentString(value.id, 'id'),
          targetStepId: localAgentString(value.targetStepId, 'targetStepId'),
          scope,
        },
        {
          resolveWorkspaceRoot: (sessionId) => resolveIpcWorkspaceRoot({ sessionId }, deps),
          rewind: (payload) => localAgentService.rewindToCheckpoint(payload),
        },
      );
    }),
  );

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
 * Wave 57 DESKTOP-2：本地可分离后台作业受保护 IPC 注册段。
 * 独立成函数以保持 registerLocalAgentIpcHandlers 精简；workspaceRoot 强制走
 * resolveIpcWorkspaceRoot 信任闸，绝不直接信任 renderer 自报路径。
 */
function registerLocalJobIpcHandlers(
  ipcMain: GuardedIpcMain,
  deps?: Partial<IpcWorkspaceRootDeps>,
): void {
  bridgeLocalJobEvents();

  async function runJobCall<T>(
    channel: string,
    fn: () => Promise<T> | T,
  ): Promise<LocalAgentResponse<T>> {
    bridgeLocalJobEvents();
    try {
      return { ok: true, data: await fn() };
    } catch (error) {
      if (error instanceof LocalJobRegistryError) {
        log.warn(`localAgent:${channel} rejected: ${error.code}`);
        return { ok: false, error: error.code };
      }
      const message = localAgentErrorText(error);
      log.warn(`localAgent:${channel} failed: ${message}`);
      return { ok: false, error: message };
    }
  }

  ipcMain.handle('localAgent:startJob', (_event, input: unknown) =>
    runJobCall('startJob', async () => {
      const value = localAgentRecord(input);
      const sessionId = localAgentString(value.sessionId, 'sessionId');
      const command = localAgentString(value.command, 'command').slice(0, 512);
      const workspaceRoot = await resolveIpcWorkspaceRoot(
        { sessionId, workspaceRoot: value.workspaceRoot },
        deps,
      );
      const args = Array.isArray(value.args)
        ? value.args
          .filter((item): item is string => typeof item === 'string')
          .slice(0, 64)
          .map((item) => item.slice(0, 8 * 1024))
        : undefined;
      const cwd = typeof value.cwd === 'string' && value.cwd.trim()
        ? value.cwd.trim().slice(0, 4_096)
        : undefined;
      const label = typeof value.label === 'string' && value.label.trim()
        ? value.label.trim().slice(0, 160)
        : undefined;
      let env: Record<string, string> | undefined;
      if (value.env && typeof value.env === 'object' && !Array.isArray(value.env)) {
        const cleanEnv: Record<string, string> = {};
        for (const [k, v] of Object.entries(value.env as Record<string, unknown>).slice(0, 64)) {
          if (typeof v === 'string' && k.trim() && k.length <= 128 && v.length <= 4_096) {
            cleanEnv[k.trim()] = v;
          }
        }
        if (Object.keys(cleanEnv).length > 0) env = cleanEnv;
      }
      return getDefaultLocalJobRegistry().startJob({
        sessionId,
        workspaceRoot,
        command,
        ...(args ? { args } : {}),
        ...(cwd ? { cwd } : {}),
        ...(label ? { label } : {}),
        ...(env ? { env } : {}),
      });
    }),
  );

  ipcMain.handle('localAgent:getJobStatus', (_event, input: unknown) =>
    runJobCall('getJobStatus', () => {
      const rawId = typeof input === 'string' ? input : localAgentRecord(input).jobId;
      const jobId = localAgentString(rawId, 'jobId').slice(0, 128);
      return getDefaultLocalJobRegistry().getJobStatus(jobId);
    }),
  );

  ipcMain.handle('localAgent:listJobs', (_event, input?: unknown) =>
    runJobCall('listJobs', () => {
      if (input === undefined || input === null) {
        return getDefaultLocalJobRegistry().listJobs();
      }
      if (typeof input === 'string') {
        const sid = input.trim().slice(0, 128);
        return getDefaultLocalJobRegistry().listJobs(sid || undefined);
      }
      const value = localAgentRecord(input);
      const sid = typeof value.sessionId === 'string' && value.sessionId.trim()
        ? value.sessionId.trim().slice(0, 128)
        : undefined;
      return getDefaultLocalJobRegistry().listJobs(sid);
    }),
  );

  ipcMain.handle('localAgent:readJobOutput', (_event, input: unknown) =>
    runJobCall('readJobOutput', () => {
      const value = localAgentRecord(input);
      const jobId = localAgentString(value.jobId, 'jobId').slice(0, 128);
      const cursor = typeof value.cursor === 'number' && Number.isFinite(value.cursor) && value.cursor >= 0
        ? Math.floor(value.cursor)
        : 0;
      const maxBytes = typeof value.maxBytes === 'number' && Number.isFinite(value.maxBytes) && value.maxBytes > 0
        ? Math.floor(value.maxBytes)
        : undefined;
      return getDefaultLocalJobRegistry().readJobOutput(jobId, cursor, maxBytes);
    }),
  );

  ipcMain.handle('localAgent:stopJob', (_event, input: unknown) =>
    runJobCall('stopJob', () => {
      if (typeof input === 'string') {
        return getDefaultLocalJobRegistry().stopJob(localAgentString(input, 'jobId').slice(0, 128));
      }
      const value = localAgentRecord(input);
      const jobId = localAgentString(value.jobId, 'jobId').slice(0, 128);
      const force = value.force === true;
      const graceMs = typeof value.graceMs === 'number' && Number.isFinite(value.graceMs) && value.graceMs >= 0
        ? Math.trunc(value.graceMs)
        : undefined;
      return getDefaultLocalJobRegistry().stopJob(jobId, {
        force,
        ...(graceMs !== undefined ? { graceMs } : {}),
      });
    }),
  );
}

/**
 * 幂等清理本地工作台运行时（文件监听、PTY 终端、后台任务）。
 * 仅由主进程 `main/index.ts` 在 `quitGuard.handleBeforeQuit` 放行后以及 `will-quit`
 * 兜底路径调用，禁止在 `registerLocalAgentIpcHandlers` 内挂独立 `before-quit` 监听器
 * 以免绕过 QuitGuard 误杀活跃作业。
 */
export function disposeLocalAgentRuntime(): void {
  try { workspaceFileWatcher?.stop(); } catch { /* 退出清理不阻断 quit */ }
  try { disposeAllTerminals(); } catch { /* 退出清理不阻断 quit */ }
  try { getDefaultLocalJobRegistry().disposeAll(); } catch { /* 退出清理不阻断 quit */ }
}

/**
 * Wave 58 DESKTOP-1：本地协同浏览快照与只读 Console/DOM 检查器受保护 IPC 注册段。
 * URL 校验、重定向防 SSRF、256 KiB 响应体上限、头白名单与本地脱敏全由 local-browser-bridge 强制执行。
 */
let localBrowserBridgeCache: LocalBrowserBridge | null = null;

function localBrowserBridge(): LocalBrowserBridge {
  return (localBrowserBridgeCache ??= createLocalBrowserBridge());
}

function boundedBrowserAllowlistInput(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .slice(0, 32)
    .map((item) => item.trim().slice(0, 256));
}

function registerLocalBrowserIpcHandlers(ipcMain: GuardedIpcMain): void {
  ipcMain.handle('localAgent:captureBrowserSnapshot', async (_event, input: unknown) => {
    bridgeLocalAgentEvents();
    try {
      const value = localAgentRecord(input);
      const url = localAgentString(value.url, 'url').slice(0, 2048);
      const allowlist = boundedBrowserAllowlistInput(value.allowlist);
      const timeoutMs =
        typeof value.timeoutMs === 'number' && Number.isFinite(value.timeoutMs)
          ? Math.trunc(value.timeoutMs)
          : undefined;
      const result = await localBrowserBridge().captureSnapshot({
        url,
        ...(allowlist ? { allowlist } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
      if (!result.ok) {
        log.warn(`localAgent:captureBrowserSnapshot blocked/failed: ${result.errorCode}`);
        return {
          ok: false as const,
          error: result.error.slice(0, 240),
          errorCode: result.errorCode,
        };
      }
      return { ok: true as const, data: result.snapshot };
    } catch (error) {
      const message = localAgentErrorText(error);
      log.warn(`localAgent:captureBrowserSnapshot failed: ${message}`);
      return { ok: false as const, error: message, errorCode: 'fetch_failed' as const };
    }
  });

  ipcMain.handle('localAgent:validateBrowserUrl', (_event, input: unknown) =>
    localAgentCall('validateBrowserUrl', () => {
      if (typeof input === 'string') {
        return localBrowserBridge().validateUrl(input.slice(0, 2048));
      }
      const value = localAgentRecord(input);
      const url = localAgentString(value.url, 'url').slice(0, 2048);
      const allowlist = boundedBrowserAllowlistInput(value.allowlist);
      return localBrowserBridge().validateUrl(url, allowlist);
    }),
  );

  ipcMain.handle('localAgent:getBrowserAllowlist', () =>
    localAgentCall('getBrowserAllowlist', () => localBrowserBridge().getAllowlist()),
  );

  ipcMain.handle('localAgent:setBrowserAllowlist', (_event, input: unknown) =>
    localAgentCall('setBrowserAllowlist', () => {
      const rawList = Array.isArray(input)
        ? input
        : (localAgentRecord(input).allowlist ?? localAgentRecord(input).entries);
      const entries = boundedBrowserAllowlistInput(rawList) ?? [];
      return localBrowserBridge().setAllowlist(entries);
    }),
  );

  ipcMain.handle('localAgent:formatBrowserErrorsPrompt', (_event, input: unknown) =>
    localAgentCall('formatBrowserErrorsPrompt', () => {
      const value = localAgentRecord(input);
      const rawSnap = value.snapshot;
      const snapshot: LocalBrowserSnapshot | null =
        rawSnap && typeof rawSnap === 'object' && !Array.isArray(rawSnap)
          ? (rawSnap as LocalBrowserSnapshot)
          : localBrowserBridge().getLatestSnapshot();
      if (!snapshot || typeof snapshot.url !== 'string' || typeof snapshot.httpStatus !== 'number') {
        throw new Error('invalid snapshot');
      }
      const locale: LocalBrowserLocale = value.locale === 'en' ? 'en' : 'zh';
      const maxBytes =
        typeof value.maxBytes === 'number' && Number.isFinite(value.maxBytes)
          ? Math.trunc(value.maxBytes)
          : undefined;
      const includeDomSummary = typeof value.includeDomSummary === 'boolean'
        ? value.includeDomSummary
        : undefined;
      return formatBrowserErrorsForAgentPrompt(snapshot, {
        locale,
        ...(maxBytes !== undefined ? { maxBytes } : {}),
        ...(includeDomSummary !== undefined ? { includeDomSummary } : {}),
      });
    }),
  );
}

const VALID_HOOK_STOP_STATUSES = new Set<LocalSessionStopStatus>([
  'succeeded',
  'failed',
  'aborted',
  'stopped',
]);

/**
 * Wave 58 DESKTOP-2：工作区声明式 Hooks 与本地脱敏 MCP 只读检查 / 演练受保护 IPC。
 * workspaceRoot 强制经 resolveIpcWorkspaceRoot 信任闸解析（fail-closed），绝不接受未登记目录。
 */
function registerLocalHooksIpcHandlers(
  ipcMain: GuardedIpcMain,
  deps?: Partial<IpcWorkspaceRootDeps>,
): void {
  ipcMain.handle('localAgent:inspectWorkspaceHooksAndMcp', (_event, input: unknown) =>
    localAgentCall('inspectWorkspaceHooksAndMcp', async () => {
      const value = localAgentRecord(input);
      const root = await resolveIpcWorkspaceRoot(value, deps);
      return inspectWorkspaceHooksAndMcp(root);
    }),
  );

  ipcMain.handle('localAgent:dryRunWorkspaceHooks', (_event, input: unknown) =>
    localAgentCall('dryRunWorkspaceHooks', async () => {
      const value = localAgentRecord(input);
      const root = await resolveIpcWorkspaceRoot(value, deps);
      const event: LocalHookEvent =
        typeof value.event === 'string' && (LOCAL_HOOK_EVENTS as readonly string[]).includes(value.event)
          ? (value.event as LocalHookEvent)
          : 'PreToolUse';
      const toolName = typeof value.toolName === 'string' ? value.toolName.slice(0, 256) : '';
      const relPath = typeof value.path === 'string' && value.path.trim()
        ? value.path.slice(0, 1024)
        : undefined;
      const argsText = typeof value.argsText === 'string'
        ? value.argsText.slice(0, 16 * 1024)
        : undefined;
      const sampleOutput = typeof value.sampleOutput === 'string'
        ? value.sampleOutput.slice(0, 256 * 1024)
        : undefined;
      const sessionStatus =
        typeof value.sessionStatus === 'string'
        && VALID_HOOK_STOP_STATUSES.has(value.sessionStatus as LocalSessionStopStatus)
          ? (value.sessionStatus as LocalSessionStopStatus)
          : undefined;
      return dryRunWorkspaceHooks(root, {
        event,
        toolName,
        ...(relPath !== undefined ? { path: relPath } : {}),
        ...(argsText !== undefined ? { argsText } : {}),
        ...(sampleOutput !== undefined ? { sampleOutput } : {}),
        ...(sessionStatus !== undefined ? { sessionStatus } : {}),
      });
    }),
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
  // 最小接线：把既有 settingsResources() 暴露给本地 agent 运行期（惰性构造，零副作用）。
  setSkillGuidanceProvider(() => settingsResources());
  registerSessionIpcHandlers(ipcMain, deps);
  registerRuntimeIpcHandlers(ipcMain, deps);
  registerLocalJobIpcHandlers(ipcMain, deps);
  registerLocalBrowserIpcHandlers(ipcMain);
  registerLocalHooksIpcHandlers(ipcMain, deps);
  registerWorkspaceIpcHandlers(ipcMain, deps);
  registerSettingsIpcHandlers(ipcMain);
  // W42 DESK-4：混合模型快照（本机已配置 + 本机探测 + 企业中继只读列表）。
  registerHybridModelsIpc(ipcMain);
}
