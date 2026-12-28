/**
 * Wave 42 DESK-3 — 「本地文件夹 → 知识库」同步的渲染层类型化 IPC 包装。
 *
 * 目的：在 lead 尚未把 5 条请求通道 + 1 条广播接进 `preload/index.ts` 与
 * `renderer/electron-api.d.ts` 之前，本切片（KbSyncSection.tsx）也能独立编译并
 * 安全降级：
 *  - 运行期只通过 `window.electronAPI.acfConsole.*` 的 typeof 守卫取方法，缺方法
 *    不发 IPC、抛 KbSyncBridgeError('bridge_missing')，不炸 React 树；
 *  - 所有请求统一归一 preload `invokeAcfConsole` 的 `{ ok, data | error }` 信封；
 *  - 快照做形状收窄（字段白名单 / 计数非负 / 枚举收敛），坏数据不直接进 UI。
 *
 * 与 preload 对应的字面量 channel（与 main/acf-console/kb-folder-sync-ipc.ts 严格一致）：
 *   acfConsole:kbSyncList / kbSyncPickAndAdd / kbSyncRemove / kbSyncTogglePause / kbSyncNow
 * 广播：acfConsole:kbSyncStatusChanged → KbSyncStatusSnapshot
 */

export type KbSyncVisibility = 'private' | 'authenticated';

export interface KbSyncRuleStatus {
  id: string;
  folderPath: string;
  kbFolder: string;
  visibility: KbSyncVisibility;
  paused: boolean;
  syncedCount: number;
  pendingCount: number;
  errorCount: number;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface KbSyncStatusSnapshot {
  rules: KbSyncRuleStatus[];
}

export interface KbSyncPickAndAddInput {
  kbFolder?: string;
  /** UI 的 team 映射后端 authenticated；缺省 private。 */
  visibility?: KbSyncVisibility;
}

/** 与 main / preload 侧逐字对齐的 channel 字面量。 */
export const KB_SYNC_IPC_CHANNELS = {
  list: 'acfConsole:kbSyncList',
  pickAndAdd: 'acfConsole:kbSyncPickAndAdd',
  remove: 'acfConsole:kbSyncRemove',
  togglePause: 'acfConsole:kbSyncTogglePause',
  syncNow: 'acfConsole:kbSyncNow',
  statusChanged: 'acfConsole:kbSyncStatusChanged',
} as const;

export type KbSyncBridgeErrorCode = 'bridge_missing' | 'request_failed';

export class KbSyncBridgeError extends Error {
  readonly code: KbSyncBridgeErrorCode;

  constructor(code: KbSyncBridgeErrorCode, message: string) {
    super(message);
    this.name = 'KbSyncBridgeError';
    this.code = code;
  }
}

/** preload 侧应在 `electronAPI.acfConsole.*` 上暴露的方法形状（lead 接线对照）。 */
export interface KbSyncPreloadBridge {
  kbSyncList: () => Promise<unknown>;
  kbSyncPickAndAdd: (input: KbSyncPickAndAddInput) => Promise<unknown>;
  kbSyncRemove: (input: { id: string }) => Promise<unknown>;
  kbSyncTogglePause: (input: { id: string; paused?: boolean }) => Promise<unknown>;
  kbSyncNow: (input?: { id?: string }) => Promise<unknown>;
  onKbSyncStatusChanged: (handler: (payload: unknown) => void) => () => void;
}

type BridgeHost = Partial<KbSyncPreloadBridge>;

function bridge(): BridgeHost | null {
  if (typeof window === 'undefined') return null;
  const host = (window as unknown as {
    electronAPI?: { acfConsole?: BridgeHost };
  }).electronAPI;
  return host?.acfConsole ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function asTextOrNull(value: unknown, max: number): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return value.trim().slice(0, max);
}

function asCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

export function normalizeKbSyncRuleStatus(raw: unknown): KbSyncRuleStatus | null {
  if (!isRecord(raw)) return null;
  const id = asText(raw.id, 80);
  const folderPath = asText(raw.folderPath, 4096);
  if (!id || !folderPath) return null;
  return {
    id,
    folderPath,
    kbFolder: asText(raw.kbFolder, 500),
    visibility: raw.visibility === 'authenticated' ? 'authenticated' : 'private',
    paused: raw.paused === true,
    syncedCount: asCount(raw.syncedCount),
    pendingCount: asCount(raw.pendingCount),
    errorCount: asCount(raw.errorCount),
    lastSyncAt: asTextOrNull(raw.lastSyncAt, 40),
    lastError: asTextOrNull(raw.lastError, 300),
  };
}

export function normalizeKbSyncSnapshot(raw: unknown): KbSyncStatusSnapshot {
  if (!isRecord(raw) || !Array.isArray(raw.rules)) return { rules: [] };
  const rules: KbSyncRuleStatus[] = [];
  for (const item of raw.rules) {
    const rule = normalizeKbSyncRuleStatus(item);
    if (rule) rules.push(rule);
  }
  return { rules };
}

/** 当前客户端构建是否已挂上同步桥（旧 preload 缺方法时为 false，UI 显示升级提示）。 */
export function hasKbSyncBridge(): boolean {
  const host = bridge();
  return !!host && typeof host.kbSyncList === 'function';
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim().slice(0, 240);
  return typeof err === 'string' && err.trim() ? err.trim().slice(0, 240) : '';
}

async function invokeSnapshot(
  method: keyof KbSyncPreloadBridge,
  ...args: unknown[]
): Promise<KbSyncStatusSnapshot> {
  const host = bridge();
  const fn = host?.[method];
  if (!host || typeof fn !== 'function') {
    throw new KbSyncBridgeError('bridge_missing', 'kb_sync_bridge_missing');
  }
  let raw: unknown;
  try {
    raw = await (fn as (...callArgs: unknown[]) => Promise<unknown>).apply(host, args);
  } catch (err) {
    throw new KbSyncBridgeError('request_failed', errorMessage(err) || 'kb_sync_failed');
  }
  if (!isRecord(raw)) {
    throw new KbSyncBridgeError('request_failed', 'kb_sync_invalid_reply');
  }
  if (raw.ok === false) {
    throw new KbSyncBridgeError('request_failed', asText(raw.error, 240) || 'kb_sync_failed');
  }
  const data = raw.ok === true && 'data' in raw ? raw.data : raw;
  return normalizeKbSyncSnapshot(data);
}

/** 列出全部同步规则状态（不会触发 OS 选择器）。 */
export async function listKbSyncRules(): Promise<KbSyncStatusSnapshot> {
  return invokeSnapshot('kbSyncList');
}

/** 弹 OS 目录选择器并新增一条同步规则（用户取消 = 原快照无变更）。 */
export async function pickAndAddKbSyncFolder(
  input: KbSyncPickAndAddInput = {},
): Promise<KbSyncStatusSnapshot> {
  const payload: KbSyncPickAndAddInput = {
    visibility: input.visibility === 'authenticated' ? 'authenticated' : 'private',
  };
  const kbFolder = asText(input.kbFolder, 500);
  if (kbFolder) payload.kbFolder = kbFolder;
  return invokeSnapshot('kbSyncPickAndAdd', payload);
}

/** 移除一条同步规则（不删除知识库中已同步的文档）。 */
export async function removeKbSyncRule(id: string): Promise<KbSyncStatusSnapshot> {
  return invokeSnapshot('kbSyncRemove', { id: asText(id, 80) });
}

/** 暂停 / 恢复一条规则（不传 paused 时取反）。 */
export async function toggleKbSyncPause(
  id: string,
  paused?: boolean,
): Promise<KbSyncStatusSnapshot> {
  const payload: { id: string; paused?: boolean } = { id: asText(id, 80) };
  if (typeof paused === 'boolean') payload.paused = paused;
  return invokeSnapshot('kbSyncTogglePause', payload);
}

/** 立即同步单条规则（id 省略 = 全部规则）；冲突条目会先刷新远端版本再重试。 */
export async function syncKbRuleNow(id?: string): Promise<KbSyncStatusSnapshot> {
  const cleanId = asText(id, 80);
  return invokeSnapshot('kbSyncNow', cleanId ? { id: cleanId } : {});
}

/** 订阅主进程状态广播（返回退订函数；旧 preload 缺方法时返回 no-op）。 */
export function subscribeKbSyncStatusChanged(
  handler: (snapshot: KbSyncStatusSnapshot) => void,
): () => void {
  const host = bridge();
  const subscribe = host?.onKbSyncStatusChanged;
  if (!host || typeof subscribe !== 'function' || typeof handler !== 'function') {
    return () => undefined;
  }
  let unsubscribe: unknown;
  try {
    unsubscribe = subscribe.call(host, (payload: unknown) => {
      try {
        handler(normalizeKbSyncSnapshot(payload));
      } catch {
        /* 坏广播不炸订阅方 */
      }
    });
  } catch {
    return () => undefined;
  }
  return () => {
    try {
      if (typeof unsubscribe === 'function') (unsubscribe as () => void)();
    } catch {
      /* 退订失败忽略 */
    }
  };
}