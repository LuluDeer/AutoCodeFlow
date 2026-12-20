/**
 * 工作台右侧面板的 owner 作用域状态与纯逻辑。
 *
 * 只放可单测的纯函数：owner key、完整视图快照、tab 生命周期。
 * 不依赖 React / DOM，渲染与副作用留给 side-pane-full-view/*。
 */
export type SidePaneTabId = 'overview' | 'execution' | 'files' | 'artifacts' | 'approvals' | 'subagents';

export const SIDE_PANE_TAB_ORDER: readonly SidePaneTabId[] = [
  'overview', 'execution', 'files', 'artifacts', 'approvals', 'subagents',
];

export interface SidePaneOwner {
  sessionId: string;
  workspaceRoot: string;
}

export interface SidePaneTabEntry {
  /** 同类 tab 的稳定身份：相同 sourceKey 必须复用，不新建第二个。 */
  sourceKey: string;
  tab: SidePaneTabId;
}

export interface SidePaneTabState {
  requestId: number;
  open: SidePaneTabEntry[];
  activeSourceKey: string;
  recentlyClosed: SidePaneTabEntry[];
}

export type SidePaneDrawer = 'none' | 'rail' | 'inspector';

export interface FullViewSnapshot {
  inspectorWidth: number | null;
  terminalOpen: boolean;
  sidebarCollapsed: boolean;
  drawer: SidePaneDrawer;
}

export interface FullViewRecord {
  active: boolean;
  snapshot: FullViewSnapshot | null;
  tab: SidePaneTabId | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const TAB_STORAGE_PREFIX = 'acf-wb-sidetabs:';
const FULL_VIEW_STORAGE_PREFIX = 'acf-wb-fullview:';
const RECENT_LIMIT = 10;

function storageOf(explicit?: StorageLike): StorageLike | null {
  if (explicit) return explicit;
  if (typeof window === 'undefined') return null;
  return window.localStorage ?? null;
}

/** sessionId + workspaceRoot 共同决定 owner；JSON 编码避免分隔符碰撞。 */
export function sidePaneOwnerKey(owner: SidePaneOwner | null | undefined): string {
  const sessionId = typeof owner?.sessionId === 'string' ? owner.sessionId : '';
  const workspaceRoot = typeof owner?.workspaceRoot === 'string' ? owner.workspaceRoot : '';
  return JSON.stringify([sessionId, workspaceRoot]);
}

export function tabSourceKey(tab: SidePaneTabId, sourceId?: string): string {
  const suffix = typeof sourceId === 'string' && sourceId.trim() ? `:${sourceId.trim()}` : '';
  return `tab:${tab}${suffix}`;
}

export function isKnownSidePaneTab(value: unknown): value is SidePaneTabId {
  return typeof value === 'string' && (SIDE_PANE_TAB_ORDER as readonly string[]).includes(value);
}

function sortTabs(tabs: readonly SidePaneTabEntry[]): SidePaneTabEntry[] {
  return [...tabs].sort((a, b) => {
    const byOrder = SIDE_PANE_TAB_ORDER.indexOf(a.tab) - SIDE_PANE_TAB_ORDER.indexOf(b.tab);
    return byOrder !== 0 ? byOrder : a.sourceKey.localeCompare(b.sourceKey);
  });
}

function rememberClosed(
  recentlyClosed: readonly SidePaneTabEntry[],
  entries: readonly SidePaneTabEntry[],
): SidePaneTabEntry[] {
  const result: SidePaneTabEntry[] = [];
  for (const entry of [...entries, ...recentlyClosed]) {
    if (!entry || typeof entry.sourceKey !== 'string' || !isKnownSidePaneTab(entry.tab)) continue;
    if (result.some((item) => item.sourceKey === entry.sourceKey)) continue;
    result.push({ sourceKey: entry.sourceKey, tab: entry.tab });
  }
  return result.slice(0, RECENT_LIMIT);
}

export function createSidePaneTabState(
  initialTab: SidePaneTabId = 'overview',
  requestId = 0,
  tabs: readonly SidePaneTabId[] = SIDE_PANE_TAB_ORDER,
): SidePaneTabState {
  const open = sortTabs(tabs.map((tab) => ({ sourceKey: tabSourceKey(tab), tab })));
  const active = open.find((entry) => entry.tab === initialTab) ?? open[0];
  return { requestId, open, activeSourceKey: active?.sourceKey ?? '', recentlyClosed: [] };
}

export function activateSidePaneTab(state: SidePaneTabState, sourceKey: string): SidePaneTabState {
  if (!state.open.some((entry) => entry.sourceKey === sourceKey)) return state;
  return { ...state, activeSourceKey: sourceKey };
}

/**
 * 把已存在的 sourceKey 移到 targetSourceKey 之前；坏值/同源/目标不存在都返回原 state。
 * 纯函数：不修改入参，也不改 activeSourceKey / recentlyClosed。
 */
export function reorderSidePaneTab(
  state: SidePaneTabState,
  sourceKey: string,
  targetSourceKey: string,
): SidePaneTabState {
  if (!state || !Array.isArray(state.open)
    || typeof sourceKey !== 'string' || !sourceKey
    || typeof targetSourceKey !== 'string' || !targetSourceKey
    || sourceKey === targetSourceKey) return state;
  const sourceIndex = state.open.findIndex((entry) => entry?.sourceKey === sourceKey);
  const targetIndex = state.open.findIndex((entry) => entry?.sourceKey === targetSourceKey);
  if (sourceIndex < 0 || targetIndex < 0) return state;
  const open = [...state.open];
  const [moved] = open.splice(sourceIndex, 1);
  if (!moved) return state;
  open.splice(sourceIndex < targetIndex ? targetIndex - 1 : targetIndex, 0, moved);
  return { ...state, open };
}

/** 打开/复用同类 tab：sourceKey 命中时只激活，绝不重复挂载。 */
export function ensureSidePaneTab(
  state: SidePaneTabState,
  sourceKey: string,
  tab: SidePaneTabId = 'overview',
  requestId?: number,
): SidePaneTabState {
  const existing = state.open.find((entry) => entry.sourceKey === sourceKey);
  if (existing) {
    return { ...state, activeSourceKey: sourceKey, requestId: requestId ?? state.requestId };
  }
  const restored = state.recentlyClosed.find((entry) => entry.sourceKey === sourceKey);
  const entry = restored ?? { sourceKey, tab };
  return {
    requestId: requestId ?? state.requestId,
    open: [...state.open, entry],
    activeSourceKey: sourceKey,
    recentlyClosed: state.recentlyClosed.filter((item) => item.sourceKey !== sourceKey),
  };
}

export function closeSidePaneTab(state: SidePaneTabState, sourceKey: string): SidePaneTabState {
  const index = state.open.findIndex((entry) => entry.sourceKey === sourceKey);
  if (index < 0) return state;
  const open = state.open.filter((entry) => entry.sourceKey !== sourceKey);
  const nextActive = state.activeSourceKey === sourceKey
    ? (open[Math.min(index, open.length - 1)]?.sourceKey ?? '')
    : state.activeSourceKey;
  return {
    ...state,
    open,
    activeSourceKey: nextActive,
    recentlyClosed: rememberClosed(state.recentlyClosed, [state.open[index]]),
  };
}

export function closeOtherSidePaneTabs(state: SidePaneTabState, sourceKey: string): SidePaneTabState {
  const keep = state.open.find((entry) => entry.sourceKey === sourceKey);
  if (!keep) return state;
  return {
    ...state,
    open: [keep],
    activeSourceKey: keep.sourceKey,
    recentlyClosed: rememberClosed(state.recentlyClosed, state.open.filter((entry) => entry.sourceKey !== sourceKey)),
  };
}

export function closeAllSidePaneTabs(state: SidePaneTabState): SidePaneTabState {
  if (state.open.length === 0) return state;
  return {
    ...state,
    open: [],
    activeSourceKey: '',
    recentlyClosed: rememberClosed(state.recentlyClosed, state.open),
  };
}

export function reopenLastSidePaneTab(state: SidePaneTabState): SidePaneTabState {
  const entry = state.recentlyClosed[0];
  if (!entry) return state;
  if (state.open.some((item) => item.sourceKey === entry.sourceKey)) {
    return { ...state, activeSourceKey: entry.sourceKey, recentlyClosed: state.recentlyClosed.slice(1) };
  }
  return {
    ...state,
    open: [...state.open, entry],
    activeSourceKey: entry.sourceKey,
    recentlyClosed: state.recentlyClosed.slice(1),
  };
}

function tabStorageKey(ownerKey: string): string {
  return `${TAB_STORAGE_PREFIX}${ownerKey}`;
}

function fullViewStorageKey(ownerKey: string): string {
  return `${FULL_VIEW_STORAGE_PREFIX}${ownerKey}`;
}

export function readSidePaneTabState(ownerKey: string, storage?: StorageLike): SidePaneTabState | null {
  const raw = storageOf(storage)?.getItem(tabStorageKey(ownerKey));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SidePaneTabState>;
    if (!Array.isArray(parsed.open)) return null;
    const open = parsed.open.filter((entry): entry is SidePaneTabEntry =>
      Boolean(entry && typeof entry.sourceKey === 'string' && isKnownSidePaneTab(entry.tab)));
    const activeSourceKey = open.some((entry) => entry.sourceKey === parsed.activeSourceKey)
      ? String(parsed.activeSourceKey) : (open[0]?.sourceKey ?? '');
    const recentlyClosed = Array.isArray(parsed.recentlyClosed)
      ? parsed.recentlyClosed.filter((entry): entry is SidePaneTabEntry =>
        Boolean(entry && typeof entry.sourceKey === 'string' && isKnownSidePaneTab(entry.tab))).slice(0, RECENT_LIMIT)
      : [];
    return {
      requestId: typeof parsed.requestId === 'number' ? parsed.requestId : 0,
      open,
      activeSourceKey,
      recentlyClosed,
    };
  } catch {
    return null;
  }
}

export function writeSidePaneTabState(ownerKey: string, state: SidePaneTabState, storage?: StorageLike): void {
  try {
    storageOf(storage)?.setItem(tabStorageKey(ownerKey), JSON.stringify(state));
  } catch {
    // 隐私模式 / 受限 localStorage：状态只保活在内存。
  }
}

export function readFullViewRecord(ownerKey: string, storage?: StorageLike): FullViewRecord | null {
  const raw = storageOf(storage)?.getItem(fullViewStorageKey(ownerKey));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<FullViewRecord>;
    if (typeof parsed.active !== 'boolean') return null;
    const snapshot = parsed.snapshot ?? null;
    const tab = isKnownSidePaneTab(parsed.tab) ? parsed.tab : null;
    return {
      active: parsed.active,
      tab,
      snapshot: snapshot && typeof snapshot === 'object'
        ? {
          inspectorWidth: typeof snapshot.inspectorWidth === 'number' ? snapshot.inspectorWidth : null,
          terminalOpen: snapshot.terminalOpen === true,
          sidebarCollapsed: snapshot.sidebarCollapsed === true,
          drawer: snapshot.drawer === 'rail' || snapshot.drawer === 'inspector' ? snapshot.drawer : 'none',
        }
        : null,
    };
  } catch {
    return null;
  }
}

export function writeFullViewRecord(ownerKey: string, record: FullViewRecord, storage?: StorageLike): void {
  try {
    storageOf(storage)?.setItem(fullViewStorageKey(ownerKey), JSON.stringify(record));
  } catch {
    // 同上：不因持久化失败影响 UI。
  }
}

/** Web / 非 Electron 宿主不暴露完整视图入口。 */
export function isElectronRenderer(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as unknown as { electronAPI?: unknown }).electronAPI);
}
