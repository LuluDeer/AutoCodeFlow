import { lazy, Suspense, useState, useEffect, useId, useMemo, useCallback, useRef, type CSSProperties, type Key } from 'react';
import { Table, Button, Input, Select, Space, Empty, Tooltip, DatePicker, Pagination, Alert, Tag } from 'antd';
import type { TablePaginationConfig, ColumnsType } from 'antd/es/table';
import { message } from '../utils/toast';
import {
  SearchOutlined, FilterOutlined, ReloadOutlined, DownOutlined, UpOutlined, BookOutlined,
  SwapOutlined, DownloadOutlined, LeftOutlined, RightOutlined,
} from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';

import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { tasksApi } from '../api/tasks';
import type { TaskExecution } from '../api/tasks';
import { useExecutionsList, invalidateExecutionData, sseFallbackRefetchInterval } from '../api/queries';
import { SSE_STATUS_KEYS } from '../api/sse-client';
import { useExecutionsStream } from '../hooks/useExecutionsStream';
import { showApiError } from '../utils/error';
import { DEFAULT_PAGE_SIZE, parsePage, parsePageSize } from '../utils/pageSize';
import { useDebounce } from '../hooks/useDebounce';
// URL-SYNC-02（审计 P2）：双向 URL 同步（外部深链/前进后退真正生效）
import { useUrlStateSync } from '../hooks/useUrlStateSync';
import { useProjectFilter } from '../hooks/useProjectFilter';
import { DEFAULT_PROJECT_ID } from '../constants/project';
import { formatDateTime, formatDuration } from '../utils/timeFormat';
// ADR-017 阶段 3（决策 §7 读面富化）：执行器可读名解析（id 优先、地址回落）。
// 阶段 3 起 pull 允许同址多行并存，仅显示 IP:端口 无法回答「哪台机器」。
import { useExecutorNames } from '../hooks/useExecutorNames';
import { ExecutionCompareModal, COMPARE_MAX } from '../components/ExecutionCompare';
import PageHeader from '../components/PageHeader';
// A11Y：视觉隐藏播报区的唯一一份样式（components/a11y/SrAnnouncement）。
// 本处保留自有 span：既有 spec 断言的是该节点的 DOM 层级与 aria 口径。
import { VISUALLY_HIDDEN_STYLE } from '../components/a11y/SrAnnouncement';
// P0-2（UI 优化 2026-12）：使用新的加载态组件
import { LoadingTable, LoadingList } from '../components/LoadingState';
import StateError from '../components/StateError';
// MOBILE-CARD-01：≤768px 时表格 → 卡片列表（结构级降级，CSS 做不到）
import { useIsMobile } from '../hooks/useIsMobile';
// S3（R8）：<1440 收掉低优先列；≥1440 全列恢复。
import { LIST_TABLE_NARROW_HIDDEN_KEYS, useListTableCompact, useListTableNarrow } from './task-list/useListTableCompact';
// P1-17（UX 审计）：触发方式列此前直接输出后端裸 token（cron/manual/fixed_rate），
// 与同列相邻的中文状态 Badge 中英混排。收敛到 utils/trigger-label 唯一事实源，
// 与 TaskListPage/TaskDetailPage/ApplicationDetailPage 同一份映射。
import { triggerLabel } from '../utils/trigger-label';
// P2-2：运行时筛选下拉复用 runtimeLabel 唯一事实源（python/node/shell）。
import { runtimeLabel, RUNTIME_T_KEYS } from '../utils/runtime-label';
// 2026-10-23：失败原因聚合（本页已加载行，非全量——见 util 头注口径）
import { aggregateFailureReasons } from '../utils/failure-reason-aggregate';
import { failureReasonLabel } from '../utils/failure-reason-label';
// R5 角色门控：ADMIN-only 操作统一以此判断（本轮：全量导出端点 @Roles(ADMIN)）。
import { useAuthStore, isAdminUser } from '../store/auth';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../i18n';
import type { SavedView } from '../utils/savedViews';
import { useColumnPrefs } from '../hooks/useColumnPrefs';
import ColumnSettingsPopover from '../components/columns/ColumnSettingsPopover';
import { useTableDensity } from '../hooks/useTableDensity';
import TableDensityToggle from '../components/TableDensityToggle';
import { useSavedViews, type SaveResult } from '../hooks/useSavedViews';
import SavedViewsBar from '../components/views/SavedViewsBar';
const ServerSavedViewsBar = lazy(() => import('../components/views/ServerSavedViewsBar'));
import { useBatchKill } from '../hooks/useBatchKill';
import { EXEC_COLUMN_REGISTRY, EXEC_COLUMN_ACCESSOR, execColumnOptions } from './executions/execColumns';
import { execRangeFromUrl, snapshotExecFilters, restoreExecFilters, hasExecViewFilters, hasAdvancedExecFilters, isExecViewFilters, type ExecViewFilters } from './executions/execViewFilters';
import ExecActiveFilters from './executions/ExecActiveFilters';
import { reportBatchKillOutcome } from './executions/execBatchReport';
import { buildExecColumns } from './executions/execTableColumns';
import ExecutionsBatchKillButton from '../components/executions/ExecutionsBatchKillButton';
import { parseStatusFilter, formatStatusFilter, selectValueFor } from './executions/statusFilter';
import PagingModePopover from './executions/PagingModePopover';
import ExecMobileCard from './executions/mobileCards';
import { revealFocusedExecutionControl, useExecutionSelection } from './executions/reveal-focused-execution-control';
import { LiveStatusPulse, AnimatedMetricNumber, ContextualActionDock, type LiveStatusTone } from '../components/ux';
// Round4-B 三页页面级精修（表格密度 / 工具条分组 / 移动卡片节奏）
import './task-list/list-slice.css';
import './lists-hierarchy.css';
// VISUAL（列表页 V5）：本片三页私有细节词汇（只消费 --cx-* / --acf-* 令牌），后置确保卡头与单行工具条规约优先生效
import '../styles/list-pages-v5.css';
import './executions/execution-list.css';

const { RangePicker } = DatePicker;

/** UI-08：首屏 Skeleton 渲染判据——初次加载（无数据）且未出错时以骨架屏替代表格 Spin */
function shouldShowSkeleton(loading: boolean, error: unknown, count: number): boolean {
  return loading && count === 0 && !error;
}

/**
 * P2-3：pageSize 合法区间与后端契约（PageQueryDto @Min(1) @Max(100)）对齐。
 * 深链 `?pageSize=999` 原样进请求会被后端 400 拒绝，整页落入错误态。
 * 解析统一走 utils/pageSize 的 parsePageSize（R25/R26 曾因各页各写一套而漂移）。
 */

type BadgeStatus = 'success' | 'processing' | 'error' | 'default' | 'warning';
const STATUS_MAP = (t: (k: string) => string): Record<string, { badge: BadgeStatus; label: string }> => ({
  pending:   { badge: 'default',    label: t('execs.status.pending') },
  running:   { badge: 'processing', label: t('execs.status.running') },
  waiting:   { badge: 'warning',    label: t('execs.status.waiting') },
  success:   { badge: 'success',    label: t('execs.status.success') },
  failed:    { badge: 'error',      label: t('execs.status.failed') },
  timeout:   { badge: 'warning',    label: t('execs.status.timeout') },
  killed:    { badge: 'error',      label: t('execs.status.killed') },
  cancelled: { badge: 'default',    label: t('execs.status.cancelled') },
});

/**
 * P2-2：触发方式筛选下拉的候选取值。执行行 `task_executions.triggerType` 是自由
 * varchar（与任务调度枚举不同套值域），取值来自各触发入口实测写入：
 * cron（调度 cron slot）/ fixed_rate（周期）/ misfire（调度补偿）/ manual（手动与
 * API-Key 落行）/ dependency（依赖扇出）/ rollback（回滚重放）/ webhook / agent。
 * 标签走 triggerLabel：已知值本地化，未知值回退原始 token。深链只接受下方
 * TRIGGER_TYPE_PARAM_VALUES 白名单内的取值——挡住原型污染键/畸形值，已知值仍
 * 原样透传并精确匹配。
 */
const TRIGGER_OPTIONS = [
  'cron',
  'fixed_rate',
  'misfire',
  'manual',
  'dependency',
  'rollback',
  'webhook',
  'agent',
] as const;

/**
 * URL 枚举参数白名单（深链健壮性，与 TaskListPage 的 normalizeEnumParam 同口径）。
 *
 * 取后端枚举全值（不是 UI 下拉子集），保证当前所有能返回 200 的深链语义不变，
 * 只挡会 400 / 畸形的值：
 *  · runtime = TaskRuntime（admin-api task.entity.ts）：python / node / shell。
 *    AllExecutionsQueryDto.runtime 挂 @IsEnum，bogus 值必吃 400 让整页落错误态。
 *  · triggerType = 执行行自由 varchar 的实测八值（即上方 TRIGGER_OPTIONS），
 *    并兼容任务调度枚举 TaskTriggerType 的 api；白名单不缩窄任何已知取值。
 *  · status = ExecutionStatus 八值；statuses 仍走既有 parseStatusFilter 拆逗号，
 *    这里只对拆分后的每个 token 过白名单，failed,timeout 多值语义不变。
 * 用数组 includes 而非对象查表：__proto__ / constructor 等原型键天然不命中。
 */
const RUNTIME_PARAM_VALUES: readonly string[] = ['python', 'node', 'shell'];
const TRIGGER_TYPE_PARAM_VALUES: readonly string[] = [
  'cron', 'fixed_rate', 'api', 'manual',
  'misfire', 'dependency', 'rollback', 'webhook', 'agent',
];
const STATUS_PARAM_VALUES: readonly string[] = [
  'pending', 'running', 'waiting', 'success', 'failed', 'timeout', 'killed', 'cancelled',
];

/** 白名单命中才透传，非法/缺失/原型键一律回落 undefined（= 不带该筛选）。 */
function normalizeEnumParam(raw: unknown, allowed: readonly string[]): string | undefined {
  return typeof raw === 'string' && allowed.includes(raw) ? raw : undefined;
}

/** 仍走既有 parseStatusFilter，只丢白名单外的 token；逗号多值语义不变。 */
function normalizeStatusFilter(value: string | undefined): string[] {
  return parseStatusFilter(value).filter((status) => STATUS_PARAM_VALUES.includes(status));
}

/** CSV 单元格转义：逗号/引号/换行任一出现即整体加引号，内部引号翻倍（RFC 4180）。 */
function csvCell(value: string | number | null | undefined): string {
  const s = value == null ? '' : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * §2.1 keyset 分页的前端状态：游标**栈** + 当前索引。
 *
 * 为什么是栈而不是单个游标：游标分页没有「跳到第 N 页」——后端只给了
 * 「下一页」令牌（`nextCursor`），**没有**「上一页」令牌。要支持「上一页」，
 * 客户端必须自己记住走过的路径。
 *
 * 约定：`items[0] === null` 恒为第 1 页的起点（不带任何游标的位置），
 * `items[i]` 是「要显示第 i+1 页时需要发给后端的 cursor」。故：
 *   · 第 i 页（0-based）请求 `items[i]`；`items[0] === null` → 不带 cursor 参数；
 *   · `index === 0` 时「上一页」禁用；
 *   · 翻到第 i 页拿到新的 `nextCursor === null` 时「下一页」禁用。
 *
 * 栈里存的是**不透明**令牌，前端一律原样回传，绝不解析、绝不拼接。
 */
type CursorStack = {
  /** stack[0] 恒为 null（= 不带 cursor 参数）；stack[i] 为第 i+1 页的游标。 */
  stack: (string | null)[];
  /** 当前页在栈中的下标（0-based）。 */
  index: number;
};

/**
 * 栈的初始形态。
 *
 * `firstPageCursor === undefined` → `stack = [null]`：第 1 页**不带** cursor 参数，
 * 后端走原 OFFSET 路径（关闭开关时的现有行为，逐字节不变）。
 * `firstPageCursor === ''` → `stack = ['']`：第 1 页带 `cursor=`（空串），
 * 后端走 keyset 分支的起点。
 *
 * 这两种形态必须在**状态层**就分开，而不是在渲染期用 `??` 归一——一旦糊成
 * 「空串也当没传」，keyset 起点就永远进不去（axios 会把 undefined 的键整个丢掉，
 * 把空串序列化成 `cursor=`，两者在网络层是可区分的，别在本地先毁掉这个区分）。
 */
const initialCursorStack = (
  firstPageCursor: string | undefined,
): CursorStack => ({ stack: [firstPageCursor ?? null], index: 0 });

/**
 * 审计 P2：执行记录 CSV 导出（纯客户端）。仅导出当前筛选结果的**当前页**——
 * 与服务端分页语义一致。
 *
 * ⚠️ 本函数**保持「当前页」语义不变**：全量导出走的是服务端流式端点
 * `GET /tasks/executions/export`（见下方 `handleExportAll`），是**并列的第二个
 * 按钮**，不是本函数的替代。把这里悄悄改成"导另一个东西"会让既有用户
 * （和本文件的回归用例）拿到与按钮文案不符的结果，故两个入口各自独立。
 *
 * 列取值与上方 Table columns 同源（同 dataIndex、同格式化函数 statusMap/
 * triggerLabel/formatDateTime/formatDuration），避免两处口径漂移；时间列导出
 * 可读的完整时刻（formatDateTime）而非表格里的相对时间。首行 BOM 保证 Excel
 * 以 UTF-8 解码中文不乱码。
 */
function buildExecutionsCsv(
  rows: TaskExecution[],
  t: import('i18next').TFunction,
  /**
   * ADR-017 阶段 3（决策 §7）：执行器可读名解析（与表格列同源）。
   * 导出列与 Table 列**口径一致**是本文件既有纪律（见上方注释）；表格列已改成
   * 「名字 + 地址」，导出若只留地址就会与屏幕内容不符。
   *
   * 缺省（未传）时导出退回纯地址——保持该函数对旧调用方/测试的兼容。
   */
  nameOf?: (row: { executorId?: string | null; executorAddress?: string | null }) => string | null,
): string {
  const statusMap = STATUS_MAP(t);
  const header = [
    t('execs.col.task'),
    t('execs.col.status'),
    t('execs.col.trigger'),
    t('execs.col.executor'),
    t('execs.col.startTime'),
    t('execs.col.duration'),
    t('execs.col.error'),
  ];
  const lines = [header.map(csvCell).join(',')];
  for (const r of rows) {
    lines.push([
      r.taskName || r.taskId,
      statusMap[r.status]?.label ?? r.status,
      triggerLabel(r.triggerType, t),
      // 名字与地址**都**导出（名字供人读、地址供精确定位）——与表格的
      // 「主名 + 副地址」一致；解析不到则只写地址（绝不编造名字）。
      [nameOf?.(r) ?? null, r.executorAddress ?? null].filter(Boolean).join(' ') || '',
      r.startTime ? formatDateTime(r.startTime) : '',
      r.duration != null ? formatDuration(r.duration, t) : '',
      r.errorMessage ?? '',
    ].map(csvCell).join(','));
  }
  return `\ufeff${lines.join('\r\n')}`;
}

const EXEC_PULSE_MAP: Record<string, { tone: LiveStatusTone; animate: boolean }> = {
  running: { tone: 'running', animate: true }, pending: { tone: 'idle', animate: false },
  waiting: { tone: 'warning', animate: true }, success: { tone: 'online', animate: false },
  failed: { tone: 'error', animate: false }, timeout: { tone: 'warning', animate: false },
  killed: { tone: 'error', animate: false }, cancelled: { tone: 'idle', animate: false },
};
const EXEC_PULSE_FALLBACK = { tone: 'idle' as LiveStatusTone, animate: false };
const pickExecTone = (active: boolean, tone: LiveStatusTone): LiveStatusTone => (active ? tone : 'idle');
const colAccessor = (c: unknown): string => {
  const rec = c as Record<string, unknown>;
  return String(rec.key || rec.dataIndex || '');
};

function enhanceExecStatusColumns(
  columns: ColumnsType<TaskExecution>,
  statusMap: Record<string, { badge: BadgeStatus; label: string }>,
): ColumnsType<TaskExecution> {
  return columns.map((col) => {
    if ((col as Record<string, unknown>).dataIndex !== 'status') return col;
    return {
      ...col,
      render: (s: string, r: TaskExecution) => {
        const entry = statusMap[s];
        const pulse = EXEC_PULSE_MAP[s] || EXEC_PULSE_FALLBACK;
        return <LiveStatusPulse status={pulse.tone} animate={pulse.animate} size="sm" label={entry ? entry.label : s} testId={`exec-status-pulse-${r.id}`} />;
      },
    };
  });
}

function summarizeExecutionsPage(rows: TaskExecution[]) {
  const running = rows.filter((r) => r.status === 'running').length;
  const success = rows.filter((r) => r.status === 'success').length;
  const failed = rows.filter((r) => r.status === 'failed').length;
  const settled = success + failed + rows.filter((r) => r.status === 'timeout').length;
  return { running, success, failed, successRate: settled > 0 ? Math.round((success / settled) * 100) : 0 };
}

interface ExecSummarySnapshot {
  total: number; rows: TaskExecution[]; opacity: number; placeholder?: boolean;
}

function ExecutionsSummaryStrip({
  t, snapshot, statuses, onToggleStatus,
}: {
  t: import('i18next').TFunction; snapshot: ExecSummarySnapshot; statuses: string[];
  onToggleStatus: (status: string) => void;
}) {
  const stats = useMemo(() => summarizeExecutionsPage(snapshot.rows), [snapshot.rows]);
  if (snapshot.placeholder) return <div className="cx-stat-grid" aria-hidden="true" style={{ minHeight: 84 }} />;
  const single = statuses.join(',');
  const filterTiles = [
    {
      id: 'running', filter: 'running', label: t('resPg.execDetail.summary.running'),
      value: stats.running, suffix: undefined, tone: pickExecTone(stats.running > 0, 'running'),
      animate: stats.running > 0, cls: 'cx-stat-value cx-stat-value--accent', invert: false,
    },
    {
      id: 'success', filter: 'success', label: t('dashboard.successRate'),
      value: stats.successRate, suffix: '%', tone: pickExecTone(stats.success > 0, 'online'),
      animate: false, cls: 'cx-stat-value', invert: false,
    },
    {
      id: 'failed', filter: 'failed', label: t('taskDetail.stats.failed'),
      value: stats.failed, suffix: undefined, tone: pickExecTone(stats.failed > 0, 'error'),
      animate: stats.failed > 0, cls: stats.failed > 0 ? 'cx-stat-value cx-stat-value--danger' : 'cx-stat-value', invert: true,
    },
  ];
  return (
    <div
      className="cx-stat-grid" data-testid="executions-kpi-grid"
      style={{ opacity: snapshot.opacity, transitionProperty: 'opacity', transitionDuration: '160ms' }}
    >
      <div className="cx-stat acf-surface-lift acf-stagger-item" data-testid="executions-kpi-total" style={{ '--stagger-index': 0 } as CSSProperties}>
        <span className="cx-stat-label">
          <LiveStatusPulse status="idle" animate={false} size="sm" label={t('executorDetail.stats.totalExecutions')} testId="executions-kpi-total-pulse" />
        </span>
        <span className="cx-stat-value">
          <AnimatedMetricNumber value={snapshot.total} testId="executions-kpi-total-value" />
        </span>
      </div>
      {filterTiles.map((tile, idx) => {
        const active = single === tile.filter;
        const style = {
          '--stagger-index': idx + 1,
          cursor: 'pointer',
          borderColor: active ? 'var(--acf-color-link)' : undefined,
        } as CSSProperties;
        return (
          <button
            key={tile.id} type="button"
            className="cx-stat acf-surface-lift acf-stagger-item"
            data-testid={`executions-kpi-${tile.id}`}
            aria-pressed={active} style={style}
            onClick={() => onToggleStatus(tile.filter)}
          >
            <span className="cx-stat-label">
              <LiveStatusPulse status={tile.tone} animate={tile.animate} size="sm" label={tile.label} testId={`executions-kpi-${tile.id}-pulse`} />
            </span>
            <span className={tile.cls}>
              <AnimatedMetricNumber value={tile.value} suffix={tile.suffix} invertDeltaTone={tile.invert} testId={`executions-kpi-${tile.id}-value`} />
            </span>
          </button>
        );
      })}
    </div>
  );
}

const EXEC_COMPACT_BASE_HIDDEN = ['triggerType', 'executorAddress', 'duration'] as const;
const EMPTY_SUMMARY_PLACEHOLDER: ExecSummarySnapshot = { total: 0, rows: [], opacity: 0, placeholder: true };

/** 切筛选/翻页 refetch 期间保留上一帧汇总，避免 100px 纵向跳动（真实错误/空结果照常隐藏）。 */
function useStableExecutionsSummary(
  executions: TaskExecution[], total: number, loading: boolean, error: unknown,
): ExecSummarySnapshot | null {
  const prevRef = useRef<{ total: number; rows: TaskExecution[] } | null>(null);
  if (error) return null;
  if (executions.length > 0) {
    prevRef.current = { total, rows: executions };
    return { total, rows: executions, opacity: 1 };
  }
  if (!loading) return null;
  return prevRef.current ? { ...prevRef.current, opacity: 0.65 } : EMPTY_SUMMARY_PLACEHOLDER;
}

export default function ExecutionsPage() {
  const nav = useNavigate();
  const { t } = useTranslation();
  // MOBILE-CARD-01：≤768px 表格 → 卡片列表
  const isMobile = useIsMobile();
  const tableDensity = useTableDensity('acf.tableDensity.executions.v1');
  // S3（R8）：1024 内容宽 762，九列 1158 会内部横滚 396px。
  // <1440 只保留值班首查五列（任务/状态/开始时间/错误/操作）；
  // 触发方式/执行器/耗时收进紧凑模式，≥1440 全部恢复。
  const isCompactTable = useListTableCompact();
  // AR-381-06：<1024 第二档——820 内容宽 698，再收「开始时间」（762→632）。
  const isNarrowTable = useListTableNarrow();
  // ARCH-26: 写后失效句柄（kill 后 invalidate 执行列表+Dashboard 汇总缓存）
  const queryClient = useQueryClient();
  // URL-SYNC-01：筛选/分页状态以 URL 查询参数为初始源并回写——修复两处体验缺口：
  // ① Dashboard「失败 Top 任务 → 全部失败」链到 /executions?status=failed，
  //    此前页面从不读 URL 参数，深链被静默丢弃；
  // ② 刷新/分享页面后筛选与页码全部丢失。
  // P2-2：运行时 / 触发方式 / 时间范围起止也纳入 URL 同步（ISO 串），整组筛选可深链分享。
  const [searchParams] = useSearchParams();
  // page 与 pageSize 同口径：深链、URL→state、视图回填、请求边界都过唯一闸门。
  const [page, setPage] = useState(() => parsePage(searchParams.get('page')));
  const [pageSize, setPageSize] = useState(() => parsePageSize(searchParams.get('pageSize')));
  const [statuses, setStatuses] = useState<string[]>(() => normalizeStatusFilter(searchParams.get('status') ?? undefined));
  const [search, setSearch] = useState(() => searchParams.get('q') || '');
  const [executorFilter, setExecutorFilter] = useState(() => searchParams.get('executor') || '');
  const [runtimeFilter, setRuntimeFilter] = useState<string | undefined>(() => normalizeEnumParam(searchParams.get('runtime'), RUNTIME_PARAM_VALUES));
  const [triggerTypeFilter, setTriggerTypeFilter] = useState<string | undefined>(() => normalizeEnumParam(searchParams.get('triggerType'), TRIGGER_TYPE_PARAM_VALUES));
  const advancedId = useId();
  const viewsId = useId();
  const [viewsOpen, setViewsOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(hasAdvancedExecFilters(executorFilter, runtimeFilter, triggerTypeFilter));
  // 时间范围从 URL 起止 ISO 串还原（P2-2 起纳入深链）；任一时刻非法/缺失则回落空区间。
  // 兼容 Dashboard 失败卡/窗口卡传来的 from/to（summary 的 30 天窗口）——
  // 深链口径必须与 Dashboard「近 30 天」一致，否则卡片 N 与列表 total 对不上。
  const [timeRange, setTimeRange] = useState(() => execRangeFromUrl(searchParams));
  const [killingId, setKillingId] = useState<string | null>(null);
  /** 全量导出的在途标记（流式下载可能几十秒，必须给反馈并防重复触发）。 */
  const [exportingAll, setExportingAll] = useState(false);
  // P1-5 同款口径：`GET /tasks/executions/export` 是 @Roles(ADMIN)——普通用户
  // 点了必然吃 403。故**禁用 + 提示**，不发起注定被拒的请求。
  // role 缺失（profile 尚未拉取）按非 ADMIN 处理（isAdminUser 的既有语义）。
  const isAdmin = isAdminUser(useAuthStore((s) => s.user));
  // FEAT-03: 多选对比——选中本页行后一键打开指标对比 modal
  const [selectedIds, setSelectedIds] = useExecutionSelection();
  const [compareOpen, setCompareOpen] = useState(false);
  // COLSET：列显隐 + 顺序偏好（信封持久化；本页无旧版列存量，直接新键）
  const cols = useColumnPrefs('autoflow-executions-columns:v1', EXEC_COLUMN_REGISTRY);
  // 保存筛选视图（快照当前筛选 / 分页口径；会话内激活态不持久化）
  const execViews = useSavedViews<ExecViewFilters>('autoflow-executions-views:v1', isExecViewFilters);
  /**
   * §2.1「稳定翻页」开关——默认**关闭**。
   *
   * 关闭 = 完全走既有的 OFFSET 分页：请求里**不带** `cursor` 参数，后端走原
   * 路径、响应逐字节不变（连 `nextCursor` 这个键都不出现），页面行为与本轮改动
   * 之前完全一致。这是刻意保留的零风险默认值：keyset 是加性能力，不是默认切换。
   *
   * 打开 = 走 keyset 分页：列表底部换自绘的「上一页 / 下一页」+ 游标栈，
   * **不再提供页码跳转**（游标分页没有"第 N 页"这个概念，见 `CursorStack`）。
   */
  const [stablePaging, setStablePaging] = useState(false);
  /**
   * 游标栈（仅 keyset 模式有意义）。
   *
   * `stack[0]` 在关闭开关时是 `null`（第 1 页**不带** cursor 参数）；开关打开时
   * 由 `toggleStablePaging` 重置成 `''`（空串 = keyset 起点）。两种形态在状态里
   * 就是不同的值，不在渲染期用 `??` 糊成同一个——那样 keyset 起点永远进不去。
   */
  const [cursorState, setCursorState] = useState<CursorStack>(() => initialCursorStack(undefined));

  // P1-2：全局当前项目上下文（?project=）；后端执行列表经 taskId 关联任务派生项目归属。
  const { backendProjectId } = useProjectFilter();

  /**
   * 重置游标栈（回到第 1 页）。
   *
   * **所有会改变结果集的入口都必须调用它**：带着旧筛选的游标继续翻，游标里的
   * (createdAt, id) 与新的过滤条件毫无关系，后端的游标条件与过滤器取交集后会
   * 返回"从某条不相干的行往后"的错乱结果——不报错、不空白，只是内容错了。
   *
   * `keysetStart` 决定重置到哪条路径的首页：
   *   · `false` → `stack = [null]`（第 1 页不带 cursor 参数，OFFSET 路径）；
   *   · `true`  → `stack = ['']`（第 1 页带 `cursor=`，keyset 起点）。
   */
  const resetCursorStack = useCallback((keysetStart: boolean) => {
    setCursorState(initialCursorStack(keysetStart ? '' : undefined));
  }, []);

  /**
   * 当前请求应携带的游标。
   *
   * `undefined` = 不带该参数（axios 把键整个丢掉）→ 后端 OFFSET 分支；
   * `''`        = `?cursor=` → 后端 keyset 起点；
   * 非空串      = keyset 中途页。
   *
   * 关闭开关时恒为 `undefined`（外加把栈重置回 `[null]` 双保险）：默认路径的
   * 请求参数里**不可能**出现 cursor。
   */
  const activeCursor = stablePaging ? cursorState.stack[cursorState.index] ?? '' : undefined;

  /** 开关切换：两条路径的首页语义不同，必须重置栈，否则会带着上一模式的游标越界。 */
  const toggleStablePaging = (next: boolean) => {
    setStablePaging(next);
    resetCursorStack(next);
    // keyset 没有"第 N 页"的坐标系，切模式后页码回 1（关闭时也回 1，避免
    // 「页码 5 + 无游标」的自相矛盾组合）。
    setPage(1);
  };

  // 翻页/筛选变化后当前页数据会变，跨页选中行不再可见——清空选中防误比
  useEffect(() => {
    setSelectedIds([]);
  }, [page, pageSize, statuses, search, executorFilter, runtimeFilter, triggerTypeFilter, timeRange, cursorState, backendProjectId, setSelectedIds]);

  const handleKill = useCallback(async (r: TaskExecution) => {
    setKillingId(r.id);
    try {
      await tasksApi.killExecution(r.taskId, r.id);
      message.success(t('execs.kill.success'));
      await invalidateExecutionData(queryClient);
      if (stablePaging) resetCursorStack(true);
    } catch (err: unknown) {
      showApiError(err, t('execs.kill.fail'));
    } finally {
      setKillingId(null);
    }
  }, [t, queryClient, stablePaging, resetCursorStack]);

  /**
   * 批量终止：客户端顺序编排（后端无批量 kill 端点）。逐条调用既有单条端点，
   * 进度 done/total 实时反馈；单项失败吸收进逐项报告，不中断后续；
   * 全部失败 / 部分失败如实区分，绝不伪造整体成功。
   */
  const batchKill = useBatchKill({
    getRows: () =>
      selectedIds
        .map((id) => executions.find((e) => e.id === id))
        .filter((e): e is TaskExecution => Boolean(e))
        .map((e) => ({ taskId: e.taskId, execId: e.id })),
    kill: (taskId, execId) => tasksApi.killExecution(taskId, execId),
    onSettled: (_results, summary) => {
      reportBatchKillOutcome(summary, t);
      if (summary.failed === 0) setSelectedIds([]);
      void invalidateExecutionData(queryClient);
      if (stablePaging) resetCursorStack(true);
    },
  });

  /** 应用已保存视图：回填筛选 / 分页（时间区间由 ISO 串还原）并重置游标栈 */
  const applyExecView = (view: SavedView<ExecViewFilters>) => {
    restoreExecFilters(
      {
        setSearch,
        setStatusFilter: (v) => setStatuses(v ?? []),
        setExecutorFilter,
        setRuntimeFilter,
        setTriggerTypeFilter,
        setTimeRange,
        setPage: (v) => setPage(parsePage(v)),
        // 保存视图可能来自旧版本/被篡改的 localStorage：page/pageSize 都过闸门
        setPageSize: (v) => setPageSize(parsePageSize(v)),
      },
      view.filters,
    );
    resetCursorStack(stablePaging);
    execViews.activate(view.id);
  };

  const serverViewFilters = useMemo(
    () => ({
      ...snapshotExecFilters({
        search,
        statusFilter: statuses,
        executorFilter,
        runtimeFilter,
        triggerTypeFilter,
        timeRange,
        page,
        pageSize,
      }),
    }),
    [search, statuses, executorFilter, runtimeFilter, triggerTypeFilter, timeRange, page, pageSize],
  );

  const saveExecView = (name: string): SaveResult => execViews.save(name, serverViewFilters);

  // 口径变动后同名选项必须能再次触发 onChange，否则无法一键还原刚保存的筛选。
  const currentView = execViews.views.find(v => v.id === execViews.activeId);
  const activeViewId = currentView && (Object.keys(serverViewFilters) as (keyof ExecViewFilters)[]).every(
    key => currentView.filters[key] === serverViewFilters[key],
  ) ? currentView.id : null;

  const applyServerExecFilters = useCallback(
    (rawFilters: Record<string, unknown>) => {
      if (!isExecViewFilters(rawFilters)) return;
      restoreExecFilters(
        {
          setSearch,
          setStatusFilter: (v) => setStatuses(v ?? []),
          setExecutorFilter,
          setRuntimeFilter,
          setTriggerTypeFilter,
          setTimeRange,
          setPage: (v) => setPage(parsePage(v)),
          setPageSize: (v) => setPageSize(parsePageSize(v)),
        },
        rawFilters,
      );
      resetCursorStack(stablePaging);
    },
    [resetCursorStack, stablePaging],
  );

  // 搜索防抖：避免每击键发一次列表请求
  const debouncedSearch = useDebounce(search);

  // URL-SYNC-02（审计 P2）：双向同步——外部深链（通知铃铛「查看失败」、
  // Dashboard「全部失败」、浏览器前进后退）现在会真正改变列表。
  // 此前只有「初始值读 URL + 单向回写」：组件已挂载时改 URL 会被回写抹掉，
  // 地址栏闪过 ?status=failed 随即消失，列表仍是全量——深链形同失效。
  //
  // §2.1 补充：**外部导航改筛选时也必须重置游标栈**。深链（如
  // `/executions?status=failed`）会让 page 与若干筛选项一起变，但游标不在 URL
  // 里——若只改筛选而不清栈，keyset 模式下载第 3 页的游标会带着新的 status
  // 继续请求，结果是"从旧筛选某个不相干位置往后"的错乱数据。故这里给 URL→state
  // 的 setter 包一层：任何筛选/页码的外部写入都顺带把栈重置回起点。
  // P2-2：时间范围起止也进 URL。URL→state 方向按单边还原：只改一端时保留另一端，
  // 避免另一端被默认值 undefined 清掉；非法时刻回落原区间（不抛错、不空屏）。
  const applyUrlRange = () => {
    const next = execRangeFromUrl(searchParams, timeRange);
    if (next === timeRange) return;
    setTimeRange(next);
    setPage(1);
    resetCursorStack(stablePaging);
  };

  useUrlStateSync(
    {
      page,
      pageSize,
      status: formatStatusFilter(statuses),
      q: debouncedSearch,
      executor: executorFilter,
      runtime: runtimeFilter,
      triggerType: triggerTypeFilter,
      startTime: timeRange?.[0]?.toISOString(),
      endTime: timeRange?.[1]?.toISOString(),
      // Dashboard 日期别名只读入，回写统一使用 startTime/endTime。
      // 否则清除筛选后 from/to 仍留在地址栏，刷新会恢复已清除的日期。
      from: undefined,
      to: undefined,
    },
    { page: 1, pageSize: DEFAULT_PAGE_SIZE, status: undefined, q: '', executor: '', runtime: undefined, triggerType: undefined, startTime: undefined, endTime: undefined, from: undefined, to: undefined },
    {
      // 外部深链可能带 ?page=99999 / ?pageSize=999（parseUrlState 只挡非正整数，不挡
      // 上界），这里是 URL→state 的唯一入口，必须再钳一次，否则首帧归一化会被覆盖。
      page: (v) => { setPage(parsePage(v)); resetCursorStack(stablePaging); },
      pageSize: (v) => { setPageSize(parsePageSize(v)); resetCursorStack(stablePaging); },
      status: (v) => { setStatuses(normalizeStatusFilter(v)); resetCursorStack(stablePaging); },
      q: (v) => { setSearch(v); resetCursorStack(stablePaging); },
      executor: (v) => { setExecutorFilter(v); resetCursorStack(stablePaging); },
      runtime: (v) => { setRuntimeFilter(normalizeEnumParam(v, RUNTIME_PARAM_VALUES)); setPage(1); resetCursorStack(stablePaging); },
      triggerType: (v) => { setTriggerTypeFilter(normalizeEnumParam(v, TRIGGER_TYPE_PARAM_VALUES)); setPage(1); resetCursorStack(stablePaging); },
      startTime: applyUrlRange,
      endTime: applyUrlRange,
      from: applyUrlRange,
      to: applyUrlRange,
    },
  );

  // ARCH-26: TanStack Query 改造——useRequest 轮询（15s）换 query hooks：
  // 筛选参数进 queryKey（参数变化自动重取，等价 refreshDeps）；
  // staleTime 全局 30s 兜底切页缓存。
  //
  // F-17（UIAUDIT P3-10）：轮询兜底改走 `sseFallbackRefetchInterval`（与
  // Dashboard 的 metrics 三钩子同源机制）。旧实现是自管 setInterval +
  // 手动 refetch——手动刷新**不受 staleTime 节流**，SSE live 期间仍每 15s
  // 空打一发全量列表请求（注释声称"轮询空转被去重"，与实现不符）。现在：
  //   · SSE live → refetchInterval 返回 false，零轮询（终态事件 invalidate
  //     即新鲜度来源）；断线/未登记 → 30s 兜底轮询；
  //   · 可见性语义不变：refetchInterval 默认 refetchIntervalInBackground:false
  //     （标签页隐藏暂停、回前台下一拍恢复，等价 pollingWhenHidden:false）；
  //   · SSE 状态变化经 useExecutionsStream 的 hook state 触发本页重渲染，
  //     refetchInterval 在下一渲染周期重估（Dashboard 同款接线，无需额外状态）。
  const { data, isLoading: loading, error, refetch } = useExecutionsList(
    {
      page: parsePage(page), // 请求边界兜底：任何 state 写入路径都发不出 page>10000
      pageSize,
      status: formatStatusFilter(statuses),
      taskName: debouncedSearch || undefined,
      executorAddress: executorFilter || undefined,
      startTime: timeRange?.[0]?.toISOString(),
      endTime: timeRange?.[1]?.toISOString(),
      // P2-2：运行时（tasks.runtime）/ 触发方式（执行行 triggerType）等值过滤。
      runtime: runtimeFilter || undefined,
      triggerType: triggerTypeFilter || undefined,
      // P1-2：项目维度透传；'all' → undefined（不传），'default' / UUID 原样发后端。
      projectId: backendProjectId,
      // keyset 三态的**唯一**出口，落在下面这个三元里：
      //   · 关闭开关 → 整个 `cursor` 键都不出现（`{}`），请求与改动前完全一致；
      //   · 打开开关 → 空串（`?cursor=`，keyset 起点）或上一页返回的不透明游标。
      //
      // 为什么不是恒传 `{ cursor: activeCursor }` 让 axios 丢弃 undefined：键要
      // 不要在**我们**这一层就必须确定——"旧路径逐字节不变"是硬要求，把它押在
      // axios 的序列化细节上等于把风险外包给库版本。
      ...(activeCursor === undefined ? {} : { cursor: activeCursor }),
    },
    { refetchInterval: sseFallbackRefetchInterval(SSE_STATUS_KEYS.executionsStream) },
  );

  // P1-2：切换项目上下文后回到第一页并清游标栈——旧项目的页码/游标对新项目结果集
  // 无意义（与其它改变结果集的入口同口径，见 resetCursorStack 头注）。
  // 首次挂载不重置：否则深链 ?page=N 会被打回第 1 页；仅在项目实际切换时回退。
  const prevProjectRef = useRef(backendProjectId);
  useEffect(() => {
    if (prevProjectRef.current === backendProjectId) return;
    prevProjectRef.current = backendProjectId;
    setPage(1);
    resetCursorStack(stablePaging);
  }, [backendProjectId, stablePaging, resetCursorStack]);

  // FEAT-16: 执行终态推送流——SSE live 时终态事件即时 invalidate 列表+汇总
  // 缓存（<3s 刷新验收），断线时上方 refetchInterval 兜底轮询自动成为唯一
  // 新鲜度来源（对齐 DashboardPage：SSE 推送与轮询互斥共存）。
  useExecutionsStream();

  // 引用稳定化（已登记性能缺陷）：原裸表达式 data?.items ?? [] 在 data 未就绪
  // （首载/切筛选换 queryKey/出错）期间每次渲染都分配新数组，下游
  // failureBuckets 的 useMemo 依赖随之每渲染变化，memo 退化成每渲染重算。
  // 包进 useMemo 后依赖 data?.items：就绪时 TanStack Query 的
  // structural sharing 保证内容不变则引用不变；未就绪时依赖恒为
  // undefined——两种形态下 executions 引用都稳定，下游（failureBuckets /
  // Table dataSource / ExecutionCompareModal）不再被无谓打穿。
  const executions: TaskExecution[] = useMemo(() => data?.items ?? [], [data?.items]);
  const total: number = data?.total ?? 0;

  // ADR-017 阶段 3（决策 §7 读面富化）：执行器可读名解析。
  //
  // 本页此前只渲染 `executorAddress`（如 192.168.4.54:8003）——用户给执行器起的
  // 名字在这些行里完全缺席，「这条执行跑在哪台机器」要靠背 IP 才能答上来；而
  // 阶段 3 起 pull 允许同址多行并存（ADR-017 §5），地址甚至**不再唯一**。
  // 解析口径复用 `useExecutorNames`（id 优先、地址回落、匹配不到返回 null 并
  // 如实显示地址，绝不编造名字）——与 AppDeploymentPage/ApplicationDetailPage
  // 同一实现，不新增第二套机制。
  //
  // 自拉一次清单（本页此前不加载执行器列表）；失败静默降级为只显示地址。
  const { nameOf } = useExecutorNames();

  /**
   * keyset 模式下本页是否还有下一页。
   *
   * 严谨区分三种来源（**不能**用 `!!nextCursor` 一句糊过去）：
   *   · 关闭开关 → 根本不是 keyset 模式，`nextCursor` 键不存在（undefined），
   *     这里恒为 `null`（不渲染自绘分页器）；
   *   · keyset 且 `nextCursor === null` → 后端明确说「已到末页」→ 禁用下一页；
   *   · keyset 且拿到了字符串 → 还有下一页。
   *
   * 取 `undefined` 视为"无法判断"→ 保守地按"没有下一页"处理（禁用一个凭空
   * 猜测的"下一页"比让用户点进一个必然报 400 的请求安全）。
   */
  const nextCursor: string | null = stablePaging ? (data?.nextCursor ?? null) : null;
  const canNext = stablePaging && nextCursor !== null;

  /**
   * 下一页：把刚拿到的游标压栈并前进一格（无游标或到末页时不动）。
   *
   * 连点安全：第二次点击时 `data` 仍是上一页的（TanStack 在新请求返回前保留旧
   * 数据），`nextCursor` 因此还是同一个令牌——下面「同一游标不重复压栈」的判据
   * 会把第二下变成空操作，不会在栈里堆出重复条目、也不会跳过一页。
   */
  const goNext = () => {
    if (!canNext || nextCursor === null) return;
    setCursorState((s) => {
      const stack = s.stack.slice(0, s.index + 1);
      if (stack[stack.length - 1] === nextCursor) return s;
      stack.push(nextCursor);
      return { stack, index: stack.length - 1 };
    });
  };

  /** 上一页：在栈内回退一格（栈首禁用）。 */
  const goPrev = () => {
    setCursorState((s) => (s.index > 0 ? { ...s, index: s.index - 1 } : s));
  };

  const hasFilters = hasExecViewFilters({ search, statusFilter: statuses, executorFilter, runtimeFilter, triggerTypeFilter, timeRange });

  // F-48（UIAUDIT P3）：越界页（如 ?page=999）——本页无行但 total>0 时，旧文案
  // 「暂无执行记录 共 17452 条」自相矛盾（数据明明存在，只是请求页越过了末页）。
  // 改为如实告知「当前页无数据（共 N 条）」并给「回到第一页」出口；keyset 模式
  // 没有页码坐标系、不存在越界页形态，不参与判定。
  const pageOutOfRange =
    !error && executions.length === 0 && total > 0 && page > 1 && !stablePaging;

  /**
   * 2026-10-23：本页失败原因分布。
   *
   * 只聚合**当前已加载的这一页**——列表本身就是分页的，把「这一页的分布」
   * 说成「全量分布」会是第二个「子集当全量」缺陷（executor 列表截断提示
   * P3-9 踩过同样的坑）。UI 文案里写明了「当前页」。
   * 只有一条失败时不出条（没有"分布"可言，反而挤占首屏）。
   */
  const failureBuckets = useMemo(() => aggregateFailureReasons(executions), [executions]);
  const failureBucketTotal = useMemo(() => failureBuckets.reduce((n, b) => n + b.count, 0), [failureBuckets]);

  /**
   * 表格分页配置：keyset 模式 = `false`（页码器整体消失，改由下方自绘
   * 「上一页 / 下一页」承担），OFFSET 模式 = 原有配置（逐字节不变）。
   *
   * 为什么 keyset 下必须**删掉**而不是保留页码：游标分页没有"第 N 页"这个
   * 坐标系。保留页码会让用户点「第 5 页」时得到"还在第 1 页"（`total` 是真实
   * 总数，antd 会照着算出总页数并渲染出来），这是"页码还在但点第 5 页其实是
   * 第 2 页"式静默错乱。
   */
  // 版式（列表页 V5）：表格自身**不渲染**页码器——页码器统一住在底栏
  // `cx-panel-foot`，与左侧真实总数同一条底带。antd 的内建页码器会自带一条
  // border-top，与 panel-foot 叠成「两条底带」；本页还是服务端分页，
  // `dataSource` 只有当前页的行，保留内建分页只会在渲染层多切一次数据。
  // keyset 模式同理（游标分页没有"第 N 页"坐标系，见下方 original 注释）。
  const tablePagination: false | TablePaginationConfig = false;

  const clearFilters = () => {
    setSearch('');
    setStatuses([]);
    setExecutorFilter('');
    setRuntimeFilter(undefined);
    setTriggerTypeFilter(undefined);
    setTimeRange(null);
    setPage(1);
    // §2.1：清除筛选 = 全新的结果集，游标必须一起归零（否则会带着旧筛选的
    // 游标去翻新结果集，得到错乱内容）。按当前模式重置到对应首页。
    resetCursorStack(stablePaging);
  };

  // 审计 P2：导出当前页 CSV——Blob + 临时 <a download> 触发下载。审计页 A-12
  // 走后端导出端点，本页数据已在客户端，无需再过网络；文件名带页码与日期便于归档。
  const handleExportCsv = () => {
    const blob = new Blob([buildExecutionsCsv(executions, t, nameOf)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `executions-page${page}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    message.success(t('execs.exportCsvSuccess', { count: executions.length }));
  };

  /**
   * 全量导出（服务端流式 CSV）。与上面「导出当前页」**并列的两个入口**：
   * 本按钮带的是**当前筛选**（不含分页），导出的是整个结果集。
   *
   * ## 筛选参数映射（逐字段对齐后端 ExportExecutionsQueryDto，不猜）
   *
   * | 页面 state        | 请求参数          | 后端语义                    |
   * |-------------------|-------------------|-----------------------------|
   * | `statuses`    | `status`          | 等值                        |
   * | `debouncedSearch` | `taskName`        | **模糊**匹配任务名          |
   * | `executorFilter`  | `executorAddress` | **模糊**匹配执行器地址      |
   * | `runtimeFilter`   | `runtime`         | 等值匹配任务运行时（tasks.runtime） |
   * | `triggerTypeFilter` | `triggerType`  | 等值匹配执行行记录的触发方式  |
   * | `timeRange[0/1]`  | `startTime`/`endTime` | **createdAt** 范围（ISO 8601） |
   *
   * 三处易错点，都在这里钉死：
   * 1. **搜索框 → `taskName`**，不是 `search`/`q`/`name`——后端 DTO 只有
   *    `taskName`，写错会被 `forbidNonWhitelisted` 判 400。
   * 2. **执行器筛选 → `executorAddress`**，不是 `executorId`（页面上的输入框
   *    是地址子串，后端对该列做模糊匹配）。
   * 3. `startTime`/`endTime` 过滤的是**创建时间**，不是执行的 `startTime` 列
   *    （后端 DTO 明写，与列表端点同源）。故这里与列表请求用**同一个**
   *    `timeRange?.[0]?.toISOString()`，两个入口的口径不会漂移。
   *
   * ## 不分页
   *
   * **不传** `page`/`pageSize`：后端 DTO 没有这两个字段（传了会 400，这是刻意
   * 的——静默忽略分页参数正是 API-07 记录的那类缺陷）。`exportExecutions`
   * 内部也只按白名单装配参数，此处不可能泄漏进去。
   *
   * ## 非 ADMIN
   *
   * 按钮已 `disabled`，但 handler 里再挡一次：禁用态在某些无障碍工具/程序化
   * 调用下仍可能被触发，而这一发必然是 403——不如给一句准确的话。
   */
  const handleExportAll = async () => {
    if (exportingAll) return;
    if (!isAdmin) {
      message.warning(t('execs.exportAll.adminOnly'));
      return;
    }
    setExportingAll(true);
    const hide = message.loading(t('execs.exportAll.running'), 0);
    try {
      await tasksApi.exportExecutions({
        status: formatStatusFilter(statuses) || undefined,
        taskName: debouncedSearch || undefined,
        executorAddress: executorFilter || undefined,
        startTime: timeRange?.[0]?.toISOString(),
        endTime: timeRange?.[1]?.toISOString(),
        // P2-2：与列表同一运行时 / 触发方式口径，避免导出全量而页面只显示某一批。
        runtime: runtimeFilter || undefined,
        triggerType: triggerTypeFilter || undefined,
        // P1-2：导出与列表同一项目口径，避免导出全量而页面只显示某项目。
        projectId: backendProjectId,
      });
      message.success(t('execs.exportAll.success'));
    } catch (err: unknown) {
      // 拦截器已对 4xx/5xx 弹过 toast（打标去重），这里兜底网络/中断类失败。
      showApiError(err, t('execs.exportAll.fail'));
    } finally {
      hide();
      setExportingAll(false);
    }
  };

  // UI-09：375px 可用性——关键列=任务/状态/开始时间/错误/操作（值班首查项），
  const statusMap = useMemo(() => STATUS_MAP(t), [t]);
  const columns = useMemo(
    () => enhanceExecStatusColumns(buildExecColumns({ t, statusMap, nameOf, nav: (path) => nav(backendProjectId ? `${path}?project=${encodeURIComponent(backendProjectId)}` : path), onKill: handleKill, killingId }), statusMap),
    [t, statusMap, nameOf, nav, backendProjectId, handleKill, killingId],
  );
  // COLSET：显隐 + 顺序——按偏好序列重排可见列（列定义/列宽契约不变）
  // S3（R8）：紧凑模式（<1440）收掉触发方式/执行器/耗时三个低优先列；
  const visibleColumns = useMemo(() => {
    const compactHiddenAccessors = new Set<string>([
      ...EXEC_COMPACT_BASE_HIDDEN,
      ...(isNarrowTable ? LIST_TABLE_NARROW_HIDDEN_KEYS.executions : []),
    ]);
    return cols.orderedVisible
      .map((key) => columns.find((c) => colAccessor(c) === EXEC_COLUMN_ACCESSOR[key]))
      .filter((c): c is (typeof columns)[number] => Boolean(c))
      .filter((c) => !isCompactTable || !compactHiddenAccessors.has(colAccessor(c)));
  }, [cols.orderedVisible, columns, isCompactTable, isNarrowTable]);
  const rowSelection = useMemo(() => ({
    selectedRowKeys: selectedIds,
    onChange: (keys: Key[]) => setSelectedIds(keys as string[]),
  }), [selectedIds, setSelectedIds]);
  const summarySnapshot = useStableExecutionsSummary(executions, total, loading, error);
  const handleToggleStatus = useCallback((next: string) => {
    setStatuses((prev) => (prev.join(',') === next ? [] : [next]));
    setPage(1);
    resetCursorStack(stablePaging);
  }, [stablePaging, resetCursorStack]);
  const handleOpenCompare = useCallback(() => {
    if (selectedIds.length > COMPARE_MAX) {
      message.warning(t('execs.compare.limit', { max: COMPARE_MAX }));
      return;
    }
    setCompareOpen(true);
  }, [selectedIds.length, t]);

  // 快捷区间（events/audit 页先例形态，2026-10-25 补齐）：执行记录的高频问法是
  // 「最近 1/24 小时出过什么执行」——此前只有手调时刻一途。预设按**时刻粒度**
  // 语义给（[now-N, now]，保留时分秒），onChange 后仍走下方 timeRange →
  // toISOString() 直传，后端闭区间语义与手选完全一致。rc-picker 预设点击走
  // triggerSubmitChange 直接提交、不经 showTime 的确认按钮（源码验证：
  // PresetPanel li onClick → onPresetSubmit → triggerSubmitChange，rc-picker
  // @rc-component/picker），jsdom 测试可真实点到 onChange。
  // W4（遗留 E5）：预设的时间锚点必须是「打开面板那一刻」，不能是「某次渲染那一刻」。
  //
  // 症状：旧实现直接在渲染期写 `dayjs()`，而本页 SSE live 时轮询被关（queries.ts
  // 的 sseFallbackRefetchInterval），长时间挂机期间页面**根本不会重渲染**——渲染
  // 时算出的 [now-1h, now] 会冻结在几小时前，点「最近 1 小时」查到的是几小时前的
  // 窗口，而选中回显也是旧窗口，用户毫无提示。
  // 修法：锚点存 state，RangePicker 每次展开（onOpenChange(true)）刷新为此刻，
  // 预设由锚点派生；点击预设时的值因此必然是「此刻往前 N」。label/i18n key 与
  // 选中回显（预设值仍写回 timeRange）行为不变。
  const [presetAnchor, setPresetAnchor] = useState<Dayjs>(() => dayjs());
  const timePresets = useMemo(
    () => [
      { label: t('execs.range.1h'), value: [presetAnchor.subtract(1, 'hour'), presetAnchor] as [Dayjs, Dayjs] },
      { label: t('execs.range.24h'), value: [presetAnchor.subtract(24, 'hour'), presetAnchor] as [Dayjs, Dayjs] },
      { label: t('execs.range.7d'), value: [presetAnchor.subtract(7, 'day'), presetAnchor] as [Dayjs, Dayjs] },
    ],
    [t, presetAnchor],
  );

  // 次级筛选收起后仍回显有效条件，包括视图回填、浏览器前进后退写入的值。
  const selectionDock = (
    <ContextualActionDock
      position="sticky" placement="bottom" selectedCount={selectedIds.length}
      showEscHint={!isMobile} dismissOnEsc={!pickerOpen && !compareOpen} zIndex={90}
      selectionLabel={(count) => t('bulkOps.selectedCount', { count })}
      onDismiss={() => setSelectedIds([])} dismissLabel={t('execCompare.clearSelection')}
      ariaLabel={t('nav.executions')} testId="executions-bulkbar"
    >
      <Button size="small" icon={<SwapOutlined />} type="primary" disabled={selectedIds.length < 2} onClick={handleOpenCompare}>
        {t('execs.compare', { count: selectedIds.length })}
      </Button>
      <ExecutionsBatchKillButton count={selectedIds.length} busy={batchKill.busy} progress={batchKill.progress} onConfirm={() => void batchKill.run()} />
    </ContextualActionDock>
  );

  return (
    <div className="cx-page cx-list-page exec-history">
      {/* UI-03：页头标准化（原 Typography.Title 区块迁入 PageHeader，刷新进 extra） */}
      <PageHeader
        title={t('execs.title')}
        description={t('execs.description')}
        extra={
          <>
            {/* 审计 P2：导出当前筛选结果的当前页为 CSV（空页禁用，无可导内容）。
                ⚠️ 语义**保持不变**：仍只导这一页。全量导出是右边那个独立按钮。 */}
            <Button type="text" icon={<DownloadOutlined />} disabled={executions.length === 0} onClick={handleExportCsv}>
              {t('execs.exportCsv')}
            </Button>
            {/* 全量导出（GET /tasks/executions/export，@Roles(ADMIN)）。
                与「导出当前页」并列而非替换——两个按钮文案本身就写明了区别
                （一个带「当前页」语义在成功提示里，一个写「导出全部」）。
                非 ADMIN 禁用并在 Tooltip 里说明原因：点一个必然 403 的按钮
                只会让人以为系统坏了。 */}
            <Tooltip title={isAdmin ? t('execs.exportAll.hint') : t('execs.exportAll.adminOnly')}>
              {/* 禁用按钮不触发鼠标事件 → 包一层 span 让 Tooltip 仍能提示 */}
              <span>
                <Button type="text" icon={<DownloadOutlined />} loading={exportingAll} disabled={!isAdmin || exportingAll} aria-busy={exportingAll} onClick={() => void handleExportAll()}>
                  {t('execs.exportAll')}
                </Button>
              </span>
            </Tooltip>
            {/* A11Y-ASYNC-04：全量导出可能几十秒。message.loading 是瞬时 toast，
                读屏用户错过后没有可回访的在途状态。播报文案与 toast 同源（同一
                键），视觉隐藏、礼貌播报；结束清空。样式取共享契约
                （components/a11y/SrAnnouncement），DOM 层级保持不变。 */}
            <span role="status" aria-live="polite" data-testid="execs-export-all-announcement" style={VISUALLY_HIDDEN_STYLE}>
              {exportingAll ? t('execs.exportAll.running') : ''}
            </span>
            <Button icon={<ReloadOutlined />} onClick={() => void refetch()}>{t('execs.refresh')}</Button>
          </>
        }
      />

      {/* UI-16：列表请求失败不再只弹 toast —— 页内原位呈现错误块 + 重试入口
          （写操作失败仍走 toast，语义不变） */}
      {error ? <StateError error={error} title={t('execs.error.title')} onRetry={() => void refetch()} /> : null}

      {summarySnapshot && <ExecutionsSummaryStrip t={t} snapshot={summarySnapshot} statuses={statuses} onToggleStatus={handleToggleStatus} />}

      {/* 2026-10-23：失败原因分布。一次批量故障里，运维真正想知道的是
          「这些失败是不是同一个原因」——是平台侧的 sandbox_unavailable，
          还是几十个任务各自的脚本错误。此前只能一条条点进详情看。
          只在失败 ≥2 条时出现（一条没有"分布"可言）。 */}
      {failureBucketTotal > 1 && (
        <Alert
          type="warning" showIcon className="acf-stagger-item" data-testid="execs-failure-buckets"
          title={
            <Space size={8} wrap>
              <strong>{t('execs.failureBuckets.title', { total: failureBucketTotal })}</strong>
              {failureBuckets.map((b) => (
                <Tag key={b.reason} color={b.reason === 'unknown' ? 'default' : 'red'}>{failureReasonLabel(b.reason, t)} × {b.count}</Tag>
              ))}
            </Space>
          }
        />
      )}

      <section className="cx-card lpx-panel lpx-exec-panel" data-testid="executions-panel" aria-label={t('nav.executions')}>
        <div className="cx-toolbar lpx-exec-toolbar" data-testid="executions-toolbar">
          <div className="exec-query-row">
            <Input
              aria-label={t('execs.searchPlaceholder')} placeholder={t('execs.searchPlaceholder')}
              prefix={<SearchOutlined />} value={search} allowClear
              onChange={e => { setSearch(e.target.value); setPage(1); resetCursorStack(stablePaging); }}
            />
            <Select
              className="lpx-exec-status" mode="multiple" maxTagCount="responsive"
              aria-label={t('execs.statusAll')} placeholder={t('execs.statusAll')} allowClear
              value={selectValueFor(statuses)}
              onChange={(v) => { setStatuses((v as string[]).map(String)); setPage(1); resetCursorStack(stablePaging); }}
              options={STATUS_PARAM_VALUES.map((value) => ({ value, label: statusMap[value].label }))}
            />
            <RangePicker
              className="lpx-exec-picker" showTime format="MM-DD HH:mm" presets={timePresets}
              aria-label={`${t('execs.timeStart')} - ${t('execs.timeEnd')}`}
              placeholder={[t('execs.timeStart'), t('execs.timeEnd')]} value={timeRange}
              onOpenChange={(open) => { setPickerOpen(open); if (open) setPresetAnchor(dayjs()); }}
              onChange={val => { setTimeRange(val as [Dayjs, Dayjs] | null); setPage(1); resetCursorStack(stablePaging); }}
            />
            <div className="exec-query-tools">
              <div className="exec-filter-actions">
                <Button type="text" icon={<FilterOutlined aria-hidden />} aria-expanded={advancedOpen}
                  aria-controls={advancedId} onClick={() => setAdvancedOpen(open => !open)}>
                  {t('execs.moreFilters')}
                  {advancedOpen ? <UpOutlined aria-hidden /> : <DownOutlined aria-hidden />}
                </Button>
                <Button icon={<BookOutlined aria-hidden />} aria-expanded={viewsOpen} aria-controls={viewsId}
                  data-testid="executions-views-toggle" onClick={() => setViewsOpen(open => !open)}>
                  {t('execs.filterViews')}
                  {viewsOpen ? <UpOutlined aria-hidden /> : <DownOutlined aria-hidden />}
                </Button>
                {hasFilters && <Button type="link" onClick={clearFilters}>{t('execs.clearFilters')}</Button>}
              </div>
              {!isMobile && (
                <div className="lpx-exec-head-tools">
                  <ColumnSettingsPopover buttonTestId="executions-column-settings" buttonLabel={t('execs.columnSettings')} options={execColumnOptions(t)} prefs={cols.prefs} hidden={cols.hidden} onToggle={cols.toggle} onMove={cols.move} onReset={cols.reset} />
                  <TableDensityToggle className="lpx-density-toggle" value={tableDensity.density} onChange={tableDensity.setDensity} testId="executions-density-toggle" />
                </div>
              )}
            </div>
          </div>
          <div id={advancedId} className="exec-secondary" hidden={!advancedOpen}>
            <Select aria-label={t('execs.runtimeAll')} placeholder={t('execs.runtimeAll')} allowClear value={runtimeFilter} onChange={v => { setRuntimeFilter(v); setPage(1); resetCursorStack(stablePaging); }} options={Object.keys(RUNTIME_T_KEYS).map(v => ({ value: v, label: runtimeLabel(v, t) }))} />
            <Select aria-label={t('execs.triggerAll')} placeholder={t('execs.triggerAll')} allowClear value={triggerTypeFilter} onChange={v => { setTriggerTypeFilter(v); setPage(1); resetCursorStack(stablePaging); }} options={TRIGGER_OPTIONS.map(v => ({ value: v, label: triggerLabel(v, t) }))} />
            <Input aria-label={t('execs.executorPlaceholder')} placeholder={t('execs.executorPlaceholder')} value={executorFilter} onChange={e => { setExecutorFilter(e.target.value); setPage(1); resetCursorStack(stablePaging); }} allowClear />
          </div>
          <ExecActiveFilters open={advancedOpen} runtimeFilter={runtimeFilter} triggerTypeFilter={triggerTypeFilter} executorFilter={executorFilter} />
        </div>

        {/* 保持挂载，折叠后不丢失已选范围、活动视图或尚未保存的本地名称。 */}
        <div id={viewsId} className="exec-views-panel" hidden={!viewsOpen} role="region" aria-label={t('execs.filterViews')}>
          <strong>{t('execs.accountViews')}</strong>
          <Suspense fallback={<span aria-busy="true" />}>
            <ServerSavedViewsBar className="lpx-sv-bar-inline" scope="executions" projectId={backendProjectId === 'default' ? DEFAULT_PROJECT_ID : (backendProjectId ?? null)} currentFilters={serverViewFilters} onApplyFilters={applyServerExecFilters} />
          </Suspense>
          <strong>{t('execs.browserViews')}</strong>
          <SavedViewsBar views={execViews.views} activeId={activeViewId} onSave={saveExecView} onRename={(id, name) => execViews.rename(id, name)} onRemove={execViews.remove} onApply={applyExecView} onClearActive={() => execViews.activate(null)} />
        </div>

        <div className="cx-card-body cx-card-body--table" onFocusCapture={isMobile ? revealFocusedExecutionControl : undefined}>
          {isMobile ? (
            /* MOBILE-CARD-01：≤768px 卡片列表——此前 375px 下表格横向滚动，表头
               「任务名称」逐字竖排、操作列溢出。卡片视觉已收敛到 .lpx-card
               （勾选+任务名+状态 / 次要行 / 操作行），一屏 3 行信息。 */
            <div className="lpx-card-stack" style={{ padding: 12 }}>
              {shouldShowSkeleton(loading, error, executions.length) ? <LoadingList count={5} /> : executions.length === 0 ? (
                /* P2-1：错误态由上方统一 StateError 承载——这里必须返回 null，
                   否则「执行记录加载失败」与「暂无执行记录 / 前往任务列表」同屏，
                   把「请求失败」误报成「确实没有数据」。 */
                error ? null : (
                /* 空态区分：筛选无匹配给「清除筛选」出口；真空态如实提示
                   （执行记录由任务触发产生，无直接创建入口可引导） */
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={pageOutOfRange
                    ? t('execs.empty.outOfRange', { count: total })
                    : hasFilters ? t('execs.empty.noMatch') : t('execs.empty')}
                >
                  {pageOutOfRange ? (
                    <Button type="link" size="small" onClick={() => setPage(1)}>{t('execs.backToFirstPage')}</Button>
                  ) : hasFilters ? (
                    <Button type="link" size="small" onClick={clearFilters}>{t('execs.clearFilters')}</Button>
                  ) : (
                    <Button type="link" size="small" onClick={() => nav('/tasks')}>{t('execs.guide.goToTasks')}</Button>
                  )}
                </Empty>
                )
              ) : (
                executions.filter((r): r is TaskExecution => r != null).map((r) => (
                  <ExecMobileCard
                    key={r.id}
                    row={r}
                    t={t}
                    statusMap={statusMap}
                    nameOf={nameOf}
                    selected={selectedIds.includes(r.id)}
                    killingId={killingId}
                    onSelectChange={(id, checked) => setSelectedIds((ids) => (checked
                      ? (ids.includes(id) ? ids : [...ids, id])
                      : ids.filter((x) => x !== id)))}
                    onKill={handleKill}
                    onOpen={(row) => nav(`/tasks/${row.taskId}/executions/${row.id}${backendProjectId ? `?project=${encodeURIComponent(backendProjectId)}` : ''}`)}
                  />
                ))
              )}
            </div>
          ) : (
          <Table
            className={`acf-table-enhanced acf-table-striped ${tableDensity.densityClassName}`}
            rootClassName="cx-table-scroll"
            size={tableDensity.tableSize}
            rowKey="id"
            columns={visibleColumns}
            dataSource={executions}
            loading={loading}
            // UI-09：次要列窄屏收起（CSS 媒体查询 .ui09-hide-mobile）+ scroll.x 横向滚动兜底
            // scroll.x 与列宽合计对齐——固定列 775（状态 90 + 触发 90 + 执行器 160 +
            // 开始 130 + 耗时 90 + 操作 210）+ 勾选 32 + 任务/错误两个弹性列各 ~160
            // ≈ 967，取 1158 留出弹性余量（mobile-ui09 用例钉住这个数）。
            // S3（R8）：紧凑五列（状态 118 + 开始 130 + 错误 160 + 操作 210 + 勾选 32
            // = 650）+ 任务列弹性 ≈ 762 内容宽，取 762 不留内部横滚。
            scroll={{ x: isNarrowTable ? 632 : isCompactTable ? 762 : 1158 }}
            rowSelection={rowSelection}
            // §2.1：两种分页形态**互斥**——这是本页最关键的一处语义切换。
            //
            // keyset 模式（开关打开）下 `pagination={false}`：游标分页没有"第 N 页"
            // 这个概念，页码器必须**整体消失**而不是留在原地。若只禁用它、或保留
            // 页码却把 current 硬钉在 1，用户点「第 5 页」会被告知"在第 1 页"，
            // 或更糟——页码变了但列表没变（静默错乱）。宁可没有页码，也不能给一个
            // 骗人的页码。翻页改由底栏自绘的「上一页 / 下一页」承担。
            //
            // OFFSET 模式（开关关闭）保持原样，逐字节不变。
            pagination={tablePagination}
            locale={{
              // 空态区分（与移动端卡片同口径）：筛选无匹配 ≠ 从未有过执行——
              // 前者给「清除筛选」出口，避免用户把筛选打空误读成"执行记录丢了"。
              // UI-08：首屏（无数据未出错）以骨架屏替代 Spin；翻页/刷新仍走表格 loading。
              // P2-1：error 时返回 null——antd 以 `typeof emptyText !== 'undefined'`
              // 判定，null 会真正屏蔽默认「暂无数据」，避免与页首错误块同屏。
              emptyText: error ? null : shouldShowSkeleton(loading, error, executions.length) ? (
                <LoadingTable rows={10} />
              ) : (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    /* F-48：越界页优先于筛选/真空态文案（越界时「没有匹配」同样误导） */
                    pageOutOfRange
                      ? t('execs.empty.outOfRange', { count: total })
                      : hasFilters
                        ? t('execs.empty.noMatch')
                        : t('execs.empty')
                  }
                >
                  {pageOutOfRange ? (
                    <Button type="link" size="small" onClick={() => setPage(1)}>{t('execs.backToFirstPage')}</Button>
                  ) : hasFilters ? (
                    <Button type="link" size="small" onClick={clearFilters}>{t('execs.clearFilters')}</Button>
                  ) : (
                    <Button type="link" size="small" onClick={() => nav('/tasks')}>{t('execs.guide.goToTasks')}</Button>
                  )}
                </Empty>
              ),
            }}
          />
          )}
          {/* 移动工具条只在记录区内吸底，不能覆盖下方普通流的分页。 */}
          {isMobile && selectionDock}
        </div>

        {/* 底栏：左侧真实总数（错误态不出计数），右侧分页。
            自绘分页器：keyset 走游标栈（无页码跳转）；OFFSET 仅在卡片分支补页码器。
            游标分页只有「下一页」令牌，上一页靠游标栈回退；OFFSET 则直接 setPage。
            两者都只有「上一页 / 下一页」+ 总数，表格与移动端卡片共用同一份数据。 */}
        <div className="cx-panel-foot">
          {/* F-44（UIUX 审计 P2-2）：错误态不显示「共 0 条」计数（同上方 StateError 分流） */}
          <div className="exec-page-mode">
            <span className="cx-panel-foot-info" data-testid="executions-total">
              {error ? '' : t('execs.count', { count: total })}
            </span>
            <PagingModePopover stablePaging={stablePaging} onChange={toggleStablePaging} />
          </div>
          {/* P2-1：错误态不渲染任何分页器（桌面 Pagination / 移动端与 keyset 的
              上一页·下一页）——错误块已提供重试入口，此处既无数据可翻又会误导。 */}
          {error ? null : stablePaging || isMobile ? (
            <span className="lpx-pager">
              <Button
                size="small"
                icon={<LeftOutlined />}
                // keyset 栈首禁用；OFFSET 首页禁用
                disabled={stablePaging ? cursorState.index === 0 : page <= 1}
                onClick={stablePaging ? goPrev : () => setPage((p) => Math.max(1, p - 1))}
              >
                {t('execs.pager.prev')}
              </Button>
              <Button
                size="small"
                // keyset 以 nextCursor 判末页；OFFSET 以 total/pageSize 判末页
                disabled={stablePaging ? !canNext : page * pageSize >= total}
                onClick={stablePaging ? goNext : () => setPage((p) => p + 1)}
              >
                {t('execs.pager.next')}
                <RightOutlined />
              </Button>
            </span>
          ) : (
            /* OFFSET 桌面：页码器住在底栏右侧（表格内建分页已关闭），换页与改
               每页条数都要重置游标栈——keyset 下页大小变了，旧游标对应的切片
               边界就不成立了。总数已在左侧 executions-total，不再渲染第二份。 */
            <Pagination
              current={page}
              pageSize={pageSize}
              total={total}
              showSizeChanger
              showTotal={undefined}
              onChange={(p, ps) => {
                setPage(p);
                // antd 的 pageSize 选项本就 ≤100；此处仍统一过闸门，防止受控值
                // 被异常输入（测试/未来自定义选项）带出契约区间。
                setPageSize(parsePageSize(ps));
                resetCursorStack(stablePaging);
              }}
            />
          )}
        </div>
      </section>

      {!isMobile && selectionDock}

      <ExecutionCompareModal open={compareOpen} onClose={() => setCompareOpen(false)} executions={executions} compareIds={selectedIds} />
    </div>
  );
}
