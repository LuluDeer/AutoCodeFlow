/**
 * ⑤ 暗色分面：主题模式纯决策层（无 React / 无 Electron 依赖，selftest 直接驱动）。
 *
 * 三态模式（light / dark / system），localStorage 键 `acf-theme-mode`；
 * `system` 跟随 `prefers-color-scheme`。已解析主题（light/dark）写到 <html>
 * 的 `data-theme` + `color-scheme`，globals.css 按 `[data-theme='dark']` 翻令牌。
 *
 * 存储访问全部可注入（storage 参数），便于裸 Node selftest 用伪 Storage 驱动；
 * 默认回落 `window.localStorage`，隐私模式 / 禁用存储时静默回落 system。
 */

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'acf-theme-mode';
export const THEME_MODES: readonly ThemeMode[] = ['light', 'dark', 'system'];
/** 同窗主题模式变更事件：设置页 / 侧栏 cycle 广播，App 订阅同步 themeMode。 */
export const THEME_MODE_CHANGED_EVENT = 'acf-theme-mode-changed';

export interface ThemeModeChangeDetail {
  mode: ThemeMode;
}

/** 模式归一：非法 / 缺省值回落 'system'（默认跟随系统）。 */
export function parseThemeMode(value: unknown): ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'system';
}

/** 读取 bootTheme 快照；桥缺失 / 读取抛错 / 非法值 → 'system'。 */
export function readBootTheme(api: { readonly bootTheme?: unknown } | null | undefined): ThemeMode {
  try {
    return parseThemeMode(api?.bootTheme);
  } catch {
    return 'system';
  }
}

/** 模式 + 系统暗色偏好 → 已解析主题。 */
export function resolveTheme(mode: ThemeMode, prefersDark: boolean): ResolvedTheme {
  if (mode === 'light') return 'light';
  if (mode === 'dark') return 'dark';
  return prefersDark ? 'dark' : 'light';
}

/** 主题模式循环顺序：light → dark → system → light（非法入参先归一到 system）。 */
export function nextThemeMode(mode: ThemeMode): ThemeMode {
  const current = parseThemeMode(mode);
  const index = THEME_MODES.indexOf(current);
  return THEME_MODES[(index + 1) % THEME_MODES.length] ?? 'system';
}

/** 读取已存模式；存储不可用 / 损坏 → 'system'。 */
export function readStoredMode(storage: Storage | null): ThemeMode {
  return readStoredModeOrFallback(storage, 'system');
}

/**
 * 读取已存模式；localStorage 无键（首装 / 隐私清空）时回落后端镜像 config.theme。
 * 存储不可用同样回落 fallback，不抛错。
 */
export function readStoredModeOrFallback(storage: Storage | null, fallback: ThemeMode): ThemeMode {
  let raw: string | null;
  try {
    raw = storage?.getItem(THEME_STORAGE_KEY) ?? null;
  } catch {
    raw = null;
  }
  return raw === null ? fallback : parseThemeMode(raw);
}

/** 持久化模式；存储不可用时静默忽略（回落系统偏好不报错）。 */
export function writeStoredMode(mode: ThemeMode, storage: Storage | null): void {
  try {
    storage?.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // 隐私模式 / 存储被禁用：不阻塞界面，下次仍按 system 解析。
  }
}

/** 把已解析主题写到根元素：data-theme 选择器分面 + color-scheme 让原生控件跟随。 */
export function applyThemeAttribute(root: HTMLElement, resolved: ResolvedTheme): void {
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
}

function defaultEventTarget(): EventTarget | null {
  return typeof window !== 'undefined' ? window : null;
}

/** 同窗广播主题模式变化：解析值不变（light→system 且系统为 light）也要刷新标签。 */
export function emitThemeModeChanged(
  mode: ThemeMode,
  target: EventTarget | null = defaultEventTarget(),
): void {
  if (!target) return;
  try {
    target.dispatchEvent(
      new CustomEvent<ThemeModeChangeDetail>(THEME_MODE_CHANGED_EVENT, { detail: { mode } }),
    );
  } catch {
    // 无 CustomEvent 的环境（裸 Node）：静默忽略，不影响落盘与 DOM。
  }
}

/** 订阅同窗主题模式变化；返回取消函数。非法 detail 直接忽略。 */
export function subscribeThemeModeChanged(
  listener: (mode: ThemeMode) => void,
  target: EventTarget | null = defaultEventTarget(),
): () => void {
  if (!target) return () => {};
  const handler = (event: Event): void => {
    const detail = (event as CustomEvent<{ mode?: unknown } | null | undefined>).detail;
    const mode = detail?.mode;
    if (mode === 'light' || mode === 'dark' || mode === 'system') listener(mode);
  };
  target.addEventListener(THEME_MODE_CHANGED_EVENT, handler);
  return () => target.removeEventListener(THEME_MODE_CHANGED_EVENT, handler);
}

export interface CommitThemeModeDeps {
  /** 写入模式的存储（隐私模式 / 禁用存储传 null）。 */
  storage: Storage | null;
  /** 当前系统暗色偏好：matchMedia('(prefers-color-scheme: dark)').matches。 */
  prefersDark: boolean;
  /** <html> 根元素。 */
  root: HTMLElement;
  /** 把已解析主题镜像给主进程（window.electronAPI.applyTheme）。 */
  applyResolvedTheme?: (resolved: ResolvedTheme) => Promise<unknown> | void;
  /** 把三态模式落盘为后端镜像（window.electronAPI.saveTheme）。 */
  saveThemeMode?: (mode: ThemeMode) => Promise<unknown> | void;
  /** 事件目标，默认当前 window。 */
  eventTarget?: EventTarget | null;
}

/**
 * 主题模式提交的唯一路径（设置页选卡 / 侧栏 cycle 共用）：
 * localStorage → <html> 属性 → 主进程镜像 → 同窗事件。
 */
export function commitThemeMode(mode: ThemeMode, deps: CommitThemeModeDeps): ResolvedTheme {
  writeStoredMode(mode, deps.storage);
  const resolved = resolveTheme(mode, deps.prefersDark);
  applyThemeAttribute(deps.root, resolved);
  try {
    void Promise.resolve(deps.applyResolvedTheme?.(resolved)).catch(() => undefined);
  } catch {
    // 主进程桥失败不回滚本地主题；下次 applyTheme 会再镜像。
  }
  try {
    void Promise.resolve(deps.saveThemeMode?.(mode)).catch(() => undefined);
  } catch {
    // 同步抛错的桥实现同样忽略；localStorage 仍是 UI 真相源。
  }
  emitThemeModeChanged(mode, deps.eventTarget ?? defaultEventTarget());
  return resolved;
}
