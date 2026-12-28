/**
 * C10：渲染层系统级热键桥（纯逻辑，无 React）。
 *
 * 主进程 IPC 由 lead 接到 acfConsole 命名空间：`globalShortcutStatus` 与
 * `globalShortcutSet`。此处只做「能力探测 + 包络归一 + 状态文案」，不直接
 * 依赖 electron-api.d.ts 的字段（接线前/旧版主进程时结构不完整也不能崩）。
 */
import type { RendererLocale } from '../i18n';

export type GlobalShortcutReason = 'unsupported' | 'conflict' | 'invalid';

export interface GlobalShortcutStatusView {
  enabled: boolean;
  registered: boolean;
  accelerator: string;
  reason: GlobalShortcutReason | null;
  detail: string | null;
}

export interface GlobalShortcutBridgeLike {
  globalShortcutStatus: () => Promise<unknown>;
  globalShortcutSet: (input: { enabled: boolean }) => Promise<unknown>;
}

interface GlobalShortcutHost {
  electronAPI?: {
    acfConsole?: {
      globalShortcutStatus?: unknown;
      globalShortcutSet?: unknown;
    };
  };
}

const REASONS: ReadonlySet<string> = new Set<GlobalShortcutReason>([
  'unsupported',
  'conflict',
  'invalid',
]);

export function toGlobalShortcutReason(value: unknown): GlobalShortcutReason | null {
  return typeof value === 'string' && REASONS.has(value)
    ? (value as GlobalShortcutReason)
    : null;
}

/** 只接受主进程的真实状态形状；坏值返回 null（调用方显示不可用/读取失败）。 */
export function normalizeGlobalShortcutStatus(value: unknown): GlobalShortcutStatusView | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.enabled !== 'boolean' || typeof raw.registered !== 'boolean') return null;
  const accelerator = typeof raw.accelerator === 'string' ? raw.accelerator : '';
  return {
    enabled: raw.enabled,
    registered: raw.registered,
    accelerator,
    reason: toGlobalShortcutReason(raw.reason),
    detail: typeof raw.detail === 'string' && raw.detail.trim() !== '' ? raw.detail : null,
  };
}

/** 两个方法都在才算桥可用（缺任意一个 → 设置页显示不可用，开关禁用）。 */
export function resolveGlobalShortcutBridge(host: unknown): GlobalShortcutBridgeLike | null {
  if (!host || typeof host !== 'object') return null;
  const acf = (host as GlobalShortcutHost).electronAPI?.acfConsole;
  if (!acf) return null;
  const status = acf.globalShortcutStatus;
  const set = acf.globalShortcutSet;
  if (typeof status !== 'function' || typeof set !== 'function') return null;
  return {
    globalShortcutStatus: () => Promise.resolve(status.call(acf)),
    globalShortcutSet: (input) => Promise.resolve(set.call(acf, input)),
  };
}

export interface GlobalShortcutStatusEnvelope {
  ok: boolean;
  status: GlobalShortcutStatusView | null;
  error: string | null;
}

/** 归一 `acfConsole:globalShortcutStatus` 的 `{ok,data}` / `{ok:false,error}` 包络。 */
export function parseGlobalShortcutStatusResponse(response: unknown): GlobalShortcutStatusEnvelope {
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    return { ok: false, status: null, error: 'invalid global shortcut response' };
  }
  const raw = response as Record<string, unknown>;
  const status = normalizeGlobalShortcutStatus(raw.data) ?? null;
  if (raw.ok === true && status) return { ok: true, status, error: null };
  const error = typeof raw.error === 'string' && raw.error.trim() !== ''
    ? raw.error.trim()
    : 'global shortcut status unavailable';
  return { ok: false, status, error };
}

export interface GlobalShortcutSetEnvelope {
  ok: boolean;
  status: GlobalShortcutStatusView | null;
  reason: GlobalShortcutReason | null;
  error: string | null;
}

/** 归一 `acfConsole:globalShortcutSet` 的回包；失败时 reason 优先于 error 文案。 */
export function parseGlobalShortcutSetResponse(response: unknown): GlobalShortcutSetEnvelope {
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    return {
      ok: false,
      status: null,
      reason: null,
      error: 'invalid global shortcut response',
    };
  }
  const raw = response as Record<string, unknown>;
  const status = normalizeGlobalShortcutStatus(raw.data) ?? null;
  const reason = toGlobalShortcutReason(raw.reason);
  if (raw.ok === true) {
    return { ok: true, status, reason: null, error: null };
  }
  const error = typeof raw.error === 'string' && raw.error.trim() !== ''
    ? raw.error.trim()
    : (reason ? globalShortcutReasonText(reason, 'zh') : 'global shortcut request failed');
  return { ok: false, status, reason, error };
}

const TEXTS = {
  zh: {
    title: '系统级热键',
    desc: '在其他应用中也能唤起主窗口；只注册这一个动作，不映射任意命令。',
    label: '启用系统级唤起热键',
    warning: '系统级热键可能与其他应用冲突；启用失败会自动恢复为关闭并显示原因。',
    unavailable: '当前环境不可用（未检测到主进程热键桥）',
    loading: '正在读取热键状态…',
    pending: '正在切换…',
    disabled: '未启用',
    enabled: '已启用：{0}',
    failed: '启用失败：{0}',
    lastFailed: '未启用（上次启用失败：{0}）',
    enableSuccess: '系统级热键已启用',
    disableSuccess: '系统级热键已关闭',
    readFailed: '读取系统级热键状态失败：{0}',
    setFailed: '设置系统级热键失败：{0}',
    'reason.unsupported': '当前系统不支持',
    'reason.conflict': '快捷键被其他应用占用',
    'reason.invalid': '快捷键配置无效',
    'reason.unknown': '未知原因',
  },
  en: {
    title: 'System-wide hotkey',
    desc: 'Brings the main window forward from any app. It registers only this one action, never arbitrary commands.',
    label: 'Enable system-wide hotkey to show the main window',
    warning: 'System-wide hotkeys can conflict with other apps. If enabling fails, it is turned off again and the reason is shown.',
    unavailable: 'Unavailable in this environment (main-process hotkey bridge not found)',
    loading: 'Reading hotkey status…',
    pending: 'Updating…',
    disabled: 'Off',
    enabled: 'Enabled: {0}',
    failed: 'Failed to enable: {0}',
    lastFailed: 'Off (last enable failed: {0})',
    enableSuccess: 'System-wide hotkey enabled',
    disableSuccess: 'System-wide hotkey disabled',
    readFailed: 'Failed to read system-wide hotkey status: {0}',
    setFailed: 'Failed to update system-wide hotkey: {0}',
    'reason.unsupported': 'Not supported on this system',
    'reason.conflict': 'The shortcut is in use by another app',
    'reason.invalid': 'The accelerator configuration is invalid',
    'reason.unknown': 'Unknown reason',
  },
} as const;

type ShortcutTextKey = keyof (typeof TEXTS)['zh'];

export function globalShortcutText(
  locale: RendererLocale,
  key: ShortcutTextKey,
  ...args: (string | number)[]
): string {
  const table = TEXTS[locale] ?? TEXTS.zh;
  const value = table[key] ?? key;
  return value.replace(/\{(\d+)\}/g, (_match, index: string) => String(args[Number(index)] ?? ''));
}

export function globalShortcutReasonText(
  reason: GlobalShortcutReason | null,
  locale: RendererLocale,
): string {
  if (!reason) return globalShortcutText(locale, 'reason.unknown');
  return globalShortcutText(locale, `reason.${reason}`);
}

export interface GlobalShortcutStatusText {
  tone: 'success' | 'error' | 'muted';
  text: string;
}

/** 状态 -> 设置页可读文案（成功 / 失败原因 / 未启用三态，缺一会显示读取失败）。 */
export function describeGlobalShortcutStatus(
  status: GlobalShortcutStatusView,
  locale: RendererLocale,
): GlobalShortcutStatusText {
  if (status.enabled && status.registered) {
    return {
      tone: 'success',
      text: globalShortcutText(locale, 'enabled', status.accelerator || '—'),
    };
  }
  if (status.enabled) {
    return {
      tone: 'error',
      text: globalShortcutText(
        locale,
        'failed',
        globalShortcutReasonText(status.reason, locale),
      ),
    };
  }
  if (status.reason) {
    return {
      tone: 'error',
      text: globalShortcutText(
        locale,
        'lastFailed',
        globalShortcutReasonText(status.reason, locale),
      ),
    };
  }
  return { tone: 'muted', text: globalShortcutText(locale, 'disabled') };
}
