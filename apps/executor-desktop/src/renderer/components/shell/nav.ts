import type { ComponentType } from 'react';
import {
  Activity,
  Boxes,
  Clock,
  FileText,
  Settings,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';

const shellT = createCfgTexts(resolveRendererLocale(() => navigator.language));

export type Tab = 'workbench' | 'status' | 'logs' | 'history' | 'apps' | 'console' | 'config' | 'employee';

export interface NavItem {
  key: Tab;
  id: string;
  panel: string;
  label: string;
  shortcutHint: string;
  group: 'workspace' | 'runtime' | 'resource' | 'platform' | 'system';
  icon: ComponentType<{ className?: string }>;
}

/**
 * 顺序即 Ctrl/⌘+数字快捷键位（App.tsx 按下标取 Tab）：既有 1–7 不动，
 * 数字员工（ADR-054 第三模式）追加为 8，避免重排打乱用户肌肉记忆与深链。
 */
export const TAB_ORDER: Tab[] = ['workbench', 'status', 'logs', 'history', 'apps', 'console', 'config', 'employee'];

/** 执行器侧栏实际渲染的页签顺序（不含顶部 ModeSwitch 承载的 workbench / employee）。 */
export const SIDEBAR_TAB_ORDER: readonly Tab[] = ['status', 'logs', 'history', 'apps', 'console', 'config'];

/** 窄窗断点：≤1100px 侧栏自动收成图标轨（用户仍可手动展开）。 */
export const NARROW_SIDEBAR_MAX = 1100;

/** 两种模式共用同一条侧栏尺寸基线：工作台会话栏与执行器侧栏切换时不得横向跳动。 */
export const SIDEBAR_WIDTH = 256;
export const SIDEBAR_COLLAPSED_WIDTH = 56;
export const SIDEBAR_WIDTH_MIN = 220;
export const SIDEBAR_WIDTH_MAX = 340;
/** 两种模式共用同一个宽度键，切模式时沿用用户拖出来的宽度。 */
export const SIDEBAR_WIDTH_STORAGE_KEY = 'acf-wb-rail-width';

export function clampSidebarWidth(value: number): number {
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, Math.round(value)));
}

export function readStoredSidebarWidth(): number {
  if (typeof window === 'undefined') return SIDEBAR_WIDTH;
  try {
    const raw = window.localStorage?.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (raw === null || raw === undefined || raw === '') return SIDEBAR_WIDTH;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampSidebarWidth(parsed) : SIDEBAR_WIDTH;
  } catch {
    return SIDEBAR_WIDTH;
  }
}

export function writeStoredSidebarWidth(value: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(clampSidebarWidth(value)));
  } catch {
    /* 忽略受限环境（隐私模式/Node 替身）下的持久化异常 */
  }
}

/** 拖动侧栏时的持久化去抖窗口（毫秒）；拖动结束由调用方 flush 立即落盘。 */
export const SIDEBAR_WIDTH_PERSIST_DEBOUNCE_MS = 160;

export interface SidebarWidthPersister {
  /** 记录最新宽度并重置去抖计时器；窗口内多次调用只落盘最后一次。 */
  schedule(value: number): void;
  /** 立即写出尚未落盘的值并取消计时器；没有待写值时为空操作。 */
  flush(): void;
  /** 丢弃尚未落盘的值并取消计时器。 */
  cancel(): void;
}

/** 侧栏宽度持久化去抖器：把拖动期的多次写入合并成停下后的一次 setItem。 */
export function createSidebarWidthPersister(
  write: (value: number) => void = writeStoredSidebarWidth,
  delayMs: number = SIDEBAR_WIDTH_PERSIST_DEBOUNCE_MS,
): SidebarWidthPersister {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: number | null = null;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  return {
    schedule(value: number): void {
      pending = value;
      clearTimer();
      timer = setTimeout(() => {
        timer = null;
        const next = pending;
        pending = null;
        if (next !== null) write(next);
      }, delayMs);
    },
    flush(): void {
      if (pending === null) return;
      const next = pending;
      pending = null;
      clearTimer();
      write(next);
    },
    cancel(): void {
      clearTimer();
      pending = null;
    },
  };
}

export const NAV_ITEMS: NavItem[] = [
  { key: 'workbench', id: 'workbench-tab', panel: 'workbench-panel', label: shellT('shell.tab.workbench'), shortcutHint: '1', group: 'workspace', icon: Sparkles },
  { key: 'status', id: 'status-tab', panel: 'status-panel', label: shellT('shell.tab.status'), shortcutHint: '2', group: 'runtime', icon: Activity },
  { key: 'logs', id: 'logs-tab', panel: 'logs-panel', label: shellT('shell.tab.logs'), shortcutHint: '3', group: 'runtime', icon: FileText },
  { key: 'history', id: 'history-tab', panel: 'history-panel', label: shellT('shell.tab.history'), shortcutHint: '4', group: 'runtime', icon: Clock },
  { key: 'apps', id: 'apps-tab', panel: 'apps-panel', label: shellT('shell.tab.apps'), shortcutHint: '5', group: 'resource', icon: Boxes },
  { key: 'console', id: 'console-tab', panel: 'console-panel', label: shellT('shell.tab.console'), shortcutHint: '6', group: 'platform', icon: ShieldCheck },
  { key: 'config', id: 'config-tab', panel: 'config-panel', label: shellT('shell.tab.config'), shortcutHint: '7', group: 'system', icon: Settings },
  // 数字员工是第三模式（入口在 ModeSwitch），不进执行器侧栏分组；此条目供
  // activeNav 标题、快捷键位（下标 7 → Ctrl+8）与深链白名单使用，与 workbench 同组。
  { key: 'employee', id: 'employee-tab', panel: 'employee-panel', label: shellT('shell.tab.employee'), shortcutHint: '8', group: 'workspace', icon: Users },
];
