import { useState, useMemo, useRef, useEffect, type CSSProperties } from 'react';
import {
  Table, Typography, Tag, Button, Input, Select, Space,
  Empty, Modal, notification, Tooltip, Alert, theme, Checkbox,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
// MODAL-01：命令式 Modal.* 从 utils/modal 取（吃暗色主题 + i18n locale）；<Modal> JSX 仍用 antd。
import { Modal as confirmModal } from '../utils/modal';
import { SearchOutlined, FilterOutlined, PlusCircleOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { type Executor } from '../api/executors';
import { useExecutorsList, useExecutorGroups, useExecutorRuntimeConfig, useExecutorsMineList } from '../api/queries';
// MOBILE-CARD-01：≤768px 强制卡片视图（表格在 375px 不可用，见组件注释）
import { useIsMobile } from '../hooks/useIsMobile';
// R30：<1440 收掉分组/资源两列（1024 首屏保住心跳与操作），<1024 再压名称列下限。
import { useListTableCompact, useListTableNarrow } from './task-list/useListTableCompact';
import { client } from '../api/client';
// 时间展示统一走共享 formatDateTime（locale 跟随 i18n 而非浏览器，见 utils/timeFormat）
import { formatDateTime } from '../utils/timeFormat';
import { useAuthStore } from '../store/auth';
import PageHeader from '../components/PageHeader';
import StateError from '../components/StateError';
// UI-08：首屏数据未达时以骨架形态替代裸 spinner / 误报空态（见下方视图分支）
import PageSkeleton from '../components/PageSkeleton';
// UI-07：视图切换 / 分组聚合条 / 卡片视图 / 批量操作条 / 实时状态
import ViewToggle, { readViewMode, writeViewMode, type ExecutorViewMode } from '../components/executor/ViewToggle';
import { buildExecutorListColumns } from './executors/list-columns-r30';
import GroupFilterBar from '../components/executor/GroupFilterBar';
import ExecutorCardGrid from '../components/executor/ExecutorCardGrid';
import BatchActionBar from '../components/executor/BatchActionBar';
// B-13：卡片快捷按钮直达批量 confirm 流程（与批量操作条同一公共实现）
import { confirmBatchReloadConfig, confirmBatchRotateToken, type BatchSummary } from '../components/executor/batchActions';
import { useExecutorLive } from '../hooks/useExecutorLive';
// P2-5：心跳三档着色与"长期离线"横幅阈值的共享口径（与后端判死同源）
import {
  HEARTBEAT_TIMEOUT_FALLBACK_MS,
  LONG_OFFLINE_BANNER_MS,
  isHeartbeatStale,
} from '../utils/executorLiveness';
import { LiveStatusPulse, AnimatedMetricNumber, type LiveStatusTone } from '../components/ux';
// P1-ERRCODE：client 拦截器 reject 的是 err.response?.data || err（errorCode 在
// 顶层，.response 已剥掉）。复用 sops 的顶层码读取，避免再次读不存在的嵌套路径。
import { extractApiErrorCode } from './sops/sop-deeplink';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../i18n';
// 资源域 V5 词汇：cx-list-page / cx-toolbar / cx-stat-grid 由 console-lists-v5.css
// 提供，本切片只补「资源指标条 / 摘要头 / 命令块」这几处通用层表达不了的细节。
import '../styles/resource-pages-v5.css';
// 本切片新增文案走运行时注册（不改 lead 独占的 locales/zh.ts|en.ts）

type TFunc = import('i18next').TFunction;

/**
 * 安装命令失败文案：顶层 errorCode 决定「配置缺失」还是通用服务指引。
 * client 拦截器还会挂 `__status`（HTTP 状态），但它只表达传输层结果，
 * 不改变按业务码分流的结论——保留该字段的存在，不再拿它当 errorCode 来源。
 */
export function installCmdFailureContent(err: unknown, t: TFunc): string {
  const errorCode = extractApiErrorCode(err);
  return errorCode === 'EXECUTOR_INSTALL_CMD_NOT_CONFIGURED'
    ? t('execList.installCmdFail.notConfigured')
    : t('execList.installCmdFail.content');
}

// F-15（DEEP_REVIEW 0ef3bbe）：心跳语义色走 antd token（双主题自适应）。

/**
 * ARCH-32：派发模式判定——缺省视为 push（与后端 selectLeastLoaded /
 * resolveExecutorTransport 的「未知 → push」同口径，旧快照兼容）。
 */
function dispatchModeOf(ex: Executor): 'push' | 'pull' {
  return ex.dispatchMode === 'pull' ? 'pull' : 'push';
}

/**
 * DIAG-OFFLINE：离线原因的读面。后端 DTO 当前枚举只有 manual/stale_timeout；
 * no_heartbeat_409 是**预留兼容位**，只有后端真的下发该值时才出现在筛选选项里。
 * null/undefined 一律落 unknown——在线行与旧版执行器未上报共用该语义，
 * 文案刻意写成「在线/未知」并在 tooltip 解释，不把它误报成「一定在线」。
 */
export type DiagOfflineReason = Executor['offlineReason'] | 'no_heartbeat_409';
export type OfflineReasonFilterValue =
  | 'manual'
  | 'stale_timeout'
  | 'no_heartbeat_409'
  | 'unknown'
  | undefined;
type OfflineReasonValue = Exclude<DiagOfflineReason, null | undefined> | 'unknown';
type OfflineReasonTone = 'blue' | 'red' | 'orange' | 'default';

export function normalizeOfflineReason(reason: DiagOfflineReason): OfflineReasonValue {
  return reason ?? 'unknown';
}

export function diagnoseOfflineReason(reason: DiagOfflineReason): {
  badgeKey: string;
  actionKey: string;
  tone: OfflineReasonTone;
} {
  switch (normalizeOfflineReason(reason)) {
    case 'manual':
      return { badgeKey: 'diagoffline.badge.manual', actionKey: 'diagoffline.action.manual', tone: 'blue' };
    case 'stale_timeout':
      return { badgeKey: 'diagoffline.badge.stale_timeout', actionKey: 'diagoffline.action.stale_timeout', tone: 'red' };
    case 'no_heartbeat_409':
      return { badgeKey: 'diagoffline.badge.no_heartbeat_409', actionKey: 'diagoffline.action.no_heartbeat_409', tone: 'orange' };
    default:
      return { badgeKey: 'diagoffline.badge.unknown', actionKey: 'diagoffline.action.unknown', tone: 'default' };
  }
}

export function matchesOfflineReasonFilter(
  reason: DiagOfflineReason,
  filter: OfflineReasonFilterValue,
): boolean {
  if (!filter) return true;
  if (filter === 'unknown') return reason == null;
  return reason === filter;
}

export interface OfflineReasonDiagnosisProps {
  t: TFunc;
  status?: string;
  reason?: DiagOfflineReason;
  lastHeartbeat?: string | null;
  consecutiveHeartbeatMisses?: number | null;
}

/** 状态列里的原因徽标 + 离线行的诊断动作；纯展示组件便于组件级单测独立渲染。 */
export function OfflineReasonDiagnosis({
  t,
  status,
  reason,
  lastHeartbeat,
  consecutiveHeartbeatMisses,
}: OfflineReasonDiagnosisProps) {
  const info = diagnoseOfflineReason(reason);
  const reasonKey = normalizeOfflineReason(reason);
  const lastHeartbeatText = lastHeartbeat && Number.isFinite(Date.parse(lastHeartbeat))
    ? formatDateTime(lastHeartbeat)
    : t('diagoffline.detail.unknown');
  const missesText = typeof consecutiveHeartbeatMisses === 'number' && Number.isFinite(consecutiveHeartbeatMisses)
    ? String(consecutiveHeartbeatMisses)
    : t('diagoffline.detail.unknown');

  return (
    <Space orientation="vertical" size={0} data-testid="diagoffline">
      <Tooltip title={reasonKey === 'unknown' ? t('diagoffline.badge.unknown.tip') : undefined}>
        <Tag color={info.tone} style={{ marginInlineEnd: 0 }}>{t(info.badgeKey)}</Tag>
      </Tooltip>
      {status === 'offline' && (
        <>
          <Typography.Text type="secondary" style={{ fontSize: 11 }}>
            {t('diagoffline.detail.lastHeartbeat')}: {lastHeartbeatText}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 11 }}>
            {t('diagoffline.detail.misses')}: {missesText}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 11 }}>
            {t('diagoffline.detail.action')}: {t(info.actionKey)}
          </Typography.Text>
        </>
      )}
    </Space>
  );
}

const OFFLINE_ERROR_REASONS = new Set<string>(['stale_timeout', 'no_heartbeat_409']);
const pickTone = (active: boolean, tone: LiveStatusTone): LiveStatusTone => (active ? tone : 'idle');
const pickValueClass = (active: boolean, mod: string): string => (active ? `cx-stat-value ${mod}` : 'cx-stat-value');

function isExecutorDegraded(ex: Executor, heartbeatTimeoutMs: number): boolean {
  if (ex.status !== 'online') return false;
  const hbMs = Date.parse(String(ex.lastHeartbeat));
  if (Number.isFinite(hbMs) && isHeartbeatStale(hbMs, Date.now(), heartbeatTimeoutMs)) return true;
  return Number(ex.deadLetterCount) > 0 || ex.versionCompliant === false;
}

function enhanceExecutorStatusColumns(columns: ColumnsType<Executor>, t: TFunc, heartbeatTimeoutMs: number): ColumnsType<Executor> {
  return columns.map((col) => {
    if (col.key !== 'status') return col;
    return {
      ...col,
      render: (v: string, r: Executor) => {
        const isOnline = v === 'online';
        const pulseStatus: LiveStatusTone = isOnline
          ? (isExecutorDegraded(r, heartbeatTimeoutMs) ? 'warning' : 'online')
          : pickTone(OFFLINE_ERROR_REASONS.has(String(r.offlineReason)), 'error');
        const hasDeadLetters = Number(r.deadLetterCount) > 0;
        return (
          <Space orientation="vertical" size={0}>
            <LiveStatusPulse status={pulseStatus} animate={isOnline} size="sm" label={isOnline ? t('execList.status.online') : t('execList.status.offline')} testId={`executor-status-pulse-${r.id}`} />
            <OfflineReasonDiagnosis t={t} status={v} reason={r.offlineReason} lastHeartbeat={r.lastHeartbeat} consecutiveHeartbeatMisses={r.consecutiveHeartbeatMisses} />
            {hasDeadLetters && <Tooltip title={t('execList.deadLetterTooltip')}><Tag color="orange" style={{ marginInlineEnd: 0 }}>{t('execList.deadLetter', { count: r.deadLetterCount })}</Tag></Tooltip>}
            {r.dispatchMode === 'pull' && <Tooltip title={t('execList.pullModeTooltip')}><Tag color="purple" style={{ marginInlineEnd: 0 }}>{t('execList.pullMode')}</Tag></Tooltip>}
            {r.versionCompliant === false && <Tooltip title={t('execList.versionDriftTooltip')}><Tag color="volcano" style={{ marginInlineEnd: 0 }}>{t('execList.versionDrift')}</Tag></Tooltip>}
          </Space>
        );
      },
    };
  });
}

function ExecutorSummaryStrip({
  t, total, onlineCount, offlineCount, degradedCount, runningTasks, statusFilter, onToggleStatus,
}: {
  t: TFunc; total: number; onlineCount: number; offlineCount: number; degradedCount: number; runningTasks: number;
  statusFilter: string | undefined; onToggleStatus: (next: 'online' | 'offline') => void;
}) {
  const tiles = [
    { id: 'online', filter: 'online' as const, label: t('dashboard.kpi.onlineExecutors'), value: onlineCount, suffix: ` / ${total}`, tone: pickTone(onlineCount > 0, 'online'), animate: onlineCount > 0, valueClass: 'cx-stat-value cx-stat-value--accent', invert: false },
    { id: 'offline', filter: 'offline' as const, label: t('execDetail.failure.executorOffline'), value: offlineCount, suffix: undefined, tone: pickTone(offlineCount > 0, 'error'), animate: false, valueClass: pickValueClass(offlineCount > 0, 'cx-stat-value--danger'), invert: true },
    { id: 'degraded', filter: undefined, label: t('activation.quota.status.warn'), value: degradedCount, suffix: undefined, tone: pickTone(degradedCount > 0, 'warning'), animate: degradedCount > 0, valueClass: pickValueClass(degradedCount > 0, 'cx-stat-value--warn'), invert: true },
    { id: 'running', filter: undefined, label: t('resPg.execDetail.summary.running'), value: runningTasks, suffix: undefined, tone: pickTone(runningTasks > 0, 'running'), animate: runningTasks > 0, valueClass: 'cx-stat-value', invert: false },
  ];
  return (
    <div className="cx-stat-grid" data-testid="executor-kpi-grid">
      {tiles.map((tile, idx) => {
        const active = tile.filter === statusFilter && tile.filter !== undefined;
        const style: CSSProperties & { '--stagger-index': number } = { '--stagger-index': idx };
        if (tile.filter) style.cursor = 'pointer';
        if (active) style.borderColor = 'var(--acf-color-primary)';
        const inner = (
          <>
            <span className="cx-stat-label"><LiveStatusPulse status={tile.tone} animate={tile.animate} size="sm" label={tile.label} testId={`executor-kpi-${tile.id}-pulse`} /></span>
            <span className={tile.valueClass}><AnimatedMetricNumber value={tile.value} suffix={tile.suffix} invertDeltaTone={tile.invert} testId={`executor-kpi-${tile.id}-value`} /></span>
          </>
        );
        if (tile.filter) {
          const targetFilter = tile.filter;
          return <button key={tile.id} type="button" className="cx-stat acf-surface-lift acf-stagger-item" data-testid={`executor-kpi-${tile.id}`} aria-pressed={active} style={style} onClick={() => onToggleStatus(targetFilter)}>{inner}</button>;
        }
        return <div key={tile.id} className="cx-stat acf-surface-lift acf-stagger-item" data-testid={`executor-kpi-${tile.id}`} style={style}>{inner}</div>;
      })}
    </div>
  );
}

export default function ExecutorListPage() {
  const { t } = useTranslation();
  // F-15（DEEP_REVIEW 0ef3bbe）：语义色/填充走 antd token，暗色主题自适应。
  const { token } = theme.useToken();
  const prevStatusMap = useRef<Record<string, string>>({});
  const isFirstLoad = useRef(true);
  const [notifApi, notifContextHolder] = notification.useNotification();

  // FEAT-17: TanStack Query 改造——useRequest(30s 轮询) 换 useExecutorsList
  // （refetchInterval 承担轮询节奏；状态翻转通知改由 useEffect 监听数据变化，
  // 语义与原 onSuccess 回调一致：首轮建基线不通知，之后翻转才弹）。
  // W43-F：「我的设备」开关——仅取当前用户绑定/关联的执行器（后端 lastHeartbeat DESC 稳定排序）。
  const [mineOnly, setMineOnly] = useState(false);
  const { data, isLoading: loading, error, refetch } = useExecutorsList();
  const { data: mineData, isLoading: mineLoading, error: mineError, refetch: refetchMine } = useExecutorsMineList({ enabled: mineOnly });
  const source = mineOnly ? mineData : data;
  const sourceLoading = mineOnly ? mineLoading : loading;
  const sourceError = mineOnly ? mineError : error;
  const sourceRefetch = mineOnly ? refetchMine : refetch;

  useEffect(() => {
    if (!source) return;
    const executors = source;
    if (isFirstLoad.current) {
      executors.forEach((ex) => { prevStatusMap.current[ex.id] = ex.status; });
      isFirstLoad.current = false;
      return;
    }
    executors.forEach((ex) => {
      const prev = prevStatusMap.current[ex.id];
      if (prev !== undefined && prev !== ex.status) {
        if (ex.status === 'online') {
          notifApi.success({
            message: t('execList.notify.online', { name: ex.appName }),
            description: t('execList.notify.onlineDesc', { address: ex.address }),
            placement: 'topRight', duration: 6,
          });
        } else if (ex.status === 'offline') {
          notifApi.warning({
            message: t('execList.notify.offline', { name: ex.appName }),
            description: t('execList.notify.offlineDesc', { address: ex.address }),
            placement: 'topRight', duration: 0,
          });
        }
      }
      prevStatusMap.current[ex.id] = ex.status;
    });
    // 「缺 t」是伪问题：i18next 的 t() 在调用期经模块级 i18n 实例动态解析
    // 当前语言（R8 轮已实证语言切换无需重建回调），把 t 加进依赖会让每次
    // 语言切换都重建 effect 并重放首轮基线（isFirstLoad 已翻 false 后的
    // 重复通知风险）。刻意不列，勿补。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, notifApi]);

  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  // R5 RBAC：install-cmd / executor-shared-token 为 ADMIN-only，普通用户隐藏入口
  const isAdmin = user?.role === 'admin';
  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState<string | undefined>();
  const [groupFilter, setGroupFilter] = useState<string | undefined>();
  // P1-4：按派发模式筛选。此前 dispatchMode 只有一个紫色 Tag、**无筛选**——
  // 用户「一屏全是 pull 设备」时无法一眼确认机队构成，也就无法判断
  // 「地址冲突告警」与自己的拓扑是否矛盾。
  const [modeFilter, setModeFilter] = useState<'push' | 'pull' | undefined>();
  // DIAG-OFFLINE：按离线原因筛选；unknown 命中 null/undefined（旧执行器未上报），
  // no_heartbeat_409 只在后端真下发该值时动态出现，避免死选项。
  const [offlineReasonFilter, setOfflineReasonFilter] = useState<OfflineReasonFilterValue>();
  const [installCmdModal, setInstallCmdModal] = useState(false);
  // UI-07 ①：卡片/表格双视图（localStorage 记忆，读失败回退表格）
  const [viewMode, setViewMode] = useState<ExecutorViewMode>(() => readViewMode(typeof localStorage !== 'undefined' ? localStorage : undefined));
  // MOBILE-CARD-01：移动端强制卡片视图——375px 下 9 列表格横向滚动不可用；
  // 桌面端仍尊重 localStorage 记忆的用户选择。
  const isMobile = useIsMobile();
  const isCompactTable = useListTableCompact();
  const isNarrowTable = useListTableNarrow();
  const effectiveViewMode: ExecutorViewMode = isMobile ? 'card' : viewMode;
  // UI-07 ③：批量选择（两视图共享选中集合）
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>([]);
  // B-13：rotate 成功台结果（明文 token 一次性展示）——从 BatchActionBar 上提：
  // 卡片快捷按钮直达轮换时批量条未必挂载，结果弹窗必须由常驻的本页持有。
  const [tokenResult, setTokenResult] = useState<BatchSummary | null>(null);

  // P3-11（executor lifecycle audit）：分组拉取失败不再让筛选器「静默消失」
  // ——旧实现只解构 data，错误时整个 Select 被移除且无任何提示。错误态原位
  // 给出重试入口。
  const { data: groups, error: groupsError, refetch: refetchGroups, isFetching: groupsFetching } = useExecutorGroups();
  const [installCmd, setInstallCmd] = useState<{ cmd: string } | null>(null);
  const [cmdLoading, setCmdLoading] = useState(false);

  const fetchInstallCmd = async () => {
    setCmdLoading(true);
    try {
      const res = await client.get<{ cmd: string }>('/executors/install-cmd');
      setInstallCmd(res);
      setInstallCmdModal(true);
    } catch (err: unknown) {
      // P1-1（UIAUDIT4）：503 EXECUTOR_INSTALL_CMD_NOT_CONFIGURED 是服务端
      // **配置缺失**（ADMIN_API_URL 环境变量），不是 admin-api 故障——统一
      // 「请检查服务是否正常运行」会把排障方向带偏。按错误码分流文案；
      // 其余错误（网络/5xx）维持原服务检查指引。
      confirmModal.error({
        title: t('execList.installCmdFail.title'),
        content: installCmdFailureContent(err, t),
      });
    } finally {
      setCmdLoading(false);
    }
  };

  // 稳定引用：source 未变时 executors 身份不变，避免下游 useMemo 每渲染失效
  const polledExecutors: Executor[] = useMemo(() => source ?? [], [source]);

  // UI-07 ④：/metrics/stream executors 段覆盖（状态/CPU/内存/任务数 3s 实时；
  // 断线时覆盖层回退轮询快照——list 接口仍是数据源，SSE 只做覆盖加速）
  const { executors, isLive } = useExecutorLive(polledExecutors);

  // P2-5：心跳着色与"长期离线"横幅都改用**后端有效判死阈值**（runtime-config）。
  // 后端 markStaleOffline() 用 heartbeatInterval × multiplier（默认 90s）判死，
  // 而本页此前硬编码 2 分钟/5 分钟，于是后端判死后最长约 3.5 分钟里 UI 仍把
  // 心跳画成绿色「刚刚」。取不到该端点时回退后端默认值（保守方向：只会提前
  // 标黄，绝不把真正离线的节点涂绿）。
  const { data: runtimeConfig } = useExecutorRuntimeConfig();
  const heartbeatTimeoutMs =
    runtimeConfig?.heartbeatTimeoutMs ?? HEARTBEAT_TIMEOUT_FALLBACK_MS;
  // P3-9：GET /executors 硬上限 listLimit 行；全量超过它时，计数/搜索/
  // SSE 覆盖层都只描述子集——必须显式告知，不能把子集说成全量。
  const listTruncated = !!runtimeConfig && runtimeConfig.executorTotal > runtimeConfig.listLimit;

  const hasLongOffline = useMemo(() => executors.some((e) => {
    if (e.status !== 'offline') return false;
    if (!e.lastHeartbeat) return true;
    // 横幅阈值刻意独立于判死阈值（LONG_OFFLINE_BANNER_MS）：它表达的是
    // "值得提醒运维"的产品语义，不是"后端何时判死"。
    return Date.now() - new Date(e.lastHeartbeat).getTime() > LONG_OFFLINE_BANNER_MS;
  }), [executors]);

  const offlineReasonOptions = useMemo<Array<{
    value: Exclude<OfflineReasonFilterValue, undefined>;
    label: string;
  }>>(() => [
    { value: 'manual', label: t('diagoffline.filter.manual') },
    { value: 'stale_timeout', label: t('diagoffline.filter.stale_timeout') },
    ...(executors.some((ex) => normalizeOfflineReason(ex.offlineReason) === 'no_heartbeat_409')
      ? [{ value: 'no_heartbeat_409' as const, label: t('diagoffline.filter.no_heartbeat_409') }]
      : []),
    { value: 'unknown', label: t('diagoffline.filter.unknown') },
  ], [executors, t]);

  const filtered = useMemo(() => executors.filter((ex) => {
    const needle = searchText.toLowerCase();
    const matchSearch = !searchText ||
      ex.appName.toLowerCase().includes(needle) ||
      ex.address.toLowerCase().includes(needle) ||
      (ex.groupName?.toLowerCase().includes(needle) ?? false) ||
      // P1-4：指纹短 ID 可搜——运维收到的外部告警里给的就是指纹短 ID，
      // 能在列表里直接粘上去定位是「告警 → 行」唯一的闭环入口。
      (ex.deviceFingerprint?.toLowerCase().includes(needle) ?? false);
    return matchSearch &&
      (!statusFilter || ex.status === statusFilter) &&
      (!groupFilter || ex.groupName === groupFilter) &&
      (!modeFilter || dispatchModeOf(ex) === modeFilter) &&
      (!offlineReasonFilter || matchesOfflineReasonFilter(ex.offlineReason, offlineReasonFilter));
  }), [executors, searchText, statusFilter, groupFilter, modeFilter, offlineReasonFilter]);

  const hasFilters = !!(searchText || statusFilter || groupFilter || modeFilter || offlineReasonFilter);
  const fleetStats = useMemo(() => {
    let online = 0;
    let degraded = 0;
    let runningTasks = 0;
    for (const ex of executors) {
      if (ex.status === 'online') {
        online += 1;
        if (isExecutorDegraded(ex, heartbeatTimeoutMs)) degraded += 1;
      }
      runningTasks += Math.max(0, ex.runningTaskCount ?? 0);
    }
    return { online, offline: executors.length - online, degraded, runningTasks };
  }, [executors, heartbeatTimeoutMs]);
  const onlineCount = fleetStats.online;
  // P2-3：列表请求失败时数组为空，不能把「加载失败」表达成 0/0 台在线。
  const statsUnknown = !!sourceError;

  // UI-07 ③：选中执行器实体（批量操作条需要 status/appName/address）。
  // P3-3（UI 审计）：选中集合与筛选**解耦修正**——旧实现 selectedExecutors 取自
  // 全量 executors，筛选后看不见的行仍留在选中集合里参与批量操作（批量删除/
  // 轮换会作用于用户当前看不见的机器）。现筛选条件变化时从选中集合剔除被筛掉
  // 的行（ref 持有最新可见 id 集，effect 只随四个筛选条件触发，不随轮询数据
  // 重建）。
  const filteredIdsRef = useRef<Set<string>>(new Set());
  filteredIdsRef.current = new Set(filtered.map((ex) => ex.id));
  useEffect(() => {
    setSelectedRowKeys((prev) => {
      const visible = filteredIdsRef.current;
      const next = prev.filter((kid) => visible.has(kid));
      // 引用不变时不 setState，避免无谓重渲染
      return next.length === prev.length ? prev : next;
    });
  }, [searchText, statusFilter, groupFilter, modeFilter, offlineReasonFilter]);
  const selectedExecutors = useMemo(
    () => executors.filter((ex) => selectedRowKeys.includes(ex.id)),
    [executors, selectedRowKeys],
  );
  const toggleSelect = (id: string, checked: boolean) => {
    setSelectedRowKeys((prev) => (checked ? [...prev, id] : prev.filter((k) => k !== id)));
  };

  const handleViewChange = (mode: ExecutorViewMode) => {
    setViewMode(mode);
    writeViewMode(typeof localStorage !== 'undefined' ? localStorage : undefined, mode);
  };

  const { columns: baseTableColumns, scrollX } = buildExecutorListColumns({
    t,
    token,
    heartbeatTimeoutMs,
    navigate,
    isCompactTable,
    isNarrowTable,
    Diagnosis: OfflineReasonDiagnosis,
  });
  const tableColumns = useMemo(
    () => enhanceExecutorStatusColumns(baseTableColumns, t, heartbeatTimeoutMs),
    [baseTableColumns, t, heartbeatTimeoutMs],
  );

  return (
    <div className="cx-page cx-list-page cx-res-page">
      {notifContextHolder}
      {/* UI-03：页头标准化（原 Typography.Title 区块迁入 PageHeader，安装向导/快速添加进 extra）。
          资源域 V5：页头只留「标题 + 一句话口径 + 主操作」，连接态与视图切换
          下沉到面板工具条——此前它们和筛选器各行一条，页头右侧堆了五个控件。 */}
      <PageHeader
        title={t('execList.title')}
        description={<>{statsUnknown ? t('execList.statsUnknown') : t('execList.onlineSummary', { online: onlineCount, total: executors.length })}</>}
        extra={
          <Space wrap>
            {/* P2-8（UX-AUDIT）：「安装向导」与「快速添加」两套入口此前无差别说明——
                一个是引导式（检测 OS/配网络模式/验证连接），一个是只吐一行命令自行执行。
                用 Tooltip 一句话区分，避免用户在两条路之间凭直觉选错。 */}
            {isAdmin && (
              <Tooltip title={t('execList.installWizard.tip')}>
                <Button onClick={() => navigate('/executors/install')}>{t('execList.installWizard')}</Button>
              </Tooltip>
            )}
            {isAdmin && (
              <Tooltip title={t('execList.quickAdd.tip')}>
                <Button icon={<PlusCircleOutlined />} type="primary" loading={cmdLoading} disabled={cmdLoading} onClick={fetchInstallCmd}>
                  {t('execList.quickAdd')}
                </Button>
              </Tooltip>
            )}
          </Space>
        }
      />
      {!statsUnknown && executors.length > 0 && (
        <ExecutorSummaryStrip
          t={t}
          total={executors.length}
          onlineCount={fleetStats.online}
          offlineCount={fleetStats.offline}
          degradedCount={fleetStats.degraded}
          runningTasks={fleetStats.runningTasks}
          statusFilter={statusFilter}
          onToggleStatus={(next) => setStatusFilter((prev) => (prev === next ? undefined : next))}
        />
      )}
      {hasLongOffline && (
        <Alert
          type="warning"
          showIcon
          title={t('execList.online.alert')}
          // 2026-10-23：告知**自动清理**策略，否则运维不知道这些离线行
          // 会不会自己消失、还是需要手动清（保留天数可在系统配置里改）。
          description={t('execList.online.alertDesc')}
          closable
        />
      )}
      {/* P3-9（executor lifecycle audit）：列表硬上限截断提示——total/limit
          来自 GET /executors/runtime-config，避免把前 500 行的子集说成全量。 */}
      {listTruncated && (
        <Alert
          type="info"
          showIcon
          title={t('execList.truncated', {
            limit: runtimeConfig?.listLimit,
            total: runtimeConfig?.executorTotal,
          })}
          closable
        />
      )}

      {/* 资源域 V5：筛选 / 分组 / 视图切换同一张面板、同一条工具条 ——
          此前 GroupFilterBar 与视图切换各占一行、各自成条，正文被推低一整屏。 */}
      <section className="cx-card cx-res-panel">
        <div className="cx-card-head">
          <div>
            <h2 className="cx-card-title">{t('resPg.execList.panelTitle')}</h2>
            <p className="cx-card-sub">{t('resPg.execList.panelSub')}</p>
          </div>
          <div className="cx-card-tools">
            <span className="cx-res-count">
              {statsUnknown ? t('execList.statsUnknown') : t('resPg.execList.onlineOf', { online: onlineCount, total: executors.length })}
            </span>
            {/* UI-07 ④：SSE 连接状态点（live=实时，connecting/reconnecting=30s 轮询兜底） */}
            <LiveStatusPulse
              status={isLive ? 'online' : 'warning'}
              variant="pill"
              size="sm"
              live
              label={isLive ? t('execList.live') : t('execList.poll')}
              tooltip={isLive ? t('execList.liveTooltip') : t('execList.pollTooltip')}
              testId="executor-live-status-pulse"
            />
            {/* MOBILE-CARD-01：移动端恒卡片，视图切换无意义故隐藏 */}
            {!isMobile && (
              <span className="cx-res-hint" title={t('resPg.execList.cardHint')}>
                <ViewToggle value={viewMode} onChange={handleViewChange} />
              </span>
            )}
          </div>
        </div>

        <div className="cx-toolbar">
          <div className="cx-toolbar-row">
        <Input
          placeholder={t('execList.searchPlaceholder')}
          prefix={<SearchOutlined />}
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          allowClear style={{ width: 220, maxWidth: '100%' }}
        />
        <Select
          placeholder={t('execList.statusAll')}
          allowClear style={{ width: 148, maxWidth: '100%' }}
          value={statusFilter}
          onChange={(v) => setStatusFilter(v)}
          suffix={<FilterOutlined />}
          options={[
            { value: 'online', label: t('execList.status.online') },
            { value: 'offline', label: t('execList.status.offline') },
            // 此前这里还有一个 `busy` 选项，但它是**死选项**：admin 的
            // ExecutorStatus 枚举只有 ONLINE/OFFLINE 两个值
            // （executor.entity.ts:15-16），"忙碌"是用 runningTaskCount /
            // maxConcurrentTasks 表达的，从来不是一个状态值。选中它永远筛出
            // 空列表，用户会以为"没有执行器在忙"而不是"这个筛选没有意义"。
          ]}
        />
        <Select
          placeholder={t('diagoffline.filter.all')}
          allowClear style={{ width: 170, maxWidth: '100%' }}
          value={offlineReasonFilter}
          onChange={(v) => setOfflineReasonFilter(v)}
          suffix={<FilterOutlined />}
          options={offlineReasonOptions}
        />
        <Select
          placeholder={t('execList.dispatchAll')}
          allowClear style={{ width: 170, maxWidth: '100%' }}
          value={modeFilter}
          onChange={(v) => setModeFilter(v)}
          suffix={<FilterOutlined />}
          options={[
            { value: 'push', label: t('execList.dispatchPush') },
            { value: 'pull', label: t('execList.dispatchPull') },
          ]}
        />
        <Checkbox checked={mineOnly} onChange={e => setMineOnly(e.target.checked)}>
          {t('execList.mineOnly')}
        </Checkbox>
        {/* P3-11（executor lifecycle audit）：分组拉取失败时筛选器不再静默
            消失——原位给出可重试的错误入口，避免用户误以为执行器都没有分组。 */}
        {groupsError ? (
          <Tooltip title={t('execList.groupLoadErrorTip')}>
            <Button
              danger
              icon={<FilterOutlined />}
              loading={groupsFetching}
              onClick={() => void refetchGroups()}
            >
              {t('execList.groupLoadError')}
            </Button>
          </Tooltip>
        ) : (groups ?? []).length > 0 && (
          <Select
            showSearch
            // 分组随执行器接入持续增长，键入过滤；label 即组名（大小写不敏感）
            optionFilterProp="label"
            placeholder={t('execList.groupAll')}
            allowClear style={{ width: 130, maxWidth: '100%' }}
            value={groupFilter}
            onChange={(v) => setGroupFilter(v)}
            suffix={<FilterOutlined />}
            options={(groups ?? []).map(g => ({ value: g, label: g }))}
          />
        )}
            {hasFilters && (
              <Button size="small" onClick={() => { setSearchText(''); setStatusFilter(undefined); setGroupFilter(undefined); setModeFilter(undefined); setOfflineReasonFilter(undefined); }}>{t('execList.clearFilters')}</Button>
            )}
          </div>

          {/* UI-07 ②：分组聚合条（点击等价 groupFilter；全部执行器均无分组时整条隐藏）。
              资源域 V5：它是**筛选器的一部分**，留在工具条第二行，不再自成一条横带。 */}
          <GroupFilterBar executors={executors} value={groupFilter} onChange={setGroupFilter} />

          {/* UI-07 ③：批量操作条（ADMIN-only；两视图共享选中集合） */}
          <BatchActionBar
            selected={selectedExecutors}
            isAdmin={isAdmin}
            // B-13：部分失败时把选中集收敛为失败台（与任务批量 reportBatch 同
            // 口径），用户可直接重试失败项；全成功入参 [] ⇒ 清空选择。
            onDone={(failedIds?: string[]) => setSelectedRowKeys(failedIds ?? [])}
            onTokenSummary={setTokenResult}
          />
        </div>

        {hasFilters && (
          <div className="cx-toolbar cx-toolbar--plain">
            <div className="cx-toolbar-row">
              <span className="cx-res-count">
                {t('execList.count', { filtered: filtered.length, total: executors.length })}
              </span>
            </div>
          </div>
        )}

        {/* UI-16：列表请求失败不再只弹 toast —— 页内原位呈现错误块 + 重试入口
            （安装命令等写操作失败仍走 Modal.error，语义不变）。错误块与两种视图
            并列，不塞进三元分支（三元每支只能有一个根元素）。 */}
        {sourceError ? (
          <div className="cx-card-body">
            <StateError
              error={sourceError}
              title={t('execList.error.title')}
              onRetry={() => void sourceRefetch()}
            />
          </div>
        ) : null}

        {/* UI-08：首屏（数据未达且未出错）以骨架替代两视图——此前卡片分支在
            executors=[] 时直接渲染 Empty「无匹配执行器」，把「加载中」误报成
            「没有数据」；表格分支只有 antd 内建 spinner，与全站列表页形态不一致。
            数据到达后（含轮询拍）不再进此分支，筛选/空态语义不变。 */}
        <div className={effectiveViewMode === 'card' ? 'cx-card-body' : 'cx-card-body cx-card-body--table'}>
      {sourceLoading && !sourceError && executors.length === 0 ? (
        <PageSkeleton variant="table" rows={6} />
      ) : effectiveViewMode === 'card' ? (
        <ExecutorCardGrid
          executors={filtered}
          loadError={sourceError}
          emptyDescription={hasFilters ? t('execList.empty.noMatch') : t('execList.empty.none')}
          selectedIds={selectedRowKeys}
          onToggleSelect={toggleSelect}
          onOpenDetail={(id) => navigate(`/executors/${id}`)}
          isAdmin={isAdmin}
          // B-13：卡片快捷按钮直达批量 confirm 流程（此前仅 setSelectedRowKeys
          // 弹批量条，要多跳一步）——单台集合走与批量按钮同一公共实现
          onReloadConfig={(ex) => confirmBatchReloadConfig({ executors: [ex], t })}
          onRotateToken={(ex) => confirmBatchRotateToken({ executors: [ex], t, onTokenSummary: setTokenResult })}
          staleTimeoutMs={heartbeatTimeoutMs}
          // B-7：卡片空态动作与表格视图对齐——筛选无匹配给「清除筛选」，
          // 机群确空给 ADMIN 安装入口
          emptyExtra={
            hasFilters ? (
              <Button type="link" size="small" onClick={() => { setSearchText(''); setStatusFilter(undefined); setGroupFilter(undefined); setModeFilter(undefined); setOfflineReasonFilter(undefined); }}>
                {t('execList.clearFilters')}
              </Button>
            ) : isAdmin ? (
              <Button type="primary" onClick={() => navigate('/executors/install')}>{t('execList.empty.installFirst')}</Button>
            ) : undefined
          }
        />
      ) : (
        <Table
          rootClassName="cx-table-scroll"
          rowKey="id"
          columns={tableColumns}
          dataSource={filtered}
          loading={sourceLoading}
          // UI 打磨：补齐 scroll.x（固定列合计 956 含弹性列最小宽；心跳列 120→136）。
          // R30：紧凑 700 / 窄屏 600，均在 1024/820 内容宽内，不再把心跳/操作推到屏外。
          scroll={{ x: scrollX }}
          // UI-07 ③：表格多选（ADMIN 门控在操作条——非 admin 无操作条，
          // 选中集合为空集，多选列对普通用户仅是筛选辅助，不暴露写入口）
          rowSelection={{ selectedRowKeys, onChange: (keys) => setSelectedRowKeys(keys as string[]) }}
          pagination={{ pageSize: 20, showTotal: (t2) => t('execList.table.count', { count: t2 }) }}
          locale={{
            emptyText: sourceError ? null : hasFilters ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('execList.empty.noMatch')}>
                {/* B-7：与卡片空态同一复位口径（含分组筛选） */}
                <Button type="link" size="small" onClick={() => { setSearchText(''); setStatusFilter(undefined); setGroupFilter(undefined); setModeFilter(undefined); setOfflineReasonFilter(undefined); }}>
                  {t('execList.clearFilters')}
                </Button>
              </Empty>
            ) : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('execList.empty.none')}>
                {isAdmin && (
                  <Button type="primary" onClick={() => navigate('/executors/install')}>{t('execList.empty.installFirst')}</Button>
                )}
              </Empty>
            ),
          }}
        />
      )}
        </div>
      </section>

      <Modal
        title={t('execList.quickAdd.title')}
        open={installCmdModal}
        onCancel={() => setInstallCmdModal(false)}
        footer={<Button onClick={() => setInstallCmdModal(false)}>{t('execList.close')}</Button>}
        width={640}
      >
        {installCmd && (
          <Space orientation="vertical" style={{ width: '100%' }} size={16}>
            <div>
              <Typography.Text strong>{t('execList.installRun')}</Typography.Text>
              <Typography.Paragraph
                code copyable={{ text: installCmd.cmd }}
                style={{ marginTop: 8, padding: '8px 12px', background: token.colorFillQuaternary, borderRadius: 6 }}
              >
                {installCmd.cmd}
              </Typography.Paragraph>
            </div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t('execList.installHint')}
            </Typography.Text>
          </Space>
        )}
      </Modal>

      {/* B-13：批量/卡片直达轮换的 token 结果弹窗（一次性展示，由本页常驻持有
          ——批量条在选中清空后卸载，不能承载它） */}
      <Modal
        title={t('batchAction.rotateResultTitle')}
        open={tokenResult !== null}
        width={640}
        footer={<Button type="primary" onClick={() => setTokenResult(null)}>{t('batchAction.savedClose')}</Button>}
        onCancel={() => setTokenResult(null)}
      >
        {tokenResult && (
          <div style={{ maxHeight: 360, overflowY: 'auto' }}>
            {tokenResult.outcomes.map((o) => (
              <div key={o.executor.id} style={{ padding: '6px 0', borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
                <Space>
                  <Typography.Text strong>{o.executor.appName}</Typography.Text>
                  {o.ok ? (
                    o.token
                      ? <Typography.Text code copyable={{ text: o.token }} style={{ fontSize: 12 }}>{o.token.slice(0, 8)}…</Typography.Text>
                      : <Typography.Text type="secondary">{t('batchAction.succeeded')}</Typography.Text>
                  ) : (
                    <Tag color="red">{t('batchAction.failedItem', { error: o.error })}</Tag>
                  )}
                </Space>
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}
