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
  IpcEnvelope,
  LocalAgentBridge,
  LocalAgentEvent,
  LocalCreateSessionInput,
  LocalDecisionInput,
  LocalProviderConfig,
  LocalProviderView,
  LocalSaveProviderInput,
  LocalSendMessageInput,
  LocalSession,
  LocalSessionSummary,
  WorkspaceFileEntry,
  WorkspaceFileListInput,
  WorkspaceFileRead,
  WorkspaceFileReadInput,
} from './types';
import {
  bridgeHasMethod,
  expectArray,
  isPlatformConfigured,
  normalizeEnvelope,
  normalizeWorkspaceFiles,
  readEnvelopeData,
  readLocalAgentEvent,
} from './view-model';

type BridgeFn = (...args: never[]) => Promise<unknown>;

function bridge(): Partial<LocalAgentBridge> | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { electronAPI?: Partial<LocalAgentBridge> }).electronAPI;
  return api ?? null;
}

function requireFn(name: keyof LocalAgentBridge): BridgeFn {
  const api = bridge();
  if (!bridgeHasMethod(api, name)) {
    throw new Error(`本地工作台接口不可用：electronAPI.${String(name)} 缺失`);
  }
  return api?.[name] as unknown as BridgeFn;
}

/** 调用一次 localAgent:* 并归一返回值；args 用 unknown[] 避免 never[] 逆变问题。 */
async function invoke<T>(name: keyof LocalAgentBridge, args: unknown[], fallback: string): Promise<T> {
  const fn = requireFn(name);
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

export async function listSessions(): Promise<LocalSessionSummary[]> {
  const raw = await invoke<unknown>('listSessions', [], '本地会话列表读取失败');
  return expectArray<LocalSessionSummary>(raw, '本地会话列表格式错误');
}

export async function getSession(id: string): Promise<LocalSession | null> {
  const target = nonempty(id, '会话 ID');
  return invoke<LocalSession | null>('getSession', [target], '本地会话读取失败');
}

export async function createSession(input: LocalCreateSessionInput): Promise<LocalSession> {
  const payload = {
    goal: nonempty(input?.goal, '目标'),
    workspaceRoot: nonempty(input?.workspaceRoot, '工作目录'),
    model: nonempty(input?.model, '模型'),
  };
  return invoke<LocalSession>('createSession', [payload], '新建本地会话失败');
}

export async function sendMessage(input: LocalSendMessageInput): Promise<LocalSession> {
  const payload = {
    id: nonempty(input?.id, '会话 ID'),
    message: nonempty(input?.message, '消息'),
  };
  return invoke<LocalSession>('sendMessage', [payload], '发送消息失败');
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
  if (typeof config.apiKey === 'string' && config.apiKey !== '') normalized.apiKey = config.apiKey;
  if (typeof config.temperature === 'number' && Number.isFinite(config.temperature)) {
    normalized.temperature = config.temperature;
  }
  if (typeof config.maxTokens === 'number' && Number.isFinite(config.maxTokens)) {
    normalized.maxTokens = config.maxTokens;
  }
  const result = await invoke<{ saved?: unknown }>(
    'saveProvider',
    [{ id, config: normalized }],
    '保存本地模型失败',
  );
  if (!result || typeof result !== 'object') throw new Error('保存本地模型返回格式错误');
  return { saved: result.saved === true };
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

// ── Round2 C-FILES：文件上下文桥（可选方法，旧 preload 缺方法时显式降级） ──

/** 文件树能力是否可用；false 只让 Inspector 显示提示，不打断主流程。 */
export function hasWorkspaceFileBridge(): boolean {
  return bridgeHasMethod(bridge(), 'listWorkspaceFiles');
}

/** 文件内容预览能力是否可用。 */
export function hasWorkspaceFileReadBridge(): boolean {
  return bridgeHasMethod(bridge(), 'readWorkspaceFile');
}

/** IPC 回 string[]；这里归一成条目并做相对路径 / 隐藏项 / 数量闸。 */
export async function listWorkspaceFiles(input: WorkspaceFileListInput): Promise<WorkspaceFileEntry[]> {
  const payload: Record<string, string> = { sessionId: nonempty(input?.sessionId, '会话 ID') };
  if (typeof input?.root === 'string' && input.root.trim() !== '') payload.root = input.root.trim();
  if (typeof input?.workspaceRoot === 'string' && input.workspaceRoot.trim() !== '') {
    payload.workspaceRoot = input.workspaceRoot.trim();
  }
  const raw = await invoke<unknown>('listWorkspaceFiles', [payload], '工作区文件列表读取失败');
  return normalizeWorkspaceFiles(raw);
}

/** 预览文件内容；C-CORE 回 {path,content,size}，content 已在主进程做 containment + 大小闸。 */
export async function readWorkspaceFile(input: WorkspaceFileReadInput): Promise<WorkspaceFileRead> {
  const payload: Record<string, string> = { sessionId: nonempty(input?.sessionId, '会话 ID') };
  const rel = typeof input?.path === 'string' && input.path.trim() !== ''
    ? input.path.trim()
    : (typeof input?.relPath === 'string' ? input.relPath.trim() : '');
  if (rel === '') throw new Error('文件路径不能为空');
  payload.path = rel;
  // 桥 d.ts 定稿用 relPath；C-CORE 同样接受 path 别名。两个键同值，确保新旧桥都取到。
  payload.relPath = rel;
  if (typeof input?.root === 'string' && input.root.trim() !== '') payload.root = input.root.trim();
  if (typeof input?.workspaceRoot === 'string' && input.workspaceRoot.trim() !== '') {
    payload.workspaceRoot = input.workspaceRoot.trim();
  }
  const result = await invoke<WorkspaceFileRead>('readWorkspaceFile', [payload], '工作区文件读取失败');
  if (!result || typeof result !== 'object' || typeof result.content !== 'string' || typeof result.path !== 'string') {
    throw new Error('工作区文件内容格式错误');
  }
  return result;
}

/** 「连接即解锁」判据：复用现有 getConfig()，不碰 preload / d.ts。 */
export async function isPlatformConnected(): Promise<boolean> {
  const api = bridge();
  if (!bridgeHasMethod(api, 'getConfig')) return false;
  try {
    const cfg = await (api?.getConfig as () => Promise<Record<string, unknown> | undefined>)();
    return isPlatformConfigured(cfg);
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

export type { IpcEnvelope };
