/**
 * Wave 42 DESK-1：Quick-Ask / Spotlight 悬浮启动器窗口（主进程）。
 *
 * 形态：
 *  · 启用热键时预创建（hidden）的 frameless 单例 BrowserWindow，加载入口页的
 *    `#quick-ask` 路由；运行中首次启用也可由热键按需创建；
 *  · 窗口安全基线对齐 window-manager 的 hardenWindow + sharedWebPreferences：
 *    同一 preload / sandbox / contextIsolation / 导航白名单 / 弹窗与 webview 拒绝；
 *    创建前调用 installSessionPermissionPolicy()（与主窗同一 session 权限闸门）；
 *  · 位置：鼠标所在显示器（screen.getDisplayNearestPoint(screen.getCursorScreenPoint())）
 *    工作区水平居中、顶边落在工作区高度 25% 处（upper-25% center）；每次 show 重算，
 *    多显示器/光标换屏也落回光标所在屏；
 *  · 交互：alwaysOnTop 置顶开关（默认不置顶）；未置顶时 blur 自动隐藏；
 *  · 不参与 WindowManager 的关闭教育（closable:false + 永不调用 close；退出时 destroy）。
 */
import { BrowserWindow, app, nativeTheme, screen, type Rectangle } from 'electron';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { getQuickAskShortcutStatus } from './global-shortcut';
import { configStore } from './index';
import log from './logger';
import { isAllowedNavigation } from './navigation-policy';
import { resolveStoredTheme } from './theme-bridge';
import { windowBackground, type ResolvedTheme } from './theme-colors';
import { installSessionPermissionPolicy, resolveRendererIndex } from './window-manager';

export const QUICK_ASK_HASH = 'quick-ask';
/** 紧凑 Spotlight 尺寸（宽 × 高）。 */
export const QUICK_ASK_DEFAULT_WIDTH = 660;
export const QUICK_ASK_DEFAULT_HEIGHT = 430;
/** 顶边相对工作区高度的位置：upper-25% center。 */
export const QUICK_ASK_TOP_RATIO = 0.25;
const SCREEN_MARGIN = 12;

export interface QuickAskWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type QuickAskBounds = QuickAskWorkArea;

let quickAskWindow: BrowserWindow | null = null;
let quickAskLifecycleHooked = false;
let quickAskResolvedTheme: ResolvedTheme | null = null;

function resolveQuickAskInitialTheme(): ResolvedTheme {
  if (quickAskResolvedTheme !== null) return quickAskResolvedTheme;
  let storedTheme: unknown;
  try {
    storedTheme = configStore?.get?.('theme');
  } catch {
    storedTheme = undefined;
  }
  return resolveStoredTheme(storedTheme, Boolean(nativeTheme.shouldUseDarkColors));
}

/** 镜像已解析主题到 Quick-Ask 窗底色；新窗创建时读取同一状态，既有窗立即更新。 */
export function setQuickAskResolvedTheme(theme: ResolvedTheme): void {
  quickAskResolvedTheme = theme;
  const win = quickAskWindow;
  if (win && !win.isDestroyed()) win.setBackgroundColor(windowBackground(theme));
}

function rendererBaseUrl(): string | null {
  const raw = process.env.VITE_DEV_SERVER_URL;
  if (!raw) return null;
  return raw.replace(/\/+$/, '');
}

/**
 * 纯函数：计算 quick-ask 窗口在指定工作区内的位置与尺寸。
 * 水平居中；顶边 = workArea.y + round(workArea.height * 0.25)；越界时钳回工作区。
 */
export function computeQuickAskBounds(
  area: QuickAskWorkArea,
  width: number = QUICK_ASK_DEFAULT_WIDTH,
  height: number = QUICK_ASK_DEFAULT_HEIGHT,
): QuickAskBounds {
  const safeAreaWidth = Math.max(1, Math.round(area.width));
  const safeAreaHeight = Math.max(1, Math.round(area.height));
  const fitWidth = Math.min(Math.max(320, width), Math.max(1, safeAreaWidth - SCREEN_MARGIN * 2), safeAreaWidth);
  const fitHeight = Math.min(
    Math.max(240, height),
    Math.max(1, safeAreaHeight - SCREEN_MARGIN * 2),
    safeAreaHeight,
  );
  const x = Math.round(area.x + Math.max(0, (safeAreaWidth - fitWidth) / 2));
  const desiredY = area.y + Math.round(safeAreaHeight * QUICK_ASK_TOP_RATIO);
  const maxY = area.y + Math.max(0, safeAreaHeight - fitHeight);
  const y = Math.min(Math.max(desiredY, area.y), maxY);
  return { x, y, width: fitWidth, height: fitHeight };
}

function sharedQuickAskWebPreferences(): Electron.WebPreferences {
  return {
    preload: path.join(__dirname, '../preload/index.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    devTools: true,
  };
}

/** 与 window-manager.hardenWindow 同一套导航/弹窗/webview 守卫（逐事件内联 preventDefault）。 */
function hardenQuickAskWindow(win: BrowserWindow): void {
  const devUrl = rendererBaseUrl();
  const policy = {
    devUrl: devUrl ?? null,
    rendererFileUrl: devUrl ? null : pathToFileURL(resolveRendererIndex()).toString(),
  };
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url, policy)) {
      event.preventDefault();
      log.warn(`[quick-ask] Blocked navigation to ${url}`);
    }
  });
  win.webContents.on('will-redirect', (event, url) => {
    if (!isAllowedNavigation(url, policy)) {
      event.preventDefault();
      log.warn(`[quick-ask] Blocked redirect to ${url}`);
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    log.warn(`[quick-ask] Blocked window.open to ${url}`);
    return { action: 'deny' };
  });
  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
    log.warn('[quick-ask] Blocked webview attach');
  });
}

function loadQuickAskPage(win: BrowserWindow): void {
  const base = rendererBaseUrl();
  const load = base
    ? win.loadURL(`${base}#${QUICK_ASK_HASH}`)
    : win.loadFile(resolveRendererIndex(), { hash: QUICK_ASK_HASH });
  void load.catch((error: unknown) => {
    log.warn(
      `[quick-ask] Failed to load #${QUICK_ASK_HASH}: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
}

function currentCursorWorkArea(): QuickAskWorkArea {
  try {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const area = display.workArea;
    return { x: area.x, y: area.y, width: area.width, height: area.height };
  } catch (error: unknown) {
    log.warn(
      `[quick-ask] Failed to resolve cursor display: ${error instanceof Error ? error.message : String(error)}`,
    );
    try {
      const primary = screen.getPrimaryDisplay().workArea;
      return { x: primary.x, y: primary.y, width: primary.width, height: primary.height };
    } catch {
      return { x: 0, y: 0, width: 1280, height: 800 };
    }
  }
}

function positionOnCursorDisplay(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  const bounds = computeQuickAskBounds(currentCursorWorkArea());
  try {
    win.setBounds(bounds as Rectangle);
  } catch (error: unknown) {
    log.warn(
      `[quick-ask] Failed to position window: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function installQuickAskLifecycleHook(): void {
  if (quickAskLifecycleHooked) return;
  quickAskLifecycleHooked = true;
  // Windows 在关闭所有窗口时遇到 closable:false 会取消退出，根本到不了 will-quit。
  // 每次尝试退出都先销毁；若其他监听器阻止退出，热键仍能按需重建。
  app.on('before-quit', destroyQuickAskWindow);
}

/** 创建（或返回已有）隐藏的 Quick-Ask 窗口；只能在 app ready 之后调用。 */
export function ensureQuickAskWindow(): BrowserWindow | null {
  if (quickAskWindow && !quickAskWindow.isDestroyed()) return quickAskWindow;
  if (!app.isReady()) {
    log.warn('[quick-ask] ensureQuickAskWindow called before app ready');
    return null;
  }
  installQuickAskLifecycleHook();
  installSessionPermissionPolicy();

  const bounds = computeQuickAskBounds(currentCursorWorkArea());
  const theme = resolveQuickAskInitialTheme();
  try {
    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      show: false,
      frame: false,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      closable: false,
      hasShadow: true,
      title: 'Quick Ask',
      backgroundColor: windowBackground(theme),
      webPreferences: sharedQuickAskWebPreferences(),
    });
    hardenQuickAskWindow(win);
    loadQuickAskPage(win);

    // 未置顶时失焦即自动收起（devtools 打开期间不抢焦点隐藏，便于调试）。
    win.on('blur', () => {
      if (win.isDestroyed()) return;
      if (win.isAlwaysOnTop()) return;
      if (win.webContents.isDevToolsOpened()) return;
      if (win.isVisible()) win.hide();
    });
    // closable:false 兜底：任何程序化 close 也转成隐藏；真正退出时 destroy 不走 close。
    win.on('close', (event) => {
      event.preventDefault();
      if (!win.isDestroyed()) win.hide();
    });
    win.on('closed', () => {
      if (quickAskWindow === win) quickAskWindow = null;
    });
    // 渲染层崩溃后保证下次 show 仍可见（重新加载同一入口页 + #quick-ask）。
    win.webContents.on('render-process-gone', (_event, details) => {
      log.warn(`[quick-ask] Renderer gone: ${details.reason}`);
      if (!win.isDestroyed()) {
        if (win.isVisible()) win.hide();
        loadQuickAskPage(win);
      }
    });
    win.once('ready-to-show', () => {
      // 预创建保持隐藏；只把窗口摆到当前光标所在屏的 25% 位置。
      positionOnCursorDisplay(win);
    });

    quickAskWindow = win;
    log.info('[quick-ask] Hidden window pre-created');
    return win;
  } catch (error: unknown) {
    log.warn(
      `[quick-ask] Failed to create window: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

/** 仅为已启用的热键预热，避免未启用时隐藏窗抢占首窗并常驻渲染进程。 */
export function preloadQuickAskWindow(): void {
  if (quickAskWindow && !quickAskWindow.isDestroyed()) return;
  if (app.isReady()) {
    // 注册恢复在 whenReady 微任务中执行，此处看已落盘的 enabled，而非 registered。
    if (getQuickAskShortcutStatus().enabled) ensureQuickAskWindow();
    return;
  }
  void app
    .whenReady()
    .then(preloadQuickAskWindow)
    .catch((error: unknown) => {
      log.warn(
        `[quick-ask] app.whenReady before preload failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    });
}

export function getQuickAskWindow(): BrowserWindow | null {
  if (!quickAskWindow || quickAskWindow.isDestroyed()) return null;
  return quickAskWindow;
}

export function isQuickAskPinned(): boolean {
  const win = getQuickAskWindow();
  if (!win) return false;
  try {
    return win.isAlwaysOnTop();
  } catch {
    return false;
  }
}

/** 切换 always-on-top 并返回最新状态；窗口未创建时先创建（保持隐藏）。 */
export function toggleQuickAskPin(): boolean {
  const win = getQuickAskWindow() ?? ensureQuickAskWindow();
  if (!win) return false;
  const next = !win.isAlwaysOnTop();
  try {
    if (next) win.setAlwaysOnTop(true, 'floating');
    else win.setAlwaysOnTop(false);
  } catch (error: unknown) {
    log.warn(
      `[quick-ask] setAlwaysOnTop failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return isQuickAskPinned();
  }
  return next;
}

export function hideQuickAskWindow(): void {
  const win = getQuickAskWindow();
  if (!win) return;
  if (win.isVisible()) win.hide();
}

/**
 * 切换 quick-ask 可见性（优先使用预热窗口，否则按需创建）。
 * 可见且已聚焦 → 隐藏；可见但未聚焦（置顶场景）→ 拉回焦点；隐藏 → 按光标屏定位后展示。
 */
export function toggleQuickAskWindow(): void {
  const win = getQuickAskWindow() ?? ensureQuickAskWindow();
  if (!win) return;
  if (win.isVisible()) {
    if (win.isFocused()) {
      hideQuickAskWindow();
      return;
    }
    win.show();
    win.focus();
    win.webContents.focus();
    return;
  }
  positionOnCursorDisplay(win);
  if (win.isAlwaysOnTop()) {
    try {
      win.setAlwaysOnTop(true, 'floating');
    } catch {
      /* best effort */
    }
  }
  win.show();
  win.focus();
  win.webContents.focus();
}

export function destroyQuickAskWindow(): void {
  const win = quickAskWindow;
  quickAskWindow = null;
  if (!win || win.isDestroyed()) return;
  try {
    win.destroy();
  } catch (error: unknown) {
    log.warn(
      `[quick-ask] destroy failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
