/**
 * 本地 Agent 工作台（产品级重构）：业务人员零学习成本的对话式主界面。
 * 顶栏 ≤56px + 左会话栏 + 中央对话主区；Inspector 默认隐藏、按需抽屉；
 * 连接中台等高级能力收进顶栏状态 pill 的展开面板，主路径不再出现开发者工具带。
 * 状态与 IPC 全部留在 useLocalWorkbenchController。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as api from '../local-agent/api';
import { relaunchRequest, usageTotalTokensOf } from '../local-agent/view-model';
import { railLoadErrorKeyOf, type RailLoadErrorKey } from '../local-agent/error-copy';
import type { LocalSessionSummary } from '../local-agent/types';
import type { Decision, DecisionExtras, Drawer } from '../local-agent/components/shared';
import { setWorkbenchPortal, t, useDialogFocus } from '../local-agent/components/shared';
import SessionRail from '../local-agent/components/SessionRail';
import ConversationPane from '../local-agent/components/ConversationPane';
import WorkbenchLanding from '../local-agent/components/WorkbenchLanding';
import WorkbenchHeader from '../local-agent/components/WorkbenchHeader';
import SessionInspector, { type InspectorTab } from '../local-agent/components/SessionInspector';
import ConnectionPanel from '../local-agent/components/ConnectionPanel';
import { useLocalWorkbenchController } from '../local-agent/components/useLocalWorkbenchController';
import {
  WORKBENCH_FOCUS_SESSION_EVENT,
  type WorkbenchFocusSessionDetail,
} from '../local-agent/useWorkbenchAttention';
import { lt } from '../local-agent/texts';
import Icon from '../components/Icon';

// shared.tsx 不静态依赖 react-dom（自检替身只注入 useState），由页面入口注入真实 portal 工厂。
setWorkbenchPortal(createPortal);

const RAIL_ID = 'localwb-session-rail';
const INSPECTOR_ID = 'localwb-session-inspector';
const CONNECTION_ID = 'wb-connection-popover';

/** §11.3：布局断点唯一事实源；JS 与 CSS 使用同一组数值，避免 899/900 漂移。 */
export const WORKBENCH_DOCK_QUERY = '(min-width: 1280px)';
export const WORKBENCH_NARROW_QUERY = '(max-width: 899px)';
export const WORKBENCH_SHEET_QUERY = '(max-width: 560px)';

/**
 * R9 §11.3：仓库没有名为 inspectorTarget 的 IPC/types/view-model 字段。
 * 这里的「显式 target」只在页面层本地派生：当前 activeSession.id 且用户明确
 * 请求 c.drawer === 'inspector'。它是布局判据，不是数据契约，不新增任何字段。
 */
export interface InspectorDockTarget {
  sessionId: string;
}

export function inspectorDockTargetOf(
  sessionId: string | null | undefined,
  drawer: Drawer,
): InspectorDockTarget | null {
  if (!sessionId || drawer !== 'inspector') return null;
  return { sessionId };
}

export type WorkbenchDockMode = 'two-column' | 'docked' | 'drawer' | 'sheet';

export interface WorkbenchDockLayout {
  mode: WorkbenchDockMode;
  columns: 'single' | 'two' | 'three';
  gridClass: string;
  docked: boolean;
  overlay: boolean;
  sheet: boolean;
  inertMain: boolean;
  backdrop: boolean;
  railDrawer: boolean;
}

/**
 * 条件停靠布局的纯判定：默认两栏；只有显式 target + >=1280 才吃 340px 第三栏。
 * 900-1279 是两栏 + Inspector overlay drawer；<900 单栏 rail drawer；<=560 全宽 sheet。
 */
export function workbenchDockLayoutOf(input: {
  inspectorTarget: InspectorDockTarget | null;
  wideEnough: boolean;
  narrow900: boolean;
  sheet560: boolean;
}): WorkbenchDockLayout {
  const railDrawer = input.narrow900 || input.sheet560;
  if (!input.inspectorTarget) {
    return {
      mode: 'two-column', columns: 'two', gridClass: 'is-inspector-closed',
      docked: false, overlay: false, sheet: false,
      inertMain: false, backdrop: false, railDrawer,
    };
  }
  if (input.sheet560) {
    return {
      mode: 'sheet', columns: 'single', gridClass: 'is-inspector-sheet',
      docked: false, overlay: true, sheet: true,
      inertMain: true, backdrop: true, railDrawer,
    };
  }
  if (input.narrow900) {
    return {
      mode: 'drawer', columns: 'single', gridClass: 'is-inspector-drawer',
      docked: false, overlay: true, sheet: false,
      inertMain: true, backdrop: true, railDrawer,
    };
  }
  if (input.wideEnough) {
    return {
      mode: 'docked', columns: 'three', gridClass: 'is-inspector-docked',
      docked: true, overlay: false, sheet: false,
      inertMain: false, backdrop: false, railDrawer,
    };
  }
  return {
    mode: 'drawer', columns: 'two', gridClass: 'is-inspector-drawer',
    docked: false, overlay: true, sheet: false,
    inertMain: true, backdrop: true, railDrawer,
  };
}

/**
 * CR-03：主区占位判定（纯函数，供自检直接驱动）。
 *
 * 触发条件必须同时满足：已加载完成、工作台里有会话、**确有搜索或状态筛选在生效**
 * 且可见结果为 0、用户已选中会话且该会话详情在手。四个反例各守一条边界：
 * - `loading`：首屏骨架还在，不能提前闪占位；
 * - `totalSessions === 0`：空工作台走首启空态 / 落地页，不重复显示；
 * - `selectedId === null`：用户主动「新会话」态必须留在落地页，占位不许抢；
 * - `hasActiveFilter === false`：没有搜索/筛选却可见为 0（例如只剩软删会话），
 *   不是本占位要解释的场景，按钮也会是空动作，保持原样。
 */
export interface FilteredOutMainInput {
  loading: boolean;
  totalSessions: number;
  visibleCount: number;
  selectedId: string | null;
  hasActiveSession: boolean;
  hasActiveFilter: boolean;
}

export function shouldShowFilteredOutMain(input: FilteredOutMainInput): boolean {
  return !input.loading
    && input.totalSessions > 0
    && input.hasActiveFilter
    && input.visibleCount === 0
    && input.selectedId !== null
    && input.hasActiveSession;
}

/** CR-03：把本层持有的筛选状态收口成一次判定，主函数不再内联展开 8 行入参对象。 */
function filteredOutMainOf(
  loading: boolean,
  totalSessions: number,
  visibleCount: number,
  selectedId: string | null,
  activeSession: unknown,
  query: string,
  statusFilter: api.SessionStatusFilter,
): boolean {
  return shouldShowFilteredOutMain({
    loading,
    totalSessions,
    visibleCount,
    selectedId,
    hasActiveSession: Boolean(activeSession),
    hasActiveFilter: query.trim() !== '' || statusFilter !== 'all',
  });
}

/**
 * CR-03：搜索/状态筛选把当前会话藏起来时的主区轻量占位。
 * 只做「说明 + 清空」两件事；`role="status"` 只播报文案，不自动聚焦（不抢焦点），
 * 按钮是原生 button，Tab 可达、Enter/Space 可触发。
 */
export function FilteredOutMain({ query, onClear }: {
  query: string;
  onClear: () => void;
}): React.JSX.Element {
  return (
    <div className="wb-main-empty" data-testid="wb-main-filtered-out" role="status">
      <Icon name="search" className="wb-main-empty-icon" />
      <strong>{lt('localWb4.main.filteredOutTitle')}</strong>
      <p>{lt('localWb4.main.filteredOutBody')}</p>
      <button
        type="button"
        className="btn btn-sm btn-outline"
        data-testid="wb-main-clear-filter"
        onClick={onClear}
      >{query.trim() ? lt('localWb4.rail.clearSearch') : lt('localWb4.rail.clearFilter')}</button>
    </div>
  );
}

/**
 * WB-03：窄屏/首启折叠时 rail 是离屏抽屉，列表加载失败若只留在 rail 内，
 * 用户在主区只会看到首启落地页，误以为「没有会话」。这里在 rail 离屏时把
 * 错误提升为主区唯一的错误块，并提供与 rail 相同的重试入口。
 */
export function MainLoadError({ onRetry, messageKey = 'localWb4.rail.loadFailed' }: {
  onRetry: () => void;
  messageKey?: RailLoadErrorKey;
}): React.JSX.Element {
  return (
    <div className="wb-main-empty wb-main-load-error" data-testid="wb-main-load-error" role="alert">
      <Icon name="warning" className="wb-main-empty-icon wb-main-load-error-icon" />
      <strong>{lt('localWb4.main.loadErrorTitle')}</strong>
      <p>{lt(messageKey)}</p>
      <p className="wb-main-load-error-hint">{lt('localWb4.main.loadErrorBody')}</p>
      <button
        type="button"
        className="btn btn-sm btn-outline"
        data-testid="wb-main-load-error-retry"
        onClick={onRetry}
      >{lt('localWb4.action.retry')}</button>
    </div>
  );
}

export interface RailPanelState {
  /** rail 被 CSS 平移到视口外（关闭态抽屉）。 */
  offscreen: boolean;
  /** 整栏 inert：离屏，或 Inspector 抽屉打开（原有语义）。 */
  inert: boolean;
  /** 离屏时同步 aria-hidden；打开 rail 抽屉时必须为 false。 */
  ariaHidden: boolean;
}

/**
 * CR10-01：rail 关闭态的可达性判定（纯函数，供自检直接驱动）。
 * 窄屏（narrow900）或首启折叠（railCollapsed）时 rail 是屏外抽屉；只要不是
 * 「本栏抽屉打开」，就必须 inert + aria-hidden，否则 Tab 会连续落进 x≈-361 的
 * 屏外控件。打开本栏抽屉时两者都撤销，handlePanelRef 才能把焦点送进 aside。
 */
export function railPanelState(
  narrow900: boolean,
  railCollapsed: boolean,
  drawer: Drawer,
  inspectorOpen: boolean,
): RailPanelState {
  const offscreen = (narrow900 || railCollapsed) && drawer !== 'rail';
  return { offscreen, inert: offscreen || inspectorOpen, ariaHidden: offscreen };
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => (
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false
  ));
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia(query);
    const update = (): void => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}

/**
 * REG-01：承接 App.selectTab 的「角标点击直达」事件。LocalWorkbench 常驻挂载
 * （hidden 切换），因此隐藏态也能先完成 selectSession；真正提交 selectedId 后
 * 再回调 onSeen（→ App markSeen）清零角标，避免「角标先清零、主区没换」。
 */
function useFocusSessionRequest(
  selectedId: string | null,
  selectSession: (id: string) => void,
  onSeen?: (sessionId: string) => void,
): void {
  const requestRef = useRef<string | null>(null);
  useEffect(() => {
    const handler = (event: Event): void => {
      const detail = (event as CustomEvent<WorkbenchFocusSessionDetail | undefined>).detail;
      const sessionId = detail && typeof detail.sessionId === 'string' ? detail.sessionId.trim() : '';
      if (!sessionId) return;
      if (selectedId === sessionId) {
        requestRef.current = null;
        onSeen?.(sessionId);
        return;
      }
      requestRef.current = sessionId;
      selectSession(sessionId);
    };
    window.addEventListener(WORKBENCH_FOCUS_SESSION_EVENT, handler);
    return () => window.removeEventListener(WORKBENCH_FOCUS_SESSION_EVENT, handler);
  }, [selectedId, selectSession, onSeen]);
  useEffect(() => {
    const requested = requestRef.current;
    if (!requested || selectedId !== requested) return;
    requestRef.current = null;
    onSeen?.(requested);
  }, [selectedId, onSeen]);
}

/**
 * CR10-06：只有**用户主动选中**的会话才算已读（点击行 / 方向键 / 角标直达）；
 * 首屏自动选中的会话不自动标记，否则历史待审批/失败会在用户没操作前消失。
 */
function useSelectSessionAndMark(
  selectSession: (id: string) => void,
  onSeen?: (sessionId: string) => void,
): (id: string) => void {
  return useCallback((id: string): void => {
    selectSession(id);
    onSeen?.(id);
  }, [selectSession, onSeen]);
}

/**
 * CV-09：Inspector 初始 Tab 与打开入口。完成态「查看产物」传 'artifacts'，其余入口默认概览；
 * 放在组件外，避免主组件函数体超过 300 行（size-caps）。
 */
function useInspectorTabState(setDrawer: (value: 'none' | 'rail' | 'inspector') => void): {
  inspectorTab: InspectorTab;
  openInspector: (tab?: InspectorTab) => void;
  toggleInspector: (open: boolean) => void;
} {
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('overview');
  const openInspector = useCallback((tab: InspectorTab = 'overview'): void => {
    setInspectorTab(tab);
    setDrawer('inspector');
  }, [setDrawer]);
  const toggleInspector = useCallback((open: boolean): void => {
    if (open) setDrawer('none');
    else openInspector('overview');
  }, [openInspector, setDrawer]);
  return { inspectorTab, openInspector, toggleInspector };
}

/**
 * DL-21：订阅 config:changed 后只重取只读配置决定提示；不回写配置、不碰草稿/
 * 选中/滚动/焦点。放在组件外，避免主组件函数体超过 300 行（size-caps）。
 */
function useWorkbenchConfigInvalid(): boolean {
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    const api = (window as unknown as {
      electronAPI?: {
        onConfigChanged?: (cb: () => void) => () => void;
        getConfig?: () => Promise<Record<string, unknown>>;
      };
    }).electronAPI;
    if (typeof api?.onConfigChanged !== 'function' || typeof api.getConfig !== 'function') return;
    return api.onConfigChanged(() => {
      void api.getConfig!().then((cfg) => {
        const url = typeof cfg.adminApiUrl === 'string' ? cfg.adminApiUrl.trim() : '';
        setInvalid(url === '' || !/^https?:\/\//i.test(url));
      }).catch(() => setInvalid(true));
    });
  }, []);
  return invalid;
}

/** 动作回调外提，避免主组件函数体超过 300 行（size-caps）。 */
function useWorkbenchActions(c: ReturnType<typeof useLocalWorkbenchController>): {
  onDecide: (key: string, decision: Decision, extras?: DecisionExtras) => void;
  onRelaunch: () => void;
} {
  const onDecide = useCallback((key: string, decision: Decision, extras?: DecisionExtras): void => {
    void c.decide(key, decision, extras);
  }, [c.decide]);
  const onRelaunch = useCallback((): void => {
    const request = relaunchRequest(c.activeSession, c.bridgeOk);
    if (!request || c.busy) return;
    void (async () => {
      await api.sendMessage(request);
      await c.bootstrap();
    })().catch(() => c.setActionError(t('localWb.error.sendFailed')));
  }, [c.activeSession, c.bridgeOk, c.busy, c.bootstrap, c.setActionError]);
  return { onDecide, onRelaunch };
}

/**
 * R391：待审批入口的派生数据。只统计未删除且 status === 'waiting_approval' 的会话；
 * 审批处理 / 删除 / 归档后 controller.sessions 更新，count 自动递减或消失。
 */
export function pendingApprovalSummary(sessions: readonly LocalSessionSummary[]): {
  count: number;
  titles: string[];
  firstId: string | null;
} {
  const pending = sessions.filter((item) => item.status === 'waiting_approval' && !item.deletedAt);
  return {
    count: pending.length,
    titles: pending.slice(0, 3).map((item) => item.title),
    firstId: pending[0]?.id ?? null,
  };
}

/** R391：count / title / 打开动作一次算好，主组件只多一次 hook 调用与一次 props 展开。 */
function usePendingApprovalEntry(
  sessions: readonly LocalSessionSummary[],
  selectSession: (id: string) => void,
): { pendingApprovals: number; pendingApprovalTitles: string[]; onOpenPendingApprovals: () => void } {
  const summary = useMemo(() => pendingApprovalSummary(sessions), [sessions]);
  const onOpenPendingApprovals = useCallback((): void => {
    if (!summary.firstId) return;
    selectSession(summary.firstId);
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => focusApprovalsAfterSelect()));
  }, [summary.firstId, selectSession]);
  return {
    pendingApprovals: summary.count,
    pendingApprovalTitles: summary.titles,
    onOpenPendingApprovals,
  };
}

/** R391：选中会话后 detail 异步到达；审批区未挂载时按 100ms 重试，最多 12 次。 */
function focusApprovalsAfterSelect(attempt = 0): void {
  if (document.querySelector<HTMLElement>('[data-testid="timeline-approvals"]')) {
    focusApprovalsInTimeline();
    return;
  }
  if (attempt < 12) window.setTimeout(() => focusApprovalsAfterSelect(attempt + 1), 100);
}

/** WB-11：抽屉关闭后把焦点交给审批区；无审批卡时退回「会话详情」入口。 */
function focusApprovalsInTimeline(): void {
  const anchor = document.querySelector<HTMLElement>('[data-testid="timeline-approvals"]');
  if (!anchor) {
    document.querySelector<HTMLElement>('[data-testid="wb-inspector-toggle"]')?.focus();
    return;
  }
  anchor.scrollIntoView({ block: 'center', behavior: 'smooth' });
  const button = anchor.querySelector<HTMLButtonElement>('button:not([disabled])');
  (button ?? anchor).focus();
}

export default function LocalWorkbench({ active, onFocusSessionSeen }: {
  active: boolean;
  /** REG-01：目标会话真正成为 selectedId 后回调，App 据此 markSeen 清零角标。 */
  onFocusSessionSeen?: (sessionId: string) => void;
}): React.JSX.Element {
  const c = useLocalWorkbenchController(active);
  const { inspectorTab, openInspector, toggleInspector } = useInspectorTabState(c.setDrawer);
  const { onDecide, onRelaunch } = useWorkbenchActions(c);
  const loading = Boolean(c.bootstrapLoading);
  // WB-02：首启判据由控制器给出（列表失败空数组不算首启），页面只消费不在本地另造。
  const railCollapsed = Boolean(c.firstRun);
  const mainLoadErrorKey = railLoadErrorKeyOf(c.listError, c.providerError);
  const narrow900 = useMediaQuery(WORKBENCH_NARROW_QUERY);
  const wide1280 = useMediaQuery(WORKBENCH_DOCK_QUERY);
  const sheet560 = useMediaQuery(WORKBENCH_SHEET_QUERY);
  const [connectionOpen, setConnectionOpen] = useState(false);
  // DL-21：配置保存后主进程广播 config:changed；只重取只读配置更新提示，
  // 不重建窗口、不改草稿/选中/滚动，订阅方从不回写配置（无递归保存）。
  const configInvalid = useWorkbenchConfigInvalid();
  const centerRef = useRef<HTMLDivElement>(null);
  const connectionPopoverRef = useRef<HTMLDivElement>(null);
  useFocusSessionRequest(c.selectedId, c.selectSession, onFocusSessionSeen);
  const selectSessionAndMark = useSelectSessionAndMark(c.selectSession, onFocusSessionSeen);
  // 顶栏待审批铃铛是用户主动直达，选中即按 CR10-06 口径标记已读，避免角标停留到下次点行。
  const pendingApprovalEntry = usePendingApprovalEntry(c.sessions, selectSessionAndMark);
  /** CR-03：状态筛选由本层持有，主区与左栏共用同一份「可见会话」判定（query 在 controller）。 */
  const [statusFilter, setStatusFilter] = useState<api.SessionStatusFilter>('all');
  const railVisibleSessions = api.filterSessionsByStatus(c.visibleSessions, statusFilter);
  const filteredOutMain = filteredOutMainOf(
    loading, c.sessions.length, railVisibleSessions.length, c.selectedId, c.activeSession, c.query, statusFilter,
  );

  /** 清空搜索 + 重置筛选：选中项不变即回到原会话；原会话已不在列表时 REG-02 兜底选第一条。 */
  const clearSearchAndFilter = useCallback((): void => {
    c.setQuery('');
    setStatusFilter('all');
  }, [c.setQuery]);

  const railDrawer = (narrow900 || railCollapsed) && c.drawer === 'rail';
  const inspectorTarget = inspectorDockTargetOf(c.activeSession?.id, c.drawer as Drawer);
  const dock = workbenchDockLayoutOf({ inspectorTarget, wideEnough: wide1280, narrow900, sheet560 });
  const inspectorDrawer = Boolean(inspectorTarget);
  // 停靠态不遮主区：只有 overlay/sheet 才出 backdrop、inert 主区并启用 dialog 焦点闭环。
  const drawerOpen = railDrawer || dock.overlay;
  const railPanel = railPanelState(narrow900, railCollapsed, c.drawer, dock.overlay);

  const closeDrawer = useCallback((): void => { c.setDrawer('none'); }, [c.setDrawer]);

  const focusApprovals = useCallback((): void => {
    closeDrawer();
    window.requestAnimationFrame(focusApprovalsInTimeline);
  }, [closeDrawer]);

  const startNewSession = useCallback((): void => {
    c.choose(null);
    c.setMessage('');
    c.setGoal('');
    c.setConfirmDeleteId(null);
    c.clearPreview();
    c.setDrawer('none');
    setConnectionOpen(false);
    window.requestAnimationFrame(() => {
      const input = document.querySelector<HTMLTextAreaElement>('[data-testid="wb-start-input"]');
      if (input) input.focus();
    });
  }, [c.choose, c.setMessage, c.setDrawer]);

  const connectionReturnFocusRef = useRef<HTMLElement | null>(null);
  const toggleConnection = useCallback((): void => {
    connectionReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setConnectionOpen((value) => !value);
  }, []);
  const closeConnection = useCallback((): void => {
    setConnectionOpen(false);
  }, []);
  // GAP-03 顺手项：连接浮层补同样的焦点闭环；role 保持 region，不改语义/e2e 锚点。
  const connectionFocus = useDialogFocus({
    open: connectionOpen,
    onClose: closeConnection,
    containerRef: connectionPopoverRef,
    returnFocusRef: connectionReturnFocusRef,
  });

  useEffect(() => {
    const node = centerRef.current;
    if (node) node.inert = drawerOpen;
    return () => {
      if (node) node.inert = false;
    };
  }, [drawerOpen]);

  const connectionText = c.relayReady
    ? lt('localWb4.connection.online')
    : c.bridgeOk ? lt('localWb4.connection.offline') : lt('localWb4.connection.degraded');
  const connectionTone: 'ok' | 'local' | 'warn' = c.relayReady ? 'ok' : c.bridgeOk ? 'local' : 'warn';
  const usageTotal = usageTotalTokensOf(c.activeSession?.steps ?? []);

  return (
    <section className={`localwb${railCollapsed ? ' is-rail-collapsed' : ''}`} aria-label={lt('localWb.title')}>
      {configInvalid ? (
        // 不要复用 .wb-main-empty：它是 height:100% 的整页空态，放在顶栏之前会
        // 当 flex 子项吃掉整窗高度，把网格挤出可视区（e2e 实测：grid 拦截点击）。
        <div className="wb-config-banner" data-testid="wb-config-changed" role="alert">
          <strong>{lt('localWb4.config.changedTitle')}</strong>
        </div>
      ) : null}
      <WorkbenchHeader
        connectionText={connectionText}
        connectionTone={connectionTone}
        connectionOpen={connectionOpen}
        hasSession={Boolean(c.activeSession)}
        busy={c.busy}
        drawer={c.drawer as Drawer}
        railId={RAIL_ID}
        connectionId={CONNECTION_ID}
        models={c.models}
        model={c.model}
        relayReady={c.relayReady}
        onModelChange={c.setModel}
        usageTotal={usageTotal}
        onToggleConnection={toggleConnection}
        onNewSession={startNewSession}
        onOpenConfig={c.openConfig}
        onToggleRail={() => c.setDrawer(c.drawer === 'rail' ? 'none' : 'rail')}
        {...pendingApprovalEntry}
      />

      {connectionOpen ? (
        <>
          <div
            className="wb-connection-backdrop"
            aria-hidden="true"
            tabIndex={-1}
            onClick={closeConnection}
          />
          <div
            ref={connectionPopoverRef}
            id={CONNECTION_ID}
            className="wb-connection-popover"
            role="region"
            aria-label={lt('localWb4.connection.expand')}
            tabIndex={-1}
            onKeyDown={connectionFocus.onKeyDown}
          >
            <div className="wb-connection-popover-head">
              <strong>{lt('localWb4.connection.expand')}</strong>
              <button type="button" className="btn btn-xs btn-ghost" aria-label={t('localWb.action.dismiss')} onClick={closeConnection}>
                <Icon name="close" className="icon-sm" />
              </button>
            </div>
            <ConnectionPanel />
          </div>
        </>
      ) : null}

      <div
        className={`localwb-grid is-drawer-${c.drawer} ${dock.gridClass}`}
        data-testid="wb-grid"
        aria-busy={loading ? true : undefined}
      >
        {loading ? <span className="localwb-sr-only" data-testid="wb-loading" /> : null}
        {drawerOpen ? (
          <div
            className="localwb-backdrop"
            aria-hidden="true"
            tabIndex={-1}
            onClick={closeDrawer}
          />
        ) : null}

        <SessionRail
          sessions={c.visibleSessions}
          selectedId={c.selectedId}
          query={c.query}
          onQueryChange={c.setQuery}
          onSelect={selectSessionAndMark}
          onNewSession={startNewSession}
          onRename={(id, title) => void c.rename(id, title)}
          onExport={(id) => c.exportOne(id)}
          onAskDelete={c.setConfirmDeleteId}
          onCancelDelete={() => c.setConfirmDeleteId(null)}
          onRemove={(id) => void c.remove(id)}
          onRestore={(id) => void c.restore(id)}
          confirmDeleteId={c.confirmDeleteId}
          showDeleted={c.showDeleted}
          onToggleShowDeleted={() => void c.toggleShowDeleted()}
          onExportAll={() => void c.exportAll()}
          busy={c.busy}
          loading={loading}
          listError={c.listError}
          providerError={c.providerError}
          onRetry={() => void c.bootstrap()}
          panelId={RAIL_ID}
          drawerOpen={railDrawer}
          panelInert={railPanel.inert}
          panelAriaHidden={railPanel.ariaHidden}
          emptyRail={railCollapsed}
          onClose={closeDrawer}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
        />

        <div ref={centerRef} className="wb-main" role="region" data-testid="wb-timeline" aria-label={lt('localWb.title')}>
          {loading ? (
            <div className="wb-skeleton wb-main-skeleton" data-testid="wb-loading-main">
              <span className="wb-skeleton-line is-lg" />
              <span className="wb-skeleton-line is-md" />
              <span className="wb-skeleton-line" />
            </div>
          ) : mainLoadErrorKey && railPanel.offscreen && !c.activeSession ? (
            <MainLoadError onRetry={() => void c.bootstrap()} messageKey={mainLoadErrorKey} />
          ) : c.activeSession && filteredOutMain ? (
            <FilteredOutMain query={c.query} onClear={clearSearchAndFilter} />
          ) : c.activeSession ? (
            <ConversationPane
              activeSession={c.activeSession}
              steps={c.steps}
              approvals={c.approvals}
              detailError={c.detailError}
              error={c.actionError}
              onDismissError={() => c.setActionError(null)}
              message={c.message}
              busy={c.busy}
              actingKey={c.actingKey}
              canSend={c.canSend}
              canCancel={c.canCancel}
              selectedPaths={c.selectedPaths}
              onDecide={onDecide}
              onMessageChange={c.setMessage}
              onRemoveFile={c.removeFile}
              onSend={() => void c.send()}
              onCancel={() => void c.cancel()}
              onOpenConfig={c.openConfig}
              onRelaunch={onRelaunch}
              onRetryDetail={() => { if (c.selectedId) void c.loadDetail(c.selectedId); }}
              onToggleInspector={() => toggleInspector(inspectorDrawer)}
              onViewArtifacts={() => openInspector('artifacts')}
              onRewindComplete={(result) => {
                void (async () => {
                  await c.bootstrap();
                  if (result.sessionId) c.selectSession(result.sessionId);
                })();
              }}
            />
          ) : (
            <WorkbenchLanding
              busy={c.busy}
              error={c.actionError}
              onDismissError={() => c.setActionError(null)}
              detailError={c.detailError}
              onRetryDetail={() => { if (c.selectedId) void c.loadDetail(c.selectedId); }}
              missingItems={c.actionMissing}
              onStart={(prompt) => void c.createFromPrompt(prompt)}
              models={c.models}
              model={c.model}
              onModelChange={c.setModel}
              workspace={c.workspace}
              recentWorkspaces={c.recentWorkspaces}
              onUseRecent={c.useRecentWorkspace}
              onPick={() => void c.pick()}
              execOff={c.execOff}
              onEnableExec={() => void c.enableStandardExecution()}
              relayReady={c.relayReady}
              relayHint={c.relayHint}
              advancedGoal={c.goal}
              onAdvancedGoalChange={c.setGoal}
              onAdvancedCreate={() => void c.create()}
              canAdvancedCreate={Boolean(c.canCreate && !c.busy)}
              onOpenConfig={c.openConfig}
            />
          )}
        </div>

        {inspectorDrawer ? (
          <SessionInspector
            activeSession={c.activeSession}
            approvals={c.approvals}
            selectedProvider={c.selectedProvider}
            relayReady={c.relayReady}
            loading={loading}
            panelId={INSPECTOR_ID}
            drawerOpen={dock.overlay}
            docked={dock.docked}
            initialTab={inspectorTab}
            onClose={closeDrawer}
            onFocusApprovals={focusApprovals}
            onOpenConfig={c.openConfig}
            workspaceFiles={c.workspaceFiles}
            selectedPaths={c.selectedPaths}
            filesError={c.filesError}
            filesLoading={c.filesLoading}
            filePreview={c.filePreview}
            previewError={c.previewError}
            onToggleFile={c.toggleFile}
            onPreviewFile={(path) => void c.previewFile(path)}
            onRefreshFiles={() => void c.refreshFiles()}
          />
        ) : null}
      </div>
    </section>
  );
}
