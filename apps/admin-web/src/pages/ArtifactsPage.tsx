/**
 * P1-3「产物库」：跨执行产物聚合视图（GET /artifacts）。
 *
 * ## 筛选口径（与后端契约逐字对齐，不做假过滤）
 * 后端 GET /artifacts 支持 `page / pageSize / applicationId / taskId / q（文件名关键字）/
 * from / to（createdAt 闭区间）/ ext（扩展名白名单）` 八个查询参数，响应是 paginate
 * 信封，`total` 为**过滤后**总数。本页所有过滤器都下推到后端索引表查询，不在前端
 * 做加载后的假全局过滤；分页与总数读真实 `total`，不靠本页行数猜。
 *
 * 入口：侧栏「自动化 → 产物库」、命令面板；任务详情 / 应用详情的「查看全部产物」
 * 携带 taskId / applicationId 深链预填筛选。
 */
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  DatePicker,
  Empty,
  Input,
  Pagination,
  Segmented,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  DownloadOutlined,
  EyeOutlined,
  FolderOpenOutlined,
  HistoryOutlined,
  LinkOutlined,
  ReloadOutlined,
  RightOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import { useAllTasksForNames, useApplicationsList, useArtifactsIndex } from '../api/queries';
import { artifactsApi, type ArtifactRow } from '../api/artifacts';
import { useUrlStateSync } from '../hooks/useUrlStateSync';
import { useIsMobile } from '../hooks/useIsMobile';
import { useDebounce } from '../hooks/useDebounce';
import { useListTableCompact } from './task-list/useListTableCompact';
import { formatArtifactSize } from '../utils/artifactSize';
import { formatDateTime, formatRelativeTime } from '../utils/timeFormat';
import { copyText } from '../utils/clipboard';
import { showApiError } from '../utils/error';
import { DEFAULT_PAGE_SIZE, parsePage, parsePageSize } from '../utils/pageSize';
import { message } from '../utils/toast';
import {
  ARTIFACT_EXTENSION_FILTERS,
  executionDeepLink,
} from '../utils/artifactLibrary';
import PageHeader from '../components/PageHeader';
import PageSkeleton from '../components/PageSkeleton';
import ActionableEmptyState from '../components/feedback/ActionableEmptyState';
import StateError from '../components/StateError';
import ArtifactPreviewModal from '../components/ArtifactPreviewModal';
const ArtifactHubPanel = lazy(() => import('./artifacts/ArtifactHubPanel'));
// VISUAL（列表页 V5）：本片三页私有细节词汇（只消费 --cx-* / --acf-* 令牌）
import '../styles/list-pages-v5.css';
// Round4-B 三页页面级精修（表格密度 / 工具条分组 / 移动卡片节奏）
import './task-list/list-slice.css';
import './artifacts/artifacts.css';

const { Text } = Typography;

/**
 * 深链筛选参数的「前端可发现」校验（P3）：`from/to/ext/q` 由地址栏原样下推后端，
 * 非法 ISO / 白名单外 ext / 超长 q 会稳定 400，页面只剩错误态。这里给出与后端
 * 同口径的最小校验；非法值在 state 初始化、URL→state 回填与请求边界三处统一丢弃
 * （不进入请求），地址栏由 useUrlStateSync 回写清掉，丢弃项在页面上可见。
 *
 * applicationId/taskId 的 UUID 校验不在本片范围（它们只由站内链接生成）。
 */
const ARTIFACT_KEYWORD_MAX_LENGTH = 100;

/**
 * 后端 `@IsCalendarDate()` 的实际准入面（class-validator 0.15.1 → validator 13.15.35，
 * `isISO8601` 默认 `strict: false`）：完整日期 `YYYY-MM-DD` / `YYYYMMDD`，可选
 * `T`/空格分隔的时间（`HH`、`HH:mm`、`HH:mm:ss(.sss)`）与 `Z/z` / `±HH` /
 * `±HHmm` / `±HH:mm` 偏移；另兼容仅日期粒度的 `YYYY` / `YYYY-MM`。
 *
 * 刻意不收周日期（`2026-W45-6`）与序数日期（`2026-365`）：没有字面 Y/M/D 可做
 * 日历回读，`Date.parse` 也不认；也不收 `24:00`（validator 放行 `T24:00`，但 JS
 * 会静默归一成次日，与本文件「非法日期不静默平移」的 fail-closed 纪律冲突）。
 */
const ARTIFACT_DATE_RE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?|(\d{2})(\d{2}))?$/;
const ARTIFACT_TIME_RE =
  /^(\d{2})(?:(:?)(\d{2})(?:\2(\d{2})(?:[.,](\d+))?)?)?(?:([Zz])|([+-])(\d{2})(?::?(\d{2}))?)?$/;

/** 字面 Y/M/D 必须是真实日历日：`2026-02-30` 会被 `Date.parse` 静默归一成 3/2。 */
function isRealArtifactCalendarDay(year: string, month: string, day: string): boolean {
  const dateSegment = `${year}-${month}-${day}`;
  const dayMs = Date.parse(`${dateSegment}T00:00:00Z`);
  return !Number.isNaN(dayMs) && new Date(dayMs).toISOString().slice(0, 10) === dateSegment;
}

/**
 * `from/to` 校验 + 归一：接受后端 validator 的日历日期子集，返回**扩展式** ISO。
 *
 * 归一不是美化，是让「后端 DTO 接受但 `Date.parse` 不认」的值真正可用：
 *   · `20261101` / `20261101T000000Z` → 扩展式（`Date.parse` 与后端 service 的
 *     `new Date()` 都只认扩展式；基本式会让 service 抛 400）；
 *   · `+08` / `+0800` → `+08:00`（同上，`Date.parse('...+08')` 为 NaN）；
 *   · 逗号小数 `,123` → `.123`（validator 收，`Date.parse` 不收）。
 * 非法值返回 undefined，调用方丢弃；`2026-02-30` / `24:00` / 小写 `t` 一律拒绝。
 */
function sanitizeArtifactDate(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const separatorIndex = raw.search(/[T ]/);
  const datePart = separatorIndex === -1 ? raw : raw.slice(0, separatorIndex);
  const timePart = separatorIndex === -1 ? undefined : raw.slice(separatorIndex + 1);
  const dateMatch = ARTIFACT_DATE_RE.exec(datePart);
  if (!dateMatch) return undefined;

  const year = dateMatch[1];
  const month = dateMatch[2] ?? dateMatch[4];
  const day = dateMatch[3] ?? dateMatch[5];
  if (month !== undefined && (Number(month) < 1 || Number(month) > 12)) return undefined;
  if (day !== undefined && (Number(day) < 1 || Number(day) > 31)) return undefined;
  // 月级前缀带时间（validator 接受 `2026-11T00:00`）按 JS/后端 `new Date` 的语义
  // 取当月 1 日；年+时间（`2026T00`）validator 本身就不收，不猜月份。
  const calendarDay =
    day ?? (timePart !== undefined && month !== undefined ? '01' : undefined);
  if (timePart !== undefined && calendarDay === undefined) return undefined;

  let normalizedDate = year;
  if (month !== undefined) normalizedDate += `-${month}`;
  if (calendarDay !== undefined) {
    if (month === undefined || !isRealArtifactCalendarDay(year, month, calendarDay)) {
      return undefined;
    }
    normalizedDate += `-${calendarDay}`;
  }
  if (timePart === undefined) return normalizedDate;

  const timeMatch = ARTIFACT_TIME_RE.exec(timePart);
  if (!timeMatch) return undefined;
  const hour = Number(timeMatch[1]);
  const minute = timeMatch[3] ?? '00';
  const second = timeMatch[4];
  if (hour > 23 || Number(minute) > 59 || (second !== undefined && Number(second) > 59)) {
    return undefined;
  }
  let normalized = `${normalizedDate}T${timeMatch[1]}:${minute}`;
  if (second !== undefined) normalized += `:${second}`;
  if (timeMatch[5]) normalized += `.${timeMatch[5]}`;
  if (timeMatch[6]) {
    normalized += timeMatch[6];
  } else if (timeMatch[7]) {
    const offsetHour = Number(timeMatch[8]);
    const offsetMinute = timeMatch[9] ?? '00';
    if (offsetHour > 23 || Number(offsetMinute) > 59) return undefined;
    normalized += `${timeMatch[7]}${timeMatch[8]}:${offsetMinute}`;
  }
  return normalized;
}

/** `ext` 校验：与后端 `@Transform(trim+toLowerCase)` + `@IsIn(白名单)` 同口径。 */
function sanitizeArtifactExt(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const ext = raw.trim().toLowerCase();
  return (ARTIFACT_EXTENSION_FILTERS as readonly string[]).includes(ext) ? ext : undefined;
}

/** `q` 校验：trim 后长度 ≤ 100（后端 `@MaxLength(100)`；空串按未提供处理）。 */
function sanitizeArtifactQuery(raw: string | null | undefined): string | undefined {
  const q = raw?.trim();
  return q && q.length <= ARTIFACT_KEYWORD_MAX_LENGTH ? q : undefined;
}

/** `from/to` 同时合法但时间反序（后端 `from > to` 直接 400）：反序区间整体丢弃。 */
function isArtifactDateRangeReversed(
  from: string | null | undefined,
  to: string | null | undefined,
): boolean {
  const safeFrom = sanitizeArtifactDate(from);
  const safeTo = sanitizeArtifactDate(to);
  return Boolean(safeFrom && safeTo && Date.parse(safeFrom) > Date.parse(safeTo));
}

/** 成对校验：两端都合法但反序时整体丢弃；单端非法只丢该端（开区间仍合法）。 */
function sanitizeArtifactDateRange(
  from: string | null | undefined,
  to: string | null | undefined,
): { from?: string; to?: string } {
  if (isArtifactDateRangeReversed(from, to)) return {};
  return { from: sanitizeArtifactDate(from), to: sanitizeArtifactDate(to) };
}

type ArtifactDeepLinkFilter = 'from' | 'to' | 'ext' | 'q';

/** 地址栏里实际存在且不合法的筛选参数（空串按「未提供」处理，与 useUrlStateSync 一致）。 */
function invalidArtifactDeepLinkFilters(params: URLSearchParams): ArtifactDeepLinkFilter[] {
  const invalid: ArtifactDeepLinkFilter[] = [];
  for (const key of ['from', 'to'] as const) {
    const raw = params.get(key);
    if (raw && !sanitizeArtifactDate(raw)) invalid.push(key);
  }
  const ext = params.get('ext');
  if (ext && !sanitizeArtifactExt(ext)) invalid.push('ext');
  const q = params.get('q');
  if (q && !sanitizeArtifactQuery(q)) invalid.push('q');
  if (
    !invalid.includes('from') &&
    !invalid.includes('to') &&
    isArtifactDateRangeReversed(params.get('from'), params.get('to'))
  ) {
    invalid.push('from', 'to');
  }
  return invalid;
}

/**
 * 非法深链筛选的可见提示：URL 被 useUrlStateSync 清掉后提示仍保留（直到用户关闭），
 * 避免「链接里的筛选悄悄没生效」。再次进入带非法参数的新深链会重新出现。
 */
function InvalidDeepLinkFilterNotice() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const [invalid, setInvalid] = useState<ArtifactDeepLinkFilter[]>(() =>
    invalidArtifactDeepLinkFilters(searchParams),
  );
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    const next = invalidArtifactDeepLinkFilters(searchParams);
    if (next.length === 0) return;
    setInvalid((prev) => (prev.join(',') === next.join(',') ? prev : next));
    setDismissed(false);
  }, [searchParams]);
  if (invalid.length === 0 || dismissed) return null;
  return (
    <Alert
      type="warning"
      showIcon
      closable
      data-testid="artifacts-invalid-deep-link"
      style={{ marginBottom: 16 }}
      title={t('artifactLibrary.filter.invalidDeepLink', { fields: invalid.join(', ') })}
      onClose={() => setDismissed(true)}
    />
  );
}

/**
 * URL→state 回填会逐字段写入 from/to；两端都合法但反序时后端的 `from > to` 校验
 * 会 400。请求边界（sanitizeArtifactDateRange）已兜底不发，这里再把 state/URL 里的
 * 反序值清掉，避免地址栏长期挂着一个无效区间。
 */
function useArtifactDateRangeGuard(
  from: string | undefined,
  to: string | undefined,
  setFrom: (value: string | undefined) => void,
  setTo: (value: string | undefined) => void,
): void {
  useEffect(() => {
    if (isArtifactDateRangeReversed(from, to)) {
      setFrom(undefined);
      setTo(undefined);
    }
  }, [from, to, setFrom, setTo]);
}

/**
 * 下载连点保护：同一次执行内产物名唯一，但本页是跨执行聚合视图，故按行 id 去重。
 * 与 `useTaskDefinitionExport` 的 `inFlightRef` 同口径——用**同步**闸门而非 state：
 * state 要等下一次渲染才可见，同一 tick 的两次 click 会读到同一个旧闭包、飞出两个
 * 请求；Set 在第一次调用即写入，第二次立刻短路，finally 释放（含失败路径）。
 * 放在模块级还有一层好处：主组件函数体已顶到 size-caps 的 299/300，不能再增行。
 */
const inFlightDownloads = new Set<string>();
async function runArtifactDownload(
  row: ArtifactRow,
  t: ReturnType<typeof useTranslation>['t'],
): Promise<void> {
  if (inFlightDownloads.has(row.id)) return;
  inFlightDownloads.add(row.id);
  try {
    await artifactsApi.downloadArtifact(row.executionId, row.name);
    message.success(t('artifactLibrary.preview.downloadOk'));
  } catch (err: unknown) {
    showApiError(err, t('artifacts.downloadFail'));
  } finally {
    inFlightDownloads.delete(row.id);
  }
}

interface ArtifactFilterBarProps {
  applicationId?: string;
  taskId?: string;
  q?: string;
  from?: string;
  to?: string;
  ext?: string;
  hasFilters?: boolean;
  appOptions: { value: string; label: string }[];
  taskOptions: { value: string; label: string }[];
  extOptions: { value: string; label: string }[];
  onApplicationChange: (value?: string) => void;
  onTaskChange: (value?: string) => void;
  onQChange: (value?: string) => void;
  onRangeChange: (range: [string, string] | undefined) => void;
  onExtChange: (value?: string) => void;
  onClearFilters?: () => void;
}

/** 筛选工具栏：应用 / 任务 / 文件名关键字 / 产出时间范围 / 扩展名，全部下推后端索引查询。 */
function ArtifactFilterBar({
  applicationId,
  taskId,
  q,
  from,
  to,
  ext,
  hasFilters,
  appOptions,
  taskOptions,
  extOptions,
  onApplicationChange,
  onTaskChange,
  onQChange,
  onRangeChange,
  onExtChange,
  onClearFilters,
}: ArtifactFilterBarProps) {
  const { t } = useTranslation();
  const rangeValue: [Dayjs, Dayjs] | null =
    from && to ? [dayjs(from), dayjs(to)] : null;
  return (
    <>
      <div className="cx-toolbar-row artifacts-filter-row">
        <Input.Search
          className="cx-toolbar-search"
          allowClear
          maxLength={ARTIFACT_KEYWORD_MAX_LENGTH}
          placeholder={t('artifactLibrary.filter.keywordPlaceholder')}
          value={q}
          onChange={(e) => onQChange(e.target.value || undefined)}
        />
        <Select
          allowClear
          showSearch
          optionFilterProp="label"
          style={{ minWidth: 160 }}
          placeholder={t('artifactLibrary.filter.allApplication')}
          value={applicationId}
          options={appOptions}
          onChange={(v) => onApplicationChange(v || undefined)}
        />
        <Select
          allowClear
          showSearch
          optionFilterProp="label"
          style={{ minWidth: 160 }}
          placeholder={t('artifactLibrary.filter.allTask')}
          value={taskId}
          options={taskOptions}
          onChange={(v) => onTaskChange(v || undefined)}
        />
      </div>
      <div className="cx-toolbar-row artifacts-filter-row">
        <DatePicker.RangePicker
          allowClear
          value={rangeValue}
          onChange={(dates) => {
            if (!dates || !dates[0] || !dates[1]) {
              onRangeChange(undefined);
              return;
            }
            onRangeChange([
              dates[0].startOf('day').toISOString(),
              dates[1].endOf('day').toISOString(),
            ]);
          }}
        />
        <Select
          allowClear
          showSearch
          optionFilterProp="label"
          style={{ minWidth: 140 }}
          placeholder={t('artifactLibrary.filter.allType')}
          value={ext}
          options={extOptions}
          onChange={(v) => onExtChange(v || undefined)}
        />
        {hasFilters && onClearFilters && (
          <Button size="small" onClick={onClearFilters}>
            {t('common.clearFilters')}
          </Button>
        )}
      </div>
    </>
  );
}

interface ArtifactColumnsDeps {
  taskMap: Record<string, string>;
  appMap: Record<string, string>;
  onPreview: (row: ArtifactRow) => void;
  onDownload: (row: ArtifactRow) => void;
  onCopyLink: (row: ArtifactRow) => void;
  onGoto: (row: ArtifactRow) => void;
}

/** 表格列定义抽离到模块级，避免主组件函数体越过 size-caps 函数体上限。 */
function buildArtifactColumns(
  t: ReturnType<typeof useTranslation>['t'],
  { taskMap, appMap, onPreview, onDownload, onCopyLink, onGoto }: ArtifactColumnsDeps,
  compact = false,
) {
  const columns = [
    {
      title: t('artifactLibrary.col.name'),
      dataIndex: 'name',
      key: 'name',
      minWidth: compact ? 190 : 220,
      ellipsis: { showTitle: false },
      render: (name: string, row: ArtifactRow) => (
        <Text
          code
          ellipsis={{ tooltip: `${name} (${t('artifactLibrary.preview.sha256')}: ${row.sha256})` }}
          style={{ fontSize: 12, maxWidth: '100%' }}
        >
          {name}
        </Text>
      ),
    },
    {
      title: t('artifactLibrary.col.typeSize'),
      key: 'typeSize',
      width: 150,
      render: (_: unknown, row: ArtifactRow) => {
        const ext = row.name.includes('.') ? row.name.split('.').pop()!.toUpperCase() : '—';
        return (
          <Space size={6}>
            <Tag>{ext}</Tag>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {formatArtifactSize(row.size)}
            </Text>
          </Space>
        );
      },
    },
    {
      title: t('artifactLibrary.col.execution'),
      dataIndex: 'executionId',
      key: 'executionId',
      width: compact ? 120 : 150,
      render: (execId: string, row: ArtifactRow) => (
        <Link to={executionDeepLink(row)} title={execId}>
          #{execId.slice(0, 8)}
        </Link>
      ),
    },
    {
      title: t('artifactLibrary.col.taskApp'),
      key: 'taskApp',
      minWidth: compact ? 130 : undefined,
      render: (_: unknown, row: ArtifactRow) => (
        <div>
          <Link to={`/tasks/${row.taskId}`}>{taskMap[row.taskId] ?? row.taskId}</Link>
          {row.applicationId && (
            <div>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {appMap[row.applicationId] ?? row.applicationId}
              </Text>
            </div>
          )}
        </div>
      ),
    },
    {
      title: t('artifactLibrary.col.time'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 150,
      render: (v: string) => (
        <Tooltip title={formatDateTime(v)}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {formatRelativeTime(v, t)}
          </Text>
        </Tooltip>
      ),
    },
    {
      title: t('artifactLibrary.col.action'),
      key: 'action',
      width: compact ? 220 : 290,
      render: (_: unknown, row: ArtifactRow) => (
        <Space size={4} wrap>
          <Button size="small" icon={<EyeOutlined />} onClick={() => onPreview(row)}>
            {t('artifactLibrary.action.preview')}
          </Button>
          <Button size="small" icon={<DownloadOutlined />} onClick={() => onDownload(row)}>
            {t('artifactLibrary.action.download')}
          </Button>
          <Tooltip title={t('artifactLibrary.action.copyLink')}>
            <Button
              size="small"
              icon={<LinkOutlined aria-hidden />}
              aria-label={t('artifactLibrary.action.copyLink')}
              onClick={() => onCopyLink(row)}
            />
          </Tooltip>
          <Button
            size="small"
            type="link"
            onClick={() => onGoto(row)}
            icon={<RightOutlined />}
          >
            {t('artifactLibrary.action.gotoExecution')}
          </Button>
        </Space>
      ),
    },
  ];
  if (!compact) return columns;
  // AR-389-02：<1440 收掉「类型/大小」「产出时间」两列，名称/执行/任务/操作保留。
  return columns.filter((column) => column.key !== 'typeSize' && column.key !== 'createdAt');
}

/**
 * 产物库 · 移动端卡片（模块级，与 `buildArtifactColumns` 同一先例：把组件函数体
 * 从 size-caps 的函数体上限里挪出来，判据与行为不变）。
 *
 * 一屏 3 行信息：文件名 + 大小 / 任务·应用 + 来源执行·产出时间 / 操作。
 * 视觉走 `list-pages-v5.css` 的 `.lpx-card*`，与桌面表格同一份数据。
 */
function renderArtifactCard(
  t: ReturnType<typeof useTranslation>['t'],
  row: ArtifactRow,
  deps: {
    taskMap: Record<string, string>;
    appMap: Record<string, string>;
    onPreview: (row: ArtifactRow) => void;
    onDownload: (row: ArtifactRow) => void;
    onCopyLink: (row: ArtifactRow) => void;
  },
) {
  const { taskMap, appMap, onPreview, onDownload, onCopyLink } = deps;
  const taskName = taskMap[row.taskId] ?? row.taskId;
  const appName = row.applicationId ? appMap[row.applicationId] ?? row.applicationId : null;
  return (
    <article className="lpx-card" key={row.id} data-testid="artifacts-mobile-card">
      <div className="lpx-card-head">
        <div className="lpx-card-title lpx-mono lpx-ellipsis" title={row.name}>{row.name}</div>
        <span className="lpx-num lpx-sub">{formatArtifactSize(row.size)}</span>
      </div>
      <div className="lpx-card-meta">
        <Link to={`/tasks/${row.taskId}`} title={taskName} className="lpx-ellipsis">{taskName}</Link>
        {appName && (
          <>
            <span aria-hidden>·</span>
            <span className="lpx-ellipsis" title={appName}>{appName}</span>
          </>
        )}
      </div>
      <div className="lpx-card-meta lpx-num">
        <Link to={executionDeepLink(row)} title={row.executionId}>#{row.executionId.slice(0, 8)}</Link>
        <span aria-hidden>·</span>
        <span>{formatRelativeTime(row.createdAt, t)}</span>
      </div>
      <div className="lpx-card-actions">
        <Button size="small" icon={<EyeOutlined />} onClick={() => onPreview(row)}>
          {t('artifactLibrary.action.preview')}
        </Button>
        <Button size="small" icon={<DownloadOutlined />} onClick={() => onDownload(row)}>
          {t('artifactLibrary.action.download')}
        </Button>
        <Tooltip title={t('artifactLibrary.action.copyLink')}>
          <Button
            size="small"
            icon={<LinkOutlined aria-hidden />}
            aria-label={t('artifactLibrary.action.copyLink')}
            onClick={() => onCopyLink(row)}
          />
        </Tooltip>
      </div>
    </article>
  );
}

/** 空态渲染（模块级，避免主组件函数体越过 size-caps 的 300 行上限）。 */
function renderArtifactsEmpty(
  t: ReturnType<typeof useTranslation>['t'],
  opts: {
    outOfRange: boolean;
    total: number;
    hasFilters: boolean;
    onFirst: () => void;
    onClear: () => void;
    onOpenWorkbench: () => void;
    onOpenExecutions: () => void;
  },
) {
  const {
    outOfRange,
    total,
    hasFilters,
    onFirst,
    onClear,
    onOpenWorkbench,
    onOpenExecutions,
  } = opts;
  if (outOfRange) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={t('artifactLibrary.empty.outOfRange', { count: total })}
      >
        <Button type="primary" onClick={onFirst}>
          {t('artifactLibrary.backToFirstPage')}
        </Button>
      </Empty>
    );
  }
  if (hasFilters) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={t('artifactLibrary.empty.noMatch')}
      >
        <Button type="link" size="small" onClick={onClear}>
          {t('artifactLibrary.clearFilters')}
        </Button>
      </Empty>
    );
  }
  return (
    <ActionableEmptyState
      testId="artifacts-empty-starters"
      dataKind="zero"
      icon={<FolderOpenOutlined aria-hidden />}
      title={t('artifactLibrary.emptyStarter.title')}
      description={t('artifactLibrary.empty.desc')}
      startersLabel={t('artifactLibrary.emptyStarter.guide')}
      starters={[
        {
          key: 'workbench',
          title: t('artifactLibrary.emptyStarter.workbench.title'),
          description: t('artifactLibrary.emptyStarter.workbench.desc'),
          badge: t('artifactLibrary.emptyStarter.workbench.badge'),
          icon: <ThunderboltOutlined />,
          testId: 'artifacts-starter-workbench',
          onClick: onOpenWorkbench,
        },
        {
          key: 'executions',
          title: t('artifactLibrary.emptyStarter.executions.title'),
          description: t('artifactLibrary.emptyStarter.executions.desc'),
          icon: <HistoryOutlined />,
          testId: 'artifacts-starter-executions',
          onClick: onOpenExecutions,
        },
      ]}
    />
  );
}

export default function ArtifactsPage() {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const nav = useNavigate();
  const isMobile = useIsMobile();
  const [libraryView, setLibraryView] = useState<'executions' | 'hub'>('executions');
  // AR-389-02：<1440 收掉类型/大小与产出时间两列；移动端卡片继续用全列。
  const isCompactTable = useListTableCompact() && !isMobile;

  // ── URL 双向同步：筛选与分页都进地址栏，支持从详情页深链预填 ──────────────
  const [searchParams] = useSearchParams();
  const [page, setPage] = useState(() => parsePage(searchParams.get('page')));
  const [pageSize, setPageSize] = useState(() =>
    parsePageSize(searchParams.get('pageSize')),
  );
  // 深链首屏：筛选必须与 page/pageSize 一样从 URL 同步初始化。只靠 useUrlStateSync
  // 的挂载后 effect 回填会让第一帧先发「无过滤」请求：不仅多打一发，未过滤响应的
  // total 还会在桌面端越界钳制里把 ?page=3&taskId=... 的页码静默改成 1。
  const [applicationId, setApplicationId] = useState(searchParams.get('applicationId') || undefined);
  const [taskId, setTaskId] = useState(searchParams.get('taskId') || undefined);
  const [q, setQ] = useState(sanitizeArtifactQuery(searchParams.get('q')));
  const initialRange = sanitizeArtifactDateRange(searchParams.get('from'), searchParams.get('to'));
  const [from, setFrom] = useState(initialRange.from);
  const [to, setTo] = useState(initialRange.to);
  const [ext, setExt] = useState(sanitizeArtifactExt(searchParams.get('ext')));
  // 文件名关键字防抖：输入框即时回显 q，列表查询跟随 debounced 值，
  // 避免每击键向后端索引表打一发请求（与 TaskListPage/ProjectsPage 同口径）。
  const debouncedQ = useDebounce(q);

  useUrlStateSync(
    { page, pageSize, applicationId, taskId, q: debouncedQ, from, to, ext },
    {
      page: 1,
      pageSize: DEFAULT_PAGE_SIZE,
      applicationId: undefined,
      taskId: undefined,
      q: undefined,
      from: undefined,
      to: undefined,
      ext: undefined,
    },
    {
      page: (v) => setPage(parsePage(v)),
      pageSize: (v) => setPageSize(parsePageSize(v)),
      applicationId: (v) => setApplicationId(v || undefined),
      taskId: (v) => setTaskId(v || undefined),
      q: (v) => setQ(sanitizeArtifactQuery(v)),
      from: (v) => setFrom(sanitizeArtifactDate(v)),
      to: (v) => setTo(sanitizeArtifactDate(v)),
      ext: (v) => setExt(sanitizeArtifactExt(v)),
    },
  );
  useArtifactDateRangeGuard(from, to, setFrom, setTo);

  const indexQuery = {
    // 请求边界兜底：任何 state 写入路径都发不出 page>10000（后端 @Max(10000)）。
    page: parsePage(page),
    pageSize,
    applicationId: applicationId || undefined,
    taskId: taskId || undefined,
    q: sanitizeArtifactQuery(debouncedQ),
    ...sanitizeArtifactDateRange(from, to),
    ext: sanitizeArtifactExt(ext),
  };
  const { data: indexPage, isLoading, isFetching, isError, error, refetch } =
    useArtifactsIndex(indexQuery);

  // 下拉候选 + 名称解析（后端索引行只带 id 列，名字回查应用/任务列表）。
  // 任务名字典走共享 listAll 分页 hook（与 DAG 取数同策，但用独立缓存键）：
  // 逐页聚合全量任务的 id+name 投影；上限 TASK_LIST_MAX_PAGES=20 页 / 2000
  // 任务，超额抛错而非静默截断。listAll 失败时 data 为 undefined，下方仍
  // 回退显示 taskId，不制造新的崩溃面。
  const { data: apps } = useApplicationsList();
  const { data: allTasks } = useAllTasksForNames();

  const appMap = useMemo(() => {
    const m: Record<string, string> = {};
    for (const a of apps ?? []) m[a.id] = a.name || a.id;
    return m;
  }, [apps]);

  const taskMap = useMemo(() => {
    const m: Record<string, string> = {};
    for (const task of allTasks?.items ?? []) m[task.id] = task.name || task.id;
    return m;
  }, [allTasks]);

  const [previewRow, setPreviewRow] = useState<ArtifactRow | null>(null);

  const list = indexPage?.items ?? [];
  // 真实总数：直接读后端过滤后的 total，不再用「本页行数 == pageSize」猜下一页。
  const total = indexPage?.total ?? 0;
  const totalPages = indexPage?.totalPages;
  const hasFilters = Boolean(
    applicationId || taskId || q?.trim() || from || to || ext,
  );
  // 有数据但当前页越界（深链 ?page=999）不是空库：文案与出口都要区分。
  const outOfRange =
    totalPages !== undefined && totalPages >= 1 && page > totalPages;
  // 桌面端分页器会把越界 current 视觉夹到末页却不触发 onChange；数据到达后主动
  // 钳制到 totalPages。真·空库（后端 paginate 对 total=0 返回 totalPages=0）时
  // 残留的 page>1 也收回第 1 页。移动端保留「当前页无数据 + 回到第一页」出口（同 ProjectsPage）。
  useEffect(() => {
    if (indexPage && !isError && total === 0 && page > 1) setPage(1);
    else if (!isMobile && totalPages !== undefined && totalPages >= 1 && page > totalPages) setPage(totalPages);
  }, [indexPage, isError, isMobile, page, total, totalPages]);

  const resetPage = () => setPage(1);

  // 连点保护见模块级 runArtifactDownload 的同步 Set 闸门（state 闸门挡不住同一 tick 的第二击）。
  const handleDownload = (row: ArtifactRow) => { void runArtifactDownload(row, t); };

  const handleCopyLink = async (row: ArtifactRow) => {
    const url = `${window.location.origin}${executionDeepLink(row)}`;
    const ok = await copyText(url);
    if (ok) message.success(t('stateError.copySuccess'));
    else message.error(t('stateError.copyFailed'));
  };

  const appOptions = (apps ?? []).map((a) => ({ value: a.id, label: a.name || a.id }));
  const taskOptions = (allTasks?.items ?? []).map((task) => ({
    value: task.id,
    label: task.name || task.id,
  }));
  const extOptions = ARTIFACT_EXTENSION_FILTERS.map((e) => ({
    value: e,
    label: e.toUpperCase(),
  }));

  const columns = buildArtifactColumns(
    t,
    {
      taskMap,
      appMap,
      onPreview: (row) => setPreviewRow(row),
      onDownload: handleDownload,
      onCopyLink: handleCopyLink,
      onGoto: (row) => nav(executionDeepLink(row)),
    },
    isCompactTable,
  );

  const clearAllFilters = () => {
    setApplicationId(undefined);
    setTaskId(undefined);
    setQ(undefined);
    setFrom(undefined);
    setTo(undefined);
    setExt(undefined);
    resetPage();
  };

  const renderEmpty = () => renderArtifactsEmpty(t, {
    outOfRange,
    total,
    hasFilters,
    onFirst: () => setPage(1),
    onClear: clearAllFilters,
    onOpenWorkbench: () => nav('/workbench'),
    onOpenExecutions: () => nav('/executions'),
  });

  // VISUAL（列表页 V5）：三页统一骨架——页头 → 页级计数 → 一张面板（卡头 + 工具条
  // + 贴边表格 + 底栏分页）。五个筛选控件不再铺在页头下面当一排裸控件：它们收进
  // 所属面板的 cx-toolbar，与所过滤的表格同卡。
  return (
    <div className="cx-page cx-list-page" data-testid="artifacts-page">
      <PageHeader
        title={t('artifactLibrary.title')}
        description={t('artifactLibrary.description')}
        extra={
          <Space wrap>
            <Segmented<'executions' | 'hub'>
              size="small"
              value={libraryView}
              onChange={(val) => setLibraryView(val)}
              data-testid="artifacts-view-switch"
              options={[
                { value: 'executions', label: isEn ? 'Execution Artifacts' : '执行产物索引' },
                { value: 'hub', label: isEn ? 'Unified Deliverable Hub' : '统一交付物中心' },
              ]}
            />
            {libraryView === 'executions' ? (
              <Button icon={<ReloadOutlined aria-hidden />} onClick={() => void refetch()} loading={isLoading}>
                {t('sops.refresh')}
              </Button>
            ) : null}
          </Space>
        }
      />

      {libraryView === 'hub' ? (
        <Suspense fallback={<PageSkeleton variant="cards" rows={4} />}>
          <ArtifactHubPanel taskId={taskId} onNavigate={(deepLink) => nav(deepLink)} />
        </Suspense>
      ) : (
      <>
      <InvalidDeepLinkFilterNotice />

      {isError ? (
        <StateError error={error} onRetry={() => refetch()} title={t('artifactLibrary.error.title')} />
      ) : null}

      <section className="cx-card lpx-panel" data-testid="artifacts-panel">
        <div className="cx-card-head">
          <div>
            <h2 className="cx-card-title">{t('nav.artifacts')}</h2>
            <p className="cx-card-sub">{t('artifactLibrary.filter.note')}</p>
          </div>
        </div>

        <div className="cx-toolbar" data-testid="artifacts-toolbar">
          {/* 筛选口径说明原先是一条常驻 Alert，占了首屏一整条高度却只在说「支持
              哪些筛选」——它现在进卡头副标题（cx-card-sub），说明与控件同卡。 */}
          <ArtifactFilterBar
            applicationId={applicationId}
            taskId={taskId}
            q={q}
            from={from}
            to={to}
            ext={ext}
            hasFilters={hasFilters}
            appOptions={appOptions}
            taskOptions={taskOptions}
            extOptions={extOptions}
            onApplicationChange={(v) => {
              setApplicationId(v);
              resetPage();
            }}
            onTaskChange={(v) => {
              setTaskId(v);
              resetPage();
            }}
            onQChange={(v) => {
              setQ(v);
              resetPage();
            }}
            onRangeChange={(range) => {
              setFrom(range?.[0]);
              setTo(range?.[1]);
              resetPage();
            }}
            onExtChange={(v) => {
              setExt(v);
              resetPage();
            }}
            onClearFilters={clearAllFilters}
          />
        </div>

        <div className="cx-card-body cx-card-body--table">
          {isLoading ? (
            <div style={{ padding: 16 }}>
              <PageSkeleton variant="table" rows={6} />
            </div>
          ) : isError ? null : list.length === 0 ? (
            <div style={{ padding: 24 }}>{renderEmpty()}</div>
          ) : isMobile ? (
            // P2：移动端与桌面共用同一套 total/showTotal/分页回调，旧结果保留 + 更新中旋转。
            <Spin spinning={isFetching}>
              <div className="lpx-card-stack" style={{ padding: 12 }}>
                {list.map((row) => renderArtifactCard(t, row, {
                  taskMap,
                  appMap,
                  onPreview: setPreviewRow,
                  onDownload: handleDownload,
                  onCopyLink: handleCopyLink,
                }))}
              </div>
            </Spin>
          ) : (
            <Spin spinning={isFetching}>
              <Table
                rowKey="id"
                columns={columns}
                dataSource={list}
                loading={isFetching}
                // 版式（列表页 V5）：表格自身**不渲染**页码器——页码器统一住在
                // 底栏 `cx-panel-foot`，与左侧真实总数同一条底带。antd 的内建页码器
                // 自带一条 border-top，与 panel-foot 叠成「两条底带」。
                pagination={false}
                scroll={{ x: isCompactTable ? 660 : 1130 }}
              />
            </Spin>
          )}
        </div>

        {/* 底栏：左侧真实总数（错误态不出计数），右侧分页。移动端与桌面共用一套
            分页回调（P2：旧结果保留 + 更新中由上方 Spin 提示）。 */}
        <div className="cx-panel-foot">
          <span className="cx-panel-foot-info" data-testid="artifacts-total">
            {isError ? '' : t('artifactLibrary.total', { count: total })}
          </span>
          {total > 0 && !isError ? (
            <Pagination
              current={page}
              pageSize={pageSize}
              // 真实 total（后端过滤后总数）；页码器与总数都以它为准。
              total={total}
              showSizeChanger={false}
              // 总数已在左侧 artifacts-total，不再渲染第二份。
              showTotal={undefined}
              onChange={(nextPage, nextPageSize) => {
                setPage(nextPage);
                setPageSize(parsePageSize(nextPageSize));
              }}
            />
          ) : null}
        </div>
      </section>

      <ArtifactPreviewModal key={previewRow?.id ?? 'closed'} row={previewRow} onClose={() => setPreviewRow(null)} />
      </>
      )}
    </div>
  );
}
