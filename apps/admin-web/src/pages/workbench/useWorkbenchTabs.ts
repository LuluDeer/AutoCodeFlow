// ALLOW: Wave 44–58 功能与测试集中本文件（useWorkbenchTabs@L441 函数体 359 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 工作台多会话标签栏状态管理（最多 8 个活跃会话标签 + sessionStorage 持久化 +
 * 滚动偏移记忆 + Alt+1..8/Alt+9/Alt+W 快捷键与按住 Alt 键帽浮标态 + 宽屏分屏对比状态钩子）。
 *
 * 与 WorkbenchPage / WorkbenchShell 解耦：通过最小 props 注入当前会话与会话列表，
 * 自动同步活跃会话标题、关联数字员工与实时状态，且不干扰单会话主路径。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isEditableTarget, isInsideOverlay } from '../../hooks/useGlobalHotkeys';
import {
  browserStorage,
  createTabPersistence,
  type TabPersistence,
} from '../../components/workbench/tab-persistence';
import {
  computeWorkspaceContextKey,
  createWorkspaceSwitchController,
  versionedWorkspaceStorageKey,
  type WorkspaceSwitchController,
  type WorkspaceSwitchToken,
  type WorkspaceSwitchTrigger,
} from '../../lib/workspace-switch';

export const MAX_WORKBENCH_TABS = 8;
export const WORKBENCH_TABS_STORAGE_KEY = 'acf.workbench.tabs.v1';
/** 工作区隔离持久化键的逻辑段（`acf.<logicalKey>.<ws-key>.v<version>`，见 workspace-switch）。 */
export const WORKBENCH_TABS_LOGICAL_KEY = 'workbench-tabs';
/** 工作区页签持久化 schema 版本：版本变化生成新 key，旧版本快照不再被读取。 */
export const WORKBENCH_TABS_PERSISTENCE_VERSION = 1;
/** 按住 Alt 超过该时长（ms）后浮出数字键帽 1..8，避免轻按组合键时闪烁。 */
export const ALT_KEYCAP_HOLD_DELAY_MS = 180;

export type WorkbenchTabStatus =
  | 'running'
  | 'waiting_approval'
  | 'waiting_input'
  | 'succeeded'
  | 'failed'
  | 'pending'
  | 'cancelled'
  | 'idle';

export interface WorkbenchTab {
  /** 稳定标签 ID：已绑定会话时等于 sessionId，新建空白草稿标签时为 draft-*。 */
  id: string;
  /** 后端会话 ID；新建空白标签尚未发起首轮对话时为 null。 */
  sessionId: string | null;
  /** 标签显示标题（空字符串时由展示层回落为本地化「新会话」）。 */
  title: string;
  /** 关联数字员工名称（可选）。 */
  employeeName?: string | null;
  /** 归一化后的会话状态（驱动蓝/橙脉冲/绿/红状态点）。 */
  status: WorkbenchTabStatus;
  /** 该标签时间线的垂直滚动偏移量（px）。 */
  scrollTop: number;
  /** 最近激活时间戳（ms），超上限 8 个时按 LRU 淘汰最久未用的非活跃标签。 */
  lastActiveAt: number;
}

export interface WorkbenchSplitCompareState {
  /** 是否开启宽屏分屏对比模式。 */
  enabled: boolean;
  /** 分屏右侧展示的对比标签 ID（恒不同于主激活标签）。 */
  secondaryTabId: string | null;
}

export interface ActiveSessionSyncInput {
  sessionId: string | null;
  title?: string | null;
  employeeName?: string | null;
  status?: string | null;
}

export interface SessionListSyncRow {
  sessionId: string;
  title?: string | null;
  status?: string | null;
  employeeName?: string | null;
}

export interface UseWorkbenchTabsOptions {
  /** 当前工作台激活会话，用于自动建标 / 更新标题、员工与状态。 */
  activeSession?: ActiveSessionSyncInput | null;
  /** 会话列表快照，用于后台刷新非激活标签的实时状态点与标题。 */
  sessions?: ReadonlyArray<SessionListSyncRow>;
  /** 点击标签 / Alt+1..8 / 关闭当前标签后切到其他标签时触发。 */
  onSelectSession?: (sessionId: string | null, tab: WorkbenchTab | null) => void;
  /** 点击「新建标签」按钮时触发（通常绑定工作台的 handleNew / reset）。 */
  onNewTab?: (tab: WorkbenchTab) => void;
  /** 是否监听全局 Alt+1..8 快捷键（默认 true）。 */
  enableHotkeys?: boolean;
  /** 可选滚动容器读取器：切走前自动记忆 scrollTop，切回后自动恢复。 */
  getScrollContainer?: () => HTMLElement | null;
  /**
   * R103-Q1：当前工作区路径（opt-in）。提供合法绝对路径时页签按工作区隔离持久化
   * （`acf.workbench-tabs.<ws-key>.v<version>`）；缺省/空串回退旧全局 key 保持兼容；
   * 非法路径 fail-closed（不读任何旧快照）。
   */
  workspacePath?: string | null;
  /** 工作区切换触发来源（默认 'user'）：'auto-restore' 不抢占用户等待中的切换。 */
  workspaceSwitchTrigger?: WorkspaceSwitchTrigger;
  /** 工作区页签持久化版本（默认 1）：版本变化生成新 key，不读旧快照。 */
  workspaceStorageVersion?: number;
}

interface PersistedTabsState {
  tabs: WorkbenchTab[];
  activeTabId: string | null;
  splitCompare: WorkbenchSplitCompareState;
}

const DEFAULT_SPLIT_COMPARE: WorkbenchSplitCompareState = {
  enabled: false,
  secondaryTabId: null,
};

/** 把后端多种状态别名归一化到标签状态闭集。 */
export function normalizeWorkbenchTabStatus(raw?: string | null): WorkbenchTabStatus {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!s) return 'idle';
  if (s === 'running' || s === 'started' || s === 'queued') return 'running';
  if (s === 'waiting_input' || s === 'waiting_approval') return s;
  if (s === 'succeeded' || s === 'completed') return 'succeeded';
  if (s === 'failed' || s === 'error' || s === 'aborted' || s === 'budget_exceeded') return 'failed';
  if (s === 'pending') return 'pending';
  if (s === 'cancelled' || s === 'canceled') return 'cancelled';
  return 'idle';
}

function makeDraftTabId(): string {
  return `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function isPriorityStatus(status: WorkbenchTabStatus): boolean {
  return status === 'running' || status === 'waiting_input' || status === 'waiting_approval';
}

/** 超出 8 个标签时按 LRU 淘汰一个非激活标签（优先保留 running / waiting_input）。 */
function evictOneTab(tabs: WorkbenchTab[], protectedId: string | null): WorkbenchTab[] {
  if (tabs.length < MAX_WORKBENCH_TABS) return tabs;
  const candidates = tabs.filter((t) => t.id !== protectedId);
  if (candidates.length === 0) return tabs.slice(1);
  const nonPriority = candidates.filter((t) => !isPriorityStatus(t.status));
  const pool = nonPriority.length > 0 ? nonPriority : candidates;
  const victim = pool.reduce((oldest, cur) =>
    cur.lastActiveAt < oldest.lastActiveAt ? cur : oldest,
  );
  return tabs.filter((t) => t.id !== victim.id);
}

function sanitizeTab(raw: unknown): WorkbenchTab | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : null;
  if (!id) return null;
  const sessionId =
    typeof rec.sessionId === 'string' && rec.sessionId.trim() ? rec.sessionId.trim() : null;
  const title = typeof rec.title === 'string' ? rec.title : '';
  const employeeName =
    typeof rec.employeeName === 'string' && rec.employeeName.trim()
      ? rec.employeeName.trim()
      : null;
  const status = normalizeWorkbenchTabStatus(
    typeof rec.status === 'string' ? rec.status : undefined,
  );
  const scrollTop =
    typeof rec.scrollTop === 'number' && Number.isFinite(rec.scrollTop) && rec.scrollTop >= 0
      ? Math.round(rec.scrollTop)
      : 0;
  const lastActiveAt =
    typeof rec.lastActiveAt === 'number' && Number.isFinite(rec.lastActiveAt)
      ? rec.lastActiveAt
      : Date.now();
  return { id, sessionId, title, employeeName, status, scrollTop, lastActiveAt };
}

const EMPTY_PERSISTED_TABS_STATE: PersistedTabsState = {
  tabs: [],
  activeTabId: null,
  splitCompare: DEFAULT_SPLIT_COMPARE,
};

/** 归一化已持久化的原始 JSON（旧 schema 兼容）；坏形状返回 null 走 fallback。 */
function sanitizePersistedTabsState(parsed: unknown): PersistedTabsState | null {
  if (!parsed || typeof parsed !== 'object') return null;
  const record = parsed as Record<string, unknown>;
  const rawTabs = Array.isArray(record.tabs) ? record.tabs : [];
  const seen = new Set<string>();
  const tabs: WorkbenchTab[] = [];
  for (const item of rawTabs) {
    const clean = sanitizeTab(item);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    tabs.push(clean);
    if (tabs.length >= MAX_WORKBENCH_TABS) break;
  }
  const rawActive = typeof record.activeTabId === 'string' ? record.activeTabId : null;
  const activeTabId = rawActive && seen.has(rawActive) ? rawActive : (tabs[0]?.id ?? null);
  const rawSplit = record.splitCompare as Record<string, unknown> | undefined;
  const rawSecondary =
    typeof rawSplit?.secondaryTabId === 'string' &&
    seen.has(rawSplit.secondaryTabId) &&
    rawSplit.secondaryTabId !== activeTabId
      ? rawSplit.secondaryTabId
      : null;
  const splitCompare: WorkbenchSplitCompareState = {
    enabled: Boolean(rawSplit?.enabled) && tabs.length >= 2 && rawSecondary !== null,
    secondaryTabId: rawSecondary,
  };
  return { tabs, activeTabId, splitCompare };
}

/**
 * 标签持久化契约（R16 范式：load(fallback) + start(getSnapshot) → disposer）。
 * 同 sessionStorage、同 JSON schema：旧的裸读写数据可直接读回；每个工作区键各建一个实例。
 */
function createTabsPersistenceFor(key: string): TabPersistence<PersistedTabsState> {
  return createTabPersistence<PersistedTabsState>({
    storage: browserStorage('sessionStorage'),
    key,
    serialize: (snapshot) => JSON.stringify(snapshot),
    parse: (raw, fallback) => {
      try {
        return sanitizePersistedTabsState(JSON.parse(raw)) ?? fallback;
      } catch {
        return fallback;
      }
    },
  });
}

/** 工作区路径 → 稳定上下文键 `ws-<64hex>`；缺省/非法路径返回 null。 */
export function workbenchTabsWorkspaceContextKey(
  workspacePath: string | null | undefined,
): string | null {
  if (workspacePath === null || workspacePath === undefined) return null;
  return computeWorkspaceContextKey(workspacePath);
}

/**
 * R103-Q1：工作区隔离的页签持久化键（R102-P1：normalizeWorkspacePath → versionedWorkspaceStorageKey）：
 *   - 缺省/空串（无工作区）→ 旧全局 key `acf.workbench.tabs.v1`（向后兼容）；
 *   - 合法绝对路径 → `acf.workbench-tabs.<ws-key>.v<version>`；
 *   - 非法路径 / 非法版本 → null（fail-closed：不读任何旧快照，也不回落到全局 key）。
 */
export function workbenchTabsStorageKey(
  workspacePath: string | null | undefined,
  version: number = WORKBENCH_TABS_PERSISTENCE_VERSION,
): string | null {
  if (workspacePath === null || workspacePath === undefined) return WORKBENCH_TABS_STORAGE_KEY;
  if (typeof workspacePath === 'string' && workspacePath.trim().length === 0) {
    return WORKBENCH_TABS_STORAGE_KEY;
  }
  const contextKey = computeWorkspaceContextKey(workspacePath);
  if (contextKey === null) return null;
  return versionedWorkspaceStorageKey(contextKey, WORKBENCH_TABS_LOGICAL_KEY, version);
}

function pickSecondaryTabId(
  tabs: ReadonlyArray<WorkbenchTab>,
  activeTabId: string | null,
  preferredId?: string | null,
): string | null {
  if (tabs.length < 2) return null;
  if (preferredId && preferredId !== activeTabId && tabs.some((t) => t.id === preferredId)) {
    return preferredId;
  }
  const others = tabs.filter((t) => t.id !== activeTabId);
  if (others.length === 0) return null;
  return others.reduce((latest, cur) =>
    cur.lastActiveAt > latest.lastActiveAt ? cur : latest,
  ).id;
}

function reconcileSplitCompare(
  prev: WorkbenchSplitCompareState,
  tabs: ReadonlyArray<WorkbenchTab>,
  activeTabId: string | null,
): WorkbenchSplitCompareState {
  if (!prev.enabled || tabs.length < 2) return DEFAULT_SPLIT_COMPARE;
  const nextSecondary = pickSecondaryTabId(tabs, activeTabId, prev.secondaryTabId);
  if (!nextSecondary) return DEFAULT_SPLIT_COMPARE;
  return { enabled: true, secondaryTabId: nextSecondary };
}

function isImeComposing(e: KeyboardEvent): boolean {
  return Boolean(e.isComposing || e.keyCode === 229 || e.key === 'Process');
}

function isEditableInputElement(target: EventTarget | null): boolean {
  if (isEditableTarget(target)) return true;
  if (!(target instanceof HTMLElement)) return false;
  const role = target.getAttribute('role');
  return role === 'textbox' || role === 'combobox' || role === 'searchbox';
}

function isElementVisuallyHidden(node: HTMLElement): boolean {
  if (node.hidden || node.getAttribute('aria-hidden') === 'true') return true;
  if (node.style.display === 'none' || node.style.visibility === 'hidden') return true;
  const wrap = node.closest<HTMLElement>('.ant-modal-wrap, .ant-drawer, .ant-popover, .ant-dropdown');
  if (wrap) {
    if (wrap.hidden || wrap.getAttribute('aria-hidden') === 'true') return true;
    if (wrap.style.display === 'none' || wrap.style.visibility === 'hidden') return true;
    if (wrap.classList.contains('ant-popover-hidden') || wrap.classList.contains('ant-dropdown-hidden')) {
      return true;
    }
  }
  return false;
}

function hasOpenOverlayModal(target: EventTarget | null): boolean {
  if (isInsideOverlay(target)) return true;
  if (typeof document === 'undefined') return false;
  if (isInsideOverlay(document.activeElement)) return true;
  const selectors = [
    '.ant-modal',
    '.ant-drawer-open',
    '[role="dialog"]',
    '[role="alertdialog"]',
    '[data-testid="shortcut-help-modal"]',
    '[data-testid="command-palette"]',
  ].join(', ');
  const nodes = document.querySelectorAll<HTMLElement>(selectors);
  for (const node of nodes) {
    if (!isElementVisuallyHidden(node)) return true;
  }
  return false;
}

function parseAltDigitShortcut(e: KeyboardEvent): number | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  // 优先读 e.code（macOS Option+数字会改写 e.key 为特殊符号，e.code 恒为 Digit1..Digit9）
  if (e.code && /^Digit[1-9]$/.test(e.code)) return Number(e.code.slice(5));
  if (/^[1-9]$/.test(e.key)) return Number(e.key);
  return null;
}

function isAltCloseShortcut(e: KeyboardEvent): boolean {
  if (e.repeat || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
  return e.code === 'KeyW' || e.key.toLowerCase() === 'w';
}

type CaptureScrollFn = (tabs: WorkbenchTab[], currentActiveId: string | null) => WorkbenchTab[];

function syncActiveSessionState(
  prev: PersistedTabsState,
  input: { sessionId: string; title: string | null; employeeName: string | null; status: string | null },
  captureCurrentScroll: CaptureScrollFn,
): PersistedTabsState {
  const now = Date.now();
  const normalizedStatus = normalizeWorkbenchTabStatus(input.status);
  const cleanTitle = typeof input.title === 'string' ? input.title.trim() : '';
  const cleanEmp =
    typeof input.employeeName === 'string' && input.employeeName.trim()
      ? input.employeeName.trim()
      : undefined;

  const existing = prev.tabs.find((t) => t.sessionId === input.sessionId || t.id === input.sessionId);
  if (existing) {
    const nextTitle = cleanTitle || existing.title;
    const nextEmp = cleanEmp !== undefined ? cleanEmp : existing.employeeName;
    const nextStatus = input.status ? normalizedStatus : existing.status;
    const changed =
      prev.activeTabId !== existing.id ||
      existing.title !== nextTitle ||
      existing.employeeName !== nextEmp ||
      existing.status !== nextStatus;
    if (!changed) return prev;
    const withScroll =
      prev.activeTabId !== existing.id
        ? captureCurrentScroll(prev.tabs, prev.activeTabId)
        : prev.tabs;
    const tabs = withScroll.map((t) =>
      t.id === existing.id
        ? {
            ...t,
            title: nextTitle,
            employeeName: nextEmp,
            status: nextStatus,
            lastActiveAt: prev.activeTabId !== existing.id ? now : t.lastActiveAt,
          }
        : t,
    );
    return {
      tabs,
      activeTabId: existing.id,
      splitCompare: reconcileSplitCompare(prev.splitCompare, tabs, existing.id),
    };
  }

  const activeDraft = prev.tabs.find((t) => t.id === prev.activeTabId && t.sessionId === null);
  if (activeDraft) {
    const tabs = prev.tabs.map((t) =>
      t.id === activeDraft.id
        ? {
            ...t,
            id: input.sessionId,
            sessionId: input.sessionId,
            title: cleanTitle || t.title,
            employeeName: cleanEmp ?? t.employeeName ?? null,
            status: normalizedStatus,
            lastActiveAt: now,
          }
        : t,
    );
    return {
      tabs,
      activeTabId: input.sessionId,
      splitCompare: reconcileSplitCompare(prev.splitCompare, tabs, input.sessionId),
    };
  }

  const base = captureCurrentScroll(prev.tabs, prev.activeTabId);
  const trimmed = evictOneTab(base, prev.activeTabId);
  const nextTab: WorkbenchTab = {
    id: input.sessionId,
    sessionId: input.sessionId,
    title: cleanTitle,
    employeeName: cleanEmp ?? null,
    status: normalizedStatus,
    scrollTop: 0,
    lastActiveAt: now,
  };
  const tabs = [...trimmed, nextTab];
  return {
    tabs,
    activeTabId: nextTab.id,
    splitCompare: reconcileSplitCompare(prev.splitCompare, tabs, nextTab.id),
  };
}

function syncSessionsListState(
  prev: PersistedTabsState,
  sessions: ReadonlyArray<SessionListSyncRow>,
): PersistedTabsState {
  const byId = new Map<string, SessionListSyncRow>();
  for (const row of sessions) {
    if (row.sessionId) byId.set(row.sessionId, row);
  }
  if (byId.size === 0) return prev;
  let changed = false;
  const tabs = prev.tabs.map((tab) => {
    if (!tab.sessionId) return tab;
    const row = byId.get(tab.sessionId);
    if (!row) return tab;
    const nextStatus = row.status ? normalizeWorkbenchTabStatus(row.status) : tab.status;
    const nextTitle =
      typeof row.title === 'string' && row.title.trim() ? row.title.trim() : tab.title;
    const nextEmp =
      typeof row.employeeName === 'string' && row.employeeName.trim()
        ? row.employeeName.trim()
        : tab.employeeName;
    if (nextStatus === tab.status && nextTitle === tab.title && nextEmp === tab.employeeName) {
      return tab;
    }
    changed = true;
    return { ...tab, status: nextStatus, title: nextTitle, employeeName: nextEmp };
  });
  return changed ? { ...prev, tabs } : prev;
}

export interface UseWorkbenchTabsResult {
  tabs: WorkbenchTab[];
  activeTabId: string | null;
  activeTab: WorkbenchTab | null;
  splitCompare: WorkbenchSplitCompareState;
  secondaryTab: WorkbenchTab | null;
  canSplitCompare: boolean;
  /** 按住 Alt 超过 180ms 后为 true，驱动标签栏浮出 1..8 数字键帽。 */
  altHeld: boolean;
  /** 当前生效的页签持久化键（无工作区 → 旧全局 key；非法路径/版本 → null 不持久化）。 */
  workspaceStorageKey: string | null;
  /** 当前工作区稳定上下文键（无工作区/非法路径 → null）。 */
  workspaceContextKey: string | null;
  /** 打开或切换到指定会话标签（超 8 个时按 LRU 淘汰最久未用非活跃标签）。 */
  openOrActivateTab: (input: {
    sessionId: string;
    title?: string | null;
    employeeName?: string | null;
    status?: string | null;
  }) => WorkbenchTab;
  /** 新建空白会话标签并激活。 */
  createNewTab: () => WorkbenchTab;
  /** 切换到指定标签，并在提供滚动容器时自动记忆/恢复 scrollTop。 */
  activateTab: (tabId: string) => void;
  /** 关闭单个标签（点叉或鼠标中键）。 */
  closeTab: (tabId: string) => void;
  /** 关闭除指定标签外的全部标签。 */
  closeOtherTabs: (keepTabId: string) => void;
  /** 关闭指定标签右侧的全部标签。 */
  closeTabsToRight: (anchorTabId: string) => void;
  /** 显式记录某标签的滚动偏移量（px）。 */
  rememberScrollTop: (tabId: string, scrollTop: number) => void;
  /** 读取某标签已记忆的滚动偏移量（px）。 */
  getScrollTop: (tabId: string) => number;
  /** 局部更新标签元数据（标题 / 员工名 / 状态 / 滚动位置）。 */
  updateTabMeta: (
    tabId: string,
    patch: Partial<Pick<WorkbenchTab, 'title' | 'employeeName' | 'status' | 'scrollTop'>>,
  ) => void;
  /** 宽屏「分屏对比」开关（开启时自动选最近活跃的另一标签作为对比侧）。 */
  toggleSplitCompare: (preferredSecondaryId?: string) => void;
  /** 指定右侧分屏对比标签（若未开启分屏则一并开启）。 */
  setSecondaryTab: (tabId: string | null) => void;
  /** 退出分屏对比模式。 */
  closeSplitCompare: () => void;
}

export function useWorkbenchTabs(options: UseWorkbenchTabsOptions = {}): UseWorkbenchTabsResult {
  const {
    activeSession,
    sessions,
    onSelectSession,
    onNewTab,
    enableHotkeys = true,
    getScrollContainer,
    workspacePath = null,
    workspaceSwitchTrigger = 'user',
    workspaceStorageVersion = WORKBENCH_TABS_PERSISTENCE_VERSION,
  } = options;

  const workspaceContextKey = workbenchTabsWorkspaceContextKey(workspacePath);
  const storageKey = workbenchTabsStorageKey(workspacePath, workspaceStorageVersion);
  const [state, setState] = useState<PersistedTabsState>(() => {
    if (storageKey === null) return EMPTY_PERSISTED_TABS_STATE;
    return createTabsPersistenceFor(storageKey).load(EMPTY_PERSISTED_TABS_STATE);
  });
  const [altHeld, setAltHeld] = useState(false);
  const altHeldRef = useRef(false);
  const altHoldTimerRef = useRef<number | null>(null);
  const callbacksRef = useRef({ onSelectSession, onNewTab, getScrollContainer });
  callbacksRef.current = { onSelectSession, onNewTab, getScrollContainer };
  const stateRef = useRef(state);
  stateRef.current = state;
  // R103-Q1：工作区切换单飞令牌（R102-P1）+ 每个工作区键一个持久化实例。
  const switchControllerRef = useRef<WorkspaceSwitchController | null>(null);
  if (switchControllerRef.current === null) {
    switchControllerRef.current = createWorkspaceSwitchController();
  }
  const switchTokenRef = useRef<WorkspaceSwitchToken | null>(null);
  const activeWorkspaceContextKeyRef = useRef<string | null>(workspaceContextKey);
  const activeStorageKeyRef = useRef<string | null | undefined>(undefined);
  const activePersistenceRef = useRef<TabPersistence<PersistedTabsState> | null>(null);
  const disposePersistenceRef = useRef<(() => void) | null>(null);

  const clearAltHold = useCallback(() => {
    if (altHoldTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(altHoldTimerRef.current);
      altHoldTimerRef.current = null;
    }
    if (altHeldRef.current) {
      altHeldRef.current = false;
      setAltHeld(false);
    }
  }, []);

  useEffect(() => {
    // 先 load（useState 初始化 / 切换时 load）再 start：start 只记基线，快照变化才写回。
    if (activeStorageKeyRef.current === storageKey) return;
    const controller = switchControllerRef.current!;
    const isMount = activeStorageKeyRef.current === undefined;
    let token: WorkspaceSwitchToken | null = null;
    if (workspaceContextKey === null) {
      if (!isMount) controller.cancelCurrent();
    } else {
      token = controller.beginSwitch({
        contextKey: workspaceContextKey,
        trigger: workspaceSwitchTrigger,
      });
      // 自动恢复被用户等待中的切换挡住：保持当前工作区状态，不切换。
      if (token === null) return;
    }

    // 旧工作区先 flush 再停写：旧 key 保留旧工作区的页签，不会写进新 key。
    const prevPersistence = activePersistenceRef.current;
    if (prevPersistence) prevPersistence.flush(() => stateRef.current);
    disposePersistenceRef.current?.();
    disposePersistenceRef.current = null;
    activePersistenceRef.current = null;

    activeStorageKeyRef.current = storageKey;
    activeWorkspaceContextKeyRef.current = workspaceContextKey;
    switchTokenRef.current = token;

    const nextPersistence = storageKey === null ? null : createTabsPersistenceFor(storageKey);
    if (!isMount) {
      const loaded = nextPersistence
        ? nextPersistence.load(EMPTY_PERSISTED_TABS_STATE)
        : EMPTY_PERSISTED_TABS_STATE;
      stateRef.current = loaded;
      setState(loaded);
    }
    activePersistenceRef.current = nextPersistence;
    if (nextPersistence) {
      disposePersistenceRef.current = nextPersistence.start(() => stateRef.current);
    }
    token?.finish();
  }, [storageKey, workspaceContextKey, workspaceSwitchTrigger]);

  useEffect(() => {
    return () => {
      const persistence = activePersistenceRef.current;
      if (persistence) persistence.flush(() => stateRef.current);
      disposePersistenceRef.current?.();
      disposePersistenceRef.current = null;
      activePersistenceRef.current = null;
      activeStorageKeyRef.current = undefined;
      switchTokenRef.current = null;
    };
  }, []);

  const captureCurrentScroll = useCallback((tabs: WorkbenchTab[], currentActiveId: string | null) => {
    if (!currentActiveId) return tabs;
    const container = callbacksRef.current.getScrollContainer?.();
    if (!container) return tabs;
    const top = Math.max(0, Math.round(container.scrollTop));
    return tabs.map((t) => (t.id === currentActiveId ? { ...t, scrollTop: top } : t));
  }, []);

  const restoreScrollLater = useCallback((scrollTop: number) => {
    if (!callbacksRef.current.getScrollContainer?.() || typeof requestAnimationFrame !== 'function') return;
    // R103-Q1：把在途滚动恢复绑定到调度时的工作区令牌；切换后旧恢复必须丢弃。
    const scheduledToken = switchTokenRef.current;
    const scheduledContextKey = activeWorkspaceContextKeyRef.current;
    requestAnimationFrame(() => {
      const controller = switchControllerRef.current;
      if (scheduledToken !== null) {
        if (!controller || !controller.acceptResponse(scheduledToken, scheduledContextKey ?? '')) return;
      } else if (activeWorkspaceContextKeyRef.current !== scheduledContextKey) {
        return;
      }
      const target = callbacksRef.current.getScrollContainer?.();
      if (target) target.scrollTop = scrollTop;
    });
  }, []);

  const activeSid = activeSession?.sessionId ?? null;
  const activeTitle = activeSession?.title ?? null;
  const activeEmp = activeSession?.employeeName ?? null;
  const activeStatus = activeSession?.status ?? null;

  useEffect(() => {
    if (!activeSid) return;
    setState((prev) =>
      syncActiveSessionState(
        prev,
        { sessionId: activeSid, title: activeTitle, employeeName: activeEmp, status: activeStatus },
        captureCurrentScroll,
      ),
    );
  }, [activeSid, activeTitle, activeEmp, activeStatus, captureCurrentScroll]);

  useEffect(() => {
    if (!sessions || sessions.length === 0) return;
    setState((prev) => syncSessionsListState(prev, sessions));
  }, [sessions]);

  const openOrActivateTab = useCallback(
    (input: { sessionId: string; title?: string | null; employeeName?: string | null; status?: string | null }) => {
      const prev = stateRef.current;
      const next = syncActiveSessionState(
        prev,
        {
          sessionId: input.sessionId,
          title: input.title ?? null,
          employeeName: input.employeeName ?? null,
          status: input.status ?? null,
        },
        captureCurrentScroll,
      );
      setState(next);
      const target = next.tabs.find((t) => t.id === next.activeTabId)!;
      restoreScrollLater(target.scrollTop);
      callbacksRef.current.onSelectSession?.(target.sessionId, target);
      return target;
    },
    [captureCurrentScroll, restoreScrollLater],
  );

  const createNewTab = useCallback((): WorkbenchTab => {
    const prev = stateRef.current;
    const currentActive = prev.tabs.find((t) => t.id === prev.activeTabId);
    if (currentActive && currentActive.sessionId === null) {
      callbacksRef.current.onNewTab?.(currentActive);
      return currentActive;
    }
    const draftTab: WorkbenchTab = {
      id: makeDraftTabId(),
      sessionId: null,
      title: '',
      employeeName: null,
      status: 'idle',
      scrollTop: 0,
      lastActiveAt: Date.now(),
    };
    const tabs = [...evictOneTab(captureCurrentScroll(prev.tabs, prev.activeTabId), prev.activeTabId), draftTab];
    setState({ tabs, activeTabId: draftTab.id, splitCompare: reconcileSplitCompare(prev.splitCompare, tabs, draftTab.id) });
    callbacksRef.current.onNewTab?.(draftTab);
    return draftTab;
  }, [captureCurrentScroll]);

  const activateTab = useCallback(
    (tabId: string) => {
      const prev = stateRef.current;
      const target = prev.tabs.find((t) => t.id === tabId);
      if (!target || prev.activeTabId === tabId) return;
      const updatedTarget = { ...target, lastActiveAt: Date.now() };
      const tabs = captureCurrentScroll(prev.tabs, prev.activeTabId).map((t) =>
        t.id === tabId ? updatedTarget : t,
      );
      setState({ tabs, activeTabId: tabId, splitCompare: reconcileSplitCompare(prev.splitCompare, tabs, tabId) });
      restoreScrollLater(updatedTarget.scrollTop);
      callbacksRef.current.onSelectSession?.(updatedTarget.sessionId, updatedTarget);
    },
    [captureCurrentScroll, restoreScrollLater],
  );

  const closeTab = useCallback(
    (tabId: string) => {
      const prev = stateRef.current;
      const idx = prev.tabs.findIndex((t) => t.id === tabId);
      if (idx < 0) return;
      const nextTabs = prev.tabs.filter((t) => t.id !== tabId);
      let nextActiveId = prev.activeTabId;
      let switchedTab: WorkbenchTab | null | undefined;
      if (prev.activeTabId === tabId) {
        switchedTab = nextTabs[idx] ?? nextTabs[idx - 1] ?? null;
        nextActiveId = switchedTab?.id ?? null;
      }
      setState({ tabs: nextTabs, activeTabId: nextActiveId, splitCompare: reconcileSplitCompare(prev.splitCompare, nextTabs, nextActiveId) });
      if (switchedTab !== undefined) {
        if (switchedTab) restoreScrollLater(switchedTab.scrollTop);
        callbacksRef.current.onSelectSession?.(switchedTab?.sessionId ?? null, switchedTab);
      }
    },
    [restoreScrollLater],
  );

  const closeOtherTabs = useCallback(
    (keepTabId: string) => {
      const prev = stateRef.current;
      const kept = prev.tabs.find((t) => t.id === keepTabId);
      if (!kept) return;
      const wasActive = prev.activeTabId === keepTabId;
      const nextKept = wasActive ? kept : { ...kept, lastActiveAt: Date.now() };
      setState({ tabs: [nextKept], activeTabId: nextKept.id, splitCompare: DEFAULT_SPLIT_COMPARE });
      if (!wasActive) {
        restoreScrollLater(nextKept.scrollTop);
        callbacksRef.current.onSelectSession?.(nextKept.sessionId, nextKept);
      }
    },
    [restoreScrollLater],
  );

  const closeTabsToRight = useCallback(
    (anchorTabId: string) => {
      const prev = stateRef.current;
      const idx = prev.tabs.findIndex((t) => t.id === anchorTabId);
      if (idx < 0 || idx === prev.tabs.length - 1) return;
      const nextTabs = prev.tabs.slice(0, idx + 1);
      const activeStillExists = nextTabs.some((t) => t.id === prev.activeTabId);
      const anchor = nextTabs[idx];
      const nextActiveId = activeStillExists ? prev.activeTabId : anchor.id;
      setState({ tabs: nextTabs, activeTabId: nextActiveId, splitCompare: reconcileSplitCompare(prev.splitCompare, nextTabs, nextActiveId) });
      if (!activeStillExists) {
        restoreScrollLater(anchor.scrollTop);
        callbacksRef.current.onSelectSession?.(anchor.sessionId, anchor);
      }
    },
    [restoreScrollLater],
  );

  const rememberScrollTop = useCallback((tabId: string, scrollTop: number) => {
    const safeTop = Number.isFinite(scrollTop) && scrollTop >= 0 ? Math.round(scrollTop) : 0;
    setState((prev) => {
      const target = prev.tabs.find((t) => t.id === tabId);
      if (!target || target.scrollTop === safeTop) return prev;
      return { ...prev, tabs: prev.tabs.map((t) => (t.id === tabId ? { ...t, scrollTop: safeTop } : t)) };
    });
  }, []);

  const getScrollTop = useCallback((tabId: string): number => {
    return stateRef.current.tabs.find((t) => t.id === tabId)?.scrollTop ?? 0;
  }, []);

  const updateTabMeta = useCallback(
    (tabId: string, patch: Partial<Pick<WorkbenchTab, 'title' | 'employeeName' | 'status' | 'scrollTop'>>) => {
      setState((prev) =>
        prev.tabs.some((t) => t.id === tabId)
          ? { ...prev, tabs: prev.tabs.map((t) => (t.id === tabId ? { ...t, ...patch } : t)) }
          : prev,
      );
    },
    [],
  );

  const toggleSplitCompare = useCallback((preferredSecondaryId?: string) => {
    setState((prev) => {
      if (prev.tabs.length < 2) return { ...prev, splitCompare: DEFAULT_SPLIT_COMPARE };
      if (prev.splitCompare.enabled && !preferredSecondaryId) {
        return { ...prev, splitCompare: DEFAULT_SPLIT_COMPARE };
      }
      const secondaryTabId = pickSecondaryTabId(prev.tabs, prev.activeTabId, preferredSecondaryId ?? prev.splitCompare.secondaryTabId);
      return { ...prev, splitCompare: secondaryTabId ? { enabled: true, secondaryTabId } : DEFAULT_SPLIT_COMPARE };
    });
  }, []);

  const setSecondaryTab = useCallback((tabId: string | null) => {
    setState((prev) => ({
      ...prev,
      splitCompare:
        tabId && tabId !== prev.activeTabId && prev.tabs.some((t) => t.id === tabId)
          ? { enabled: true, secondaryTabId: tabId }
          : DEFAULT_SPLIT_COMPARE,
    }));
  }, []);

  const closeSplitCompare = useCallback(() => {
    setState((prev) => (prev.splitCompare.enabled ? { ...prev, splitCompare: DEFAULT_SPLIT_COMPARE } : prev));
  }, []);

  useEffect(() => {
    if (!enableHotkeys || typeof window === 'undefined') {
      clearAltHold();
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.ctrlKey || e.metaKey || e.shiftKey) {
        clearAltHold();
        return;
      }

      if (e.key === 'Alt') {
        if (!e.repeat && !altHeldRef.current && altHoldTimerRef.current === null) {
          altHoldTimerRef.current = window.setTimeout(() => {
            altHoldTimerRef.current = null;
            altHeldRef.current = true;
            setAltHeld(true);
          }, ALT_KEYCAP_HOLD_DELAY_MS);
        }
        return;
      }

      if (e.key === 'Escape') {
        clearAltHold();
        return;
      }

      const digit = parseAltDigitShortcut(e);
      if (digit !== null) {
        if (
          isEditableInputElement(e.target) ||
          isEditableInputElement(document.activeElement) ||
          hasOpenOverlayModal(e.target)
        ) {
          return;
        }
        const tabs = stateRef.current.tabs;
        const target = digit === 9 ? tabs[tabs.length - 1] : tabs[digit - 1];
        if (!target) return;
        e.preventDefault();
        activateTab(target.id);
        return;
      }

      if (isAltCloseShortcut(e)) {
        const activeId = stateRef.current.activeTabId;
        if (!activeId) return;
        if (isEditableInputElement(e.target) || isEditableInputElement(document.activeElement)) {
          return;
        }
        if (hasOpenOverlayModal(e.target)) {
          return;
        }
        e.preventDefault();
        closeTab(activeId);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === 'Alt' || !e.altKey) {
        clearAltHold();
      }
    };

    const onBlur = () => {
      clearAltHold();
    };

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        clearAltHold();
      }
    };

    const onCompositionStart = () => {
      clearAltHold();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('compositionstart', onCompositionStart, true);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('compositionstart', onCompositionStart, true);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      clearAltHold();
    };
  }, [enableHotkeys, activateTab, closeTab, clearAltHold]);

  const activeTab = useMemo(() => state.tabs.find((t) => t.id === state.activeTabId) ?? null, [state.tabs, state.activeTabId]);
  const secondaryTab = useMemo(
    () =>
      state.splitCompare.enabled && state.splitCompare.secondaryTabId
        ? (state.tabs.find((t) => t.id === state.splitCompare.secondaryTabId) ?? null)
        : null,
    [state.tabs, state.splitCompare],
  );

  return {
    tabs: state.tabs,
    activeTabId: state.activeTabId,
    activeTab,
    splitCompare: state.splitCompare,
    secondaryTab,
    canSplitCompare: state.tabs.length >= 2,
    altHeld,
    workspaceStorageKey: storageKey,
    workspaceContextKey,
    openOrActivateTab,
    createNewTab,
    activateTab,
    closeTab,
    closeOtherTabs,
    closeTabsToRight,
    rememberScrollTop,
    getScrollTop,
    updateTabMeta,
    toggleSplitCompare,
    setSecondaryTab,
    closeSplitCompare,
  };
}
