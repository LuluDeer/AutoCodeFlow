import React, { useEffect, useRef, useState } from 'react';
import { TooltipProvider } from './ui';
import { ToastProvider } from './components/feedback/ToastProvider';
import { subscribeLocalWorkbenchOpen } from './local-agent/events';
import {
  WORKBENCH_FOCUS_SESSION_EVENT,
  useWorkbenchAttention,
  type WorkbenchAttentionBadge,
  type WorkbenchFocusSessionDetail,
} from './local-agent/useWorkbenchAttention';
import { subscribeLogViewerCount } from './components/LogViewer';
import { TAB_SWITCH_EVENT, normalizeTabSwitchDetail } from './tab-switch';
import { forwardLegacyHistoryOpen } from './components/command-center/history-deep-link';
import { createCfgTexts, resolveRendererLocale } from './i18n';
import {
  applyThemeAttribute,
  readStoredMode,
  resolveTheme,
  writeStoredMode,
  type ThemeMode,
} from './theme/theme-mode';
import {
  NAV_ITEMS,
  NARROW_SIDEBAR_MAX,
  SIDEBAR_WIDTH,
  TAB_ORDER,
  clampSidebarWidth,
  readStoredSidebarWidth,
  writeStoredSidebarWidth,
  type NavItem,
  type Tab,
} from './components/shell/nav';
import type { ShellChromeValue } from './components/shell/ShellChromeContext';
import { resolveGlobalShortcut } from './shortcuts/workbench-shortcuts';
import {
  loadShortcutBindings,
  SHORTCUT_CHANGED_EVENT,
  type ShortcutBindings,
} from './shortcuts/shortcut-preferences';
import { AppWindowShell } from './app-window-parts';
import {
  useAppWindowDaemonStatus,
  useAppWindowPaletteEffects,
  useAppWindowPersistenceEffects,
  type PaletteSession,
} from './use-app-window-state';

const shellT = createCfgTexts(resolveRendererLocale(() => navigator.language));

const TAB_STORAGE_KEY = 'autoflow-executor-tab';
const CLOSE_TIP_STORAGE_KEY = 'acf-close-tip-shown';

function readCloseTipShown(): boolean {
  try {
    return window.localStorage.getItem(CLOSE_TIP_STORAGE_KEY) === '1';
  } catch {
    return true;
  }
}

function markCloseTipShown(): boolean {
  try {
    window.localStorage.setItem(CLOSE_TIP_STORAGE_KEY, '1');
    return true;
  } catch {
    return false;
  }
}

function readInitialTab(): Tab {
  try {
    const hashTab = window.location.hash.replace('#', '');
    if ((TAB_ORDER as string[]).includes(hashTab)) return hashTab as Tab;
  } catch {
    /* ignore */
  }
  try {
    const v = window.localStorage.getItem(TAB_STORAGE_KEY);
    if (v && (TAB_ORDER as string[]).includes(v)) return v as Tab;
  } catch {
    /* ignore */
  }
  return 'workbench';
}

const Wizard = React.lazy(() => import('./pages/Wizard'));

export default function App() {
  const [hash, setHash] = useState(() => window.location.hash.replace('#', ''));

  useEffect(() => {
    const onHashChange = () => setHash(window.location.hash.replace('#', ''));
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  if (hash === 'wizard') {
    return (
      <ToastProvider>
      <TooltipProvider delayDuration={300}>
        <React.Suspense
          fallback={
            <div
              className="flex h-full w-full items-center justify-center bg-app text-xs text-fg-muted"
              role="status"
              aria-live="polite"
            >
              {shellT('shell.loading')}
            </div>
          }
        >
          <Wizard />
        </React.Suspense>
      </TooltipProvider>
      </ToastProvider>
    );
  }

  return (
    <ToastProvider>
      <TooltipProvider delayDuration={300}>
      <MainWindow />
      </TooltipProvider>
    </ToastProvider>
  );
}

function useLogViewerInert(): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(
    () =>
      subscribeLogViewerCount((count) => {
        const el = ref.current;
        if (!el) return;
        if (count > 0) el.setAttribute('inert', '');
        else el.removeAttribute('inert');
      }),
    [],
  );
  return ref;
}

function useTabSelector(
  setTab: (tab: Tab) => void,
  badge: WorkbenchAttentionBadge,
  firstNeedSessionId: string | null,
): (next: Tab, focus?: boolean) => void {
  const badgeRef = useRef(badge);
  badgeRef.current = badge;
  const firstNeedSessionIdRef = useRef(firstNeedSessionId);
  firstNeedSessionIdRef.current = firstNeedSessionId;
  return (next: Tab, focus = false): void => {
    setTab(next);
    if (next === 'workbench') {
      const badgeCount = badgeRef.current.count;
      const sessionId = firstNeedSessionIdRef.current;
      if (badgeCount > 0 && sessionId) {
        window.requestAnimationFrame(() => {
          try {
            window.dispatchEvent(
              new CustomEvent<WorkbenchFocusSessionDetail>(WORKBENCH_FOCUS_SESSION_EVENT, {
                detail: { sessionId },
              }),
            );
          } catch {
            /* ignore */
          }
        });
      }
    }
    if (focus) {
      const meta = NAV_ITEMS.find((t) => t.key === next);
      if (meta) document.getElementById(meta.id)?.focus();
    }
  };
}

/** 工作台入口与跨页深链（原 MainWindow 327-366 行，文本锚点保留在 App.tsx）。 */
function useAppWindowNavigationEffects(setTab: (tab: Tab) => void): void {
  useEffect(() => subscribeLocalWorkbenchOpen(() => setTab('workbench')), []);

  // 执行器总览等页面的跨页跳转（不直接 import 其它页面，避免循环依赖）。
  useEffect(() => {
    const toLogs = (): void => setTab('logs');
    // 旧事件兼容：detail 里的 executionId 必须转成白名单深链，不能只切 tab。
    const toHistory = (event: Event): void => {
      forwardLegacyHistoryOpen((event as CustomEvent<unknown>).detail, setTab);
    };
    const toFocus = (event: Event): void => {
      const detail = (event as CustomEvent<unknown>).detail;
      const sessionId = typeof detail === 'string'
        ? detail
        : detail && typeof detail === 'object' && typeof (detail as { sessionId?: unknown }).sessionId === 'string'
          ? (detail as { sessionId: string }).sessionId
          : null;
      if (!sessionId) return;
      setTab('workbench');
      window.dispatchEvent(new CustomEvent(WORKBENCH_FOCUS_SESSION_EVENT, {
        detail: { sessionId, ...(detail && typeof detail === 'object' ? (detail as Record<string, unknown>) : {}) },
      }));
    };
    const toOpenFile = (event: Event): void => {
      const detail = (event as CustomEvent<unknown>).detail;
      const path = typeof detail === 'string' ? detail : (detail as { path?: unknown })?.path;
      if (typeof path !== 'string') return;
      setTab('workbench');
      window.dispatchEvent(new CustomEvent('acf:wb-open-workspace-file', { detail: { path } }));
    };
    window.addEventListener('acf:open-executor-logs', toLogs);
    window.addEventListener('acf:open-executor-history', toHistory);
    window.addEventListener('acf:focus-session', toFocus);
    window.addEventListener('acf:open-workspace-file', toOpenFile);
    return () => {
      window.removeEventListener('acf:open-executor-logs', toLogs);
      window.removeEventListener('acf:open-executor-history', toHistory);
      window.removeEventListener('acf:focus-session', toFocus);
      window.removeEventListener('acf:open-workspace-file', toOpenFile);
    };
  }, []);
}

type GlobalShortcutStateRef = React.RefObject<{
  tab: Tab;
  autoCollapsed: boolean;
  selectTab: (next: Tab, focus?: boolean) => void;
}>;

/** 全局快捷键（原 MainWindow 416-472 行，源码钉子要求的文本保留在 App.tsx）。 */
function useAppWindowGlobalShortcuts(
  globalShortcutStateRef: GlobalShortcutStateRef,
  shortcutBindingsRef: React.RefObject<ShortcutBindings>,
  setPaletteOpen: React.Dispatch<React.SetStateAction<boolean>>,
  setManualOverride: React.Dispatch<React.SetStateAction<boolean | null>>,
): void {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      const action = resolveGlobalShortcut({
        key: e.key,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        isComposing: e.isComposing,
        keyCode: e.keyCode,
        targetTag: target?.tagName,
        editable: target?.isContentEditable === true,
      }, shortcutBindingsRef.current);
      if (!action) return;
      e.preventDefault();

      const current = globalShortcutStateRef.current;
      switch (action) {
        case 'command-palette':
          setPaletteOpen((prev) => !prev);
          break;
        case 'toggle-sidebar':
          // 工作台的会话栏是 LocalWorkbench 的 SessionRail（自带 wb-sidebar-toggle），
          // App 的 manualOverride 只管非工作台的外壳侧栏。
          if (current.tab === 'workbench') {
            document.querySelector<HTMLElement>('[data-testid="wb-sidebar-toggle"]')?.click();
          } else {
            setManualOverride((prev) => (prev === null ? !current.autoCollapsed : !prev));
          }
          break;
        case 'toggle-terminal':
          if (current.tab === 'workbench') {
            document.querySelector<HTMLElement>('[data-testid="wb-terminal-toggle"]')?.click();
          }
          break;
        case 'open-settings':
          current.selectTab('config');
          break;
        case 'new-session':
          // 与命令面板的 onNewWorkbenchSession 完全一致：先切页签，再在下一帧点新建按钮。
          current.selectTab('workbench');
          requestAnimationFrame(() => {
            document.querySelector<HTMLButtonElement>('[data-testid="wb-new-session"]')?.click();
          });
          break;
        default: {
          const idx = Number(action.slice(-1)) - 1;
          const next = TAB_ORDER[idx];
          if (next) current.selectTab(next, true);
          break;
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
}

function useAppTabSwitchListener(setTab: (tab: Tab) => void): void {
  useEffect(() => {
    const onSwitch = (e: Event) => {
      const detail = normalizeTabSwitchDetail((e as CustomEvent).detail);
      if (detail) setTab(detail.tab);
    };
    window.addEventListener(TAB_SWITCH_EVENT, onSwitch);
    return () => window.removeEventListener(TAB_SWITCH_EVENT, onSwitch);
  }, []);
}

// 工作台已独立为顶部模式切换，执行器侧栏不再重复放一个「工作台」入口。
const mainNavGroups: { key: NavItem['group']; items: NavItem[] }[] = [
  { key: 'runtime', items: NAV_ITEMS.filter((i) => i.group === 'runtime') },
  { key: 'resource', items: NAV_ITEMS.filter((i) => i.group === 'resource') },
  { key: 'platform', items: NAV_ITEMS.filter((i) => i.group === 'platform') },
];
const systemNavItems = NAV_ITEMS.filter((i) => i.group === 'system');

function MainWindow() {
  const [tab, setTab] = useState<Tab>(readInitialTab);
  // null = 跟随断点（窄窗自动收成图标轨）；用户手动展开/收起后写入显式覆盖。
  const [manualOverride, setManualOverride] = useState<boolean | null>(null);
  const [narrow, setNarrow] = useState<boolean>(() => window.innerWidth <= NARROW_SIDEBAR_MAX);
  const [maximized, setMaximized] = useState(false);
  const [showCloseTip, setShowCloseTip] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  // 侧栏宽度两种模式共用一份状态 + 同一个持久化键：切换模式不会横向跳动。
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => readStoredSidebarWidth());
  const [paletteSessions, setPaletteSessions] = useState<PaletteSession[]>([]);
  const [daemonOnline, setDaemonOnline] = useState<boolean | null>(null);
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    try {
      return readStoredMode(window.localStorage);
    } catch {
      return 'system';
    }
  });

  // 窄窗（≤1100px）自动收成图标轨；manualOverride 为 null 时跟随自动规则，用户手动点击 sidebar-toggle 后覆盖。
  const autoCollapsed = narrow;
  const collapsed = manualOverride ?? autoCollapsed;

  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${NARROW_SIDEBAR_MAX}px)`);
    const onChange = () => setNarrow(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // 配置页切主题后只写 localStorage + <html> 属性，这里监听属性变化回读，
  // 保证侧栏主题按钮文案/图标与当前 themeMode 同步（不依赖跨页 state 共享）。
  useEffect(() => {
    const syncFromStorage = () => {
      try {
        setThemeMode(readStoredMode(window.localStorage));
      } catch {
        /* ignore */
      }
    };
    const observer = new MutationObserver(syncFromStorage);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'color-scheme'],
    });
    window.addEventListener('storage', syncFromStorage);
    return () => {
      observer.disconnect();
      window.removeEventListener('storage', syncFromStorage);
    };
  }, []);

  const { badge: workbenchBadge, firstNeedSessionId, markSeen } = useWorkbenchAttention(tab);
  const selectTab = useTabSelector(setTab, workbenchBadge, firstNeedSessionId);
  const appRootRef = useLogViewerInert();
  // 全局 listener 只注册一次，但必须读到当前 tab / 断点 / selectTab，避免闭包拿到旧值。
  const globalShortcutStateRef = useRef({ tab, autoCollapsed, selectTab });
  globalShortcutStateRef.current = { tab, autoCollapsed, selectTab };
  // 快捷键绑定单独放 ref：设置页改键后立即生效，无需重注册全局 listener。
  const shortcutBindingsRef = useRef<ShortcutBindings>(loadShortcutBindings());

  useEffect(() => {
    const sync = () => {
      shortcutBindingsRef.current = loadShortcutBindings();
    };
    sync();
    window.addEventListener('storage', sync);
    window.addEventListener(SHORTCUT_CHANGED_EVENT, sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener(SHORTCUT_CHANGED_EVENT, sync);
    };
  }, []);

  useAppWindowPersistenceEffects({ tab, collapsed, setMaximized });
  useAppWindowNavigationEffects(setTab);
  useAppWindowPaletteEffects({ paletteOpen, setPaletteSessions });
  useAppWindowGlobalShortcuts(globalShortcutStateRef, shortcutBindingsRef, setPaletteOpen, setManualOverride);
  useAppWindowDaemonStatus(setDaemonOnline);
  useAppTabSwitchListener(setTab);

  function toggleMaximize() {
    const action = window.electronAPI?.toggleMaximizeWindow;
    if (typeof action !== 'function') return;
    void action()
      .then((state: { maximized?: boolean }) => setMaximized(state?.maximized === true))
      .catch(() => {});
  }

  function requestClose() {
    if (readCloseTipShown()) {
      window.electronAPI?.closeWindow?.();
      return;
    }
    if (!markCloseTipShown()) {
      window.electronAPI?.closeWindow?.();
      return;
    }
    setShowCloseTip(true);
  }

  function confirmClose() {
    setShowCloseTip(false);
    window.electronAPI?.closeWindow?.();
  }

  function cycleTheme() {
    const order: ThemeMode[] = ['light', 'dark', 'system'];
    const next = order[(order.indexOf(themeMode) + 1) % order.length];
    setThemeMode(next);
    try {
      writeStoredMode(next, window.localStorage);
    } catch {
      /* ignore */
    }
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const resolved = resolveTheme(next, prefersDark);
    applyThemeAttribute(document.documentElement, resolved);
    window.electronAPI?.applyTheme?.(resolved);
    void window.electronAPI?.saveTheme?.(next)?.catch?.(() => {});
  }

  const onNavKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = TAB_ORDER.indexOf(tab);
    let next: Tab | null = null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      next = TAB_ORDER[(idx + 1) % TAB_ORDER.length];
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      next = TAB_ORDER[(idx - 1 + TAB_ORDER.length) % TAB_ORDER.length];
    } else if (e.key === 'Home') {
      next = TAB_ORDER[0];
    } else if (e.key === 'End') {
      next = TAB_ORDER[TAB_ORDER.length - 1];
    }
    if (next) {
      e.preventDefault();
      selectTab(next, true);
    }
  };

  function handleTitlebarDoubleClick(e: React.MouseEvent) {
    if ((e.target as HTMLElement).closest('button, [role="tab"]')) return;
    toggleMaximize();
  }

  function changeSidebarWidth(next: number): void {
    const clamped = clampSidebarWidth(next);
    setSidebarWidth(clamped);
    writeStoredSidebarWidth(clamped);
  }

  function resizeSidebarWidth(delta: number): void {
    setSidebarWidth((prev) => {
      const next = clampSidebarWidth(prev + delta);
      writeStoredSidebarWidth(next);
      return next;
    });
  }

  function resetSidebarWidth(): void {
    changeSidebarWidth(SIDEBAR_WIDTH);
  }

  const activeNav = NAV_ITEMS.find((i) => i.key === tab);
  const isWorkbench = tab === 'workbench';
  // 设置是独立设置工作区（自带左侧设置导航），不再叠在全局执行器侧栏后面。
  const isSettings = tab === 'config';

  const chromeValue: ShellChromeValue = {
    tab,
    onSelectTab: selectTab,
    daemonOnline,
    workbenchBadge,
    themeMode,
    onCycleTheme: cycleTheme,
    onOpenPalette: () => setPaletteOpen(true),
    maximized,
    showCloseTip,
    onMinimize: () => window.electronAPI?.minimizeWindow?.(),
    onToggleMaximize: toggleMaximize,
    onRequestClose: requestClose,
    onConfirmClose: confirmClose,
    onTitlebarDoubleClick: handleTitlebarDoubleClick,
  };

  return (
    <AppWindowShell
      appRootRef={appRootRef}
      chromeValue={chromeValue}
      tab={tab}
      collapsed={collapsed}
      sidebarWidth={sidebarWidth}
      mainNavGroups={mainNavGroups}
      systemNavItems={systemNavItems}
      activeNav={activeNav}
      isWorkbench={isWorkbench}
      isSettings={isSettings}
      workbenchBadge={workbenchBadge}
      daemonOnline={daemonOnline}
      themeMode={themeMode}
      selectTab={selectTab}
      markSeen={markSeen}
      onNavKeyDown={onNavKeyDown}
      onCycleTheme={cycleTheme}
      onToggleSidebar={() => setManualOverride(!collapsed)}
      onTitlebarDoubleClick={handleTitlebarDoubleClick}
      onResizeSidebarWidth={resizeSidebarWidth}
      onResetSidebarWidth={resetSidebarWidth}
      paletteOpen={paletteOpen}
      onPaletteOpenChange={setPaletteOpen}
      paletteSessions={paletteSessions}
      onOpenSession={(sessionId) => {
        setTab('workbench');
        window.dispatchEvent(new CustomEvent(WORKBENCH_FOCUS_SESSION_EVENT, { detail: { sessionId } }));
      }}
      onOpenFile={(path) => {
        setTab('workbench');
        window.dispatchEvent(new CustomEvent('acf:wb-open-workspace-file', { detail: { path } }));
      }}
      onSelectTab={(next) => selectTab(next)}
      onNewWorkbenchSession={() => {
        selectTab('workbench');
        requestAnimationFrame(() => {
          document.querySelector<HTMLButtonElement>('[data-testid="wb-new-session"]')?.click();
        });
      }}
    />
  );
}
