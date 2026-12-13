/**
 * AcfConsole 纯函数层：无 React / Electron 依赖，selftest 直接驱动。
 *
 * 只做三件事：①信封/列表守卫（错误不吞）；②脱敏会话视图与状态机；
 * ③列表排序 + 状态标签投影。所有输入都当不可信数据处理。
 */

import type {
  AcfSessionView,
  ApprovalView,
  ConsoleStage,
  ExecutorView,
  DeviceView,
  ProjectView,
  SopDraftView,
  AcfStatusToken,
  AcfDeviceSource,
  AcfBindingStatusToken,
} from './types';

/**
 * D3 设备能力文案：zh/en 成对（lead 统一 i18n 前，先内联在本文件，由页面
 * createDeviceTexts(getRendererLocale()) 注入 locale）。键位两侧严格一致。
 */
export const DEVICE_TEXTS: Record<'zh' | 'en', Record<string, string>> = {
  zh: {
    'device.title': '我的设备',
    'device.desc': '登录账号下关联的执行器（含一键注册与直接注册）',
    'device.source.login': '登录注册',
    'device.source.direct': '直接注册',
    'device.source.unknown': '未知来源',
    'device.status.online': '在线',
    'device.status.offline': '离线',
    'device.status.unknown': '状态未知',
    'device.binding.none': '未申请',
    'device.binding.pending': '待管理员审批',
    'device.binding.granted': '已批准',
    'device.binding.denied': '已拒绝',
    'device.binding.expired': '已过期',
    'device.binding.unknown': '申请状态未知',
    'device.action.manageApps': '管理应用',
    'device.action.requestBinding': '申请关联',
    'device.action.register': '一键注册本机为我的设备',
    'device.action.retry': '重试',
    // FR-07：讲清用途，并与「本机节点」划清界限。只陈述实现成立的事实：
    // register-for-user 注册的是执行器并绑定到当前账号（用于接收中台任务）；
    // 工位身份走另一条接口（/api/nodes/register），登录即自动完成，见本机节点卡片。
    'device.register.hint': '把这台电脑的执行器注册到你的账号下，用来接收中台下发的任务；与「本机节点」的工位注册无关。',
    'device.register.noAddress': '本机地址未配置，请先在「配置」页完成执行器地址配置',
    'device.register.success': '注册成功，已关联到当前账号',
    'device.request.success': '关联申请已提交，等待管理员审批',
    'device.request.repeat': '已存在关联申请',
    'device.empty': '当前账号还没有关联设备，可用上方按钮一键注册本机',
    'device.error': '我的设备列表读取失败',
    'device.configHint': '去配置',
  },
  en: {
    'device.title': 'My Devices',
    'device.desc': 'Executors bound to this account (login-registered and direct-registered)',
    'device.source.login': 'Login',
    'device.source.direct': 'Direct',
    'device.source.unknown': 'Unknown source',
    'device.status.online': 'Online',
    'device.status.offline': 'Offline',
    'device.status.unknown': 'Unknown status',
    'device.binding.none': 'Not requested',
    'device.binding.pending': 'Awaiting admin',
    'device.binding.granted': 'Approved',
    'device.binding.denied': 'Denied',
    'device.binding.expired': 'Expired',
    'device.binding.unknown': 'Unknown request state',
    'device.action.manageApps': 'Manage Apps',
    'device.action.requestBinding': 'Request Binding',
    'device.action.register': 'Register this machine as my device',
    'device.action.retry': 'Retry',
    'device.register.hint': 'Registers this computer\'s executor under your account so it can receive tasks from the platform; unrelated to the workstation registration under "This device".',
    'device.register.noAddress': 'Local address is not configured — set the executor address on the Configuration tab first',
    'device.register.success': 'Registered and bound to the current account',
    'device.request.success': 'Binding request submitted, awaiting admin approval',
    'device.request.repeat': 'A binding request already exists',
    'device.empty': 'No devices bound to this account yet — use the button above to register this machine',
    'device.error': 'Failed to load my devices',
    'device.configHint': 'Open Configuration',
  },
};

/** 按 locale 取设备文案；缺键回退 en，再回退键名（绝不因缺键崩树）。 */
export function createDeviceTexts(locale: 'zh' | 'en'): (key: string) => string {
  const table = DEVICE_TEXTS[locale] ?? DEVICE_TEXTS.en;
  return (key: string): string => table[key] ?? DEVICE_TEXTS.en[key] ?? key;
}

/**
 * FR-10：网络类失败的面向用户文案（zh/en 成对）。
 *
 * 与 texts-connect.ts 的 `connection.error.network` 逐字一致：本文件被多个
 * selftest 以**零依赖** shim 加载，不能 import 取值函数，所以内联同一份文案。
 * acf-console.selftest.mjs 钉住两处一致，改一处必须同步另一处。
 */
export const CONSOLE_NETWORK_ERROR_TEXTS: Record<'zh' | 'en', string> = {
  zh: '无法连接到中台，请检查平台地址是否正确、中台服务是否已启动，以及本机网络。',
  en: 'Cannot reach the platform. Check that the platform URL is correct, the platform service is running, and this computer has network access.',
};

/**
 * 网络类失败的稳定判据（纯函数）。
 *
 * 主进程 client.ts 只在 **fetch 本身抛错 / 超时** 时产出这两种形态（前缀由主进程
 * 自己拼，服务端 message 不会带）：
 *   · `网络请求失败：<底层原因>`（fetch failed / ECONNREFUSED / ECONNRESET / …）
 *   · `请求超时 (<n>ms)`
 * 业务错误（用户名或密码错误、权限不足、HTTP 4xx/5xx）来自服务端 message 或
 * `HTTP <status>`，**不匹配**任一判据，原样透出——绝不能把「密码错误」说成网络问题。
 * 裸底层码只作防御：万一主进程不再加前缀，也不至于把技术原文直接给用户。
 */
const NETWORK_ERROR_PREFIXES = ['网络请求失败：', '网络请求失败:', '请求超时'];
const NETWORK_ERROR_CODES = /(?:^|[\s:([])(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|EPIPE)(?:$|[\s)\]])/i;
const NETWORK_ERROR_PHRASES = /fetch failed|failed to fetch|load failed|networkerror|network error|socket hang up|other side closed|undici/i;

/** 判定一条主进程错误文案是否属于「连不上中台」的网络类失败。 */
export function isConsoleNetworkError(message: unknown): boolean {
  if (typeof message !== 'string' || message === '') return false;
  const text = message.trim();
  if (NETWORK_ERROR_PREFIXES.some((prefix) => text.startsWith(prefix))) return true;
  if (/^请求超时\s*\(/.test(text)) return true;
  if (NETWORK_ERROR_CODES.test(text)) return true;
  return NETWORK_ERROR_PHRASES.test(text);
}

/**
 * 当前界面语言（'zh' | 'en'）。main.tsx 在求值各模块前把**已解析**的界面语言写进
 * `<html lang>`（'en' 或 'zh-CN'），与 resolveRendererLocale 同源——这里读它而不
 * import i18n.ts（保持本文件零运行时依赖）。读不到（非浏览器/selftest）按中文。
 */
export function consoleErrorLocale(): 'zh' | 'en' {
  try {
    const lang = typeof document !== 'undefined' ? document.documentElement.lang : '';
    return /^en\b/i.test(String(lang ?? '')) ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

/**
 * 把网络类失败改写成面向用户的文案；其它错误原样返回（纯函数，不改语义）。
 * 空串回退 fallback，保持 normalizeEnvelope 既有行为。
 */
export function consoleErrorText(message: string, fallback: string, locale: 'zh' | 'en' = consoleErrorLocale()): string {
  if (message.trim() === '') return fallback;
  if (isConsoleNetworkError(message)) return CONSOLE_NETWORK_ERROR_TEXTS[locale] ?? CONSOLE_NETWORK_ERROR_TEXTS.zh;
  return message;
}

export interface NormalizedEnvelope<T> {
  ok: true;
  data: T | undefined;
}

/**
 * 归一化 `{ok,data,error}`；ok!==true 抛带主进程错误文案的 Error。
 * FR-10：网络类失败（连不上 / 超时）在这里改写成面向用户、指向「平台地址」的一句话；
 * 业务错误原样透出。「重试」按钮由调用方的 onRetry 提供，不在这里处理。
 */
export function normalizeEnvelope<T>(raw: unknown, fallback: string): NormalizedEnvelope<T> {
  if (!raw || typeof raw !== 'object') throw new Error(fallback);
  const obj = raw as Record<string, unknown>;
  if (obj.ok !== true) {
    const message = typeof obj.error === 'string' && obj.error.trim() !== ''
      ? obj.error.trim()
      : fallback;
    throw new Error(consoleErrorText(message, fallback));
  }
  return { ok: true, data: obj.data as T | undefined };
}

/** 读取信封 data；合法 data:null 允许，缺失 data 键按格式错误抛。 */
export function readEnvelopeData<T>(raw: unknown, fallback: string): T {
  const { data } = normalizeEnvelope<T>(raw, fallback);
  if (data === undefined) throw new Error(`${fallback}（响应缺少 data）`);
  return data as T;
}

/** 只验 ok/error，不要求 data（logout/decide/publish/assign/login 用）。 */
export function expectOk(raw: unknown, fallback: string): void {
  normalizeEnvelope<unknown>(raw, fallback);
}

export function expectArray<T>(value: unknown, fallback: string): T[] {
  if (!Array.isArray(value)) throw new Error(fallback);
  return value as T[];
}

/** admin-api 列表有两种形态：裸数组或 `{items:[...]}`。 */
export function readList<T>(value: unknown, fallback: string): T[] {
  if (Array.isArray(value)) return value as T[];
  if (value && typeof value === 'object' && Array.isArray((value as Record<string, unknown>).items)) {
    return (value as Record<string, unknown>).items as T[];
  }
  throw new Error(fallback);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function timeOf(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value !== 'string') return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b, 'en', { sensitivity: 'base' });
}

/**
 * 脱敏会话视图：只挑四个白名单字段，token/refresh/password 等一律不进渲染层。
 * 未登录（null / authenticated !== true）返回 null；已登录但字段非法抛显式错误。
 */
export function sanitizeSessionView(raw: unknown): AcfSessionView | null {
  if (raw === null || raw === undefined) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('登录态视图格式错误');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.authenticated !== true) return null;
  const username = text(obj.username);
  if (username === '') throw new Error('登录态视图缺少用户名');
  const role = text(obj.role);
  const expiresAt = typeof obj.expiresAt === 'number' && Number.isFinite(obj.expiresAt)
    ? obj.expiresAt
    : 0;
  return { username, role, expiresAt, authenticated: true };
}

/**
 * 会话失效错误判据（纯函数）：只认明确的失效文案，大小写不敏感。
 * 普通网络错误 / 权限不足等不得误判成登出，否则会把可重试错误变成强制退出。
 */
const AUTH_INVALIDATION_MARKERS = ['登录态已失效', 'unauthorized', '401', '请重新登录'] as const;

/** 会话失效后原位错误条的明确文案（区别于主进程原始错误原文）。 */
export const AUTH_INVALIDATION_MESSAGE = '登录已失效，请重新登录';

export function isAuthInvalidationError(err: unknown): boolean {
  let message = '';
  if (err instanceof Error) message = err.message;
  else if (typeof err === 'string') message = err;
  else if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    message = err.message;
  }
  const lower = message.toLowerCase();
  return AUTH_INVALIDATION_MARKERS.some((marker) => lower.includes(marker));
}

/** expiresAt 是毫秒时间戳；非法/过期都视为未登录。 */
export function isSessionExpired(view: AcfSessionView | null, now = Date.now()): boolean {
  return !view || !Number.isFinite(view.expiresAt) || view.expiresAt <= now;
}

/**
 * 页面状态机（纯函数）：未配置 adminApiUrl → 引导配置；已配置无有效会话 → 登录；
 * 否则进入操作分区。now 可注入，便于 selftest 断言过期分支。
 */
export function consoleStageOf(input: {
  adminApiUrl?: unknown;
  session?: AcfSessionView | null;
  now?: number;
}): ConsoleStage {
  const url = text(input.adminApiUrl);
  if (url === '') return 'unconfigured';
  if (isSessionExpired(input.session ?? null, input.now ?? Date.now())) return 'login';
  return 'ready';
}

/**
 * 工作台 ↔ 中台的「统一连接判据」（纯函数）：executorToken 探活成功只代表设备已连，
 * 用户 JWT session 有效才代表中台操作台可用。三态避免「工作台已连接、console 要登录」
 * 的割裂文案：device-offline / device-only / console-ready。
 */
export type ConsoleLinkStage = 'device-offline' | 'device-only' | 'console-ready';

export function consoleLinkStageOf(input: {
  connected: boolean;
  session?: AcfSessionView | null;
  now?: number;
}): ConsoleLinkStage {
  if (!input.connected) return 'device-offline';
  if (isSessionExpired(input.session ?? null, input.now ?? Date.now())) return 'device-only';
  return 'console-ready';
}

/** 待审批徽标计数：裸数组 / {data:[]} / {total:N} 三种后端形态都兼容，脏值归零。 */
export function pendingApprovalCountOf(raw: unknown): number {
  if (Array.isArray(raw)) return raw.length;
  const obj = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  if (!obj) return 0;
  if (Array.isArray(obj.data)) return obj.data.length;
  return typeof obj.total === 'number' && Number.isFinite(obj.total) && obj.total > 0
    ? Math.floor(obj.total)
    : 0;
}

/** 执行器行定位判据：executorId 或 address 命中都算（本机程序列表可能只给地址）。 */
export function isExecutorFocused(
  item: { id: string; address?: string },
  focus: string | null | undefined,
): boolean {
  if (!focus) return false;
  return item.id === focus || (!!item.address && item.address === focus);
}

/** 发布档位白名单；非法值一律回落 patch（与后端 PublishSopDto 的 @IsIn 对齐）。 */
export type SopBump = 'patch' | 'minor' | 'major';

export function normalizeSopBump(value: unknown): SopBump {
  return value === 'minor' || value === 'major' ? value : 'patch';
}

/**
 * 管理面高级操作门禁：UserRole.ADMIN 的落库字面量是小写 'admin'
 * （apps/admin-api/src/modules/users/entities/user.entity.ts:11）。
 * 大小写容忍只为兼容旧数据；缺角色一律按 USER 处理。
 */
export function isAdminSession(session: AcfSessionView | null): boolean {
  return typeof session?.role === 'string' && session.role.trim().toLowerCase() === 'admin';
}

/** 常用配置键下拉候选：纯前端常量，点选只填查询框，不下发任何写操作。 */
export const COMMON_CONFIG_KEYS: readonly string[] = [
  'agent.collab.sopPolicy.permissionPolicy',
  'agent.collab.sopPolicy.allowedProfiles',
  'agent.policy.writeRequiresApproval',
  'agent.policy.dangerousRequiresApproval',
  'agent.budget.maxSteps',
  'agent.trigger.enabled',
  'telemetry.ttfv.enabled',
];

/** 下拉选择写入查询框：空占位项保持原值，避免误清已填的 key。 */
export function applyConfigKeyPreset(current: string, selected: string): string {
  const next = text(selected);
  return next === '' ? text(current) : next;
}

/** 指派预填（纯函数）：不改入参，保留每张 SOP 的版本，写入执行器 id/address。 */
export function prefillAssignInputs<T extends { version: string; executorId: string; executorAddress: string }>(
  inputs: Record<string, T>,
  executorId: string,
  executorAddress: string,
): Record<string, T> {
  const next: Record<string, T> = {};
  for (const [id, value] of Object.entries(inputs)) {
    next[id] = { ...value, executorId, executorAddress };
  }
  return next;
}

export function approvalStatusToken(value: unknown): AcfStatusToken {
  const status = text(value).toLowerCase();
  if (status === 'pending' || status === 'waiting' || status === 'waiting_approval') return 'pending';
  if (status === 'granted' || status === 'approved' || status === 'consumed') return 'granted';
  if (status === 'denied' || status === 'rejected') return 'denied';
  if (status === 'expired') return 'expired';
  return 'unknown';
}

export function sopStatusToken(value: unknown): AcfStatusToken {
  const status = text(value).toLowerCase();
  if (status === 'draft') return 'draft';
  if (status === 'published') return 'published';
  if (status === 'deprecated' || status === 'archived') return 'deprecated';
  return 'unknown';
}

export function executorStatusToken(value: unknown): AcfStatusToken {
  const status = text(value).toLowerCase();
  if (status === 'online' || status === 'ready' || status === 'running' || status === 'idle' || status === 'active') return 'online';
  if (status === 'offline' || status === 'stopped' || status === 'disconnected') return 'offline';
  return 'unknown';
}

export function approvalIdentity(item: Pick<ApprovalView, 'sessionId' | 'key' | 'createdAt'>): string {
  return `${item.sessionId}\u0000${item.key}\u0000${item.createdAt}`;
}

/** 审批按创建时间升序（老单先处理）；时间非法落底，再按 sessionId/key 稳定打散。 */
export function sortApprovals<T extends { createdAt?: string; sessionId?: string; key?: string }>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) => {
    // 非法/缺失时间落底：先按「时间是否有效」分层，有效层内再按时间升序。
    const aTime = timeOf(a.createdAt);
    const bTime = timeOf(b.createdAt);
    const byValidity = (aTime > 0 ? 0 : 1) - (bTime > 0 ? 0 : 1);
    if (byValidity !== 0) return byValidity;
    const byTime = aTime - bTime;
    if (byTime !== 0) return byTime;
    return compareText(text(a.sessionId) + text(a.key), text(b.sessionId) + text(b.key));
  });
}

/** SOP 按更新时间倒序；无 updatedAt 时回落 createdAt，再按标题/id 稳定。 */
export function sortSopDrafts<T extends { updatedAt?: string; createdAt?: string; title?: string; id?: string }>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) => {
    const byTime = timeOf(b.updatedAt || b.createdAt) - timeOf(a.updatedAt || a.createdAt);
    if (byTime !== 0) return byTime;
    return compareText(text(a.title) || text(a.id), text(b.title) || text(b.id));
  });
}

/** 执行器按状态（在线优先）再按名称/id；只读列表也需要稳定顺序。 */
export function sortExecutors<T extends { status?: string; name?: string; id?: string }>(
  items: readonly T[],
): T[] {
  const rank = (s: AcfStatusToken): number => (s === 'online' ? 0 : s === 'unknown' ? 1 : 2);
  return [...items].sort((a, b) => {
    const byStatus = rank(executorStatusToken(a.status)) - rank(executorStatusToken(b.status));
    if (byStatus !== 0) return byStatus;
    return compareText(text(a.name) || text(a.id), text(b.name) || text(b.id));
  });
}

/** 项目按更新时间倒序，再按名称/id。 */
export function sortProjects<T extends { updatedAt?: string; createdAt?: string; name?: string; id?: string }>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) => {
    const byTime = timeOf(b.updatedAt || b.createdAt) - timeOf(a.updatedAt || a.createdAt);
    if (byTime !== 0) return byTime;
    return compareText(text(a.name) || text(a.id), text(b.name) || text(b.id));
  });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function toApprovalViews(value: unknown, fallback: string): ApprovalView[] {
  const rows = readList<unknown>(value, fallback)
    .map(asRecord)
    .filter((row): row is Record<string, unknown> => row !== null);
  const views: ApprovalView[] = [];
  for (const row of rows) {
    const sessionId = text(row.sessionId) || text(row.id);
    const key = text(row.key) || text(row.approvalKey);
    if (!sessionId || !key) continue; // 缺主键的脏行不渲染，避免 React key 冲突
    const createdAt = text(row.createdAt) || text(row.created_time);
    views.push({
      sessionId,
      key,
      reason: text(row.reason),
      toolName: text(row.toolName) || text(row.tool),
      createdAt,
      status: text(row.status) || 'pending',
      identity: approvalIdentity({ sessionId, key, createdAt }),
    });
  }
  return sortApprovals(views);
}

export function toSopDraftViews(value: unknown, fallback: string): SopDraftView[] {
  const rows = readList<unknown>(value, fallback)
    .map(asRecord)
    .filter((row): row is Record<string, unknown> => row !== null);
  const views: SopDraftView[] = [];
  for (const row of rows) {
    const id = text(row.id);
    if (!id) continue;
    views.push({
      id,
      slug: text(row.slug),
      title: text(row.title) || text(row.slug),
      currentVersion: text(row.currentVersion) || text(row.version),
      status: text(row.status) || 'draft',
      updatedAt: text(row.updatedAt) || text(row.createdAt),
      createdBy: text(row.createdBy),
    });
  }
  return sortSopDrafts(views);
}

export function toExecutorViews(value: unknown, fallback: string): ExecutorView[] {
  const rows = readList<unknown>(value, fallback)
    .map(asRecord)
    .filter((row): row is Record<string, unknown> => row !== null);
  const views: ExecutorView[] = [];
  for (const row of rows) {
    const id = text(row.id);
    if (!id) continue;
    views.push({
      id,
      name: text(row.name),
      address: text(row.address) || text(row.endpoint),
      status: text(row.status),
    });
  }
  return sortExecutors(views);
}

/**
 * 设备来源标签判据：只有 login / direct 两种真实来源，其它一律 unknown，
 * 绝不把后端脏值原样渲染成标签 class。
 */
export function deviceSourceToken(value: unknown): AcfDeviceSource {
  const source = text(value).toLowerCase();
  if (source === 'login') return 'login';
  if (source === 'direct') return 'direct';
  return 'unknown';
}

/**
 * 关联申请状态判据（纯函数）：既吃裸 data，也吃 `{ok,data}` 信封。
 * repeat 只表示"已有同 key 申请"，真实阶段以 status 为准；缺 status 但
 * repeat=true 时按 pending 处理（已提交待审），两者都没有才 none。
 */
export function bindingRequestToken(value: unknown): AcfBindingStatusToken {
  if (value === undefined || value === null) return 'none';
  let obj: Record<string, unknown> | null = asRecord(value);
  if (!obj) return 'none';
  // 信封：ok:false 视为未建立状态；ok:true 取 data。
  if ('ok' in obj) {
    if (obj.ok !== true) return 'none';
    obj = asRecord(obj.data);
    if (!obj) return 'none';
  }
  const raw = text(obj.status ?? obj.state).toLowerCase();
  if (raw === 'pending' || raw === 'waiting' || raw === 'waiting_approval' || raw === 'submitted') return 'pending';
  if (raw === 'granted' || raw === 'approved' || raw === 'consumed') return 'granted';
  if (raw === 'denied' || raw === 'rejected') return 'denied';
  if (raw === 'expired') return 'expired';
  if (obj.repeat === true) return 'pending';
  return 'none';
}

/**
 * 我的设备排序：在线优先 → 来源（login 优先于 direct）→ 名称/id。
 * 全部只读视图也保持稳定顺序，避免每次拉取列表行跳位。
 */
export function sortMyDevices<T extends { status?: string; source?: string; name?: string; id?: string }>(
  items: readonly T[],
): T[] {
  const statusRank = (s: AcfStatusToken): number => (s === 'online' ? 0 : s === 'unknown' ? 1 : 2);
  const sourceRank = (s: AcfDeviceSource): number => (s === 'login' ? 0 : s === 'direct' ? 1 : 2);
  return [...items].sort((a, b) => {
    const byStatus = statusRank(executorStatusToken(a.status)) - statusRank(executorStatusToken(b.status));
    if (byStatus !== 0) return byStatus;
    const bySource = sourceRank(deviceSourceToken(a.source)) - sourceRank(deviceSourceToken(b.source));
    if (bySource !== 0) return bySource;
    return compareText(text(a.name) || text(a.id), text(b.name) || text(b.id));
  });
}

/**
 * GET /api/executors/mine 的行的归一：source 读 row.source（兼容 binding.source），
 * name 读 name/appName，审批态由 bindingStates[executorId] 提供（可选）。
 */
export function toMyDeviceViews(
  value: unknown,
  fallback: string,
  bindingStates: Record<string, { key: string; status: AcfBindingStatusToken }> = {},
): DeviceView[] {
  const rows = readList<unknown>(value, fallback)
    .map(asRecord)
    .filter((row): row is Record<string, unknown> => row !== null);
  const views: DeviceView[] = [];
  for (const row of rows) {
    const id = text(row.id);
    if (!id) continue;
    const source = deviceSourceToken(row.source ?? (asRecord(row.binding)?.source));
    const approvalKey = text(row.approvalKey);
    const approval = asRecord(row.approval);
    const approvalStatus = text(row.bindingStatus ?? row.approvalStatus ?? approval?.status);
    const binding = bindingStates[id];
    views.push({
      id,
      name: text(row.name) || text(row.appName),
      address: text(row.address) || text(row.endpoint),
      status: text(row.status),
      source,
      // 绝不把执行器 status（online/offline）当审批态；无显式阶段但有 key 时按待审。
      bindingStatus:
        binding?.status ??
        bindingRequestToken({ approvalKey, status: approvalStatus || undefined, repeat: !!approvalKey }),
      bindingKey: binding?.key ?? approvalKey,
    });
  }
  return sortMyDevices(views);
}

export function toProjectViews(value: unknown, fallback: string): ProjectView[] {
  const rows = readList<unknown>(value, fallback)
    .map(asRecord)
    .filter((row): row is Record<string, unknown> => row !== null);
  const views: ProjectView[] = [];
  for (const row of rows) {
    const id = text(row.id);
    if (!id) continue;
    views.push({
      id,
      name: text(row.name) || text(row.slug),
      description: text(row.description),
      createdAt: text(row.createdAt),
      updatedAt: text(row.updatedAt) || text(row.createdAt),
    });
  }
  return sortProjects(views);
}

/** 配置查询只读展示：对象走 pretty JSON，标量走 String，null/undefined 显式占位。 */
export function formatConfigValue(value: unknown): string {
  if (value === undefined || value === null) return '—';
  if (typeof value === 'string') return value;
  try {
    const json = JSON.stringify(value, null, 2);
    return json === undefined ? '—' : json;
  } catch {
    return String(value);
  }
}
