// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1560 > 900、LivePresenceDrawerInner@L524 函数体 1097 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 工作台实时在场详情抽屉（按需懒加载）。
 *
 * - 展示执行器 / 数字员工 / 活跃会话与待审批 3 栏摘要 KPI；
 * - 分栏展示数字员工实时在场与一键进入对话（支持按需展开单员工 `GET /api/presence/employees/:id` 详情）、
 *   待审批/活跃会话直达列表、以及我绑定的个人节点在线状态；
 * - 当后端返回 `degraded=true` 时温和提示降级段；内置中英双语自适应与浅/深色主题令牌兼容。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  Alert,
  Avatar,
  Button,
  Drawer,
  Empty,
  Segmented,
  Spin,
  Tag,
  Typography,
  theme,
} from 'antd';
import {
  ArrowRightOutlined,
  CheckCircleOutlined,
  CloudServerOutlined,
  DesktopOutlined,
  DownOutlined,
  InboxOutlined,
  LaptopOutlined,
  MessageOutlined,
  ReloadOutlined,
  RightOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useNavigate, type NavigateFunction } from 'react-router-dom';
import {
  fetchPresenceEmployeeDetail,
  type EmployeePresenceCounts,
  type EmployeePresenceState,
  type PresenceActiveSession,
  type PresenceEmployeeDetail,
  type PresenceEmployeeItem,
  type PresenceOverview,
  type PresencePersonalNode,
} from '../../api/presence';
import { useIsMobile } from '../../hooks/useIsMobile';
import { employeeWorkbenchHash } from '../../routes/workbench-employee-link';

const { Text } = Typography;

export interface LivePresenceDrawerProps {
  open: boolean;
  onClose: () => void;
  overview: PresenceOverview | null;
  employeeCounts: EmployeePresenceCounts;
  pollError: boolean;
  refreshing: boolean;
  onManualRefresh: () => void;
  onOpenEmployeeChat?: (employee: PresenceEmployeeItem) => void;
  onOpenSession?: (session: PresenceActiveSession) => void;
}

type DrawerSectionFilter = 'all' | 'employees' | 'sessions' | 'nodes';

interface DrawerCopyBundle {
  loadingLabel: string;
  retry: string;
  waitingLabel: string;
  runningLabel: string;
  onDutyLabel: string;
  idleLabel: string;
  offlineLabel: string;
  drawerTitle: string;
  updatedAt: (rel: string) => string;
  heartbeatHint: (sec: number) => string;
  refresh: string;
  openInbox: string;
  degradedTitle: string;
  degradedDesc: (sections: string) => string;
  staleBannerTitle: string;
  staleBannerDesc: string;
  kpiExecutors: string;
  kpiExecutorsSub: (busy: number, offline: number) => string;
  kpiEmployees: string;
  kpiEmployeesSub: (idle: number, offline: number) => string;
  kpiSessions: string;
  kpiSessionsSub: (approvals: number) => string;
  tabAll: string;
  tabEmployees: string;
  tabSessions: string;
  tabNodes: string;
  sectionEmployeesTitle: string;
  sectionSessionsTitle: string;
  sectionNodesTitle: string;
  emptyEmployees: string;
  emptySessions: string;
  emptyNodes: string;
  enterChat: string;
  details: string;
  collapseDetails: string;
  boundNodeOnline: string;
  boundNodeOffline: string;
  waitingApprovalsCount: (n: number) => string;
  activeSessionsCount: (n: number) => string;
  lastActive: (rel: string) => string;
  detailLoadError: string;
  detailDegraded: string;
  detailRunningSessions: string;
  detailPendingDecisions: string;
  detailDutyCharters: string;
  detailDutyRunning: string;
  detailLastDuty: string;
  detailBoundNodes: string;
  detailActiveSessions: string;
  detailNoBoundNodes: string;
  detailNoSessions: string;
  sessionGoApproval: string;
  sessionGoChat: string;
  sessionStatusWaitingApproval: string;
  sessionStatusWaitingInput: string;
  sessionStatusRunning: string;
  sessionStatusPending: string;
  nodePersonal: string;
  nodeShared: string;
  nodeSourceNode: string;
  nodeSourceBinding: string;
  nodeOnline: string;
  nodeBusy: (tasks: number) => string;
  nodeOffline: string;
  nodeHeartbeat: (rel: string) => string;
  nodeNoHeartbeat: string;
  executorPoolLine: (online: number, total: number, busy: number, offline: number) => string;
  justNow: string;
  minsAgo: (n: number) => string;
  hoursAgo: (n: number) => string;
  daysAgo: (n: number) => string;
  sectionCodeLabels: Record<string, string>;
}

const DRAWER_COPY: Record<'zh' | 'en', DrawerCopyBundle> = {
  zh: {
    loadingLabel: '正在同步实时在场态势…',
    retry: '重试',
    waitingLabel: '待审批',
    runningLabel: '运行中',
    onDutyLabel: '值守',
    idleLabel: '空闲',
    offlineLabel: '离线',
    drawerTitle: '实时在场态势',
    updatedAt: (rel) => `检查于 ${rel}`,
    heartbeatHint: (sec) => `心跳存活阈值 ${sec}s`,
    refresh: '刷新',
    openInbox: '待办收件箱',
    degradedTitle: '部分实时数据已温和降级展示',
    degradedDesc: (sections) => `以下辅助数据段暂不可用：${sections}。其余在线计数与直达入口仍可正常使用。`,
    staleBannerTitle: '后台静默刷新遇到临时波动',
    staleBannerDesc: '当前保留最近一次成功获取的在场快照，可点击右上角刷新重试。',
    kpiExecutors: '执行器在线态势',
    kpiExecutorsSub: (busy, offline) => `繁忙 ${busy} · 离线 ${offline}`,
    kpiEmployees: '数字员工在场',
    kpiEmployeesSub: (idle, offline) => `空闲 ${idle} · 离线 ${offline}`,
    kpiSessions: '活跃会话与待审批',
    kpiSessionsSub: (approvals) => `待审批单 ${approvals}`,
    tabAll: '全部分栏',
    tabEmployees: '数字员工',
    tabSessions: '待审批 / 会话',
    tabNodes: '个人节点',
    sectionEmployeesTitle: '数字员工实时在场',
    sectionSessionsTitle: '待审批与活跃会话直达',
    sectionNodesTitle: '我绑定的个人节点与执行器',
    emptyEmployees: '暂无已授权的可见数字员工',
    emptySessions: '当前没有运行中或待审批会话',
    emptyNodes: '暂未绑定个人节点或执行器',
    enterChat: '进入对话',
    details: '详情',
    collapseDetails: '收起',
    boundNodeOnline: '专属节点在线',
    boundNodeOffline: '专属节点离线',
    waitingApprovalsCount: (n) => `待审批 ${n}`,
    activeSessionsCount: (n) => `活跃会话 ${n}`,
    lastActive: (rel) => `最近活动 ${rel}`,
    detailLoadError: '员工实时详情拉取失败',
    detailDegraded: '该员工部分详情数据降级展示',
    detailRunningSessions: '运行中会话',
    detailPendingDecisions: '待人工裁决',
    detailDutyCharters: '启用值守策略',
    detailDutyRunning: '运行中巡检',
    detailLastDuty: '最近巡检',
    detailBoundNodes: '关联设备 / 节点',
    detailActiveSessions: '可见活跃会话',
    detailNoBoundNodes: '未限定专属节点',
    detailNoSessions: '当前无活跃会话',
    sessionGoApproval: '前往审批',
    sessionGoChat: '直达会话',
    sessionStatusWaitingApproval: '待审批',
    sessionStatusWaitingInput: '等待输入',
    sessionStatusRunning: '运行中',
    sessionStatusPending: '排队中',
    nodePersonal: '个人节点',
    nodeShared: '共享节点',
    nodeSourceNode: '节点注册',
    nodeSourceBinding: '执行器绑定',
    nodeOnline: '在线',
    nodeBusy: (tasks) => (tasks > 0 ? `繁忙 · ${tasks} 任务` : '繁忙'),
    nodeOffline: '离线',
    nodeHeartbeat: (rel) => `心跳 ${rel}`,
    nodeNoHeartbeat: '尚无心跳',
    executorPoolLine: (online, total, busy, offline) =>
      `执行器池：在线 ${online} / 总计 ${total} · 繁忙 ${busy} · 离线 ${offline}`,
    justNow: '刚刚',
    minsAgo: (n) => `${n} 分钟前`,
    hoursAgo: (n) => `${n} 小时前`,
    daysAgo: (n) => `${n} 天前`,
    sectionCodeLabels: {
      executors: '执行器池',
      personal_nodes: '个人节点',
      executor_bindings: '执行器绑定',
      employees: '数字员工',
      employee_threads: '员工线程',
      employee_grants: '员工授权',
      active_sessions: '活跃会话',
      approvals: '待审批计数',
      duty: '值守巡检',
      decisions: '待人工裁决',
    },
  },
  en: {
    loadingLabel: 'Syncing live presence…',
    retry: 'Retry',
    waitingLabel: 'Awaiting',
    runningLabel: 'Running',
    onDutyLabel: 'On duty',
    idleLabel: 'Idle',
    offlineLabel: 'Offline',
    drawerTitle: 'Live Presence',
    updatedAt: (rel) => `Checked ${rel}`,
    heartbeatHint: (sec) => `Heartbeat window ${sec}s`,
    refresh: 'Refresh',
    openInbox: 'Inbox',
    degradedTitle: 'Some live presence sections are temporarily degraded',
    degradedDesc: (sections) =>
      `Unavailable auxiliary sections: ${sections}. Other live counters and quick jumps remain operational.`,
    staleBannerTitle: 'Background refresh encountered a temporary issue',
    staleBannerDesc: 'Showing the last successful snapshot. Click Refresh above to retry immediately.',
    kpiExecutors: 'Executors Online',
    kpiExecutorsSub: (busy, offline) => `${busy} busy · ${offline} offline`,
    kpiEmployees: 'Digital Employees',
    kpiEmployeesSub: (idle, offline) => `${idle} idle · ${offline} offline`,
    kpiSessions: 'Active & Approvals',
    kpiSessionsSub: (approvals) => `${approvals} pending approvals`,
    tabAll: 'Overview',
    tabEmployees: 'Employees',
    tabSessions: 'Approvals & Sessions',
    tabNodes: 'Personal Nodes',
    sectionEmployeesTitle: 'Digital Employees Live Status',
    sectionSessionsTitle: 'Pending Approvals & Active Sessions',
    sectionNodesTitle: 'My Bound Nodes & Executors',
    emptyEmployees: 'No authorized digital employees visible',
    emptySessions: 'No running or pending-approval sessions right now',
    emptyNodes: 'No personal nodes or bound executors yet',
    enterChat: 'Chat',
    details: 'Details',
    collapseDetails: 'Hide',
    boundNodeOnline: 'Bound node online',
    boundNodeOffline: 'Bound node offline',
    waitingApprovalsCount: (n) => `${n} awaiting approval`,
    activeSessionsCount: (n) => `${n} active`,
    lastActive: (rel) => `Active ${rel}`,
    detailLoadError: 'Failed to load employee presence details',
    detailDegraded: 'Some detail sections for this employee are degraded',
    detailRunningSessions: 'Running',
    detailPendingDecisions: 'Decisions',
    detailDutyCharters: 'Duty charters',
    detailDutyRunning: 'Active patrols',
    detailLastDuty: 'Last patrol',
    detailBoundNodes: 'Bound Devices / Nodes',
    detailActiveSessions: 'Visible Active Sessions',
    detailNoBoundNodes: 'No dedicated nodes bound',
    detailNoSessions: 'No active sessions',
    sessionGoApproval: 'Review',
    sessionGoChat: 'Open',
    sessionStatusWaitingApproval: 'Awaiting approval',
    sessionStatusWaitingInput: 'Waiting input',
    sessionStatusRunning: 'Running',
    sessionStatusPending: 'Queued',
    nodePersonal: 'Personal',
    nodeShared: 'Shared',
    nodeSourceNode: 'Node',
    nodeSourceBinding: 'Executor binding',
    nodeOnline: 'Online',
    nodeBusy: (tasks) => (tasks > 0 ? `Busy · ${tasks} running` : 'Busy'),
    nodeOffline: 'Offline',
    nodeHeartbeat: (rel) => `Heartbeat ${rel}`,
    nodeNoHeartbeat: 'No heartbeat',
    executorPoolLine: (online, total, busy, offline) =>
      `Executor pool: ${online} / ${total} online · ${busy} busy · ${offline} offline`,
    justNow: 'just now',
    minsAgo: (n) => `${n}m ago`,
    hoursAgo: (n) => `${n}h ago`,
    daysAgo: (n) => `${n}d ago`,
    sectionCodeLabels: {
      executors: 'Executors',
      personal_nodes: 'Personal nodes',
      executor_bindings: 'Executor bindings',
      employees: 'Employees',
      employee_threads: 'Employee threads',
      employee_grants: 'Employee grants',
      active_sessions: 'Active sessions',
      approvals: 'Approvals',
      duty: 'Duty patrols',
      decisions: 'Human decisions',
    },
  },
};

function formatRelativeClock(iso: string | null | undefined, copy: DrawerCopyBundle): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffMs = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return copy.justNow;
  if (mins < 60) return copy.minsAgo(mins);
  const hours = Math.floor(mins / 60);
  if (hours < 24) return copy.hoursAgo(hours);
  return copy.daysAgo(Math.floor(hours / 24));
}

function formatDegradedSections(sections: readonly string[], copy: DrawerCopyBundle): string {
  if (sections.length === 0) return '—';
  return sections
    .map((code) => copy.sectionCodeLabels[code] ?? code)
    .join(' / ');
}

function isApprovalSession(session: PresenceActiveSession): boolean {
  return session.pendingApprovalCount > 0 || session.waitingKind === 'approval';
}

function sessionDisplayTitle(session: PresenceActiveSession): string {
  const trimmed = session.title?.trim();
  if (trimmed) return trimmed;
  const kind = session.kind?.trim();
  const shortId = session.sessionId.slice(0, 8);
  return kind ? `${kind} · ${shortId}` : shortId;
}

function sessionStateMeta(
  session: PresenceActiveSession,
  copy: DrawerCopyBundle,
  tokens: { warning: string; primary: string; textTertiary: string },
): { label: string; color: string; pulse: boolean } {
  if (isApprovalSession(session)) {
    return {
      label: copy.sessionStatusWaitingApproval,
      color: tokens.warning,
      pulse: true,
    };
  }
  if (session.status === 'waiting_input') {
    return {
      label: copy.sessionStatusWaitingInput,
      color: tokens.warning,
      pulse: false,
    };
  }
  if (session.status === 'running') {
    return {
      label: copy.sessionStatusRunning,
      color: tokens.primary,
      pulse: false,
    };
  }
  if (session.status === 'pending') {
    return {
      label: copy.sessionStatusPending,
      color: tokens.primary,
      pulse: false,
    };
  }
  return {
    label: session.status,
    color: tokens.textTertiary,
    pulse: false,
  };
}

function employeeStateVisual(
  state: EmployeePresenceState,
  copy: DrawerCopyBundle,
  tokens: {
    warning: string;
    warningBg: string;
    warningBorder: string;
    warningText: string;
    primary: string;
    infoBg: string;
    infoBorder: string;
    success: string;
    successBg: string;
    successBorder: string;
    fillAlter: string;
    borderSecondary: string;
    textSecondary: string;
    textTertiary: string;
  },
): {
  label: string;
  dotColor: string;
  textColor: string;
  bgColor: string;
  borderColor: string;
  pulse: boolean;
} {
  switch (state) {
    case 'waiting_approval':
      return {
        label: copy.waitingLabel,
        dotColor: tokens.warning,
        textColor: tokens.warningText,
        bgColor: tokens.warningBg,
        borderColor: tokens.warningBorder,
        pulse: true,
      };
    case 'busy':
      return {
        label: copy.runningLabel,
        dotColor: tokens.primary,
        textColor: tokens.primary,
        bgColor: tokens.infoBg,
        borderColor: tokens.infoBorder,
        pulse: false,
      };
    case 'on_duty':
      return {
        label: copy.onDutyLabel,
        dotColor: tokens.success,
        textColor: tokens.success,
        bgColor: tokens.successBg,
        borderColor: tokens.successBorder,
        pulse: false,
      };
    case 'idle':
      return {
        label: copy.idleLabel,
        dotColor: tokens.textSecondary,
        textColor: tokens.textSecondary,
        bgColor: tokens.fillAlter,
        borderColor: tokens.borderSecondary,
        pulse: false,
      };
    case 'offline':
    default:
      return {
        label: copy.offlineLabel,
        dotColor: tokens.textTertiary,
        textColor: tokens.textTertiary,
        bgColor: tokens.fillAlter,
        borderColor: tokens.borderSecondary,
        pulse: false,
      };
  }
}

function StatusDot({
  color,
  pulse = false,
  size = 7,
  muted = false,
}: {
  color: string;
  pulse?: boolean;
  size?: number;
  muted?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={pulse ? 'acf-live-presence-pulse-warn' : undefined}
      style={{
        position: 'relative',
        display: 'inline-block',
        width: size,
        height: size,
        flex: '0 0 auto',
        borderRadius: '50%',
        backgroundColor: color,
        opacity: muted ? 0.45 : 1,
        ['--acf-presence-pulse-color' as string]: color,
      }}
    />
  );
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { name?: unknown; code?: unknown };
  return record.name === 'AbortError' || record.name === 'CanceledError' || record.code === 'ERR_CANCELED';
}

interface EmployeeDetailCacheEntry {
  status: 'loading' | 'ready' | 'error';
  data?: PresenceEmployeeDetail;
}

interface InnerProps extends LivePresenceDrawerProps {
  navigate: NavigateFunction | null;
}

function LivePresenceDrawerInner({
  open,
  onClose,
  overview,
  employeeCounts,
  pollError,
  refreshing,
  onManualRefresh,
  onOpenEmployeeChat,
  onOpenSession,
  navigate,
}: InnerProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const isMobile = useIsMobile();

  const lang: 'zh' | 'en' = (i18n.resolvedLanguage || i18n.language || 'zh')
    .toLowerCase()
    .startsWith('en')
    ? 'en'
    : 'zh';
  const copy = DRAWER_COPY[lang];

  const [sectionFilter, setSectionFilter] = useState<DrawerSectionFilter>('all');
  const [expandedEmployeeId, setExpandedEmployeeId] = useState<string | null>(null);
  const [detailCache, setDetailCache] = useState<Record<string, EmployeeDetailCacheEntry>>({});

  const detailAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      detailAbortRef.current?.abort();
    };
  }, []);

  const loadEmployeeDetail = useCallback(async (employeeId: string) => {
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;

    setDetailCache((prev) => ({
      ...prev,
      [employeeId]: { status: 'loading', data: prev[employeeId]?.data },
    }));

    try {
      const detail = await fetchPresenceEmployeeDetail(employeeId, {
        signal: controller.signal,
        silent: true,
      });
      if (!mountedRef.current || controller.signal.aborted) return;
      setDetailCache((prev) => ({
        ...prev,
        [employeeId]: { status: 'ready', data: detail },
      }));
    } catch (error: unknown) {
      if (!mountedRef.current || controller.signal.aborted || isAbortError(error)) return;
      setDetailCache((prev) => ({
        ...prev,
        [employeeId]: { status: 'error', data: prev[employeeId]?.data },
      }));
    }
  }, []);

  const handleToggleEmployeeDetail = useCallback(
    (employeeId: string) => {
      if (expandedEmployeeId === employeeId) {
        setExpandedEmployeeId(null);
        return;
      }
      setExpandedEmployeeId(employeeId);
      void loadEmployeeDetail(employeeId);
    },
    [expandedEmployeeId, loadEmployeeDetail],
  );

  const handleManualRefresh = useCallback(() => {
    onManualRefresh();
    if (expandedEmployeeId) {
      void loadEmployeeDetail(expandedEmployeeId);
    }
  }, [expandedEmployeeId, loadEmployeeDetail, onManualRefresh]);

  const handleClose = useCallback(() => {
    setExpandedEmployeeId(null);
    onClose();
  }, [onClose]);

  const handleOpenEmployeeChat = useCallback(
    (employee: PresenceEmployeeItem) => {
      onClose();
      if (onOpenEmployeeChat) {
        onOpenEmployeeChat(employee);
        return;
      }
      const hash = employeeWorkbenchHash(employee.employeeId);
      if (navigate) {
        void navigate({ pathname: '/workbench', search: '', hash });
      } else if (typeof window !== 'undefined') {
        window.location.assign(`/workbench${hash}`);
      }
    },
    [navigate, onClose, onOpenEmployeeChat],
  );

  const handleOpenSession = useCallback(
    (session: PresenceActiveSession) => {
      onClose();
      if (onOpenSession) {
        onOpenSession(session);
        return;
      }
      const search = `?session=${encodeURIComponent(session.sessionId)}`;
      if (navigate) {
        const alreadyOnWorkbench =
          typeof window !== 'undefined' && window.location.pathname === '/workbench';
        void navigate({ pathname: '/workbench', search, hash: '' });
        if (alreadyOnWorkbench && typeof window !== 'undefined') {
          // useWorkbenchSession 通过 popstate 监听 URL session 切换，这里温和通知同步
          requestAnimationFrame(() => {
            window.dispatchEvent(new PopStateEvent('popstate'));
          });
        }
      } else if (typeof window !== 'undefined') {
        window.location.assign(`/workbench${search}`);
      }
    },
    [navigate, onClose, onOpenSession],
  );

  const handleOpenInbox = useCallback(() => {
    onClose();
    if (navigate) {
      void navigate('/inbox');
    } else if (typeof window !== 'undefined') {
      window.location.assign('/inbox');
    }
  }, [navigate, onClose]);

  const sortedSessions = useMemo(() => {
    const items = overview?.activeSessions ?? [];
    return [...items].sort((a, b) => {
      const aApproval = isApprovalSession(a) ? 0 : 1;
      const bApproval = isApprovalSession(b) ? 0 : 1;
      if (aApproval !== bApproval) return aApproval - bApproval;
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });
  }, [overview?.activeSessions]);

  const totalPendingApprovals = useMemo(
    () =>
      sortedSessions.reduce(
        (sum, s) => sum + Math.max(s.pendingApprovalCount, s.waitingKind === 'approval' ? 1 : 0),
        0,
      ),
    [sortedSessions],
  );

  const personalNodes = overview?.executors?.personalNodes ?? [];
  const executorSummary = overview?.executors;

  const semanticTokens = useMemo(
    () => ({
      warning: token.colorWarning,
      warningBg: token.colorWarningBg,
      warningBorder: token.colorWarningBorder,
      warningText: token.colorWarningText,
      primary: token.colorPrimary,
      infoBg: token.colorInfoBg,
      infoBorder: token.colorInfoBorder,
      success: token.colorSuccess,
      successBg: token.colorSuccessBg,
      successBorder: token.colorSuccessBorder,
      fillAlter: token.colorFillAlter,
      borderSecondary: token.colorBorderSecondary,
      textSecondary: token.colorTextSecondary,
      textTertiary: token.colorTextTertiary,
    }),
    [token],
  );

  const sectionCardStyle: CSSProperties = {
    border: `1px solid ${token.colorBorderSecondary}`,
    borderRadius: token.borderRadiusLG,
    backgroundColor: `var(--cx-surface, ${token.colorBgContainer})`,
    overflow: 'hidden',
  };

  const sectionHeadStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '10px 14px',
    borderBottom: `1px solid ${token.colorBorderSecondary}`,
    backgroundColor: `var(--cx-surface-2, ${token.colorFillAlter})`,
  };

  // ── 员工详情内联展开面板（消费 GET /api/presence/employees/:id） ──────
  const renderEmployeeInlineDetail = (employeeId: string) => {
    const entry = detailCache[employeeId];
    if (!entry || (entry.status === 'loading' && !entry.data)) {
      return (
        <div
          style={{
            padding: '12px 14px',
            borderTop: `1px dashed ${token.colorBorderSecondary}`,
            backgroundColor: `var(--cx-surface-2, ${token.colorFillAlter})`,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 12,
            color: token.colorTextTertiary,
          }}
        >
          <Spin size="small" />
          <span>{copy.loadingLabel}</span>
        </div>
      );
    }

    if (entry.status === 'error' && !entry.data) {
      return (
        <div
          style={{
            padding: '10px 14px',
            borderTop: `1px dashed ${token.colorBorderSecondary}`,
            backgroundColor: `var(--cx-surface-2, ${token.colorFillAlter})`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            fontSize: 12,
          }}
        >
          <span style={{ color: token.colorTextSecondary }}>{copy.detailLoadError}</span>
          <Button
            size="small"
            type="link"
            onClick={() => void loadEmployeeDetail(employeeId)}
          >
            {copy.retry}
          </Button>
        </div>
      );
    }

    const detail = entry.data;
    if (!detail) return null;

    return (
      <div
        data-testid={`live-presence-employee-detail-${employeeId}`}
        style={{
          padding: '12px 14px',
          borderTop: `1px dashed ${token.colorBorderSecondary}`,
          backgroundColor: `var(--cx-surface-2, ${token.colorFillAlter})`,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        {detail.degraded ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11.5,
              color: token.colorWarningText,
            }}
          >
            <WarningOutlined />
            <span>
              {copy.detailDegraded}
              {detail.degradedSections.length > 0
                ? ` (${formatDegradedSections(detail.degradedSections, copy)})`
                : ''}
            </span>
          </div>
        ) : null}

        {/* 繁忙度与值守指标 */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(4, minmax(0, 1fr))',
            gap: 8,
          }}
        >
          <div
            style={{
              padding: '6px 8px',
              borderRadius: token.borderRadiusSM,
              backgroundColor: `var(--cx-surface, ${token.colorBgContainer})`,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <div style={{ fontSize: 11, color: token.colorTextTertiary }}>
              {copy.detailRunningSessions}
            </div>
            <div style={{ fontSize: 15, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
              {detail.runningSessionCount}
            </div>
          </div>
          <div
            style={{
              padding: '6px 8px',
              borderRadius: token.borderRadiusSM,
              backgroundColor: `var(--cx-surface, ${token.colorBgContainer})`,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <div style={{ fontSize: 11, color: token.colorTextTertiary }}>
              {copy.detailPendingDecisions}
            </div>
            <div
              style={{
                fontSize: 15,
                fontWeight: 600,
                fontVariantNumeric: 'tabular-nums',
                color: detail.pendingDecisionCount > 0 ? token.colorWarningText : token.colorText,
              }}
            >
              {detail.pendingDecisionCount}
            </div>
          </div>
          <div
            style={{
              padding: '6px 8px',
              borderRadius: token.borderRadiusSM,
              backgroundColor: `var(--cx-surface, ${token.colorBgContainer})`,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <div style={{ fontSize: 11, color: token.colorTextTertiary }}>
              {copy.detailDutyCharters}
            </div>
            <div style={{ fontSize: 15, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
              {detail.duty.enabledCharterCount}
              {detail.duty.runningDutyCount > 0 ? (
                <span style={{ fontSize: 11, fontWeight: 500, color: token.colorSuccess, marginLeft: 4 }}>
                  ({copy.detailDutyRunning} {detail.duty.runningDutyCount})
                </span>
              ) : null}
            </div>
          </div>
          <div
            style={{
              padding: '6px 8px',
              borderRadius: token.borderRadiusSM,
              backgroundColor: `var(--cx-surface, ${token.colorBgContainer})`,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <div style={{ fontSize: 11, color: token.colorTextTertiary }}>
              {copy.detailLastDuty}
            </div>
            <div style={{ fontSize: 12.5, fontWeight: 500, marginTop: 2 }}>
              {formatRelativeClock(detail.duty.lastDutyRunAt, copy)}
            </div>
          </div>
        </div>

        {/* 绑定节点 */}
        <div>
          <div style={{ fontSize: 11.5, fontWeight: 600, color: token.colorTextSecondary, marginBottom: 6 }}>
            {copy.detailBoundNodes} ({detail.boundNodes.length})
          </div>
          {detail.boundNodes.length === 0 ? (
            <div style={{ fontSize: 12, color: token.colorTextTertiary }}>{copy.detailNoBoundNodes}</div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {detail.boundNodes.map((node) => (
                <span
                  key={node.id}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '3px 8px',
                    borderRadius: token.borderRadiusSM,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    backgroundColor: `var(--cx-surface, ${token.colorBgContainer})`,
                    fontSize: 12,
                  }}
                >
                  <StatusDot
                    color={
                      node.online
                        ? node.busy
                          ? token.colorPrimary
                          : token.colorSuccess
                        : token.colorTextQuaternary
                    }
                    size={6}
                  />
                  <span>{node.name?.trim() || node.deviceFingerprint.slice(0, 12)}</span>
                  <span style={{ fontSize: 11, color: token.colorTextTertiary }}>
                    {node.online
                      ? node.busy
                        ? copy.nodeBusy(node.runningTaskCount)
                        : copy.nodeOnline
                      : copy.nodeOffline}
                  </span>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* 该员工活跃会话 */}
        {detail.activeSessions.length > 0 ? (
          <div>
            <div style={{ fontSize: 11.5, fontWeight: 600, color: token.colorTextSecondary, marginBottom: 6 }}>
              {copy.detailActiveSessions} ({detail.activeSessions.length})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {detail.activeSessions.slice(0, 5).map((sess) => {
                const meta = sessionStateMeta(sess, copy, {
                  warning: token.colorWarning,
                  primary: token.colorPrimary,
                  textTertiary: token.colorTextTertiary,
                });
                return (
                  <div
                    key={sess.sessionId}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '5px 8px',
                      borderRadius: token.borderRadiusSM,
                      backgroundColor: `var(--cx-surface, ${token.colorBgContainer})`,
                      border: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      <StatusDot color={meta.color} pulse={meta.pulse} size={6} />
                      <Text ellipsis style={{ fontSize: 12, maxWidth: 260 }}>
                        {sessionDisplayTitle(sess)}
                      </Text>
                      <span style={{ fontSize: 11, color: token.colorTextTertiary, whiteSpace: 'nowrap' }}>
                        {meta.label}
                      </span>
                    </div>
                    <Button
                      size="small"
                      type="link"
                      style={{ paddingInline: 4, height: 'auto', fontSize: 12 }}
                      onClick={() => handleOpenSession(sess)}
                    >
                      {isApprovalSession(sess) ? copy.sessionGoApproval : copy.sessionGoChat}
                    </Button>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  // ── 分栏 1：数字员工 ──────────────────────────────────────────────────
  const renderEmployeesSection = () => {
    const employees = overview?.employees ?? [];
    return (
      <section style={sectionCardStyle} data-testid="live-presence-employees-section">
        <div style={sectionHeadStyle}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 13 }}>
            <RobotOutlined style={{ color: token.colorPrimary }} />
            <span>{copy.sectionEmployeesTitle}</span>
            <span style={{ fontSize: 12, fontWeight: 500, color: token.colorTextTertiary }}>
              ({employees.length})
            </span>
          </span>
          <span style={{ fontSize: 11.5, color: token.colorTextTertiary, fontVariantNumeric: 'tabular-nums' }}>
            {copy.waitingLabel} {employeeCounts.waitingApproval} · {copy.runningLabel} {employeeCounts.busy} · {copy.onDutyLabel} {employeeCounts.onDuty}
          </span>
        </div>

        {employees.length === 0 ? (
          <div style={{ padding: '20px 14px' }}>
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.emptyEmployees} />
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {employees.map((emp, idx) => {
              const visual = employeeStateVisual(emp.state, copy, semanticTokens);
              const isExpanded = expandedEmployeeId === emp.employeeId;
              const initials = emp.name.trim().slice(0, 1).toUpperCase() || 'E';

              return (
                <div
                  key={emp.employeeId}
                  data-testid={`live-presence-employee-row-${emp.employeeId}`}
                  style={{
                    borderTop: idx === 0 ? 'none' : `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '10px 14px',
                      flexWrap: isMobile ? 'wrap' : 'nowrap',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: '1 1 auto' }}>
                      <div style={{ position: 'relative', flex: '0 0 auto' }}>
                        <Avatar
                          size={34}
                          src={emp.avatar || undefined}
                          style={{
                            backgroundColor: visual.bgColor,
                            color: visual.textColor,
                            border: `1px solid ${visual.borderColor}`,
                            fontWeight: 600,
                            fontSize: 13,
                          }}
                        >
                          {initials}
                        </Avatar>
                        <span
                          style={{
                            position: 'absolute',
                            right: -1,
                            bottom: -1,
                            display: 'inline-flex',
                            padding: 2,
                            borderRadius: '50%',
                            backgroundColor: `var(--cx-surface, ${token.colorBgContainer})`,
                          }}
                        >
                          <StatusDot color={visual.dotColor} pulse={visual.pulse} size={7} />
                        </span>
                      </div>

                      <div style={{ minWidth: 0, flex: '1 1 auto' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <Text strong ellipsis style={{ fontSize: 13, maxWidth: 180 }}>
                            {emp.name}
                          </Text>
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '1px 7px',
                              borderRadius: 999,
                              fontSize: 11,
                              fontWeight: 600,
                              color: visual.textColor,
                              backgroundColor: visual.bgColor,
                              border: `1px solid ${visual.borderColor}`,
                              lineHeight: 1.5,
                            }}
                          >
                            {visual.label}
                          </span>
                          {emp.title ? (
                            <Text type="secondary" ellipsis style={{ fontSize: 12, maxWidth: 160 }}>
                              {emp.title}
                            </Text>
                          ) : null}
                        </div>

                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            flexWrap: 'wrap',
                            gap: '4px 10px',
                            marginTop: 3,
                            fontSize: 11.5,
                            color: token.colorTextTertiary,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {emp.waitingApprovalCount > 0 ? (
                            <span style={{ color: token.colorWarningText, fontWeight: 600 }}>
                              {copy.waitingApprovalsCount(emp.waitingApprovalCount)}
                            </span>
                          ) : null}
                          {emp.activeSessionCount > 0 ? (
                            <span style={{ color: token.colorPrimary }}>
                              {copy.activeSessionsCount(emp.activeSessionCount)}
                            </span>
                          ) : null}
                          {emp.boundNodeOnline !== null ? (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                color: emp.boundNodeOnline
                                  ? token.colorSuccess
                                  : token.colorTextTertiary,
                              }}
                            >
                              <LaptopOutlined style={{ fontSize: 11 }} />
                              {emp.boundNodeOnline ? copy.boundNodeOnline : copy.boundNodeOffline}
                            </span>
                          ) : null}
                          {emp.lastActivityAt ? (
                            <span>{copy.lastActive(formatRelativeClock(emp.lastActivityAt, copy))}</span>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '0 0 auto' }}>
                      <Button
                        size="small"
                        type="text"
                        icon={isExpanded ? <DownOutlined style={{ fontSize: 10 }} /> : <RightOutlined style={{ fontSize: 10 }} />}
                        onClick={() => handleToggleEmployeeDetail(emp.employeeId)}
                        aria-expanded={isExpanded}
                        style={{ color: token.colorTextSecondary, fontSize: 12 }}
                      >
                        {isExpanded ? copy.collapseDetails : copy.details}
                      </Button>
                      <Button
                        size="small"
                        type="primary"
                        ghost
                        icon={<MessageOutlined />}
                        data-testid={`live-presence-chat-${emp.employeeId}`}
                        onClick={() => handleOpenEmployeeChat(emp)}
                      >
                        {copy.enterChat}
                      </Button>
                    </div>
                  </div>

                  {isExpanded ? renderEmployeeInlineDetail(emp.employeeId) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>
    );
  };

  // ── 分栏 2：待审批 / 活跃会话直达 ─────────────────────────────────────
  const renderSessionsSection = () => (
    <section style={sectionCardStyle} data-testid="live-presence-sessions-section">
      <div style={sectionHeadStyle}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 13 }}>
          <SafetyCertificateOutlined
            style={{ color: totalPendingApprovals > 0 ? token.colorWarning : token.colorPrimary }}
          />
          <span>{copy.sectionSessionsTitle}</span>
          <span style={{ fontSize: 12, fontWeight: 500, color: token.colorTextTertiary }}>
            ({sortedSessions.length})
          </span>
        </span>
        {totalPendingApprovals > 0 ? (
          <Button
            size="small"
            type="link"
            icon={<InboxOutlined />}
            onClick={handleOpenInbox}
            style={{ paddingInline: 4, height: 'auto', fontSize: 12 }}
          >
            {copy.openInbox}
          </Button>
        ) : null}
      </div>

      {sortedSessions.length === 0 ? (
        <div style={{ padding: '20px 14px' }}>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.emptySessions} />
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {sortedSessions.map((session, idx) => {
            const needsApproval = isApprovalSession(session);
            const meta = sessionStateMeta(session, copy, {
              warning: token.colorWarning,
              primary: token.colorPrimary,
              textTertiary: token.colorTextTertiary,
            });

            return (
              <div
                key={session.sessionId}
                data-testid={`live-presence-session-row-${session.sessionId}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '10px 14px',
                  borderTop: idx === 0 ? 'none' : `1px solid ${token.colorBorderSecondary}`,
                  borderLeft: needsApproval ? `3px solid ${token.colorWarning}` : '3px solid transparent',
                  backgroundColor: needsApproval ? token.colorWarningBg : 'transparent',
                }}
              >
                <div style={{ minWidth: 0, flex: '1 1 auto' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <StatusDot color={meta.color} pulse={meta.pulse} size={7} />
                    <Text strong ellipsis style={{ fontSize: 12.5, maxWidth: 220 }}>
                      {sessionDisplayTitle(session)}
                    </Text>
                    <Tag
                      color={needsApproval ? 'warning' : 'processing'}
                      style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px' }}
                    >
                      {needsApproval && session.pendingApprovalCount > 0
                        ? copy.waitingApprovalsCount(session.pendingApprovalCount)
                        : meta.label}
                    </Tag>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '2px 8px',
                      marginTop: 3,
                      fontSize: 11.5,
                      color: token.colorTextSecondary,
                    }}
                  >
                    {session.employeeName ? (
                      <span>{session.employeeName}</span>
                    ) : null}
                    {session.waitingFor ? (
                      <Text
                        type="secondary"
                        ellipsis
                        style={{ fontSize: 11.5, maxWidth: 220 }}
                      >
                        {session.waitingFor}
                      </Text>
                    ) : null}
                    <span style={{ color: token.colorTextTertiary }}>
                      {formatRelativeClock(session.updatedAt, copy)}
                    </span>
                  </div>
                </div>

                <Button
                  size="small"
                  type={needsApproval ? 'primary' : 'default'}
                  icon={<ArrowRightOutlined />}
                  iconPlacement="end"
                  onClick={() => handleOpenSession(session)}
                  style={{ flex: '0 0 auto' }}
                >
                  {needsApproval ? copy.sessionGoApproval : copy.sessionGoChat}
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );

  // ── 分栏 3：我绑定的个人节点与执行器 ──────────────────────────────────
  const renderNodesSection = () => (
    <section style={sectionCardStyle} data-testid="live-presence-nodes-section">
      <div style={sectionHeadStyle}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 13 }}>
          <DesktopOutlined style={{ color: token.colorSuccess }} />
          <span>{copy.sectionNodesTitle}</span>
          <span style={{ fontSize: 12, fontWeight: 500, color: token.colorTextTertiary }}>
            ({personalNodes.length})
          </span>
        </span>
      </div>

      {executorSummary ? (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '8px 14px',
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
            fontSize: 12,
            color: token.colorTextSecondary,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <CloudServerOutlined style={{ color: token.colorTextTertiary }} />
          <span>
            {copy.executorPoolLine(
              executorSummary.online,
              executorSummary.total,
              executorSummary.busy,
              executorSummary.offline,
            )}
          </span>
        </div>
      ) : null}

      {personalNodes.length === 0 ? (
        <div style={{ padding: '20px 14px' }}>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.emptyNodes} />
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {personalNodes.map((node: PresencePersonalNode, idx: number) => {
            const dotColor = node.online
              ? node.busy
                ? token.colorPrimary
                : token.colorSuccess
              : token.colorTextQuaternary;
            const statusText = node.online
              ? node.busy
                ? copy.nodeBusy(node.runningTaskCount)
                : copy.nodeOnline
              : copy.nodeOffline;
            const statusTagColor = node.online ? (node.busy ? 'processing' : 'success') : 'default';
            const displayName = node.name?.trim() || node.deviceFingerprint.slice(0, 14);

            return (
              <div
                key={node.id}
                data-testid={`live-presence-node-row-${node.id}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '10px 14px',
                  borderTop: idx === 0 ? 'none' : `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                <div style={{ minWidth: 0, flex: '1 1 auto' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <StatusDot color={dotColor} size={7} />
                    <Text strong ellipsis style={{ fontSize: 12.5, maxWidth: 180 }}>
                      {displayName}
                    </Text>
                    <Tag style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px' }}>
                      {node.capabilityProfile === 'personal' ? copy.nodePersonal : copy.nodeShared}
                    </Tag>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '2px 8px',
                      marginTop: 3,
                      fontSize: 11.5,
                      color: token.colorTextTertiary,
                    }}
                  >
                    <span>
                      {node.source === 'node' ? copy.nodeSourceNode : copy.nodeSourceBinding}
                    </span>
                    {node.clientVersion ? <span>v{node.clientVersion}</span> : null}
                    <span>
                      {node.lastHeartbeatAt
                        ? copy.nodeHeartbeat(formatRelativeClock(node.lastHeartbeatAt, copy))
                        : copy.nodeNoHeartbeat}
                    </span>
                  </div>
                </div>

                <Tag color={statusTagColor} style={{ marginInlineEnd: 0, flex: '0 0 auto' }}>
                  {statusText}
                </Tag>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );

  // ── 抽屉主体 ──────────────────────────────────────────────────────────
  return (
    <Drawer
      open={open}
      onClose={handleClose}
      size={isMobile ? '100%' : 720}
      destroyOnHidden
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <StatusDot
            color={
              employeeCounts.waitingApproval > 0
                ? token.colorWarning
                : (executorSummary?.online ?? 0) > 0
                  ? token.colorSuccess
                  : token.colorTextTertiary
            }
            pulse={employeeCounts.waitingApproval > 0}
            size={8}
          />
          <span style={{ fontWeight: 600 }}>{copy.drawerTitle}</span>
          {overview?.checkedAt ? (
            <span
              style={{
                fontSize: 12,
                fontWeight: 400,
                color: token.colorTextTertiary,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {copy.updatedAt(formatRelativeClock(overview.checkedAt, copy))}
            </span>
          ) : null}
          {executorSummary?.heartbeatThresholdSeconds ? (
            <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>
              {copy.heartbeatHint(executorSummary.heartbeatThresholdSeconds)}
            </Tag>
          ) : null}
        </div>
      }
      extra={
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Button
            size="small"
            icon={<ReloadOutlined spin={refreshing} />}
            onClick={handleManualRefresh}
            data-testid="live-presence-refresh"
          >
            {copy.refresh}
          </Button>
        </div>
      }
      styles={{
        body: {
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          padding: isMobile ? 12 : 16,
          backgroundColor: `var(--cx-canvas, ${token.colorBgLayout})`,
        },
      }}
    >
      {/* 温和降级提示 */}
      {overview?.degraded ? (
        <Alert
          type="warning"
          showIcon
          data-testid="live-presence-degraded-alert"
          title={copy.degradedTitle}
          description={copy.degradedDesc(
            formatDegradedSections(overview.degradedSections ?? [], copy),
          )}
        />
      ) : null}

      {/* 后台刷新波动时的温和过期提示 */}
      {pollError && overview ? (
        <Alert
          type="info"
          showIcon
          title={copy.staleBannerTitle}
          description={copy.staleBannerDesc}
        />
      ) : null}

      {/* 顶部 3 栏摘要 KPI */}
      {overview && executorSummary ? (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : 'repeat(3, minmax(0, 1fr))',
            gap: 10,
          }}
        >
          <div
            style={{
              padding: '10px 12px',
              borderRadius: token.borderRadiusLG,
              border: `1px solid ${token.colorBorderSecondary}`,
              backgroundColor: `var(--cx-surface, ${token.colorBgContainer})`,
            }}
          >
            <div style={{ fontSize: 12, color: token.colorTextSecondary, display: 'flex', alignItems: 'center', gap: 6 }}>
              <CheckCircleOutlined style={{ color: token.colorSuccess }} />
              <span>{copy.kpiExecutors}</span>
            </div>
            <div style={{ fontSize: 20, fontWeight: 600, marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
              {executorSummary.online}
              <span style={{ fontSize: 13, fontWeight: 400, color: token.colorTextTertiary }}>
                {' '}/ {executorSummary.total}
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: token.colorTextTertiary, marginTop: 2 }}>
              {copy.kpiExecutorsSub(executorSummary.busy, executorSummary.offline)}
            </div>
          </div>

          <div
            style={{
              padding: '10px 12px',
              borderRadius: token.borderRadiusLG,
              border: `1px solid ${token.colorBorderSecondary}`,
              backgroundColor: `var(--cx-surface, ${token.colorBgContainer})`,
            }}
          >
            <div style={{ fontSize: 12, color: token.colorTextSecondary, display: 'flex', alignItems: 'center', gap: 6 }}>
              <RobotOutlined style={{ color: token.colorPrimary }} />
              <span>{copy.kpiEmployees}</span>
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                gap: 8,
                marginTop: 4,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <span
                style={{
                  fontSize: 20,
                  fontWeight: 600,
                  color: employeeCounts.waitingApproval > 0 ? token.colorWarningText : token.colorText,
                }}
              >
                {employeeCounts.total}
              </span>
              <span style={{ fontSize: 11.5, color: token.colorTextSecondary }}>
                {copy.waitingLabel} {employeeCounts.waitingApproval} · {copy.runningLabel} {employeeCounts.busy} · {copy.onDutyLabel} {employeeCounts.onDuty}
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: token.colorTextTertiary, marginTop: 2 }}>
              {copy.kpiEmployeesSub(employeeCounts.idle, employeeCounts.offline)}
            </div>
          </div>

          <div
            style={{
              padding: '10px 12px',
              borderRadius: token.borderRadiusLG,
              border: `1px solid ${token.colorBorderSecondary}`,
              backgroundColor: `var(--cx-surface, ${token.colorBgContainer})`,
            }}
          >
            <div style={{ fontSize: 12, color: token.colorTextSecondary, display: 'flex', alignItems: 'center', gap: 6 }}>
              <SafetyCertificateOutlined
                style={{ color: totalPendingApprovals > 0 ? token.colorWarning : token.colorPrimary }}
              />
              <span>{copy.kpiSessions}</span>
            </div>
            <div style={{ fontSize: 20, fontWeight: 600, marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
              {sortedSessions.length}
            </div>
            <div
              style={{
                fontSize: 11.5,
                marginTop: 2,
                color: totalPendingApprovals > 0 ? token.colorWarningText : token.colorTextTertiary,
                fontWeight: totalPendingApprovals > 0 ? 600 : 400,
              }}
            >
              {copy.kpiSessionsSub(totalPendingApprovals)}
            </div>
          </div>
        </div>
      ) : null}

      {/* 分栏视图切换 */}
      <Segmented<DrawerSectionFilter>
        block={isMobile}
        value={sectionFilter}
        onChange={setSectionFilter}
        options={[
          { label: copy.tabAll, value: 'all' },
          { label: `${copy.tabEmployees} (${employeeCounts.total})`, value: 'employees' },
          { label: `${copy.tabSessions} (${sortedSessions.length})`, value: 'sessions' },
          { label: `${copy.tabNodes} (${personalNodes.length})`, value: 'nodes' },
        ]}
      />

      {/* 分栏展示区 */}
      {sectionFilter === 'all' ? (
        <>
          {renderEmployeesSection()}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : 'repeat(2, minmax(0, 1fr))',
              gap: 12,
              alignItems: 'start',
            }}
          >
            {renderSessionsSection()}
            {renderNodesSection()}
          </div>
        </>
      ) : null}
      {sectionFilter === 'employees' ? renderEmployeesSection() : null}
      {sectionFilter === 'sessions' ? renderSessionsSection() : null}
      {sectionFilter === 'nodes' ? renderNodesSection() : null}
    </Drawer>
  );
}

function LivePresenceDrawerRouterBridge({
  children,
}: {
  children: (navigate: NavigateFunction) => ReactNode;
}) {
  const navigate = useNavigate();
  return <>{children(navigate)}</>;
}

export default function LivePresenceDrawer(props: LivePresenceDrawerProps) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return (
      <LivePresenceDrawerRouterBridge>
        {(navigate) => <LivePresenceDrawerInner {...props} navigate={navigate} />}
      </LivePresenceDrawerRouterBridge>
    );
  }
  return <LivePresenceDrawerInner {...props} navigate={null} />;
}

export { LivePresenceDrawer };
