/**
 * `window.electronAPI.acfConsole.*` 的薄封装。
 *
 * 事故教训（StatusWindow.tsx:261）：桥方法缺失时直接调用会同步抛 TypeError，
 * React 整棵树被 ErrorBoundary 卸载。本层每个方法调用前都走 typeof 守卫；
 * 缺方法/信封非法/IPC reject 一律归一成 Error，交给页面渲染成原位错误条。
 *
 * A-BRIDGE 契约：方法挂在嵌套对象 `electronAPI.acfConsole` 下（避开与
 * localAgent 扁平同名方法冲突），全部返回 `{ok:boolean;data?;error?:string}`；
 * 单对象入参，testConnection 可选。渲染层只见脱敏 session，绝不接触 token。
 */

import { ipcErrorMessage } from '../ipc-error';
import type {
  AcfAssignInput,
  PersonalNodeBridge,
  PersonalNodeStatusView,
  AcfConsoleBridge,
  AcfDecisionInput,
  AcfEnvelope,
  AcfLoginInput,
  AcfPublishInput,
  AcfRegisterInput,
  AcfBindingRequestInput,
  AcfSessionView,
  BridgeMethod,
} from './types';
import { expectOk, normalizeEnvelope, readEnvelopeData } from './view-model';
import type { SopBump } from './view-model';

/** 门禁切片新增：按档位发布；types.ts 的 boolean bump 仍向后兼容。 */
export interface GatePublishInput {
  id: string;
  bump: SopBump;
  changelog: string;
}

type InvokeFn = (...args: unknown[]) => Promise<unknown>;

const REQUIRED_METHODS: BridgeMethod[] = [
  'login', 'logout', 'getSession', 'listPendingApprovals', 'decideApproval',
  'listSopDrafts', 'publishSop', 'assignSop', 'listExecutors', 'listProjects',
  'getSystemConfig',
];

function bridge(): Partial<AcfConsoleBridge> | null {
  if (typeof window === 'undefined') return null;
  const host = (window as unknown as {
    electronAPI?: { acfConsole?: Partial<AcfConsoleBridge> };
  }).electronAPI;
  return host?.acfConsole ?? null;
}

/** 每次调用前单独守卫：旧 preload 缺任一方法都只抛可读 Error，不炸整树。 */
function requireFn(name: BridgeMethod): InvokeFn {
  const fn = bridge()?.[name];
  if (typeof fn !== 'function') {
    throw new Error(`中台控制台接口不可用：electronAPI.acfConsole.${String(name)} 缺失（请更新执行器桌面端）`);
  }
  return fn as InvokeFn;
}

async function invokeOk(name: BridgeMethod, args: unknown[], fallback: string): Promise<void> {
  const fn = requireFn(name);
  let raw: unknown;
  try {
    raw = await fn(...args);
  } catch (err) {
    throw new Error(ipcErrorMessage(err) || fallback);
  }
  expectOk(raw, fallback);
}

async function invokeData<T>(name: BridgeMethod, args: unknown[], fallback: string): Promise<T> {
  const fn = requireFn(name);
  let raw: unknown;
  try {
    raw = await fn(...args);
  } catch (err) {
    throw new Error(ipcErrorMessage(err) || fallback);
  }
  return readEnvelopeData<T>(raw, fallback);
}

function nonempty(value: unknown, label: string): string {
  const result = typeof value === 'string' ? value.trim() : '';
  if (result === '') throw new Error(`${label}不能为空`);
  return result;
}

/** 页面启动时判定整条桥是否可用；缺方法时不抛，页面显式报错。 */
export function isAcfConsoleBridgeAvailable(): boolean {
  const api = bridge();
  if (!api) return false;
  return REQUIRED_METHODS.every((name) => typeof api[name] === 'function');
}

export async function login(input: AcfLoginInput): Promise<void> {
  const payload = {
    username: nonempty(input?.username, '用户名'),
    password: nonempty(input?.password, '密码'),
  };
  // 故意不读返回 data：它可能含 token，渲染层不持有、不缓存。
  await invokeOk('login', [payload], '登录中台失败');
}

export async function logout(): Promise<void> {
  await invokeOk('logout', [], '退出登录失败');
}

/** 未登录时主进程回 data:null；归一后仍返回 null（不伪造已登录对象）。 */
export async function getSession(): Promise<AcfSessionView | null> {
  const raw = await invokeData<unknown>('getSession', [], '登录态读取失败');
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('登录态视图格式错误');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.authenticated !== true) return null;
  return {
    username: typeof obj.username === 'string' ? obj.username : '',
    role: typeof obj.role === 'string' ? obj.role : '',
    expiresAt: typeof obj.expiresAt === 'number' && Number.isFinite(obj.expiresAt) ? obj.expiresAt : 0,
    authenticated: true,
  };
}

export async function listPendingApprovals(limit?: number): Promise<unknown> {
  const args = typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? [limit] : [];
  return invokeData<unknown>('listPendingApprovals', args, '待审批列表读取失败');
}

export async function decideApproval(input: AcfDecisionInput): Promise<void> {
  const decision = input?.decision;
  if (decision !== 'grant' && decision !== 'deny') throw new Error('审批决策只能是 grant 或 deny');
  const payload: Record<string, unknown> = {
    sessionId: nonempty(input?.sessionId, '会话 ID'),
    key: nonempty(input?.key, '审批项'),
    decision,
  };
  if (typeof input.reason === 'string' && input.reason.trim() !== '') payload.reason = input.reason.trim();
  await invokeOk('decideApproval', [payload], '审批提交失败');
}

export async function listSopDrafts(): Promise<unknown> {
  return invokeData<unknown>('listSopDrafts', [], 'SOP 草稿列表读取失败');
}

export async function publishSop(input: AcfPublishInput | GatePublishInput): Promise<void> {
  const raw: unknown = input?.bump;
  const tier: SopBump | null =
    raw === 'patch' || raw === 'minor' || raw === 'major' ? raw : null;
  const payload: Record<string, unknown> = {
    id: nonempty(input?.id, 'SOP ID'),
    // 档位字符串优先；旧 boolean 契约原样透传，主进程两种都认。
    bump: tier ?? (input?.bump === true),
  };
  if (typeof input?.changelog === 'string' && input.changelog.trim() !== '') {
    payload.changelog = input.changelog.trim();
  }
  await invokeOk('publishSop', [payload], 'SOP 发布失败');
}

export async function assignSop(input: AcfAssignInput): Promise<void> {
  const payload = {
    id: nonempty(input?.id, 'SOP ID'),
    version: nonempty(input?.version, 'SOP 版本'),
    executorId: nonempty(input?.executorId, '执行器 ID'),
    executorAddress: nonempty(input?.executorAddress, '执行器地址'),
  };
  await invokeOk('assignSop', [payload], 'SOP 指派失败');
}

export async function listExecutors(): Promise<unknown> {
  return invokeData<unknown>('listExecutors', [], '执行器列表读取失败');
}

export async function listProjects(): Promise<unknown> {
  return invokeData<unknown>('listProjects', [], '项目列表读取失败');
}

export async function getSystemConfig(key: string): Promise<unknown> {
  return invokeData<unknown>('getSystemConfig', [nonempty(key, '配置键')], '配置读取失败');
}

/**
 * D3 设备三方法：刻意不进 REQUIRED_METHODS —— lead 在 D4 接 preload/d.ts 前，
 * 旧 preload 缺这三个方法时只让本功能原位报错，不把整条桥判为不可用。
 * requireFn 的 typeof 守卫保证缺方法时抛可读 Error 而非 TypeError 崩树。
 */
export async function registerForUser(input: AcfRegisterInput): Promise<unknown> {
  const payload: Record<string, unknown> = {
    appName: nonempty(input?.appName, '执行器名称'),
    address: nonempty(input?.address, '执行器地址'),
  };
  if (typeof input?.deviceFingerprint === 'string' && input.deviceFingerprint.trim() !== '') {
    payload.deviceFingerprint = input.deviceFingerprint.trim();
  }
  if (typeof input?.type === 'string' && input.type.trim() !== '') payload.type = input.type.trim();
  if (typeof input?.version === 'string' && input.version.trim() !== '') payload.version = input.version.trim();
  if (Array.isArray(input?.capabilities)) payload.capabilities = input.capabilities;
  if (Array.isArray(input?.runtime)) payload.runtime = input.runtime;
  return invokeData<unknown>('registerForUser', [payload], '一键注册失败');
}

export async function listMyExecutors(): Promise<unknown> {
  return invokeData<unknown>('listMyExecutors', [], '我的设备列表读取失败');
}

export async function requestBinding(input: AcfBindingRequestInput): Promise<unknown> {
  const payload = { executorId: nonempty(input?.executorId, '设备 ID') };
  return invokeData<unknown>('requestBinding', [payload], '关联申请提交失败');
}

/** 可选探针；后端未提供时返回 ok:false，不打断任何主流程。 */
export async function testConnection(): Promise<{ ok: boolean; error?: string }> {
  const fn = bridge()?.testConnection;
  if (typeof fn !== 'function') return { ok: false, error: '连接探测接口不可用' };
  try {
    const raw = await fn();
    expectOk(raw, '连接探测失败');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: ipcErrorMessage(err) || '连接探测失败' };
  }
}

/* ── C1（R361）：本机 personal 节点 ──────────────────────────────────────── */

function personalNodeBridge(): Partial<PersonalNodeBridge> | null {
  if (typeof window === 'undefined') return null;
  const host = (window as unknown as {
    electronAPI?: { personalNode?: Partial<PersonalNodeBridge> };
  }).electronAPI;
  return host?.personalNode ?? null;
}

function requirePersonalNodeFn(name: keyof PersonalNodeBridge): (...args: unknown[]) => Promise<unknown> {
  const fn = personalNodeBridge()?.[name];
  if (typeof fn !== 'function') {
    throw new Error('本机节点状态接口不可用（请更新执行器桌面端）');
  }
  return fn as (...args: unknown[]) => Promise<unknown>;
}

/** 读取本机节点脱敏状态；未登录/未安装时返回 null（页面据此显示提示）。 */
export async function getPersonalNodeStatus(): Promise<PersonalNodeStatusView | null> {
  const fn = requirePersonalNodeFn('getStatus');
  let raw: unknown;
  try {
    raw = await fn();
  } catch (err) {
    throw new Error(ipcErrorMessage(err) || '本机节点状态读取失败');
  }
  const env = normalizeEnvelope<PersonalNodeStatusView | null>(raw, '本机节点状态读取失败');
  return env.data ?? null;
}

/** 手动重连：清退避并立即重新注册/心跳。 */
export async function reconnectPersonalNode(): Promise<PersonalNodeStatusView | null> {
  const fn = requirePersonalNodeFn('reconnect');
  let raw: unknown;
  try {
    raw = await fn();
  } catch (err) {
    throw new Error(ipcErrorMessage(err) || '本机节点重连失败');
  }
  const env = normalizeEnvelope<PersonalNodeStatusView | null>(raw, '本机节点重连失败');
  return env.data ?? null;
}

/** 订阅主进程状态广播；桥缺失时返回空退订函数（页面不炸）。 */
export function onPersonalNodeChanged(cb: (status: PersonalNodeStatusView) => void): () => void {
  const fn = personalNodeBridge()?.onChanged;
  if (typeof fn !== 'function') return () => undefined;
  try {
    return fn(cb);
  } catch {
    return () => undefined;
  }
}

export type { AcfEnvelope };
