/**
 * 终端字号偏好：仅影响终端输出/输入的 font-size，不碰字体族、行高、颜色令牌或 PTY。
 * 设置页与两个终端组件共享同一份 localStorage 值与变更事件；写异常一律静默。
 */
export const TERMINAL_FONT_STORAGE_KEY = 'localwb.terminal.fontSize.v1';
export const TERMINAL_FONT_CHANGED_EVENT = 'acf:terminal-font-changed';
export const DEFAULT_TERMINAL_FONT_SIZE = 13;
export const MIN_TERMINAL_FONT_SIZE = 12;
export const MAX_TERMINAL_FONT_SIZE = 18;

/** 非数、非整数、越界与脏字符串都回落 13；合法整数原样返回。 */
export function normalizeTerminalFontSize(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    return DEFAULT_TERMINAL_FONT_SIZE;
  }
  if (value < MIN_TERMINAL_FONT_SIZE || value > MAX_TERMINAL_FONT_SIZE) {
    return DEFAULT_TERMINAL_FONT_SIZE;
  }
  return value;
}

function readLocalStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/** 读取当前偏好；缺失或坏值回落 13。 */
export function loadTerminalFontSize(): number {
  const storage = readLocalStorage();
  if (!storage) return DEFAULT_TERMINAL_FONT_SIZE;
  try {
    const raw = storage.getItem(TERMINAL_FONT_STORAGE_KEY);
    if (raw === null) return DEFAULT_TERMINAL_FONT_SIZE;
    const parsed = Number(raw);
    return normalizeTerminalFontSize(parsed);
  } catch {
    return DEFAULT_TERMINAL_FONT_SIZE;
  }
}

function isBrowserEventTarget(value: unknown): value is EventTarget {
  return typeof value === 'object' && value !== null
    && typeof (value as EventTarget).addEventListener === 'function'
    && typeof (value as EventTarget).removeEventListener === 'function'
    && typeof (value as EventTarget).dispatchEvent === 'function';
}

/** 写入偏好并通知当前已挂载终端；localStorage 或事件异常均静默。 */
export function saveTerminalFontSize(value: unknown): number {
  const normalized = normalizeTerminalFontSize(value);
  const storage = readLocalStorage();
  try {
    storage?.setItem(TERMINAL_FONT_STORAGE_KEY, String(normalized));
  } catch {
    /* 隐私模式 / 存储配额失败：内存态仍即时生效 */
  }
  try {
    if (typeof window !== 'undefined' && isBrowserEventTarget(window)) {
      const event = typeof CustomEvent === 'function'
        ? new CustomEvent(TERMINAL_FONT_CHANGED_EVENT, { detail: normalized })
        : Object.assign(new Event(TERMINAL_FONT_CHANGED_EVENT), { detail: normalized });
      window.dispatchEvent(event);
    }
  } catch {
    /* 非浏览器环境或事件异常：不打断设置页 */
  }
  return normalized;
}

/** 组件订阅偏好变更；返回退订函数。 */
export function subscribeTerminalFontSize(onChange: (fontSize: number) => void): () => void {
  if (typeof window === 'undefined' || !isBrowserEventTarget(window)) return () => undefined;
  const listener = (event: Event): void => {
    const detail = (event as CustomEvent<unknown>).detail;
    onChange(normalizeTerminalFontSize(detail));
  };
  try {
    window.addEventListener(TERMINAL_FONT_CHANGED_EVENT, listener);
  } catch {
    return () => undefined;
  }
  return () => {
    try {
      window.removeEventListener(TERMINAL_FONT_CHANGED_EVENT, listener);
    } catch {
      /* ignore */
    }
  };
}
