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
import { createCfgTexts, resolveRendererLocale } from '../i18n';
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
  AcfEmployeeSessionStartInput,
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

/** EN-04：fallback 一律走 i18n key（本层不保留中文硬编码）。 */
const t = createCfgTexts(resolveRendererLocale(() => navigator.language));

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
    throw new Error(t('acfConsole.error.bridgeMissing'));
  }
  return fn as InvokeFn;
}

async function invokeOk(name: BridgeMethod, args: unknown[], fallback: string): Promise<void> {
  const fn = requireFn(name);
  let raw: unknown;
  try {
    raw = await fn(...args);
  } catch (err) {
    // DK-04：preload 直接 reject 的内部码同样走 EN-04 收敛。
    throw new Error(acfErrorMessage(err, fallback));
  }
  try {
    expectOk(raw, fallback);
  } catch (err) {
    // DK-04：信封里的内部兜底码（acf_console_failed 等）在 API 层统一收敛，
    // 页面只看到本地化业务文案；EN-04 的 acfErrorMessage 是唯一映射口径。
    throw new Error(acfErrorMessage(err, fallback));
  }
}

async function invokeData<T>(name: BridgeMethod, args: unknown[], fallback: string): Promise<T> {
  return callData(requireFn(name), args, fallback, (err) => acfErrorMessage(err, fallback));
}

/**
 * 共用的「调一次 + 归一信封 + 收敛错误文案」实现。
 * 抽出来是为了让员工会话能换错误映射口径（403/429 走既有 acf-console 文案），
 * 但**调用次数恒为一次**：任何失败直接抛，绝不在这里重试、更不去掉 nodeId 重试。
 */
async function callData<T>(
  fn: InvokeFn,
  args: unknown[],
  fallback: string,
  mapError: (err: unknown) => string,
): Promise<T> {
  let raw: unknown;
  try {
    raw = await fn(...args);
  } catch (err) {
    // DK-04：preload 直接 reject 的内部码同样走 EN-04 收敛。
    throw new Error(mapError(err));
  }
  try {
    return readEnvelopeData<T>(raw, fallback);
  } catch (err) {
    // DK-04：同 invokeOk——内部码绝不允许穿透到「我的设备」等分区错误条。
    throw new Error(mapError(err));
  }
}

function nonempty(value: unknown, label: string): string {
  const result = typeof value === 'string' ? value.trim() : '';
  if (result === '') throw new Error(t(label));
  return result;
}

const INTERNAL_ERROR_CODES = new Set(['acf_console_failed', 'local_agent_failed']);

/**
 * EN-04：把内部错误码 / i18n 键名收敛成页面兜底文案。业务错误原样返回，
 * 只有 preload 兜底码与裸键名不直接暴露给用户。
 */
export function acfErrorMessage(err: unknown, fallbackKey: string): string {
  const message = ipcErrorMessage(err).trim();
  if (message === '' || INTERNAL_ERROR_CODES.has(message)) return t(fallbackKey);
  const key = message.match(/^acfConsole\.[A-Za-z0-9_.]+/)?.[0];
  if (key) return t(key);
  return message;
}

/**
 * 员工会话 403/429 判据（纯函数）：只认明确的 HTTP 状态码或配额/限流语义，
 * 避免把「该设备已绑定其他账号」这类终态业务错误误判成限流。
 * 注意：这里只决定**文案**，不改变重试行为——本层没有任何重试分支。
 */
export function isEmployeeSessionLimitError(err: unknown): boolean {
  const message = ipcErrorMessage(err).trim();
  if (message === '') return false;
  if (/\bHTTP\s*(?:403|429)\b/i.test(message) || /^\s*(?:403|429)\b/i.test(message)) return true;
  return /\b(?:quota exceeded|rate limit|too many requests)\b/i.test(message)
    // 中文语义用 \u 转义书写：EN-04 守卫禁止本文件非注释代码出现中文字面量。
    // 覆盖 admin-api 真实文案：429「配额已用尽」/ 403「没有员工…有效授权」，
    // 两者 message 都带员工 UUID，必须收敛成通用业务文案再进错误条。
    || /(?:\u914d\u989d|\u989d\u5ea6).*(?:\u4e0d\u8db3|\u7528\u5b8c|\u7528\u5c3d|\u8d85\u51fa|\u4e0a\u9650)/.test(message)
    || /\u5458\u5de5.*(?:\u6709\u6548\u6388\u6743|\u6388\u6743\u672a\u901a\u8fc7|\u6388\u6743\u4e0d\u8db3)/.test(message)
    || /(?:\u8bf7\u6c42|\u64cd\u4f5c).*\u8fc7\u4e8e\u9891\u7e41/.test(message);
}

/**
 * 员工会话错误文案：403/429（含配额/限流）收敛到既有 acf-console 业务文案，
 * 不把裸 HTTP 码/英文码渲染给用户；其它业务错误（含登录失效）原样交给
 * acfErrorMessage，保持页面既有的 auth 失效 / 原位错误条路径不变。
 */
export function employeeSessionErrorMessage(err: unknown): string {
  if (isEmployeeSessionLimitError(err)) return t('acfConsole.error.employeeSessionFailed');
  return acfErrorMessage(err, 'acfConsole.error.employeeSessionFailed');
}

/**
 * 员工会话专用桥守卫：薄封装不存在时**只记 warn 并抛可读错误**（lead 裁决 C）。
 * 不开 fetch、不造扁平 API——renderer 没有 JWT，任何直连都会破坏安全边界；
 * 缺方法只让本功能原位错误条呈现，绝不把整棵树卸载。
 */
function requireEmployeeSessionFn(): InvokeFn {
  const fn = bridge()?.startEmployeeSession;
  if (typeof fn !== 'function') {
    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn('[acf-console] window.electronAPI.acfConsole.startEmployeeSession missing; update executor desktop client');
    }
    throw new Error(t('acfConsole.error.bridgeMissing'));
  }
  return fn as InvokeFn;
}

/** 页面启动时判定整条桥是否可用；缺方法时不抛，页面显式报错。 */
export function isAcfConsoleBridgeAvailable(): boolean {
  const api = bridge();
  if (!api) return false;
  return REQUIRED_METHODS.every((name) => typeof api[name] === 'function');
}

export async function login(input: AcfLoginInput): Promise<void> {
  const payload = {
    username: nonempty(input?.username, 'acfConsole.error.requiredField'),
    password: nonempty(input?.password, 'acfConsole.error.requiredField'),
  };
  // 故意不读返回 data：它可能含 token，渲染层不持有、不缓存。
  await invokeOk('login', [payload], t('acfConsole.login.error'));
}

export async function logout(): Promise<void> {
  await invokeOk('logout', [], t('acfConsole.error.logoutFailed'));
}

/** 未登录时主进程回 data:null；归一后仍返回 null（不伪造已登录对象）。 */
export async function getSession(): Promise<AcfSessionView | null> {
  const raw = await invokeData<unknown>('getSession', [], t('acfConsole.error.sessionFailed'));
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(t('acfConsole.error.sessionShape'));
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
  return invokeData<unknown>('listPendingApprovals', args, t('acfConsole.load.approvals.error'));
}

export async function decideApproval(input: AcfDecisionInput): Promise<void> {
  const decision = input?.decision;
  if (decision !== 'grant' && decision !== 'deny') throw new Error(t('acfConsole.error.badDecision'));
  const payload: Record<string, unknown> = {
    sessionId: nonempty(input?.sessionId, 'acfConsole.error.requiredField'),
    key: nonempty(input?.key, 'acfConsole.error.requiredField'),
    decision,
  };
  if (typeof input.reason === 'string' && input.reason.trim() !== '') payload.reason = input.reason.trim();
  await invokeOk('decideApproval', [payload], t('acfConsole.approval.error'));
}

export async function listSopDrafts(): Promise<unknown> {
  return invokeData<unknown>('listSopDrafts', [], t('acfConsole.load.sops.error'));
}

export async function publishSop(input: AcfPublishInput | GatePublishInput): Promise<void> {
  const raw: unknown = input?.bump;
  const tier: SopBump | null =
    raw === 'patch' || raw === 'minor' || raw === 'major' ? raw : null;
  const payload: Record<string, unknown> = {
    id: nonempty(input?.id, 'acfConsole.error.requiredField'),
    // 档位字符串优先；旧 boolean 契约原样透传，主进程两种都认。
    bump: tier ?? (input?.bump === true),
  };
  if (typeof input?.changelog === 'string' && input.changelog.trim() !== '') {
    payload.changelog = input.changelog.trim();
  }
  await invokeOk('publishSop', [payload], t('acfConsole.sop.error'));
}

export async function assignSop(input: AcfAssignInput): Promise<void> {
  const payload = {
    id: nonempty(input?.id, 'acfConsole.error.requiredField'),
    version: nonempty(input?.version, 'acfConsole.error.requiredField'),
    executorId: nonempty(input?.executorId, 'acfConsole.error.requiredField'),
    executorAddress: nonempty(input?.executorAddress, 'acfConsole.error.requiredField'),
  };
  await invokeOk('assignSop', [payload], t('acfConsole.sop.error'));
}

export async function listExecutors(): Promise<unknown> {
  return invokeData<unknown>('listExecutors', [], t('acfConsole.load.executors.error'));
}

export async function listProjects(): Promise<unknown> {
  return invokeData<unknown>('listProjects', [], t('acfConsole.load.projects.error'));
}

export async function getSystemConfig(key: string): Promise<unknown> {
  return invokeData<unknown>('getSystemConfig', [nonempty(key, 'acfConsole.error.requiredField')], t('acfConsole.config.error'));
}

/**
 * D3 设备三方法：刻意不进 REQUIRED_METHODS —— lead 在 D4 接 preload/d.ts 前，
 * 旧 preload 缺这三个方法时只让本功能原位报错，不把整条桥判为不可用。
 * requireFn 的 typeof 守卫保证缺方法时抛可读 Error 而非 TypeError 崩树。
 */
export async function registerForUser(input: AcfRegisterInput): Promise<unknown> {
  const payload: Record<string, unknown> = {
    appName: nonempty(input?.appName, 'acfConsole.error.requiredField'),
    address: nonempty(input?.address, 'acfConsole.error.requiredField'),
  };
  if (typeof input?.deviceFingerprint === 'string' && input.deviceFingerprint.trim() !== '') {
    payload.deviceFingerprint = input.deviceFingerprint.trim();
  }
  if (typeof input?.type === 'string' && input.type.trim() !== '') payload.type = input.type.trim();
  if (typeof input?.version === 'string' && input.version.trim() !== '') payload.version = input.version.trim();
  if (Array.isArray(input?.capabilities)) payload.capabilities = input.capabilities;
  if (Array.isArray(input?.runtime)) payload.runtime = input.runtime;
  return invokeData<unknown>('registerForUser', [payload], t('acfConsole.device.registerFailed'));
}

export async function listMyExecutors(): Promise<unknown> {
  return invokeData<unknown>('listMyExecutors', [], t('acfConsole.device.listFailed'));
}

export async function requestBinding(input: AcfBindingRequestInput): Promise<unknown> {
  const payload = { executorId: nonempty(input?.executorId, 'acfConsole.error.requiredField') };
  return invokeData<unknown>('requestBinding', [payload], t('acfConsole.device.bindingFailed'));
}

/**
 * 以员工身份发起会话（node 层配额接线入口）。
 * 渲染层只提供 employeeId / prompt / 可选 title；全量 nodeId 由主进程从
 * ConfigStore.personalNode 读取并在请求体里注入，渲染层无法伪造或绕过。
 * 403/429 是终态：文案收敛后原样抛给页面，不去掉 nodeId 重试、不自动重试。
 */
export async function startEmployeeSession(input: AcfEmployeeSessionStartInput): Promise<unknown> {
  const payload: Record<string, unknown> = {
    employeeId: nonempty(input?.employeeId, 'acfConsole.error.requiredField'),
    prompt: nonempty(input?.prompt, 'acfConsole.error.requiredField'),
  };
  if (typeof input?.title === 'string' && input.title.trim()) {
    payload.title = input.title.trim().slice(0, 120);
  }
  const fallback = t('acfConsole.error.employeeSessionFailed');
  const fn = requireEmployeeSessionFn();
  return callData<unknown>(fn, [payload], fallback, employeeSessionErrorMessage);
}

/** 可选探针；后端未提供时返回 ok:false，不打断任何主流程。 */
export async function testConnection(): Promise<{ ok: boolean; error?: string }> {
  const fn = bridge()?.testConnection;
  if (typeof fn !== 'function') return { ok: false, error: t('acfConsole.error.testConnectionUnavailable') };
  try {
    const raw = await fn();
    expectOk(raw, t('acfConsole.error.testConnectionFailed'));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: ipcErrorMessage(err) || t('acfConsole.error.testConnectionFailed') };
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
    throw new Error(t('acfConsole.error.nodeBridgeMissing'));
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
    throw new Error(ipcErrorMessage(err) || t('acfConsole.error.nodeStatusFailed'));
  }
  const env = normalizeEnvelope<PersonalNodeStatusView | null>(raw, t('acfConsole.error.nodeStatusFailed'));
  return env.data ?? null;
}

/** 手动重连：清退避并立即重新注册/心跳。 */
export async function reconnectPersonalNode(): Promise<PersonalNodeStatusView | null> {
  const fn = requirePersonalNodeFn('reconnect');
  let raw: unknown;
  try {
    raw = await fn();
  } catch (err) {
    throw new Error(ipcErrorMessage(err) || t('acfConsole.error.nodeReconnectFailed'));
  }
  const env = normalizeEnvelope<PersonalNodeStatusView | null>(raw, t('acfConsole.error.nodeReconnectFailed'));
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
