// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1020 > 900、WorkbenchChatPage@L417 函数体 710 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 工作台单一流程：自然语言输入 → 会话时间线 → 审批/工具调用处置 → 完成。
 * 旧版草稿/预览确认双轨（LegacyFlow / planCard / draftCard / 下部折叠区）已下线；
 * 后端 convert/rewind 能力保留，但页面只提供一种 UI。
 * Console V5：样式由 console-v5.css（页面设计系统）+ workbench-v5.css（本页细节）
 * 承担；workbench-v2.css 只保留 wb2-primary / wb2-cta-token 与 v4-page 兼容钩子。
 * data-testid / wb-ux-* 钩子逐字保留。
 */
import '@autocodeflow/workbench-ui/styles/tokens.css';
import '../styles/workbench-v2.css';
import '../styles/console-v5.css';
import '../styles/workbench-v5.css';
import {
  Component,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { Alert } from 'antd';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { PageCanvas } from '../components/ui/page-kit';
import PageFallback from '../components/PageFallback';
import WorkbenchInspector from '../components/workbench/WorkbenchInspector';
import WorkbenchSessionRail from '../components/workbench/WorkbenchSessionRail';
import DesktopAgentStrip from '../components/workbench/DesktopAgentStrip';
import AutoResumeRecoveryBanner from '../components/workbench/AutoResumeRecoveryBanner';
import { dispatchWorkbenchToolbarAction } from '../components/workbench/WorkbenchSessionToolbar';
import {
  useWorkbenchPowerKeys,
  type WorkbenchPowerKeyId,
} from '../components/workbench/useWorkbenchPowerKeys';
import { useWorkbenchMessageQueue } from '../components/workbench/WorkbenchMessageQueue';
import type { EmployeeDeskItem, EmployeeDeskSessionItem } from '../api/employee-desk';
import { parseEmployeeIdFromHash } from '../routes/workbench-employee-link';
import { useIsMobile } from '../hooks/useIsMobile';
import {
  PROJECT_FILTER_ALL,
  PROJECT_FILTER_DEFAULT,
  useProjectFilter,
} from '../hooks/useProjectFilter';
import { DEFAULT_PROJECT_ID } from '../constants/project';
import { useDynamicFaviconBadge } from '../hooks/useDynamicFaviconBadge';
import { useWorkbenchForm } from '../hooks/workbench-form';
import {
  readWorkbenchAnchor,
  sessionAnchor,
  useWorkbenchSession,
  type WorkbenchAnchor,
} from '../hooks/useWorkbenchSession';
import WorkbenchCenter from './workbench/WorkbenchCenter';
import EmployeeDraftGuard from './workbench/EmployeeDraftGuard';
import WorkbenchShell from './workbench/WorkbenchShell';
import WorkbenchTabStrip from './workbench/WorkbenchTabStrip';
import { useWorkbenchTabs } from './workbench/useWorkbenchTabs';
import WorkbenchSplitComparePane, {
  type SplitCompareSessionOption,
} from '../components/workbench/WorkbenchSplitComparePane';
import type { ComposerDraft } from '../components/workbench/WorkbenchComposer';
import type { ComposerCadence } from './workbench/types-public';
import { isRecoverableStatus, isTerminalStatus } from './workbench/session-status';
import { classifyWorkbenchError } from './workbench/error-guidance';
import { selectResolvedTheme, useThemeStore } from '../theme/store';
import { useWorkbenchEmployee } from './workbench/useWorkbenchEmployee';
import { useAutoGrant } from './workbench/useAutoGrant';
import { workbenchNoModelErrorDescription } from './workbench-page-parts';
import { useActiveSustainedGoal, useSubSessionPeek } from './workbench/useWorkbenchPeekAndGoal';
import { resolveWorkbenchSessionSwitchScope } from './workbench/session-switch-scope';
import type { WorkspaceScope } from '../lib/workspace-scope';

// PERF-02 Slice 2A：重型按需抽屉与次级驾驶舱视图改为动态懒加载，避免拉入工作台首屏主 chunk。
const CockpitPage = lazy(() => import('./workbench/cockpit/CockpitPage'));
const EmployeeMemoryDrawer = lazy(() => import('../components/workbench/EmployeeMemoryDrawer'));
const EmployeeDirectoryDrawer = lazy(() => import('../components/workbench/EmployeeDirectoryDrawer'));
const SubSessionPeekSteerDrawer = lazy(
  () => import('../components/workbench/SubSessionPeekSteerDrawer'),
);
const GoalIslandPill = lazy(() => import('../components/workbench/GoalIslandPill'));
const CrossSessionSearchModal = lazy(
  () => import('../components/workbench/CrossSessionSearchModal'),
);

const EMPTY_HISTORY_SESSIONS: EmployeeDeskSessionItem[] = [];

type Starter = { prompt: string; kind: 'chat' | 'sop_authoring' | 'plan'; cadence: ComposerCadence; token: number };
const EMPTY_STARTER: Starter = { prompt: '', kind: 'chat', cadence: 'once', token: 0 };

/** 辅助挂件 fail-open 边界：接口返回缺字段或异常时静默降级，不阻断工作台主对话路径。 */
class OptionalWidgetBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** USER 深链落回自己的工作台会话；后端地址函数保留，供深链构造与回归使用。 */
export function workbenchDraftPath(sessionId: string, sopId: string): string {
  const params = new URLSearchParams({ session: sessionId, draft: sopId });
  return `/workbench?${params.toString()}`;
}

const WORKBENCH_REPLAY_LIMIT = 5000;
/** previewPlan 的 goal 后端 @MaxLength(500)；超长只跳过自动预览，不截断用户原文。 */
const WORKBENCH_PREVIEW_GOAL_MAX_CHARS = 500;
const VALID_DEEP_LINK_CADENCES = new Set<ComposerCadence>([
  'once',
  'hourly',
  'daily',
  'weekly',
  'monthly',
]);

function readUrlSessionParam(params: URLSearchParams): string | null {
  return params.get('session')?.trim() || params.get('sessionId')?.trim() || null;
}

function parseDeepLinkCadence(raw: string | null): ComposerCadence {
  const normalized = raw?.trim().toLowerCase() as ComposerCadence | undefined;
  return normalized && VALID_DEEP_LINK_CADENCES.has(normalized) ? normalized : 'once';
}

interface LaunchDeepLink {
  prompt: string;
  sop: string | null;
  cadence: ComposerCadence;
}

function readLaunchDeepLink(params: URLSearchParams): LaunchDeepLink | null {
  const prompt = params.get('starter')?.trim() || params.get('prompt')?.trim() || '';
  if (!prompt) return null;
  return {
    prompt,
    sop: params.get('sop')?.trim() || null,
    cadence: parseDeepLinkCadence(params.get('cadence')),
  };
}

function focusWorkbenchComposer(): void {
  if (typeof document === 'undefined') return;
  const input = document.querySelector<HTMLTextAreaElement>(
    '[data-testid="workbench-composer-input"], [data-testid="workbench-composer"] textarea',
  );
  input?.focus();
}

function focusWorkbenchSearchInput(): boolean {
  if (typeof document === 'undefined') return false;
  const input = document.querySelector<HTMLInputElement>(
    '.cxwb-search input, input.cxwb-search',
  );
  if (!input) return false;
  input.focus();
  input.select?.();
  return true;
}

/** 按会话记忆检查面板显隐；默认收起让对话区拥有最大阅读空间，按需一键展开。 */
function useInspectorPreference(sessionId: string | null) {
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const storageKey = sessionId ? `workbench.inspector.${sessionId}` : 'workbench.inspector.default';
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(storageKey);
      if (saved !== null) setInspectorOpen(saved === '1');
    } catch {
      /* 存储不可用时保留默认态 */
    }
  }, [storageKey]);
  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey, inspectorOpen ? '1' : '0');
    } catch {
      /* 存储不可用时不影响本次会话 */
    }
  }, [storageKey, inspectorOpen]);
  return [inspectorOpen, setInspectorOpen] as const;
}

/** 深链同步：支持 ?session= / ?sessionId= 恢复，及 ?starter= / ?prompt= 预填（绝不盲目自动提交）。 */
function useWorkbenchDeepLinks(params: {
  sessionIdRef: MutableRefObject<string | null>;
  deskRef: MutableRefObject<ReturnType<typeof useWorkbenchEmployee>>;
  sessionCtlRef: MutableRefObject<ReturnType<typeof useWorkbenchSession>>;
  handleRestore: (id: string) => void;
  setRestoredAnchor: Dispatch<SetStateAction<WorkbenchAnchor | null>>;
  setTerminalNotice: Dispatch<SetStateAction<string | null>>;
  setStarter: Dispatch<SetStateAction<Starter>>;
  closeRail: () => void;
}) {
  const {
    sessionIdRef,
    deskRef,
    sessionCtlRef,
    handleRestore,
    setRestoredAnchor,
    setTerminalNotice,
    setStarter,
    closeRail,
  } = params;
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSessionId = readUrlSessionParam(searchParams);
  const hasEmployeeHash = parseEmployeeIdFromHash(location.hash) !== undefined;
  const launchLink = useMemo(
    () => readLaunchDeepLink(searchParams),
    [searchParams],
  );
  const initialSessionSyncedRef = useRef(false);
  const lastUrlSessionRef = useRef<string | null>(urlSessionId);

  // 兼容 ?session= 与 ?sessionId=（如交接抽屉、⌘K 跳转与 MemoryRouter 首次挂载）。
  useEffect(() => {
    const firstRun = !initialSessionSyncedRef.current;
    initialSessionSyncedRef.current = true;
    if (urlSessionId) {
      const changed = urlSessionId !== lastUrlSessionRef.current;
      lastUrlSessionRef.current = urlSessionId;
      if ((firstRun || changed) && urlSessionId !== sessionIdRef.current) {
        // 员工深链（#workbench?employeeId=...）在首屏优先于历史 ?session=，避免抹掉员工草稿。
        if (firstRun && deskRef.current.active) return;
        handleRestore(urlSessionId);
      }
      return;
    }
    lastUrlSessionRef.current = null;
  }, [urlSessionId, handleRestore, sessionIdRef, deskRef]);

  // 消费 ?starter= / ?prompt=（可选 ?sop= 与 ?cadence=）：支持通用草稿、员工草稿（#workbench?employeeId=...）
  // 与既有会话（?session=...）入口；仅预填输入框绝不自动提交，并 replace 清除已消费参数。
  useEffect(() => {
    if (!launchLink) return;
    if (!urlSessionId) {
      if (hasEmployeeHash) {
        if (sessionCtlRef.current.sessionId) {
          sessionCtlRef.current.reset();
          setRestoredAnchor(null);
        }
      } else if (sessionIdRef.current || deskRef.current.active) {
        sessionCtlRef.current.reset();
        setRestoredAnchor(null);
        deskRef.current.clearEmployeeLink();
      }
    }
    setTerminalNotice(null);
    setStarter((prev) => ({
      prompt: launchLink.prompt,
      kind: launchLink.sop ? 'sop_authoring' : 'chat',
      cadence: launchLink.cadence,
      token: prev.token + 1,
    }));
    closeRail();
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('starter');
    nextParams.delete('prompt');
    nextParams.delete('sop');
    nextParams.delete('cadence');
    if (location.hash) {
      const nextSearch = nextParams.toString();
      void navigate(
        {
          pathname: location.pathname,
          search: nextSearch ? `?${nextSearch}` : '',
          hash: location.hash,
        },
        { replace: true, preventScrollReset: true },
      );
    } else {
      setSearchParams(nextParams, { replace: true });
    }
  }, [
    launchLink,
    urlSessionId,
    hasEmployeeHash,
    location.pathname,
    location.hash,
    navigate,
    searchParams,
    setSearchParams,
    sessionIdRef,
    deskRef,
    sessionCtlRef,
    setRestoredAnchor,
    setTerminalNotice,
    setStarter,
    closeRail,
  ]);
}

/** 绑定工作台全局高频快捷键与速查浮条动作（Alt+1..9 / ⌘⇧N / ⌘⇧K / ⌘⇧L / ⌘⇧M）。 */
function useWorkbenchPowerKeyBindings(params: {
  enabled: boolean;
  isMobile: boolean;
  tabsCtlRef: MutableRefObject<ReturnType<typeof useWorkbenchTabs>>;
  handleNew: () => void;
  openRail: () => void;
  handleOpenInspector: () => void;
}) {
  const { enabled, isMobile, tabsCtlRef, handleNew, openRail, handleOpenInspector } = params;

  const handleSwitchTabIndex = useCallback(
    (idx: number) => {
      const { tabs, activateTab } = tabsCtlRef.current;
      if (tabs.length === 0) return;
      const target = idx === 8 ? tabs[tabs.length - 1] : tabs[idx];
      if (target) activateTab(target.id);
    },
    [tabsCtlRef],
  );

  const handleFocusSearch = useCallback(() => {
    if (isMobile) openRail();
    if (focusWorkbenchSearchInput()) return;
    if (!isMobile) openRail();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (!focusWorkbenchSearchInput()) focusWorkbenchComposer();
      });
    } else {
      focusWorkbenchComposer();
    }
  }, [isMobile, openRail]);

  const handleOpenTrace = useCallback(() => {
    if (dispatchWorkbenchToolbarAction('trace')) return;
    const traceBtn =
      typeof document !== 'undefined'
        ? document.querySelector<HTMLButtonElement>('[data-testid="session-llm-trace-button"]')
        : null;
    if (traceBtn) {
      traceBtn.click();
      return;
    }
    handleOpenInspector();
  }, [handleOpenInspector]);

  const handleOpenArena = useCallback(() => {
    if (dispatchWorkbenchToolbarAction('arena')) return;
    if (typeof document === 'undefined') return;
    document.querySelector<HTMLButtonElement>('[data-testid="session-arena-button"]')?.click();
  }, []);

  useWorkbenchPowerKeys({
    enabled,
    onSwitchTabIndex: handleSwitchTabIndex,
    onNewSession: handleNew,
    onOpenTrace: handleOpenTrace,
    onOpenArena: handleOpenArena,
    onFocusSearch: handleFocusSearch,
  });

  return useCallback(
    (id: WorkbenchPowerKeyId) => {
      if (id === 'newSession') {
        handleNew();
      } else if (id === 'focusSearch') {
        handleFocusSearch();
      } else if (id === 'openTrace') {
        handleOpenTrace();
      } else if (id === 'openArena') {
        handleOpenArena();
      } else if (id === 'recallPrevious') {
        focusWorkbenchComposer();
      } else if (id === 'switchTab') {
        const { tabs, activeTabId, activateTab } = tabsCtlRef.current;
        if (tabs.length === 0) return;
        const currentIdx = tabs.findIndex((tab) => tab.id === activeTabId);
        const nextTab = tabs[(currentIdx + 1) % tabs.length];
        if (nextTab) activateTab(nextTab.id);
      }
    },
    [handleNew, handleFocusSearch, handleOpenTrace, handleOpenArena, tabsCtlRef],
  );
}

function historyTruncatedNotice(t: import('i18next').TFunction) {
  return (
    <Alert
      type="warning"
      showIcon
      data-testid="workbench-history-truncated"
      title={t('workbench.history.truncated', { count: WORKBENCH_REPLAY_LIMIT })}
      style={{ marginBottom: 'var(--space-sm)' }}
    />
  );
}

function cancelConfirmationText(t: import('i18next').TFunction) {
  return {
    description: t('workbench.cancel.confirmDescription'),
    okText: t('workbench.cancel.confirmOk'),
    cancelText: t('workbench.cancel.confirmCancel'),
  };
}

function workbenchSessionCounts(
  { sessions, sessionsState, sessionsTotal }: ReturnType<typeof useWorkbenchSession>, unknownCount: string,
) {
  // R10-10：加载中（含首帧 idle）同样不能宣称「0 个会话」，用未知占位；
  // 只有列表真正 ready 后才显示真实计数（错误态原本就是「—」）。
  const sessionsUnknown = sessionsState !== 'ready';
  const sessionCount = sessionsUnknown ? unknownCount : sessionsTotal || sessions.length;
  const activeCount = sessionsUnknown ? unknownCount : sessions.filter(
    ({ status }) => status === 'running' || status === 'waiting_input' || status === 'waiting_approval',
  ).length;
  return { sessionsUnknown, sessionCount, activeCount };
}

/** R103-Q1：项目 UUID 形状（与 hooks/useProjectFilter 的归一化口径一致；该 hook 已把非法值归一为 all）。 */
const TABS_PROJECT_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * R103-Q1：把项目上下文映射为页签工作区的合成绝对路径命名空间。
 *   - 具体项目 UUID → `/projects/<encodeURIComponent(id)>`（与 normalizeWorkspacePath 兼容）；
 *   - `all` / `default` / 缺省 / 非 UUID（非法）→ undefined（回退旧全局 key，不抛错）。
 */
export function workbenchTabsWorkspacePathForProject(
  projectId: string | null | undefined,
): string | undefined {
  if (typeof projectId !== 'string') return undefined;
  const id = projectId.trim();
  if (!id || id === PROJECT_FILTER_ALL || id === PROJECT_FILTER_DEFAULT) return undefined;
  if (!TABS_PROJECT_ID_SHAPE.test(id)) return undefined;
  return `/projects/${encodeURIComponent(id)}`;
}

function WorkbenchChatPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [workbenchSearchParams] = useSearchParams();
  const { projectId, backendProjectId } = useProjectFilter();
  const resolvedProjectId =
    backendProjectId === 'default'
      ? DEFAULT_PROJECT_ID
      : (backendProjectId ?? DEFAULT_PROJECT_ID);
  // R103-Q1：页签按项目上下文隔离——具体项目映射为合成绝对路径命名空间 `/projects/<id>`；
  // all / default / 缺省 / 非法值 → undefined，回退旧全局 key（保持现有行为）。
  const tabsWorkspacePath = workbenchTabsWorkspacePathForProject(projectId);
  const activeFolderId = workbenchSearchParams.get('folderId')?.trim() || null;
  const isMobile = useIsMobile();
  const resolvedTheme = useThemeStore(selectResolvedTheme);
  const [railOpen, setRailOpen] = useState(false);
  // 窄屏下中栏的「检查面板」入口要打开的是抽屉（壳层自己持有抽屉状态），
  // 所以用序号把「用户点了」这个事件传下去，而不是只翻 inspectorOpen。
  const [inspectorRequest, setInspectorRequest] = useState(0);
  const [terminalNotice, setTerminalNotice] = useState<string | null>(null);
  const [starter, setStarter] = useState<Starter>(EMPTY_STARTER);
  const [newConversationEpoch, setNewConversationEpoch] = useState(0);
  const [restoredAnchor, setRestoredAnchor] = useState<WorkbenchAnchor | null>(() => readWorkbenchAnchor());
  // 员工记忆中心 v1：null = 抽屉关闭；打开时持有目标员工（不参与员工会话主路径）。
  const [memoryEmployee, setMemoryEmployee] = useState<EmployeeDeskItem | null>(null);
  // 员工授权申请 v1：工作台根级「发现员工」抽屉开关（员工会话主路径不变）。
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [crossSearchOpen, setCrossSearchOpen] = useState(false);
  const [pendingJumpStep, setPendingJumpStep] = useState<{
    sessionId: string;
    stepSeq: number;
  } | null>(null);
  const [customSecondarySessionId, setCustomSecondarySessionId] = useState<string | null>(null);

  // Lazy forward of session.reset: the form hook must run first (it computes
  // the commit anchor needed by the session hook).
  const sessionResetRef = useRef<() => void>(() => {});
  const form = useWorkbenchForm({
    onPreviewStart: () => sessionResetRef.current(),
    onAnchorCleared: () => setRestoredAnchor(null),
  });
  const activeAnchor = sessionAnchor(
    form.commitResult,
    form.result?.cardHash,
    form.submittedInput?.goal,
  ) ?? restoredAnchor;
  const sessionCtl = useWorkbenchSession(useCallback(() => activeAnchor, [activeAnchor]));
  sessionResetRef.current = sessionCtl.reset;

  // R104-R1：工作台会话切换/恢复走每轮 WorkspaceScope 归属校验（R103-Q2 模型接线）。
  // 归属/上下文不匹配或 scope 解析失败一律 fail-closed：不执行切换，保持当前会话。
  const sessionSwitchScopeRef = useRef<WorkspaceScope | null>(null);
  const restoreSession = sessionCtl.restore;
  const restoreSessionWithScope = useCallback((id: string) => {
    const plan = resolveWorkbenchSessionSwitchScope({
      previous: sessionSwitchScopeRef.current,
      workspacePath: tabsWorkspacePath,
      sessionId: id,
    });
    if (!plan.ok) return;
    sessionSwitchScopeRef.current = plan.scope;
    restoreSession(id);
  }, [restoreSession, tabsWorkspacePath]);

  const resetComposer = useCallback(() => {
    setStarter((prev) => ({ ...EMPTY_STARTER, token: prev.token + 1 }));
  }, []);
  const closeRail = useCallback(() => setRailOpen(false), []);
  const openRail = useCallback(() => setRailOpen(true), []);
  const handleCloseMemory = useCallback(() => setMemoryEmployee(null), []);
  const handleOpenDiscover = useCallback(() => setDirectoryOpen(true), []);
  const handleCloseDirectory = useCallback(() => setDirectoryOpen(false), []);
  const handleOpenCrossSearch = useCallback(() => setCrossSearchOpen(true), []);
  const handleCloseCrossSearch = useCallback(() => setCrossSearchOpen(false), []);
  const handleJumpStepConsumed = useCallback(() => setPendingJumpStep(null), []);
  const desk = useWorkbenchEmployee({
    restoreSession: restoreSessionWithScope,
    reloadSessions: sessionCtl.reloadSessions,
    resetComposer,
    closeRail,
  });

  const { streamStatus, reconnectReason, hasUnread, lastSyncedAt } = sessionCtl;
  const detail = desk.active ? null : sessionCtl.detail;
  const sessionId = desk.active ? null : sessionCtl.sessionId;
  const [inspectorOpen, setInspectorOpen] = useInspectorPreference(sessionId);
  const toggleInspector = useCallback(() => setInspectorOpen((v) => !v), [setInspectorOpen]);
  const closeInspector = useCallback(() => setInspectorOpen(false), [setInspectorOpen]);
  const handleOpenInspector = useCallback(() => {
    setInspectorOpen(true);
    setInspectorRequest((n) => n + 1);
  }, [setInspectorOpen]);
  const handleToggleInspectorFromCenter = useCallback(() => {
    setInspectorOpen((prev) => {
      const next = !prev;
      if (next) setInspectorRequest((n) => n + 1);
      return next;
    });
  }, [setInspectorOpen]);
  // 页级终态提示属于触发它的那个会话：切换/恢复到另一个会话时必须清掉，
  // 否则新会话会挂着上一个会话的「会话已结束」错误横幅（restore 不清 page state）。
  useEffect(() => {
    setTerminalNotice(null);
  }, [sessionId]);
  const running = Boolean(detail && isRecoverableStatus(detail.status));
  const isLive = streamStatus === 'live' && running;
  const terminal = Boolean(detail && isTerminalStatus(detail.status));

  const pendingApprovalsCount =
    detail?.approvalItems.filter((item) => item.status === 'pending').length ?? 0;

  const faviconBadgeCounts = useMemo(() => {
    let waitingApprovalSessions = 0;
    let runningSessions = 0;
    let unreadSessions = 0;
    for (const s of sessionCtl.sessions) {
      if (s.status === 'waiting_approval') waitingApprovalSessions += 1;
      else if (s.status === 'running') runningSessions += 1;
      else if (s.status === 'waiting_input') unreadSessions += 1;
    }
    const activeWaitingApproval = Math.max(
      pendingApprovalsCount,
      detail?.status === 'waiting_approval' ? 1 : 0,
    );
    const activeRunning = running && detail?.status !== 'waiting_approval' ? 1 : 0;
    const activeUnread = detail?.status === 'waiting_input' ? 1 : 0;
    return {
      waitingApproval: Math.max(waitingApprovalSessions, activeWaitingApproval),
      running: Math.max(runningSessions, activeRunning),
      unread: Math.max(unreadSessions, activeUnread),
    };
  }, [sessionCtl.sessions, pendingApprovalsCount, detail?.status, running]);

  useDynamicFaviconBadge({ counts: faviconBadgeCounts });

  const messageQueue = useWorkbenchMessageQueue(sessionId, {
    status: detail?.status ?? null,
    running,
    hasPendingApprovals: pendingApprovalsCount > 0,
    stepCount: detail?.steps.length,
    sendMessage: sessionCtl.sendMessage,
  });

  // PERF-03：通过最新引用容器稳定下传回调身份，确保流式 token 刷新期间
  // React.memo 包裹的 Rail / Inspector / Composer 不因内联闭包重建而反复重渲染。
  const deskRef = useRef(desk);
  deskRef.current = desk;
  const formRef = useRef(form);
  formRef.current = form;
  const sessionCtlRef = useRef(sessionCtl);
  sessionCtlRef.current = sessionCtl;
  const messageQueueRef = useRef(messageQueue);
  messageQueueRef.current = messageQueue;
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const terminalRef = useRef(terminal);
  terminalRef.current = terminal;

  /** 终态会话不允许追加：后端会回 rejected_terminal，前端先本地挡住并给明确出口。 */
  const rejectIfTerminal = useCallback(() => {
    if (!terminalRef.current) return false;
    setTerminalNotice(t('workbench.session.terminalReject'));
    return true;
  }, [t]);

  const handleNew = useCallback(() => deskRef.current.changeConversation(() => {
    setNewConversationEpoch((prev) => prev + 1);
    setPendingJumpStep(null);
    sessionCtlRef.current.reset();
    setRestoredAnchor(null);
    setTerminalNotice(null);
    deskRef.current.clearEmployeeLink();
    resetComposer();
    closeRail();
  }), [resetComposer, closeRail]);

  const handleRestore = useCallback((id: string) => deskRef.current.changeConversation(() => {
    setPendingJumpStep((prev) => (prev && prev.sessionId === id ? prev : null));
    restoreSessionWithScope(id);
    deskRef.current.clearEmployeeLink();
    closeRail();
  }), [closeRail, restoreSessionWithScope]);

  useWorkbenchDeepLinks({
    sessionIdRef,
    deskRef,
    sessionCtlRef,
    handleRestore,
    setRestoredAnchor,
    setTerminalNotice,
    setStarter,
    closeRail,
  });

  const handleSelectSessionWithPrompt = useCallback((
    id: string,
    options?: { followUpPrompt?: string | null },
  ) => {
    handleRestore(id);
    const followUp = options?.followUpPrompt?.trim();
    if (followUp) {
      setStarter((prev) => ({
        prompt: followUp,
        kind: 'chat',
        cadence: 'once',
        token: prev.token + 1,
      }));
    }
  }, [handleRestore]);

  const tabSessions = useMemo(
    () =>
      sessionCtl.sessions.map((item) => ({
        sessionId: item.sessionId,
        title: item.title ?? null,
        status: item.status ?? null,
      })),
    [sessionCtl.sessions],
  );

  const activeTabSession = useMemo(
    () =>
      sessionId
        ? {
            sessionId,
            title: detail?.title ?? null,
            employeeName: desk.draft?.name ?? null,
            status: detail?.status ?? null,
          }
        : null,
    [sessionId, detail?.title, desk.draft?.name, detail?.status],
  );

  const handleSelectTabSession = useCallback((nextSessionId: string | null) => {
    if (nextSessionId) handleRestore(nextSessionId);
    else handleNew();
  }, [handleRestore, handleNew]);

  const getTimelineScrollContainer = useCallback(
    () => document.querySelector<HTMLElement>('#wb-ux-center-timeline .wb-ux-timeline-scroll'),
    [],
  );

  const tabsCtl = useWorkbenchTabs({
    activeSession: activeTabSession,
    sessions: tabSessions,
    onSelectSession: handleSelectTabSession,
    onNewTab: handleNew,
    getScrollContainer: getTimelineScrollContainer,
    workspacePath: tabsWorkspacePath,
  });
  const tabsCtlRef = useRef(tabsCtl);
  tabsCtlRef.current = tabsCtl;

  useEffect(() => {
    setCustomSecondarySessionId(null);
  }, [tabsCtl.splitCompare.enabled, tabsCtl.splitCompare.secondaryTabId]);

  const secondarySessionId =
    !isMobile && tabsCtl.splitCompare.enabled
      ? (customSecondarySessionId ?? tabsCtl.secondaryTab?.sessionId ?? null)
      : null;

  const splitAvailableSessions = useMemo<SplitCompareSessionOption[]>(() => {
    const seen = new Set<string>();
    const options: SplitCompareSessionOption[] = [];
    for (const tab of tabsCtl.tabs) {
      if (!tab.sessionId || seen.has(tab.sessionId)) continue;
      seen.add(tab.sessionId);
      options.push({
        id: tab.sessionId,
        title: tab.title ?? null,
        status: tab.status ?? null,
      });
    }
    for (const item of sessionCtl.sessions) {
      if (!item.sessionId || seen.has(item.sessionId)) continue;
      seen.add(item.sessionId);
      options.push({
        id: item.sessionId,
        title: item.title ?? null,
        status: item.status ?? null,
      });
    }
    return options;
  }, [tabsCtl.tabs, sessionCtl.sessions]);

  const handleSelectSecondarySession = useCallback((targetSessionId: string) => {
    const current = tabsCtlRef.current;
    const matchedTab = current.tabs.find(
      (tab) => tab.sessionId === targetSessionId && tab.id !== current.activeTabId,
    );
    if (matchedTab) {
      setCustomSecondarySessionId(null);
      current.setSecondaryTab(matchedTab.id);
    } else {
      setCustomSecondarySessionId(targetSessionId);
    }
  }, []);

  const handlePromoteSecondaryToPrimary = useCallback(
    (targetSessionId: string) => {
      setCustomSecondarySessionId(null);
      handleRestore(targetSessionId);
    },
    [handleRestore],
  );

  const handleCloseSplit = useCallback(() => {
    setCustomSecondarySessionId(null);
    tabsCtlRef.current.closeSplitCompare();
  }, []);
  useWorkbenchPowerKeyBindings({
    enabled: !directoryOpen && memoryEmployee === null,
    isMobile,
    tabsCtlRef,
    handleNew,
    openRail,
    handleOpenInspector,
  });

  const handleStarter = useCallback((value: Omit<Starter, 'token'>) => {
    if (deskRef.current.active) return;
    setTerminalNotice(null);
    setStarter((prev) => ({ ...value, token: prev.token + 1 }));
    closeRail();
  }, [closeRail]);

  const handleSend = useCallback((draft: ComposerDraft) => {
    const currentDesk = deskRef.current;
    if (currentDesk.active) return currentDesk.draft ? currentDesk.startEmployee(currentDesk.draft, draft) : false;
    if (rejectIfTerminal()) return false;
    const context: Record<string, unknown> = {};
    if (draft.cadence !== 'once') context.cadence = draft.cadence;
    if (Object.keys(draft.params).length > 0) context.params = draft.params;
    if (draft.attachmentNames.length > 0) context.attachments = draft.attachmentNames;
    // 提问即出规则草案：同一句话并行走 previewPlan；不接 AI 开关，不声称 LLM 已理解。
    const cardParams: Record<string, string> = {};
    for (const [key, value] of Object.entries(draft.params)) {
      if (key.trim() && value.trim()) cardParams[key.trim()] = value.trim();
    }
    if (draft.prompt.trim().length <= WORKBENCH_PREVIEW_GOAL_MAX_CHARS) {
      void formRef.current.previewFromDraft({
        goal: draft.prompt.trim(),
        cadence: draft.cadence,
        ...(Object.keys(cardParams).length > 0 ? { params: cardParams } : {}),
      });
    }
    if (!sessionIdRef.current || terminalRef.current) {
      // 透传 hook 的成功/失败布尔：失败时 Composer 保留原文不清空（对齐员工路径）。
      return sessionCtlRef.current.startChat({
        prompt: draft.prompt,
        ...(Object.keys(context).length > 0 ? { context } : {}),
      });
    }
    if (messageQueueRef.current.isActivelyRunning) {
      return messageQueueRef.current.submit(draft.prompt);
    }
    return sessionCtlRef.current.sendMessage(draft.prompt, 'followup');
  }, [rejectIfTerminal]);

  // 会话级自动允许策略：状态、去重集合、重试出口与处置回调收在独立 hook。
  const autoGrant = useAutoGrant({
    detail,
    sessionId,
    decideApproval: sessionCtl.decideApproval,
  });

  const handleRetry = useCallback((text: string) => {
    if (rejectIfTerminal()) return;
    if (sessionIdRef.current) void sessionCtlRef.current.sendMessage(text, 'followup');
  }, [rejectIfTerminal]);

  const handleCancel = useCallback(() => {
    void sessionCtlRef.current.cancel();
  }, []);

  const handleExitEmployee = useCallback(() => {
    deskRef.current.changeConversation(deskRef.current.clearEmployeeLink);
  }, []);

  const handleRefreshDesk = useCallback(() => {
    void deskRef.current.refreshDesk();
  }, []);

  const handleLoadMoreEmployees = useCallback(() => {
    void deskRef.current.loadMoreEmployees();
  }, []);

  const handleSelectEmployee = useCallback((employee: EmployeeDeskItem) => {
    deskRef.current.selectEmployee(employee);
  }, []);

  const handleRetryHistory = useCallback(() => {
    deskRef.current.retryHistory();
  }, []);

  const handleRestoreEmployeeSession = useCallback((id: string) => {
    deskRef.current.changeConversation(() => {
      setPendingJumpStep((prev) => (prev && prev.sessionId === id ? prev : null));
      deskRef.current.restoreEmployeeSession(id);
      closeRail();
    });
  }, [closeRail]);

  const cancelConfirmation = useMemo(() => cancelConfirmationText(t), [t]);
  const inspectorVerification = useMemo(
    () => ({ cardHash: form.result?.cardHash, policyGeneration: form.result?.policyGeneration }),
    [form.result?.cardHash, form.result?.policyGeneration],
  );
  const stableHistorySessions = desk.historySessions.length > 0 ? desk.historySessions : EMPTY_HISTORY_SESSIONS;

  const lastUserPrompt = [...(detail?.steps ?? [])].reverse().find((step) => step.role === 'user')?.content;
  const aggregatedError = desk.active ? (desk.linkStatus ? null : desk.error) : (autoGrant.autoGrantFailedKeys.length > 0
      ? t('workbench.approval.autoGrantPartialFailed')
      : terminalNotice ?? sessionCtl.error ?? sessionCtl.actionError ?? detail?.errorMessage ?? null);
  const aggregatedRetry = autoGrant.autoGrantFailedKeys.length > 0
    ? autoGrant.retryAutoGrant
    : detail?.errorMessage && lastUserPrompt
      ? () => handleRetry(lastUserPrompt)
      : undefined;

  // 技术错误串对普通用户不可执行：模型路由缺失时给出去配置的路径，
  // 原串降为次要信息（仍保留给排障，后端文案不动）。
  const errorKind = classifyWorkbenchError(aggregatedError);
  const errorTitle = errorKind === 'no_model_route' ? t('workbench.error.noModelTitle') : undefined;
  const errorDescription = errorKind === 'no_model_route' && aggregatedError
    ? workbenchNoModelErrorDescription(t, aggregatedError)
    : undefined;

  const sessionTitlesById = useMemo<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const item of sessionCtl.sessions) {
      if (item.title?.trim()) {
        map[item.sessionId] = item.title.trim();
      }
    }
    if (detail?.sessionId && detail.title?.trim()) {
      map[detail.sessionId] = detail.title.trim();
    }
    return map;
  }, [sessionCtl.sessions, detail?.sessionId, detail?.title]);

  const handleJumpToSessionStep = useCallback(
    (targetSessionId: string, stepSeq: number) => {
      setCrossSearchOpen(false);
      setPendingJumpStep({ sessionId: targetSessionId, stepSeq });
      if (targetSessionId !== sessionId) {
        handleRestore(targetSessionId);
      }
    },
    [handleRestore, sessionId],
  );

  const handleUserMessageForked = useCallback(
    (forkedSessionId: string) => {
      sessionCtl.reloadSessions();
      handleRestore(forkedSessionId);
    },
    [handleRestore, sessionCtl],
  );

  const { sessionsUnknown, sessionCount, activeCount } = workbenchSessionCounts(sessionCtl, t('workbench.session.countUnknown'));
  const rail = (
    <WorkbenchSessionRail
      sessions={sessionCtl.sessions}
      state={sessionCtl.sessionsState}
      error={sessionCtl.sessionsError}
      initialError={sessionsUnknown}
      activeId={sessionId}
      onNew={handleNew}
      onStarter={handleStarter}
      onRestore={handleRestore}
      onReload={sessionCtl.reloadSessions}
      total={sessionCtl.sessionsTotal}
      hasMore={sessionCtl.hasMoreSessions}
      loadingMore={sessionCtl.loadingMoreSessions}
      onLoadMore={sessionCtl.loadMoreSessions}
      employees={desk.employees}
      employeeDeskStatus={desk.showListStatus ? desk.deskStatus : undefined}
      hasMoreEmployees={desk.showListStatus && desk.hasMoreEmployees}
      onLoadMoreEmployees={handleLoadMoreEmployees}
      onRetryEmployees={handleRefreshDesk}
      activeEmployeeId={desk.draft?.employeeId ?? null}
      onSelectEmployee={handleSelectEmployee}
      historySessions={stableHistorySessions}
      historyState={desk.historyState}
      historyPaging={desk.historyPaging}
      onRetryHistory={handleRetryHistory}
      onRestoreSession={handleRestoreEmployeeSession}
      onOpenMemory={setMemoryEmployee}
      onOpenDiscover={handleOpenDiscover}
      onToggleFavorite={handleRefreshDesk}
      onOpenCrossSessionSearch={handleOpenCrossSearch}
      pageTitle={!isMobile ? t('workbench.page.title') : undefined}
      sessionCount={!isMobile ? sessionCount : undefined}
      activeCount={!isMobile ? activeCount : undefined}
      showHeaderNew={!isMobile && sessionCount !== 0}
    />
  );

  const subPeek = useSubSessionPeek();
  const closeSubPeekRef = useRef(subPeek.closePeek);
  closeSubPeekRef.current = subPeek.closePeek;
  useEffect(() => {
    closeSubPeekRef.current();
  }, [sessionId]);
  const activeGoal = useActiveSustainedGoal(desk.draft?.employeeId ?? null);

  const inspector = (
    <WorkbenchInspector
      detail={detail}
      verification={inspectorVerification}
      onSelectSession={handleRestore}
      onPeekSubSession={subPeek.openPeek}
    />
  );

  const center = (
    <WorkbenchCenter
      detail={detail}
      detailError={desk.active ? null : sessionCtl.detailError}
      detailRetrying={sessionCtl.detailRetrying}
      onRetryDetail={sessionCtl.retryDetail}
      sessionId={sessionId}
      newConversationEpoch={newConversationEpoch}
      live={isLive}
      running={running}
      sending={desk.active ? desk.starting : sessionCtl.startingChat}
      actingKey={autoGrant.actingKey}
      sessionAutoGrant={autoGrant.sessionAutoGrant}
      onDisableAutoGrant={autoGrant.disableAutoGrant}
      hideError={Boolean(aggregatedError)}
      starterPrompt={starter.prompt}
      starterCadence={starter.cadence}
      seedToken={starter.token}
      onSend={handleSend}
      onDraftChange={desk.onDraftChange}
      onCancel={handleCancel}
      cancelConfirmation={cancelConfirmation}
      onDecide={autoGrant.handleDecide}
      onRetry={handleRetry}
      employeeDraft={desk.draft}
      employeeLinkStatus={desk.linkStatus}
      employeeAccessBusy={desk.active && desk.busy}
      employeeLinkMessage={desk.linkStatus ? desk.error : null}
      onRetryEmployeeLink={handleRefreshDesk}
      onExitEmployee={handleExitEmployee}
      onSelectSession={handleSelectSessionWithPrompt}
      onSessionsChanged={sessionCtl.reloadSessions}
      onAskUserAnswered={sessionCtl.retryDetail}
      messageQueueProps={sessionId && !terminal ? messageQueue.panelProps : null}
      projectId={resolvedProjectId}
      folderId={activeFolderId}
      onOpenInspector={handleOpenInspector}
      inspectorOpen={inspectorOpen}
      onToggleInspector={handleToggleInspectorFromCenter}
      splitCompareActive={Boolean(secondarySessionId)}
      onToggleSplitCompare={!isMobile ? tabsCtl.toggleSplitCompare : undefined}
      pendingJumpStepSeq={
        pendingJumpStep && detail?.sessionId === pendingJumpStep.sessionId
          ? pendingJumpStep.stepSeq
          : null
      }
      onJumpStepConsumed={handleJumpStepConsumed}
      onUserMessageForked={handleUserMessageForked}
      reconnectReason={reconnectReason}
      hasUnread={hasUnread}
      lastSyncedAt={lastSyncedAt}
      streamStatus={
        sessionId && !terminal && !(sessionCtl.detailError && !detail)
          ? streamStatus
          : null
      }
      onReconnectStream={sessionCtl.retryDetail}
    />
  );

  // 高度跟随布局分配的可用空间，包括顶栏、通知横幅和移动浏览器栏的变化。
  return (
    <div
      className="wb-ux-page wb2-page v4-page cxwb-zen-page"
      data-theme={resolvedTheme}
    >
      <PageCanvas testId="workbench-page">
        {!desk.active && sessionCtl.historyTruncated ? historyTruncatedNotice(t) : null}
        <div className="wb-ux-page-strip"><DesktopAgentStrip /></div>
        <OptionalWidgetBoundary>
          <AutoResumeRecoveryBanner
            onSelectSession={handleRestore}
            onResumed={() => {
              sessionCtl.reloadSessions();
            }}
            style={{ marginBottom: 'var(--space-xs)' }}
          />
        </OptionalWidgetBoundary>
        <WorkbenchShell
          compactHeader
          isMobile={isMobile}
          newConversation={!desk.active && !sessionId && !detail}
          railOpen={railOpen}
          inspectorOpen={inspectorOpen}
          inspectorTarget={inspectorOpen && Boolean(sessionId || detail)}
          rail={rail}
          center={
            <WorkbenchSplitComparePane
              primaryContent={center}
              secondarySessionId={secondarySessionId}
              availableSessions={splitAvailableSessions}
              onSelectSecondarySession={handleSelectSecondarySession}
              onPromoteSecondaryToPrimary={handlePromoteSecondaryToPrimary}
              onCloseSplit={handleCloseSplit}
              primarySessionId={sessionId}
            />
          }
          inspector={inspector}
          tabStrip={<WorkbenchTabStrip controller={tabsCtl} allowSplitCompare={!isMobile} hideWhenSingle />}
          error={aggregatedError}
          errorTitle={errorTitle}
          errorDescription={errorDescription}
          onRetry={aggregatedRetry}
          fallback={
            !desk.active &&
            !terminal &&
            !(sessionCtl.detailError && !detail) &&
            streamStatus === 'polling' &&
            !(sessionId && detail && running && !terminal)
          }
          working={running}
          streamStatus={sessionId && !terminal && !(sessionCtl.detailError && !detail) ? streamStatus : null}
          sessionCount={sessionCount}
          livePaneSessionIds={sessionCtl.sessions.map((item) => item.sessionId)}
          activeCount={activeCount}
          contextTitle={detail?.title?.trim() || null}
          inspectorRequest={inspectorRequest}
          pendingApprovals={pendingApprovalsCount}
          onNewTask={handleNew}
          onOpenRail={openRail}
          onCloseRail={closeRail}
          onToggleInspector={toggleInspector}
          onCloseInspector={closeInspector}
        />
      </PageCanvas>
      <EmployeeDraftGuard {...desk.guardProps} />
      {memoryEmployee !== null ? (
        <Suspense fallback={null}>
          <EmployeeMemoryDrawer
            employee={memoryEmployee}
            open
            onClose={handleCloseMemory}
          />
        </Suspense>
      ) : null}
      {directoryOpen ? (
        <Suspense fallback={null}>
          <EmployeeDirectoryDrawer
            open
            onClose={handleCloseDirectory}
            onChanged={handleRefreshDesk}
          />
        </Suspense>
      ) : null}
      {crossSearchOpen ? (
        <Suspense fallback={null}>
          <CrossSessionSearchModal
            open={crossSearchOpen}
            onClose={handleCloseCrossSearch}
            activeSessionId={sessionId}
            sessionTitlesById={sessionTitlesById}
            onJumpToSessionStep={handleJumpToSessionStep}
          />
        </Suspense>
      ) : null}
      {subPeek.open ? (
        <Suspense fallback={null}>
          <SubSessionPeekSteerDrawer
            open
            onClose={subPeek.closePeek}
            subSession={subPeek.subSession}
            loading={subPeek.loading}
            error={subPeek.error}
            onRefresh={subPeek.refreshPeek}
            onSteer={subPeek.steerPeek}
            onCancel={subPeek.cancelPeek}
            onOpenFullSession={(sid) => {
              subPeek.closePeek();
              handleRestore(sid);
            }}
          />
        </Suspense>
      ) : null}
      {activeGoal.goal ? (
        <OptionalWidgetBoundary>
          <Suspense fallback={null}>
            <GoalIslandPill
              goal={activeGoal.goal}
              placement="top-center"
              onPause={activeGoal.pauseGoal}
              onResume={activeGoal.resumeGoal}
              onStop={activeGoal.stopGoal}
              onOpenDetail={() => {
                void navigate('/employee-goals');
              }}
            />
          </Suspense>
        </OptionalWidgetBoundary>
      ) : null}
    </div>
  );
}

/**
 * 驾驶舱是 /workbench 的视图状态（P1.5 不新增一级路由）。拆成独立壳层后，
 * 聊天主组件的所有 Hook 仍无条件执行，避免条件 Hook 与函数体超长。
 */
export default function WorkbenchPage() {
  const [searchParams] = useSearchParams();
  if (searchParams.get('view') === 'cockpit') {
    return (
      <Suspense fallback={<PageFallback />}>
        <CockpitPage />
      </Suspense>
    );
  }
  return <WorkbenchChatPage />;
}
