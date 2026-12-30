// ALLOW: Wave 44–58 功能与测试集中本文件（MainWindow@L347 函数体 320 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { TooltipProvider } from './ui';
import { ToastProvider } from './components/feedback/ToastProvider';
import { subscribeLocalWorkbenchOpen } from './local-agent/events';
import { drainPendingWorkbenchFocus, requestWorkbenchFocus } from './local-agent/workbench-focus-pending';
import { drainPendingEmployeePopoutOpen, queueEmployeePopoutOpen } from './employee/employee-popout';
import QuickAskOverlay from './pages/QuickAskOverlay';
import { isQuickAskRouteHash, subscribeQuickAskExpand } from './quick-ask-api';
import {
  requestEmployeePrefill,
  requestOpenWorkstationPlaybooks,
  requestWorkbenchPrefill,
} from './components/shell/desktop-workstation-events';
import {
  WORKBENCH_FOCUS_SESSION_EVENT,
  useWorkbenchAttention,
} from './local-agent/useWorkbenchAttention';
import { useTabSelector } from './local-agent/attention-tab-selector';
import { subscribeLogViewerCount } from './components/LogViewer';
import { TAB_SWITCH_EVENT, normalizeTabSwitchDetail } from './tab-switch';
import { forwardLegacyHistoryOpen } from './components/command-center/history-deep-link';
import { createCfgTexts, resolveRendererLocale } from './i18n';
import {
  commitThemeMode,
  nextThemeMode,
  readBootTheme,
  readStoredModeOrFallback,
  subscribeThemeModeChanged,
  type ThemeMode,
} from './theme/theme-mode';
import {
  NAV_ITEMS,
  NARROW_SIDEBAR_MAX,
  SIDEBAR_TAB_ORDER,
  SIDEBAR_WIDTH,
  TAB_ORDER,
  clampSidebarWidth,
  createSidebarWidthPersister,
  readStoredSidebarWidth,
  writeStoredSidebarWidth,
  type NavItem,
  type Tab,
} from './components/shell/nav';
import type { ShellChromeValue } from './components/shell/ShellChromeContext';
import { focusModeSwitch } from './components/shell/ModeSwitch';
import { resolveGlobalShortcut } from './shortcuts/workbench-shortcuts';
import { dispatchEmployeeShortcut } from './shortcuts/employee-shortcuts';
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

/** 当前主题模式：与 main.tsx / theme-init.ts 同源（storage 优先，缺键回落 bootTheme）。 */
function readCurrentThemeMode(): ThemeMode {
  let storage: Storage | null = null;
  try {
    storage = window.localStorage;
  } catch {
    storage = null;
  }
  let bootTheme: ThemeMode = 'system';
  try {
    bootTheme = readBootTheme(window.electronAPI);
  } catch {
    bootTheme = 'system';
  }
  return readStoredModeOrFallback(storage, bootTheme);
}

const Wizard = React.lazy(() => import('./pages/Wizard'));

export default function App() {
  const [hash, setHash] = useState(() => window.location.hash.replace('#', ''));

  useEffect(() => {
    const onHashChange = () => setHash(window.location.hash.replace('#', ''));
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // W42 DESK-1：快捷提问窗路由（独立的 frameless 窗口加载 #quick-ask）。
  if (isQuickAskRouteHash(hash)) {
    return <QuickAskOverlay />;
  }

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
        case 'employee-inbox':
        case 'employee-last':
        case 'employee-new-session':
          // C10：App 只切页签；员工/会话状态由 EmployeeModule 通过 DOM 事件处理
          // （acf:employee-shortcut，detail.action 为当前动作）。
          current.selectTab('employee');
          dispatchEmployeeShortcut(action);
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
      if (!detail) return;
      setTab(detail.tab);
      if (detail.tab === 'workbench' && detail.workbenchSessionId) {
        // R24：入队后等 React 提交 workbench 面板、shell 监听注册完成再补发；
        // 冷启动（switch-tab 早于挂载）与热路径都走这一条缓冲，事件不会丢。
        requestWorkbenchFocus(detail.workbenchSessionId);
        // 双帧：第 1 帧让 React 提交 workbench 面板，第 2 帧确保 shell 的
        // passive effect（WORKBENCH_FOCUS_SESSION_EVENT 监听）已注册。
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            drainPendingWorkbenchFocus();
          });
        });
      }
      if (detail.tab === 'employee' && detail.employeeSessionId) {
        // C12：独立窗口（与主窗的托盘/快捷键深链）定位到具体员工会话。与 R24 同形态：
        // 先入队再双帧补发，EmployeeModule 的监听注册完成才派发，冷启动不丢。
        queueEmployeePopoutOpen({
          sessionId: detail.employeeSessionId,
          employeeId: detail.employeeId,
        });
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            drainPendingEmployeePopoutOpen();
          });
        });
      }
    };
    window.addEventListener(TAB_SWITCH_EVENT, onSwitch);
    return () => window.removeEventListener(TAB_SWITCH_EVENT, onSwitch);
  }, []);
}

// 工作台与数字员工已独立为顶部模式切换（ADR-054 三模式），执行器侧栏不再重复放入口；
// 两者同属 workspace 组，不进执行器导航分组。tab 持久化/深链走 TAB_ORDER 白名单，旧值兼容。
const mainNavGroups: { key: NavItem['group']; items: NavItem[] }[] = [
  { key: 'runtime', items: NAV_ITEMS.filter((i) => i.group === 'runtime') },
  { key: 'resource', items: NAV_ITEMS.filter((i) => i.group === 'resource') },
  { key: 'platform', items: NAV_ITEMS.filter((i) => i.group === 'platform') },
];
const systemNavItems = NAV_ITEMS.filter((i) => i.group === 'system');
const executorTabOrder = SIDEBAR_TAB_ORDER.filter((tab) => tab !== 'config');

function focusNavigationTarget(tab: Tab, returningFromSettings: boolean): void {
  if (tab === 'workbench' || tab === 'employee') {
    const settingsTrigger = returningFromSettings && tab === 'workbench'
      ? document.getElementById('config-tab')
      : null;
    if (settingsTrigger?.getClientRects().length && !settingsTrigger.closest('[inert]')) {
      settingsTrigger.focus();
      return;
    }
    if (focusModeSwitch(tab)) return;
  } else if (tab !== 'config') {
    const tabTrigger = document.getElementById(`${tab}-tab`);
    if (tabTrigger) {
      tabTrigger.focus();
      return;
    }
  }
  document.getElementById(`${tab}-panel`)?.focus();
}

function MainWindow() {
  const [tab, setTab] = useState<Tab>(readInitialTab);
  const lastNonSettingsTab = useRef<Exclude<Tab, 'config'>>('workbench');
  const pendingNavigationFocus = useRef<{ tab: Tab; returningFromSettings: boolean } | null>(null);
  useLayoutEffect(() => {
    if (tab !== 'config') lastNonSettingsTab.current = tab;
    const pending = pendingNavigationFocus.current;
    pendingNavigationFocus.current = null;
    if (pending?.tab === tab) focusNavigationTarget(tab, pending.returningFromSettings);
  }, [tab]);
  // null = 跟随断点（窄窗自动收成图标轨）；用户手动展开/收起后写入显式覆盖。
  const [manualOverride, setManualOverride] = useState<boolean | null>(null);
  const [narrow, setNarrow] = useState<boolean>(() => window.innerWidth <= NARROW_SIDEBAR_MAX);
  const [maximized, setMaximized] = useState(false);
  const [showCloseTip, setShowCloseTip] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  // 侧栏宽度两种模式共用一份状态 + 同一个持久化键：切换模式不会横向跳动。
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => readStoredSidebarWidth());
  // 宽度以 ref 为权威值：拖动期 rAF 已把 mousemove 合并成每帧一次 onResize，
  // 这里不再用带副作用的 setState updater，落盘交给去抖器在拖动结束后做。
  const sidebarWidthRef = useRef(sidebarWidth);
  const sidebarPersisterRef = useRef<ReturnType<typeof createSidebarWidthPersister> | null>(null);
  if (sidebarPersisterRef.current === null) sidebarPersisterRef.current = createSidebarWidthPersister();
  const sidebarDraggingRef = useRef(false);
  const [paletteSessions, setPaletteSessions] = useState<PaletteSession[]>([]);
  const [daemonOnline, setDaemonOnline] = useState<boolean | null>(null);
  const [themeMode, setThemeMode] = useState<ThemeMode>(readCurrentThemeMode);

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

  // 设置页切主题后写 localStorage + <html> 属性并广播同窗事件；这里以事件为主，
  // 属性变化 / storage 兜底回读，保证侧栏、命令中心与 App 的 themeMode 同步
  //（light→system 且系统为 light 时解析值不变、属性不变，必须靠事件刷新标签）。
  useEffect(() => {
    const syncFromStorage = () => {
      setThemeMode(readCurrentThemeMode());
    };
    const unsubscribeThemeMode = subscribeThemeModeChanged((mode) => setThemeMode(mode));
    const observer = new MutationObserver(syncFromStorage);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'color-scheme'],
    });
    window.addEventListener('storage', syncFromStorage);
    return () => {
      unsubscribeThemeMode();
      observer.disconnect();
      window.removeEventListener('storage', syncFromStorage);
    };
  }, []);

  // 拖动侧栏分隔条（含工作台会话栏/设置导航）期间只去抖落盘；mouseup 捕获阶段
  // 先于 ResizableHandle 的 finishDrag 执行：先 flush 已提交的帧，finishDrag 再
  // 同步提交本帧尾差并走到即时写盘分支，最终宽度不会丢。
  useEffect(() => {
    const isSeparatorTarget = (target: EventTarget | null): boolean => (
      target instanceof Element && target.closest('[role="separator"][data-orientation]') !== null
    );
    const onMouseDown = (event: MouseEvent): void => {
      if (isSeparatorTarget(event.target)) sidebarDraggingRef.current = true;
    };
    const finishSidebarDrag = (): void => {
      if (!sidebarDraggingRef.current) return;
      sidebarDraggingRef.current = false;
      sidebarPersisterRef.current?.flush();
    };
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('mouseup', finishSidebarDrag, true);
    window.addEventListener('blur', finishSidebarDrag);
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('mouseup', finishSidebarDrag, true);
      window.removeEventListener('blur', finishSidebarDrag);
    };
  }, []);

  // 卸载时把尚未落盘的最终宽度写出，避免拖完立刻关窗丢宽度。
  useEffect(() => () => {
    sidebarPersisterRef.current?.flush();
  }, []);

  const { badge: workbenchBadge, firstNeedSessionId, markSeen } = useWorkbenchAttention(tab);
  const selectAttentionTab = useTabSelector(setTab, workbenchBadge, firstNeedSessionId);
  const selectTab = (next: Tab, focus = false): void => {
    if (focus || next === 'config') {
      if (next === tab) focusNavigationTarget(next, false);
      else pendingNavigationFocus.current = { tab: next, returningFromSettings: false };
    }
    selectAttentionTab(next);
  };
  const returnFromSettings = (): void => {
    const next = lastNonSettingsTab.current;
    pendingNavigationFocus.current = { tab: next, returningFromSettings: true };
    // Returning should reveal the original workbench session, not open an unread one.
    setTab(next);
  };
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
  // W42 DESK-1 & P1 #3：快捷提问窗「在主工作台打开」/ 通用页签与剧本展开通知（切页签 + 剧本弹窗 + 定位会话 + 预填提示词）。
  useEffect(
    () =>
      subscribeQuickAskExpand((detail) => {
        const prompt = typeof detail.prompt === 'string' ? detail.prompt.trim() : '';
        const nextTab: Tab =
          detail.tab ?? (detail.target === 'employee' ? 'employee' : 'workbench');
        setTab(nextTab);
        if (detail.playbookId) {
          requestOpenWorkstationPlaybooks({ playbookId: detail.playbookId });
        }
        if (nextTab === 'employee') {
          if (detail.sessionId) {
            queueEmployeePopoutOpen({
              sessionId: detail.sessionId,
              ...(detail.employeeId ? { employeeId: detail.employeeId } : {}),
            });
            window.requestAnimationFrame(() => {
              window.requestAnimationFrame(() => drainPendingEmployeePopoutOpen());
            });
          }
          if (prompt && !detail.playbookId) {
            requestEmployeePrefill({ prompt, source: 'quick-ask' });
          }
          return;
        }
        if (nextTab === 'workbench') {
          if (detail.sessionId) {
            requestWorkbenchFocus(detail.sessionId);
            window.requestAnimationFrame(() => {
              window.requestAnimationFrame(() => drainPendingWorkbenchFocus());
            });
          }
          if (prompt && !detail.playbookId) {
            requestWorkbenchPrefill({ prompt, source: 'quick-ask' });
          }
        }
      }),
    [setTab],
  );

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
    const next = nextThemeMode(themeMode);
    setThemeMode(next);
    let storage: Storage | null = null;
    try {
      storage = window.localStorage;
    } catch {
      storage = null;
    }
    commitThemeMode(next, {
      storage,
      prefersDark: window.matchMedia('(prefers-color-scheme: dark)').matches,
      root: document.documentElement,
      applyResolvedTheme: (resolved) => window.electronAPI?.applyTheme?.(resolved),
      saveThemeMode: (mode) => window.electronAPI?.saveTheme?.(mode),
    });
  }

  const onNavKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const targetId = e.target instanceof HTMLElement
      ? e.target.closest<HTMLElement>('[role="tab"]')?.id
      : undefined;
    const focusedTab = targetId
      ? executorTabOrder.find((key) => `${key}-tab` === targetId)
      : undefined;
    const idx = executorTabOrder.findIndex((key) => key === (focusedTab ?? tab));
    if (idx < 0) return;
    let next: Tab | null = null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      next = executorTabOrder[(idx + 1) % executorTabOrder.length];
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      next = executorTabOrder[(idx - 1 + executorTabOrder.length) % executorTabOrder.length];
    } else if (e.key === 'Home') {
      next = executorTabOrder[0];
    } else if (e.key === 'End') {
      next = executorTabOrder[executorTabOrder.length - 1];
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

  function persistSidebarWidthNow(value: number): void {
    sidebarPersisterRef.current?.cancel();
    writeStoredSidebarWidth(value);
  }

  function changeSidebarWidth(next: number): void {
    const clamped = clampSidebarWidth(next);
    sidebarWidthRef.current = clamped;
    setSidebarWidth(clamped);
    persistSidebarWidthNow(clamped);
  }

  function resizeSidebarWidth(delta: number): void {
    const next = clampSidebarWidth(sidebarWidthRef.current + delta);
    sidebarWidthRef.current = next;
    // 更新值只做纯计算；localStorage 不再出现在 setState updater 内。
    setSidebarWidth(next);
    if (sidebarDraggingRef.current) {
      // 拖动期：rAF 已合并 mousemove，持久化再去抖，mouseup 时 flush。
      sidebarPersisterRef.current?.schedule(next);
    } else {
      // 键盘方向键/Home、双击与按钮调宽：不经过拖动，仍然即时写盘。
      persistSidebarWidthNow(next);
    }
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
    settingsReturn: { tab: lastNonSettingsTab.current, onReturn: returnFromSettings },
    daemonOnline,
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
