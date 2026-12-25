/**
 * 全局快捷键：纯函数真值表 + 可配置绑定持久化。
 *
 * 这个文件刻意不依赖其它本地模块，确保 selftest 能用 Node 原生 ESM 直接 import .ts。
 * UI / 设置侧消费的规范入口是同目录的 shortcut-preferences.ts（再导出本文件能力）。
 */
export type GlobalShortcutAction =
  | 'command-palette'
  | 'tab-1'
  | 'tab-2'
  | 'tab-3'
  | 'tab-4'
  | 'tab-5'
  | 'tab-6'
  | 'tab-7'
  | 'tab-8'
  | 'toggle-sidebar'
  | 'toggle-terminal'
  | 'open-settings'
  | 'new-session'
  | 'employee-inbox'
  | 'employee-last'
  | 'employee-new-session';

export interface GlobalShortcutInput {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  /** 事件目标的 tagName（大小写不敏感），用于输入框保护。 */
  targetTag?: string;
  /** 调用方已算好的可编辑态（contenteditable 等），优先于 targetTag。 */
  editable?: boolean;
  isComposing?: boolean;
  /** 旧浏览器的 IME 标志：229 一律不当快捷键。 */
  keyCode?: number;
}

export const SHORTCUT_STORAGE_KEY = 'acf:shortcut-bindings';
export const SHORTCUT_CHANGED_EVENT = 'acf:shortcuts-changed';

export const SHORTCUT_ACTIONS: readonly GlobalShortcutAction[] = [
  'command-palette',
  'tab-1', 'tab-2', 'tab-3', 'tab-4', 'tab-5', 'tab-6', 'tab-7', 'tab-8',
  'toggle-sidebar', 'toggle-terminal', 'open-settings', 'new-session',
  'employee-inbox', 'employee-last', 'employee-new-session',
];

/** 默认值完全保持当前硬编码行为。 */
export const DEFAULT_SHORTCUT_BINDINGS: Readonly<Record<GlobalShortcutAction, string>> = {
  'command-palette': 'k',
  'tab-1': '1',
  'tab-2': '2',
  'tab-3': '3',
  'tab-4': '4',
  'tab-5': '5',
  'tab-6': '6',
  'tab-7': '7',
  'tab-8': '8',
  'toggle-sidebar': 'b',
  'toggle-terminal': 'j',
  'open-settings': ',',
  'new-session': 'n',
  // C10：员工动作选择未被既有默认占用的单键（i/l/o），默认无冲突。
  // 刻意避开 m：macOS 上 ⌘M 的肌肉记忆是「最小化窗口」，按错会开出新会话。
  'employee-inbox': 'i',
  'employee-last': 'l',
  'employee-new-session': 'o',
};

export type ShortcutBindings = Record<GlobalShortcutAction, string>;

export interface ShortcutConflict {
  first: GlobalShortcutAction;
  second: GlobalShortcutAction;
  key: string;
}

const MAX_BINDING_KEY_LENGTH = 24;
const MAX_JSON_LENGTH = 4096;
const ACTION_SET: ReadonlySet<string> = new Set<string>(SHORTCUT_ACTIONS);
const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

function isEditableTarget(input: GlobalShortcutInput): boolean {
  if (input.editable === true) return true;
  const tag = typeof input.targetTag === 'string' ? input.targetTag.toUpperCase() : '';
  return EDITABLE_TAGS.has(tag);
}

/**
 * 输入框保护例外清单：只有 K 与 1–8 沿用「可编辑目标也照常触发」的旧行为。
 * C10 新增的员工动作不在此列——在文本框里按 Ctrl/⌘+I/L/M 不得触发员工动作。
 * 这里从条件判断改为显式清单，新增动作默认受输入框保护。
 */
const ALWAYS_GLOBAL_SHORTCUT_ACTIONS: ReadonlySet<GlobalShortcutAction> = new Set<GlobalShortcutAction>([
  'command-palette',
  'tab-1', 'tab-2', 'tab-3', 'tab-4', 'tab-5', 'tab-6', 'tab-7', 'tab-8',
]);

export function isAlwaysGlobalShortcutAction(action: GlobalShortcutAction): boolean {
  return ALWAYS_GLOBAL_SHORTCUT_ACTIONS.has(action);
}

/**
 * 归一一个键位描述：只接受单键，拒绝修饰键、组合键、IME、空白、超长串。
 * 大小写统一小写；ctrl/meta 前缀若完全等于主修饰，可宽容剥离。
 */
export function normalizeShortcutBinding(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw || raw.length > MAX_BINDING_KEY_LENGTH) return null;
  if (/[\s+]/.test(raw) && !/^(ctrl|control|meta|cmd|command)\+/i.test(raw)) return null;
  if (/^(ctrl|control|meta|cmd|command|alt|shift|option)$/i.test(raw)) return null;
  let key = raw;
  const prefixed = /^(ctrl|control|meta|cmd|command)\+(.+)$/i.exec(raw);
  if (prefixed?.[2]) {
    key = prefixed[2];
    if (!key || /[\s+]/.test(key)) return null;
  }
  // 拒绝任何修饰键词（alt/shift/option 以及未剥离的 ctrl/meta 组合）。
  if (/\b(ctrl|control|meta|cmd|command|alt|shift|option)\b/i.test(key)) return null;
  const normalized = key.toLowerCase();
  if (!normalized || normalized.length > MAX_BINDING_KEY_LENGTH) return null;
  // 单键只允许 ASCII 可打印字符；IME 组合文本、CJK、修饰键字形一律拒绝。
  if (!/^[\x21-\x7e]$/.test(normalized)) return null;
  return normalized;
}

function defaultBindings(): ShortcutBindings {
  return { ...DEFAULT_SHORTCUT_BINDINGS };
}

export function normalizedBindingsFrom(value: unknown): ShortcutBindings | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const out = defaultBindings();
  for (const action of SHORTCUT_ACTIONS) {
    if (!Object.prototype.hasOwnProperty.call(raw, action)) continue;
    const key = normalizeShortcutBinding(raw[action]);
    if (!key) return null;
    out[action] = key;
  }
  return out;
}

/** 仅接受 action→key 字典；任何非法值整体回落默认。 */
export function sanitizeShortcutBindings(value: unknown): ShortcutBindings {
  return normalizedBindingsFrom(value) ?? defaultBindings();
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function storageOf(storage?: StorageLike | null): StorageLike | null {
  if (storage) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadShortcutBindings(storage?: StorageLike | null): ShortcutBindings {
  const target = storageOf(storage);
  if (!target) return defaultBindings();
  try {
    const raw = target.getItem(SHORTCUT_STORAGE_KEY);
    if (!raw || raw.length > MAX_JSON_LENGTH) return defaultBindings();
    const parsed: unknown = JSON.parse(raw);
    return normalizedBindingsFrom(parsed) ?? defaultBindings();
  } catch {
    return defaultBindings();
  }
}

/** 跨窗口/跨组件同步：写盘后主动派发，App 与设置页都能立即刷新。 */
export function dispatchShortcutsChanged(): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    window.dispatchEvent(new Event(SHORTCUT_CHANGED_EVENT));
  } catch {
    /* ignore */
  }
}

export function saveShortcutBindings(
  bindings: ShortcutBindings,
  storage?: StorageLike | null,
): ShortcutBindings {
  const next = sanitizeShortcutBindings(bindings);
  const target = storageOf(storage);
  if (target) {
    try {
      target.setItem(SHORTCUT_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* 受限环境：内存态继续生效 */
    }
  }
  dispatchShortcutsChanged();
  return next;
}

export function resetShortcutBindings(storage?: StorageLike | null): ShortcutBindings {
  return saveShortcutBindings(defaultBindings(), storage);
}

/** 重复键位冲突（归一后比较）；不修改输入。 */
export function findShortcutConflicts(bindings: ShortcutBindings): ShortcutConflict[] {
  const seen = new Map<string, GlobalShortcutAction>();
  const conflicts: ShortcutConflict[] = [];
  for (const action of SHORTCUT_ACTIONS) {
    const key = normalizeShortcutBinding(bindings?.[action]);
    if (!key) continue;
    const first = seen.get(key);
    if (first) conflicts.push({ first, second: action, key });
    else seen.set(key, action);
  }
  return conflicts;
}

export function isShortcutAction(value: unknown): value is GlobalShortcutAction {
  return typeof value === 'string' && ACTION_SET.has(value);
}

/**
 * 解析一次 keydown。主修饰为 ctrl 或 meta；alt / shift / IME 一律不处理。
 * K 与 1..8 是既有全局行为，即使焦点在输入框也照常返回；
 * 侧栏 / 终端 / 设置 / 新建会话与 C10 员工动作在可编辑目标上返回 null。
 *
 * 传 bindings 时按 action 反查用户绑定；不传时默认表与旧实现完全一致。
 */
export function resolveGlobalShortcut(input: GlobalShortcutInput): GlobalShortcutAction | null;
export function resolveGlobalShortcut(
  input: GlobalShortcutInput,
  bindings: ShortcutBindings,
): GlobalShortcutAction | null;
export function resolveGlobalShortcut(
  input: GlobalShortcutInput,
  bindings?: ShortcutBindings,
): GlobalShortcutAction | null {
  if (input.isComposing === true || input.keyCode === 229) return null;
  if (input.altKey === true || input.shiftKey === true) return null;
  if (input.ctrlKey !== true && input.metaKey !== true) return null;

  const key = typeof input.key === 'string' ? input.key.toLowerCase() : '';
  if (!key) return null;

  const editable = isEditableTarget(input);
  const table = bindings ?? DEFAULT_SHORTCUT_BINDINGS;
  for (const action of SHORTCUT_ACTIONS) {
    if (table[action] === key && (!editable || isAlwaysGlobalShortcutAction(action))) {
      return action;
    }
  }
  return null;
}
