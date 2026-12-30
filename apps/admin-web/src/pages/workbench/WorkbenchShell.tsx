/**
 * Console V5 —— 工作台壳层：一条顶栏 + 卡片化三栏控制台。
 *
 * 职责：只做布局与顶栏（标题 / 会话计数 / 实时态 / 抽屉开关 / 新建会话），
 * 以及错误与降级横幅。不持业务状态、不发请求。
 *
 * 空态（0 个会话）只保留 rail 里的唯一新建入口，顶栏全局入口随之隐藏，
 * 避免「发起任务」与「新建会话」两个同义 CTA 同屏；非空态顶栏保留全局入口。
 * 单栏窄屏 rail 收在抽屉里，顶栏入口保留，避免空态没有任何可见的新建入口。
 *
 * 宽屏新会话先显示会话栏和编辑区，选择会话后再停靠检查面板。
 * 三栏停靠由 pane-layout-r30 的宽度算术判据决定（容器宽 − 左 − 右 ≥ 360，迟滞 4px），
 * 不再看视口断点；≤819 仍是单栏，rail 与 inspector 都走 Drawer。
 * 与 V4 兼容钩子 `v4-workspace` / `wb-ux-shell` / `v4-col` 逐字保留（单测断言 class）。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { Alert, Button, Drawer } from 'antd';
import { AppstoreOutlined, EyeOutlined, MenuOutlined, PlusOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { ResizableHandle } from '@autocodeflow/workbench-ui';
import { getDesktopBridge } from '../../api/desktop-bridge';
import { InspectorNavigation } from './inspector-navigation';
import { InspectorDismiss } from '../../components/workbench/inspector/InspectorDismiss';
import {
  INSPECTOR_WIDTH_DEFAULT,
  INSPECTOR_WIDTH_MAX,
  INSPECTOR_WIDTH_MIN,
  RAIL_WIDTH_DEFAULT,
  RAIL_WIDTH_MAX,
  RAIL_WIDTH_MIN,
  clampPaneWidth,
  resolvePaneLayout,
} from './pane-layout-r30';
import type { WorkbenchStreamStatus } from './stream';
import { browserStorage, createTabPersistence } from '../../components/workbench/tab-persistence';
import PaneTreeView, { type PaneSplitResize } from '../../components/workbench/PaneTreeView';
import { focusPane, PRIMARY_PANE_ID } from '../../components/workbench/pane-layout-tree';
import {
  applyPaneSplitResize,
  createPaneTreePersistence,
  ensureTwoPaneTree,
  loadPaneTreeRestore,
  confirmPaneTreeSessions,
  PANE_TREE_MODE_STORAGE_KEY,
  WORKBENCH_RAIL_PANE_ID,
  type PaneTreeRestoreState,
} from './pane-tree-restore';
import { isAuthoritativeRecoveryRequired } from './startupRecoveryGuard';

const RAIL_PANEL_ID = 'wb-rail-column';
const INSPECTOR_PANEL_ID = 'wb-inspector-column';

const RAIL_WIDTH_STORAGE_KEY = 'acf-web-wb-rail-width';
const INSPECTOR_WIDTH_STORAGE_KEY = 'acf-web-wb-inspector-width';
const paneTreePersistence = createPaneTreePersistence();
const paneTreeModePersistence = createTabPersistence<boolean>({
  storage: browserStorage('localStorage'),
  key: PANE_TREE_MODE_STORAGE_KEY,
  serialize: (enabled) => (enabled ? 'pane-tree' : 'classic'),
  parse: (raw) => raw === 'pane-tree',
});

/** 侧栏宽度持久化：同 key、同 schema（纯数字字符串），旧的裸 localStorage 数据可直接读回。 */
function createPaneWidthPersistence(key: string, min: number, max: number) {
  return createTabPersistence<number>({
    storage: browserStorage('localStorage'),
    key,
    serialize: (value) => String(value),
    parse: (raw, fallback) => {
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? clampPaneWidth(parsed, min, max) : fallback;
    },
  });
}

const railWidthPersistence = createPaneWidthPersistence(RAIL_WIDTH_STORAGE_KEY, RAIL_WIDTH_MIN, RAIL_WIDTH_MAX);
const inspectorWidthPersistence = createPaneWidthPersistence(
  INSPECTOR_WIDTH_STORAGE_KEY,
  INSPECTOR_WIDTH_MIN,
  INSPECTOR_WIDTH_MAX,
);

function useWorkbenchPaneWidths() {
  const [railWidth, setRailWidth] = useState<number>(() => railWidthPersistence.load(RAIL_WIDTH_DEFAULT));
  const [inspectorWidth, setInspectorWidth] = useState<number>(() =>
    inspectorWidthPersistence.load(INSPECTOR_WIDTH_DEFAULT),
  );
  const railWidthRef = useRef(railWidth);
  const inspectorWidthRef = useRef(inspectorWidth);
  railWidthRef.current = railWidth;
  inspectorWidthRef.current = inspectorWidth;

  // 持久化契约（R16 范式）：先 load（useState 初始化）再 start —— start 只记基线、变化才写回。
  useEffect(() => {
    const disposeRail = railWidthPersistence.start(() => railWidthRef.current);
    const disposeInspector = inspectorWidthPersistence.start(() => inspectorWidthRef.current);
    return () => {
      disposeRail();
      disposeInspector();
    };
  }, []);

  /**
   * 拖动/键盘的起算基准是「当前生效宽」而不是存值宽：
   *  - 让位态（容器 880 时 rail 生效 244、存值仍是 264）下，从 244 起算，
   *    并夹在 [MIN, effectiveMax]（effectiveMax 由当前布局给出）；
   *  - 顶到上限仍无变化时（next === effective）不写存值，保留用户原来的
   *    偏好 264，窗口放宽后恢复原偏好，不会突然弹到上限；
   *  - 用户主动缩到可行值时才写入新存值，作为新的偏好。
   */
  const onResizeRail = useCallback((deltaPx: number, effectiveWidth: number, effectiveMax: number): void => {
    const max = Math.max(RAIL_WIDTH_MIN, Math.min(RAIL_WIDTH_MAX, effectiveMax));
    const next = clampPaneWidth(effectiveWidth + deltaPx, RAIL_WIDTH_MIN, max);
    if (next === effectiveWidth) return;
    if (next === railWidthRef.current) return;
    railWidthRef.current = next;
    setRailWidth(next);
    railWidthPersistence.flush(() => next);
  }, []);

  const onResetRail = useCallback((): void => {
    railWidthRef.current = RAIL_WIDTH_DEFAULT;
    setRailWidth(RAIL_WIDTH_DEFAULT);
    railWidthPersistence.flush(() => RAIL_WIDTH_DEFAULT);
  }, []);

  const onResizeInspector = useCallback((deltaPx: number, effectiveWidth: number, effectiveMax: number): void => {
    const max = Math.max(INSPECTOR_WIDTH_MIN, Math.min(INSPECTOR_WIDTH_MAX, effectiveMax));
    const next = clampPaneWidth(effectiveWidth - deltaPx, INSPECTOR_WIDTH_MIN, max);
    if (next === effectiveWidth) return;
    if (next === inspectorWidthRef.current) return;
    inspectorWidthRef.current = next;
    setInspectorWidth(next);
    inspectorWidthPersistence.flush(() => next);
  }, []);

  const onResetInspector = useCallback((): void => {
    inspectorWidthRef.current = INSPECTOR_WIDTH_DEFAULT;
    setInspectorWidth(INSPECTOR_WIDTH_DEFAULT);
    inspectorWidthPersistence.flush(() => INSPECTOR_WIDTH_DEFAULT);
  }, []);

  return {
    railWidth,
    inspectorWidth,
    onResizeRail,
    onResetRail,
    onResizeInspector,
    onResetInspector,
  };
}

export interface WorkbenchShellProps {
  isMobile: boolean;
  newConversation?: boolean;
  railOpen: boolean;
  inspectorOpen: boolean;
  /**
   * 显式 inspectorTarget：只有它存在时才允许检查面板以第三栏停靠（还须过宽度算术）。
   * 缺省 = !newConversation（有活动会话即视为有检查目标）。
   */
  inspectorTarget?: boolean;
  rail: ReactNode;
  center: ReactNode;
  inspector: ReactNode;
  /** 可选顶栏附加槽（如实时在岗动态条 LivePresenceStrip）。 */
  headerExtra?: ReactNode;
  /** 可选多会话标签栏（置于顶栏与三栏工作区之间）。 */
  tabStrip?: ReactNode;
  /** Compact V2 header: omit desktop shell top bar (rail Row 1 holds <h1> & "+ New", center bar holds controls). */
  compactHeader?: boolean;
  error: string | null;
  /** 面向用户的错误标题；缺省时退回原始 error 文案。 */
  errorTitle?: ReactNode;
  /** 可执行指引（如「去哪配置模型」）；缺省时只渲染标题。 */
  errorDescription?: ReactNode;
  fallback: boolean;
  onRetry?: () => void;
  /** 兼容既有调用点：工作态现在由会话头呈现，不在顶栏重复。 */
  working?: boolean;
  /** 兼容既有调用点：待审批数现在只在会话头 / 检查面板呈现。 */
  pendingApprovals?: number;
  /**
   * 当前存在的会话 id 集合：用于恢复后的窗格会话对账（confirmRestoredPaneSession）。
   * 缺省时不确认任何恢复的 sessionRef，保持未验证态（fail-closed）。
   */
  livePaneSessionIds?: readonly string[];
  /** 顶栏口径：会话总数 / 进行中数。错误态可传本地化占位「—」（string）。 */
  sessionCount?: number | string;
  activeCount?: number | string;
  /** 抽屉的上下文标题：当前会话名（无会话时留空，抽屉标题退回栏目名）。 */
  contextTitle?: string | null;
  /**
   * 中栏「检查面板」入口的请求序号：≤1279 时检查面板不在 DOM 里而是抽屉，
   * 这个计数一变就把抽屉打开；宽屏则走 onToggleInspector 的常驻列开关。
   */
  inspectorRequest?: number;
  /**
   * 会话流状态：connecting（建流中）/ live（SSE 直连）/ polling（降级轮询）。
   * null 表示尚未选中会话——此时不渲染连通状态 chip，避免「离线」误导用户
   * 以为平台或 Agent 不可用（真正原因只是还没有会话可订阅）。
   */
  streamStatus?: WorkbenchStreamStatus | null;
  onNewTask?: () => void;
  onOpenRail: () => void;
  onCloseRail: () => void;
  onToggleInspector: () => void;
  onCloseInspector: () => void;
}

function mediaMatches(query: string): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia(query).matches;
}

function useMediaFlag(query: string): boolean {
  const [matches, setMatches] = useState(() => mediaMatches(query));
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    setMatches(mq.matches);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

/**
 * 量工作台栅格容器的实际可用宽度（三栏算术判据的输入）。
 * jsdom 没有布局 → 0；resolvePaneLayout 对 0 会退回默认两栏，不凭空停靠。
 */
function useContainerWidth<T extends HTMLElement>(ref: RefObject<T | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    const read = () => {
      const next = node.getBoundingClientRect().width;
      setWidth((prev) => (Math.abs(prev - next) < 0.5 ? prev : next));
    };
    read();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => read());
      observer.observe(node);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', read);
    return () => window.removeEventListener('resize', read);
  }, [ref]);
  return width;
}

/**
 * 三栏停靠 = 宽度算术判据（容器宽 − 左 − 右 ≥ 中心地板 360），不再用视口断点。
 * 记住上一次停靠态，给 resolvePaneLayout 的 closing 迟滞用。
 */
function usePaneLayout(args: {
  containerRef: RefObject<HTMLDivElement | null>;
  railWidth: number;
  inspectorWidth: number;
  inspectorTarget: boolean;
  singleColumn: boolean;
  livePaneSessionIds?: readonly string[];
}) {
  const containerWidth = useContainerWidth(args.containerRef);
  const dockedRef = useRef(false);
  // 恢复守卫接运行路径：读取时全量校验（version=2），任一违反整体回退默认 + 未验证态；
  // start 只记基线不回写，避免在恢复态把用户已存布局覆盖掉。
  const [paneTreeRestore, setPaneTreeRestore] = useState<PaneTreeRestoreState>(() => loadPaneTreeRestore());
  const paneTreeRestoreRef = useRef(paneTreeRestore);
  paneTreeRestoreRef.current = paneTreeRestore;
  useEffect(() => paneTreePersistence.start(() => paneTreeRestoreRef.current.snapshot), []);
  const livePaneSessionIds = args.livePaneSessionIds;
  useEffect(() => {
    if (!livePaneSessionIds || livePaneSessionIds.length === 0) return;
    setPaneTreeRestore((prev) => {
      const next = confirmPaneTreeSessions(prev, livePaneSessionIds);
      return next === prev ? prev : next;
    });
  }, [livePaneSessionIds]);
  // 用户点「确认当前布局」时再走一次同一对账路径；未知 sessionRef 仍保持 flagged，不静默放行。
  const confirmPaneRestore = useCallback((): void => {
    setPaneTreeRestore((prev) => {
      const next = confirmPaneTreeSessions(prev, livePaneSessionIds ?? []);
      return next === prev ? prev : next;
    });
  }, [livePaneSessionIds]);
  const layout = resolvePaneLayout({
    containerWidth,
    railWidth: args.railWidth,
    inspectorWidth: args.inspectorWidth,
    inspectorTarget: args.inspectorTarget,
    singleColumn: args.singleColumn,
    wasDocked: dockedRef.current,
  });
  useEffect(() => {
    dockedRef.current = layout.docked;
  }, [layout.docked]);
  return { ...layout, paneTreeRestore, setPaneTreeRestore, confirmPaneRestore };
}

/** 把让位后的生效宽写进 CSS 令牌（data-layout 栅格规则消费）。 */
function paneCssVars(railWidth: number, inspectorWidth: number): CSSProperties {
  return {
    '--wb-rail-width': `${railWidth}px`,
    '--wb-inspector-width': `${inspectorWidth}px`,
  } as CSSProperties;
}

/** DL-21：桌面桥推送配置失效时给出明确提示；只读订阅，不回写配置。 */
function useDesktopConfigInvalid(): boolean {
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    const bridge = getDesktopBridge();
    if (typeof bridge?.onConfigChanged !== 'function') return;
    return bridge.onConfigChanged((payload) => {
      setInvalid((payload as { valid?: unknown } | null)?.valid === false);
    });
  }, []);
  return invalid;
}

/**
 * 打开动画中关闭时 Drawer 会直接卸载，不触发 afterOpenChange(false)。
 *
 * R82-X4：焦点回还必须用 useLayoutEffect（不是 useEffect）。useEffect 的卸载清理
 * 走被动阶段，排在 DOM 移除之后的调度回调里——实测会出现「抽屉内容已从 DOM 消失、
 * 焦点还没回到触发按钮（activeElement 暂落 body）」的窗口（真实浏览器是一帧闪焦，
 * 单测里 waitFor 先看到内容消失就断言焦点 ⇒ 偶发红）。layout 清理与卸载同一次提交
 * 同步执行，焦点回还与 DOM 移除原子完成。
 */
function InspectorDrawerContent({
  afterClose, children,
}: {
  afterClose: RefObject<(() => void) | null>;
  children: ReactNode;
}) {
  useLayoutEffect(() => () => {
    const navigate = afterClose.current;
    afterClose.current = null;
    navigate?.();
  }, [afterClose]);
  return children;
}

export default function WorkbenchShell({
  isMobile, newConversation = false, railOpen, inspectorOpen, inspectorTarget, rail, center, inspector,
  headerExtra, tabStrip, compactHeader = false,
  error, errorTitle, errorDescription, fallback, onRetry,
  streamStatus = null, sessionCount = 0, activeCount = 0,
  contextTitle = null, inspectorRequest = 0, onNewTask,
  onOpenRail, onCloseRail, onToggleInspector, onCloseInspector,
  livePaneSessionIds,
}: WorkbenchShellProps) { // ALLOW: 工作台壳层三栏布局、窄屏 Drawer 与焦点/键盘闭环集中在本组件，拆分属独立重构任务。
  const { t } = useTranslation();
  // R121-I1：startup-recovery 判定权威证据仍在时，抑制新建会话/自动初始化与布局快照回写。
  // 必须 decision 与 mayInit 双证据同时成立；restore 等其它 mayInit=false 决议照常工作。
  const authoritativeRecoveryRequired = isAuthoritativeRecoveryRequired(
    typeof document !== 'undefined' ? document.documentElement : null,
  );
  const railToggleRef = useRef<HTMLButtonElement | null>(null);
  const inspectorToggleRef = useRef<HTMLButtonElement | null>(null);
  const inspectorTrigger = useRef<HTMLElement | null>(null);
  const [inspectorDrawerOpen, setInspectorDrawerOpen] = useState(false);
  const [restoreBannerDismissed, setRestoreBannerDismissed] = useState(false);
  const [restoreConfirmAttempted, setRestoreConfirmAttempted] = useState(false);
  const [paneTreeMode, setPaneTreeMode] = useState<boolean>(() => paneTreeModePersistence.load(false));
  const paneTreeModeRef = useRef(paneTreeMode);
  paneTreeModeRef.current = paneTreeMode;
  useEffect(() => paneTreeModePersistence.start(() => paneTreeModeRef.current), []);
  const afterInspectorClose = useRef<(() => void) | null>(null);
  const configInvalid = useDesktopConfigInvalid();
  const narrow = useMediaFlag('(max-width: 819px)');
  const panes = useWorkbenchPaneWidths();
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const inspectorTargetActive = inspectorTarget ?? !newConversation;
  const layout = usePaneLayout({
    containerRef: workspaceRef,
    railWidth: panes.railWidth,
    inspectorWidth: panes.inspectorWidth,
    inspectorTarget: inspectorTargetActive,
    singleColumn: isMobile || narrow,
    livePaneSessionIds,
  });
  const {
    mode: shellLayout,
    docked: inlineInspector,
    railWidth,
    inspectorWidth,
    paneTreeRestore,
    setPaneTreeRestore,
    confirmPaneRestore,
  } = layout;
  // 静态字面量键逐条列出，避免动态翻译键绕过 i18n 静态校验。
  const restoreReasonDescription = paneTreeRestore.reason === 'corrupt-json'
    ? t('workbenchPrefs.restore.reason.corrupt-json')
    : paneTreeRestore.reason === 'stale-version'
      ? t('workbenchPrefs.restore.reason.stale-version')
      : paneTreeRestore.reason === 'invalid-ratio'
        ? t('workbenchPrefs.restore.reason.invalid-ratio')
        : paneTreeRestore.reason === 'too-many-panes'
          ? t('workbenchPrefs.restore.reason.too-many-panes')
          : paneTreeRestore.reason === 'invalid-tree'
            ? t('workbenchPrefs.restore.reason.invalid-tree')
            : paneTreeRestore.reason === 'first-restore'
              ? t('workbenchPrefs.restore.reason.first-restore')
              : t('workbenchPrefs.restore.reason.valid');
  // 首次恢复（从未存过布局）不是故障，不弹恢复告警；失败/未验证态才提示。
  const showRestoreBanner =
    paneTreeRestore.unvalidated && paneTreeRestore.reason !== 'first-restore' && !restoreBannerDismissed;
  const singleColumn = shellLayout === 'one';
  const paneTreeActive = paneTreeMode && !singleColumn;
  const paneTreeModeLabel = paneTreeMode
    ? t('workbenchPrefs.paneTreeMode.disable')
    : t('workbenchPrefs.paneTreeMode.enable');
  const togglePaneTreeMode = (): void => {
    if (authoritativeRecoveryRequired) return;
    const next = !paneTreeMode;
    // 只在数据可用（首次或已通过全量校验）时初始化两栏树；损坏/未验证态保持回退默认与原存储不动。
    if (next && (paneTreeRestore.reason === 'first-restore' || !paneTreeRestore.unvalidated)) {
      const twoPane = ensureTwoPaneTree(paneTreeRestore.snapshot);
      if (twoPane !== paneTreeRestore.snapshot) {
        setPaneTreeRestore({ ...paneTreeRestore, snapshot: twoPane });
        paneTreePersistence.flush(() => twoPane);
      }
    }
    paneTreeModeRef.current = next;
    setPaneTreeMode(next);
    paneTreeModePersistence.flush(() => next);
  };
  const onPaneTreeFocus = (paneId: string): void => {
    if (authoritativeRecoveryRequired) return;
    const nextSnapshot = focusPane(paneTreeRestore.snapshot, paneId);
    if (nextSnapshot === paneTreeRestore.snapshot) return;
    setPaneTreeRestore({ ...paneTreeRestore, snapshot: nextSnapshot });
    paneTreePersistence.flush(() => nextSnapshot);
  };
  const onPaneTreeResize = (resize: PaneSplitResize): void => {
    if (authoritativeRecoveryRequired) return;
    const nextSnapshot = applyPaneSplitResize(paneTreeRestore.snapshot, resize.path, resize.ratio);
    if (nextSnapshot === paneTreeRestore.snapshot) return;
    setPaneTreeRestore({ ...paneTreeRestore, snapshot: nextSnapshot });
    paneTreePersistence.flush(() => nextSnapshot);
  };
  // 空态只保留一个新建入口：宽屏/两栏由 rail 空态 CTA 承担，顶栏全局入口隐藏。
  // 单栏时 rail 收在抽屉里，若也隐藏顶栏会让空态没有任何可见入口，故保留顶栏。
  // sessionCount 为 '—'（会话列表加载失败）时按未知处理，不隐藏。
  const showTopNewSession = singleColumn || sessionCount !== 0;
  const startTaskBlockedByRecovery = authoritativeRecoveryRequired;
  const visibleTopNewSession = !startTaskBlockedByRecovery && showTopNewSession;

  // 中栏的「检查面板」入口在窄屏必须真的打开抽屉：只翻 inspectorOpen 时
  // 抽屉状态不动，用户点了没反应（390/1024 实测）。
  const lastInspectorRequest = useRef(inspectorRequest);
  const wasInlineInspector = useRef(inlineInspector);
  useEffect(() => {
    const wasInline = wasInlineInspector.current;
    wasInlineInspector.current = inlineInspector;
    // 从说明抽屉切到停靠态，再新建会话时不能重开旧抽屉。
    if (inlineInspector) setInspectorDrawerOpen(false);
    else if (compactHeader && !inspectorOpen) setInspectorDrawerOpen(false);
    else if (wasInline && inspectorOpen && inspectorTargetActive) {
      // 三栏→两栏退停靠（容器放不下）：检查面板不能静默消失，回退到抽屉。
      // 新建会话时 inspectorTargetActive=false（newConversation 使然），不会重开旧抽屉。
      inspectorTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      afterInspectorClose.current = null;
      setInspectorDrawerOpen(true);
    }
    if (inspectorRequest === lastInspectorRequest.current) return;
    lastInspectorRequest.current = inspectorRequest;
    if (!inlineInspector) {
      inspectorTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      afterInspectorClose.current = null;
      setInspectorDrawerOpen(true);
    }
  }, [compactHeader, inspectorRequest, inlineInspector, inspectorOpen, inspectorTargetActive]);

  const toggleInspector = () => {
    if (inlineInspector) return onToggleInspector();
    inspectorTrigger.current = inspectorToggleRef.current;
    afterInspectorClose.current = null;
    setInspectorDrawerOpen((v) => !v);
  };

  const closeInspectorDrawer = (navigate: () => void) => {
    afterInspectorClose.current = navigate;
    setInspectorDrawerOpen(false);
    if (inspectorOpen) onCloseInspector();
  };

  const focusInspectorTrigger = () => {
    const trigger = inspectorTrigger.current;
    const target = trigger?.isConnected && trigger !== document.body && !trigger.closest('#wb-inspector-column')
      ? trigger : document.getElementById('wb-center-inspector-toggle') ?? inspectorToggleRef.current;
    target?.focus({ preventScroll: true });
  };

  const dismissInspector = () => {
    if (!inlineInspector) return closeInspectorDrawer(focusInspectorTrigger);
    inspectorTrigger.current = null;
    onCloseInspector();
    requestAnimationFrame(focusInspectorTrigger);
  };

  const workspaceClass = [
    'cxwb-body',
    'v4-workspace',
    'wb-ux-shell',
    singleColumn ? 'v4-workspace--one wb-ux-shell-mobile' : '',
    inlineInspector ? 'wb-ux-shell-wide' : '',
    shellLayout === 'two' ? 'v4-workspace--two' : '',
  ].filter(Boolean).join(' ');

  // 三态各自可读：连接中（建 SSE）/ 实时（直连）/ 轮询（降级）。无会话不显示。
  // A11Y-ASYNC-05：chip 是可见状态且文字已随流变化，就地 role=status + aria-live
  // （同 Dashboard 重连 chip 范式）；点与 title 不进播报，无需新 locale 键。
  const streamLabel = streamStatus === 'live'
    ? t('workbench.v2.live')
    : streamStatus === 'polling'
      ? t('workbench.v2.polling')
      : streamStatus === 'lost'
        ? t('workbench.v2.lost')
      : streamStatus === 'connecting'
        ? t('workbench.v2.connecting')
        : null;
  const streamDot = streamStatus === 'live'
    ? 'cx-dot--live'
    : streamStatus === 'polling' || streamStatus === 'lost'
      ? 'cx-dot--warn'
      : 'cx-dot--idle';
  const streamTone = streamStatus === 'live'
    ? ''
    : streamStatus === 'polling' || streamStatus === 'lost'
      ? ' cxwb-live--degraded'
      : ' cxwb-live--idle';

  return (
    <>
      <div className={`cxwb${compactHeader ? ' cxwb--zen' : ''}`}>
        {!compactHeader || singleColumn ? (
          <header
            className={`cxwb-top${compactHeader && singleColumn ? ' cxwb-top--mobile' : ''}`}
            data-testid="page-header"
          >
            <div
              className="cxwb-top-main"
              data-testid="workbench-shell-meta"
              aria-label={t('workbench.v2.sessionHead')}
            >
              <h1 className="cxwb-title">{t('workbench.page.title')}</h1>
              {!(compactHeader && singleColumn) ? (
                <>
                  <span className="cxwb-meta">
                    {t('console.wb.sessionCount', { count: sessionCount })}
                    <span aria-hidden="true"> · </span>
                    {t('console.wb.activeCount', { count: activeCount })}
                  </span>
                  {streamLabel ? (
                    <span
                      className={`cx-chip cxwb-live${streamTone}`}
                      data-testid="workbench-stream-chip"
                      data-status={streamStatus ?? undefined}
                      title={t('workbench.stream.statusHint')}
                      role="status"
                      aria-live="polite"
                    >
                      <span className={`cx-dot ${streamDot}`} aria-hidden="true" />
                      {streamLabel}
                    </span>
                  ) : null}
                </>
              ) : null}
            </div>
            {headerExtra && !compactHeader ? (
              <div style={{ display: 'inline-flex', alignItems: 'center', minWidth: 0 }}>
                {headerExtra}
              </div>
            ) : null}
            <div className="cx-actions">
              <Button
                ref={railToggleRef}
                hidden={!singleColumn}
                className="cxwb-toggle"
                icon={<MenuOutlined aria-hidden />}
                onClick={() => {
                  // 窄屏抽屉一键开/关：已开则关（抽屉 onClose 已把焦点回还到本按钮），
                  // 未开则打开。aria-expanded 继续与 railOpen 同步。
                  if (railOpen) onCloseRail();
                  else onOpenRail();
                }}
                aria-expanded={railOpen}
                aria-controls="wb-ux-rail-drawer"
                aria-label={t('console.wb.sessions')}
                title={t('console.wb.sessions')}
                data-testid="workbench-rail-toggle"
              >
                <span className="cxwb-toggle-label">{t('console.wb.sessions')}</span>
              </Button>
              <Button
                ref={inspectorToggleRef}
                hidden={inlineInspector}
                className="cxwb-toggle"
                icon={<EyeOutlined aria-hidden />}
                onClick={toggleInspector}
                aria-expanded={inspectorDrawerOpen}
                aria-controls="wb-ux-inspector-drawer"
                aria-label={t('workbench.layout.inspector')}
                title={t('workbench.layout.inspector')}
                data-testid="workbench-inspector-toggle"
              >
                <span className="cxwb-toggle-label">{t('workbench.layout.inspector')}</span>
              </Button>
              {!singleColumn ? (
                <Button
                  className="cxwb-toggle"
                  icon={<AppstoreOutlined aria-hidden />}
                  onClick={togglePaneTreeMode}
                  disabled={authoritativeRecoveryRequired}
                  aria-pressed={paneTreeMode}
                  aria-label={paneTreeModeLabel}
                  title={paneTreeModeLabel}
                  data-testid="workbench-pane-tree-mode-toggle"
                >
                  <span className="cxwb-toggle-label">{paneTreeModeLabel}</span>
                </Button>
              ) : null}
              {visibleTopNewSession ? (
                <Button
                  type={newConversation ? 'default' : 'primary'}
                  className={newConversation ? 'cxwb-new-session' : 'wb2-primary'}
                  icon={<PlusOutlined aria-hidden />}
                  onClick={() => {
                    if (!startTaskBlockedByRecovery) onNewTask?.();
                  }}
                  data-testid="workbench-start-task"
                >
                  {t('workbench.v2.startTask')}
                </Button>
              ) : null}
            </div>
          </header>
        ) : null}

        {error || fallback ? (
          <div className="cxwb-banner">
            {error ? (
              <Alert
                type="error"
                showIcon
                title={errorTitle ?? error}
                description={errorDescription}
                closable
                action={onRetry ? <Button size="small" onClick={onRetry}>{t('workbench.action.retry')}</Button> : undefined}
              />
            ) : (
              <Alert type="warning" showIcon title={t('workbench.stream.fallback')} closable />
            )}
          </div>
        ) : null}
        {configInvalid ? (
          <div className="cxwb-banner">
            <Alert
              type="error"
              showIcon
              title={t('workbench.config.changed')}
              data-testid="workbench-config-changed"
            />
          </div>
        ) : null}

        {showRestoreBanner ? (
          <div className="cxwb-banner">
            <Alert
              type="warning"
              showIcon
              closable
              role="alert"
              data-testid="workbench-pane-restore-banner"
              data-reason={paneTreeRestore.reason}
              title={t('workbenchPrefs.restore.bannerTitle')}
              description={restoreConfirmAttempted
                ? t('workbenchPrefs.restore.unresolvedHint')
                : restoreReasonDescription}
              onClose={() => setRestoreBannerDismissed(true)}
              action={(
                <span style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap' }}>
                  <Button
                    size="small"
                    type="primary"
                    data-testid="workbench-pane-restore-confirm"
                    onClick={() => {
                      setRestoreConfirmAttempted(true);
                      confirmPaneRestore();
                    }}
                  >
                    {t('workbenchPrefs.restore.confirmLayout')}
                  </Button>
                  <Button
                    size="small"
                    data-testid="workbench-pane-restore-dismiss"
                    onClick={() => setRestoreBannerDismissed(true)}
                  >
                    {t('workbenchPrefs.restore.dismiss')}
                  </Button>
                </span>
              )}
            />
          </div>
        ) : null}

        {tabStrip}

        <div
          className={workspaceClass}
          ref={workspaceRef}
          data-testid="workbench-shell"
          data-layout={shellLayout}
          data-pane-tree-version={paneTreeRestore.snapshot.version}
          data-pane-restore-state={paneTreeRestore.unvalidated ? 'unvalidated' : 'valid'}
          data-pane-restore-reason={paneTreeRestore.reason}
          data-workbench-layout-mode={paneTreeActive ? 'pane-tree' : 'classic'}
          data-startup-recovery-guard={authoritativeRecoveryRequired ? 'authoritative-recovery-required' : undefined}
          style={{
            ...paneCssVars(railWidth, inspectorWidth),
            ...(paneTreeActive ? { display: 'block', gridTemplateColumns: 'minmax(0, 1fr)' } : {}),
          }}
        >
          {paneTreeActive ? (
            <div
              className="cxwb-pane-tree-shell"
              data-testid="workbench-pane-tree-view"
              style={{ display: 'flex', flex: '1 1 auto', minWidth: 0, minHeight: 0, width: '100%', height: '100%' }}
            >
              <PaneTreeView
                snapshot={paneTreeRestore.snapshot}
                onFocusPane={onPaneTreeFocus}
                onResizeSplit={onPaneTreeResize}
                panels={{
                  [PRIMARY_PANE_ID]: (
                    <section className="cxwb-panel cxwb-center" aria-label={t('workbench.v2.conversation')}>
                      {center}
                    </section>
                  ),
                  [WORKBENCH_RAIL_PANE_ID]: (
                    <section className="v4-col cxwb-panel cxwb-rail" aria-label={t('workbench.layout.sessions')}>
                      {rail}
                    </section>
                  ),
                  [INSPECTOR_PANEL_ID]: (
                    <InspectorDismiss.Provider value={dismissInspector}>{inspector}</InspectorDismiss.Provider>
                  ),
                }}
              />
            </div>
          ) : singleColumn ? null : (
            <>
              <section
                id={RAIL_PANEL_ID}
                className="v4-col cxwb-panel cxwb-rail"
                data-testid="workbench-rail-column"
                aria-label={t('workbench.layout.sessions')}
              >
                {rail}
              </section>
              <ResizableHandle
                orientation="vertical"
                onResize={(delta) => panes.onResizeRail(delta, railWidth, layout.railMax)}
                onReset={panes.onResetRail}
                ariaLabel={t('workbench.layout.sessions')}
                ariaControls={RAIL_PANEL_ID}
                ariaValueNow={layout.railWidth}
                ariaValueMin={RAIL_WIDTH_MIN}
                ariaValueMax={layout.railMax}
                testId="wb-rail-resize-handle"
              />
            </>
          )}
          <section className="cxwb-panel cxwb-center" aria-label={t('workbench.v2.conversation')}>
            {center}
          </section>
          {inlineInspector ? (
            <>
              <ResizableHandle
                orientation="vertical"
                onResize={(delta) => panes.onResizeInspector(delta, inspectorWidth, layout.inspectorMax)}
                onReset={panes.onResetInspector}
                ariaLabel={t('workbench.layout.inspector')}
                ariaControls={INSPECTOR_PANEL_ID}
                ariaValueNow={layout.inspectorWidth}
                ariaValueMin={INSPECTOR_WIDTH_MIN}
                ariaValueMax={layout.inspectorMax}
                testId="wb-inspector-resize-handle"
              />
              <section
                id={INSPECTOR_PANEL_ID}
                className="v4-col cxwb-panel cxwb-inspector"
                data-testid="workbench-inspector-column"
                aria-label={t('workbench.layout.inspector')}
              >
                <InspectorDismiss.Provider value={dismissInspector}>{inspector}</InspectorDismiss.Provider>
              </section>
            </>
          ) : null}
        </div>
      </div>

      <Drawer
        id="wb-ux-rail-drawer"
        rootClassName="wb-ux-drawer cxwb-drawer"
        open={singleColumn && railOpen}
        onClose={() => {
          onCloseRail();
          requestAnimationFrame(() => railToggleRef.current?.focus());
        }}
        title={(
          <span className="cxwb-drawer-title">
            <span className="cxwb-drawer-title-main">{t('console.wb.sessions')}</span>
            <span className="cxwb-drawer-title-sub">
              {t('console.wb.sessionCount', { count: sessionCount })}
              <span aria-hidden="true"> · </span>
              {t('console.wb.activeCount', { count: activeCount })}
            </span>
          </span>
        )}
        closeIcon={<span className="cxwb-drawer-close" aria-hidden="true">✕</span>}
        size={isMobile ? '100%' : 360}
        keyboard
        autoFocus
        destroyOnHidden
        styles={{ body: { padding: 0 } }}
      >
        {rail}
      </Drawer>
      <Drawer
        id="wb-ux-inspector-drawer"
        rootClassName="wb-ux-drawer cxwb-drawer"
        open={!inlineInspector && inspectorDrawerOpen}
        onClose={dismissInspector}
        focusable={{ focusTriggerAfterClose: false }}
        title={(
          <span className="cxwb-drawer-title">
            <span className="cxwb-drawer-title-main">{contextTitle || t('workbench.layout.inspector')}</span>
            <span className="cxwb-drawer-title-sub">
              {t('console.wb.sessionCount', { count: sessionCount })}
              <span aria-hidden="true"> · </span>
              {t('console.wb.activeCount', { count: activeCount })}
            </span>
          </span>
        )}
        closeIcon={<span className="cxwb-drawer-close" aria-hidden="true">✕</span>}
        size={isMobile ? '100%' : 400}
        keyboard
        autoFocus
        destroyOnHidden
        styles={{ body: { padding: 0 } }}
      >
        <InspectorNavigation.Provider value={closeInspectorDrawer}>
          <InspectorDrawerContent afterClose={afterInspectorClose}>
            <InspectorDismiss.Provider value={dismissInspector}>{inspector}</InspectorDismiss.Provider>
          </InspectorDrawerContent>
        </InspectorNavigation.Provider>
      </Drawer>
    </>
  );
}
