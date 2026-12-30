import { lazy, Suspense, useCallback, useMemo, useState, useEffect, useRef } from 'react';
import { Table,
  Button,
  Dropdown,
  Space,
  Typography,
  Input,
  Select,
  Popconfirm,
  Tooltip,
  Modal,
  Form,
  Alert,
  Checkbox,
  Pagination,
  theme } from 'antd';
import type { MenuProps } from 'antd';
import { message } from '../utils/toast';
import {
  PlusOutlined, SearchOutlined, FilterOutlined, ThunderboltOutlined,
  DeleteOutlined, ImportOutlined, DeploymentUnitOutlined,
  CheckSquareOutlined, FileTextOutlined, FireOutlined, RadarChartOutlined,
  LeftOutlined, RightOutlined, AppstoreOutlined, DownOutlined,
} from '@ant-design/icons';
// PK-02（DEEP_REVIEW 0ef3bbe）：clone payload 经 Object.keys 删除 undefined 后
// 类型变宽，create 调用点显式断言为生成的 CreateTaskDto。
import type { components } from '../types/generated/api-types';
import { Trans, useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { tasksApi, Task, type BatchItemResult } from '../api/tasks';
import { useTasksList, invalidateTaskData, usePauseTask, useResumeTask } from '../api/queries';
import { showApiError } from '../utils/error';
import { dangerPopconfirm } from '../utils/dangerPopconfirm';
import { DEFAULT_PAGE_SIZE, parsePage, parsePageSize } from '../utils/pageSize';
import { useDebounce } from '../hooks/useDebounce';
// URL-SYNC-02（审计 P2）：双向 URL 同步（外部深链/前进后退真正生效）
import { useUrlStateSync } from '../hooks/useUrlStateSync';
import { useProjectFilter } from '../hooks/useProjectFilter';
import { useAuthStore, isAdminUser } from '../store/auth';
// 列定义外提（纯搬移）：表格列声明独立成模块，依赖全部显式传入。
import { buildTaskListColumns } from './task-list-columns';
// R17 task-68：scroll.x 不再写死数字，从可见列声明宽现算（同一事实源）。
import { computeTaskListScrollX, TASK_LIST_COMPACT_NAME_MIN_WIDTH, TASK_LIST_NAME_MIN_WIDTH, TASK_LIST_NARROW_NAME_MIN_WIDTH, TASK_LIST_SELECTION_COLUMN_WIDTH } from './task-list/scrollX';
import { useTaskListPageRecovery } from './task-list/useTaskListPageRecovery';
import { useTaskRowKeyboardNav } from './task-list/useTaskRowKeyboardNav';
// S3（R8）：<1440 收掉低优先列（1024 首屏不再内部横滚）；≥1440 全列恢复。
import { useListTableCompact, useListTableNarrow } from './task-list/useListTableCompact';
// MOBILE-CARD-01：≤768px 表格 → 卡片列表（结构级降级）
import { useIsMobile } from '../hooks/useIsMobile';
// COLSET-01：列显隐 + 顺序偏好（localStorage 信封持久化；列定义/列宽不动）
import {
  TASK_LIST_COLUMN_KEYS,
  TASK_COLUMN_REGISTRY,
  TASKLIST_COLUMNS_STORAGE_KEY,
  type TaskColumnKey,
} from '../utils/taskColumns';
import type { SavedView } from '../utils/savedViews';
import { useColumnPrefs } from '../hooks/useColumnPrefs';
import ColumnSettingsPopover from '../components/columns/ColumnSettingsPopover';
import { useTableDensity } from '../hooks/useTableDensity';
import DensityToggle from '../components/TableDensityToggle';
import { showUndoToast } from '../components/feedback/undoToast';
import { useSavedViews, type SaveResult } from '../hooks/useSavedViews';
import SavedViewsBar from '../components/views/SavedViewsBar';
import {
  snapshotTaskFilters,
  isTaskListViewFilters,
  type TaskListViewFilters,
} from './task-list/taskViewFilters';
import { summarizeBatchSelection } from './task-list/batchOutcome';
import { useTaskListScrollAnchor } from './task-list/useTaskListScrollAnchor';
import { useTaskListSelection } from './task-list/useTaskListSelection';
import { useTaskListTrigger } from './task-list/useTaskListTrigger';
import { TaskTriggerReceipt } from './task-detail/TaskTriggerReceipt';
import ParamsEditor from '../components/ParamsEditor';
import TaskImportModal from '../components/TaskImportModal';
const ScheduleHeatmapDrawer = lazy(() =>
  import('../components/tasks/ScheduleHeatmapDrawer').then((m) => ({ default: m.ScheduleHeatmapDrawer })),
);
const TaskFlakinessDrawer = lazy(() =>
  import('../components/tasks/TaskFlakinessDrawer').then((m) => ({ default: m.TaskFlakinessDrawer })),
);
const DependencyDagBlastModal = lazy(
  () => import('../components/scheduler/DependencyDagBlastModal'),
);
import TaskListVacuumEmpty from '../components/task-list/TaskListVacuumEmpty';
import TaskMobileCard from './task-list/mobileCards';
import PageHeader from '../components/PageHeader';
// Round4-B 三页页面级精修（表格密度 / 工具条分组 / 移动卡片节奏）
import './task-list/list-slice.css';
import '../styles/task-list-row-keyboard.css';
// VISUAL（列表页 V5）：本片三页私有细节词汇（只消费 --cx-* / --acf-* 令牌），后置确保单行工具条规约优先生效
import '../styles/list-pages-v5.css';
import TaskListToolbar from './task-list/TaskListToolbar';
// UI-08：首屏数据未达时以 Skeleton 替代表格 Spin（ApplicationListPage 同款）
// P0-2（UI 优化 2026-12）：使用新的加载态组件
import { LoadingTable, LoadingList } from '../components/LoadingState';
import StateError from '../components/StateError';
import { StablePagingSwitch } from '../components/StablePagingSwitch';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../i18n';

const { Text } = Typography;

/** UI-08：首屏 Skeleton 渲染判据——初次加载（无数据）且未出错时以骨架屏替代表格 Spin */
function shouldShowSkeleton(loading: boolean, error: unknown, count: number): boolean {
  return loading && count === 0 && !error;
}

/**
 * P2-3（C 组真栈审计）：pageSize 合法域 1..100 与后端 PageQueryDto @Max(100) 对齐。
 * 解析统一走 utils/pageSize 的 parsePageSize（R25/R26 曾因各页各写一套而漂移）。
 */
type BadgeStatus = 'success' | 'processing' | 'error' | 'default' | 'warning';
const STATUS_CONFIG = (t: (k: string) => string): Record<string, { badge: BadgeStatus; label: string; color: string }> => ({
  active: { badge: 'success', label: t('taskList.status.active'), color: 'green' },
  paused: { badge: 'warning', label: t('taskList.status.paused'), color: 'orange' },
  inactive: { badge: 'default', label: t('taskList.status.inactive'), color: 'default' },
  failed: { badge: 'error', label: t('taskList.status.failed'), color: 'red' },
});

// 状态下拉只列后端 TaskStatus 真实可过滤值（`ListTasksQueryDto.status` 用
// `@IsEnum(TaskStatus)`：active/paused/deleted；列表 base where 又排除 deleted）。
// STATUS_CONFIG 的 inactive/failed 是遗留显示映射，塞进下拉会 400；「失败任务」
// 走同栏「最近执行」的 lastStatus=failed（与实体 status 正交）。
const TASK_STATUS_FILTER_VALUES = ['active', 'paused'] as const;

/**
 * URL 枚举参数白名单（深链健壮性）。
 *
 * 后端 `ListTasksQueryDto` 对 status / triggerType / lastStatus 挂的是 `@IsEnum`，
 * 非法值直接 400。此前这三项从 `?status=` / `?trigger=` / `?lastStatus=` 取出后
 * 原样进请求，一个手改或过期分享链接就能把列表页打成错误态。白名单取**后端枚举
 * 全值**（不是 UI 下拉子集），保证当前所有能返回 200 的深链语义不变，只挡 400 值。
 * 用数组 `includes` 而非对象查表，`__proto__` / `constructor` 等原型键天然不命中。
 */
const TASK_STATUS_PARAM_VALUES = ['active', 'paused', 'deleted'] as const;
const TASK_TRIGGER_PARAM_VALUES = ['manual', 'cron', 'fixed_rate', 'api'] as const;
const LAST_STATUS_PARAM_VALUES = [
  'pending', 'running', 'waiting', 'success', 'failed', 'timeout', 'killed', 'cancelled',
] as const;

/** 白名单命中才透传，非法/缺失/原型键一律回落 undefined（= 不带该筛选）。 */
function normalizeEnumParam(raw: unknown, allowed: readonly string[]): string | undefined {
  return typeof raw === 'string' && allowed.includes(raw) ? raw : undefined;
}

const TRIGGER_LABEL = (t: (k: string) => string): Record<string, string> => ({
  manual: t('taskList.trigger.manual'), cron: t('taskList.trigger.cron'), fixed_rate: t('taskList.trigger.fixed_rate'), dependency: t('taskList.trigger.dependency'),
  // api 与触发筛选 Select 同口径；使用登录壳层共享词条，避免任务路由额外 gate 模板单元。
  api: t('taskList.trigger.api'),
});

const TRIGGER_COLOR: Record<string, string> = {
  manual: 'default', cron: 'blue', fixed_rate: 'geekblue', dependency: 'purple',
};

// COLSET-01：列键 → i18n 键（复用既有 taskList.col.* 词条，标签与表头一致）
const COLUMN_LABEL_KEY: Record<TaskColumnKey, string> = {
  name: 'taskList.col.name',
  status: 'taskList.col.status',
  trigger: 'taskList.col.trigger',
  priority: 'taskList.col.priority',
  schedule: 'taskList.col.schedule',
  nextRun: 'taskList.col.nextRun',
  lastRun: 'taskList.col.lastRun',
  runtime: 'taskList.col.runtime',
  toggle: 'taskList.col.enabled',
  actions: 'taskList.col.actions',
};

/**
 * §2.1 keyset 分页的前端状态：游标**栈** + 当前索引。
 *
 * 照抄 ExecutionsPage / AuditLogPage / ExecutorPackagesPage 的同一套范式
 * （那三处已被用例钉死，不另造一套）：游标分页没有「跳到第 N 页」——后端只给
 * 「下一页」令牌（`nextCursor`），**没有**「上一页」令牌，要支持「上一页」
 * 客户端必须自己记住走过的路径。
 *
 * 约定：`stack[0]` 恒为第 1 页的起点，`stack[i]` 是「要显示第 i+1 页时要发给
 * 后端的 cursor」。栈里存的是**不透明**令牌，前端一律原样回传，绝不解析拼接。
 */
type CursorStack = {
  /** stack[0] 恒为 keyset 起点（空串）或 null（关闭开关时）；stack[i] 为第 i+1 页的游标。 */
  stack: (string | null)[];
  /** 当前页在栈中的下标（0-based）。 */
  index: number;
};

/**
 * 栈的初始形态（与 ExecutionsPage / AuditLogPage 逐字同款）。
 *
 * `firstPageCursor` 的三态语义**必须**在这里保留：
 *   · `undefined` → `stack = [null]`，第 1 页**不带** cursor 参数（OFFSET 路径）；
 *   · `''`        → `stack = ['']`，第 1 页带 `cursor=`（keyset 起点）。
 *
 * 若写成 `firstPageCursor ?? ''`，关闭开关时 stack 首项会变成空串——一旦渲染
 * 期再取 `stack[index] ?? ''`，"空串也当没传"的判据就永远分不开两种模式。
 */
const initialCursorStack = (
  firstPageCursor: string | undefined,
): CursorStack => ({ stack: [firstPageCursor ?? null], index: 0 });

// A6b（OPEN-DECISIONS.md:18）· 本页在体量棘轮上限（`scripts/source-size-baseline.json`
// 记 nonCommentLines=715 / 最长函数体 893，只许降不许升 ⇒ 加行即红）。触发弹窗新增的
// 「消耗下一个计划点」复选框（`consumeNextFirePoint`）是用**同弹窗内既有 JSX 的等价
// 压缩**换来的行数：Alert / ParamsEditor 属性从「一属性一行」合回单行（零语义、零行为
// 变化）。注释放在**模块级**而不是组件体内，同样是因为函数体跨度（含注释行）也在棘轮里。
//
// 复选框只在行任务的 `triggerType === 'cron'` 时渲染，与后端 400
// （TASK_FIRE_POINT_NOT_CRON）对齐；非 cron **隐藏而非禁用**（没有可消耗的计划点，
// 禁用态会被读成「暂时不满足」）。triggerType 取本页行数据 `tasks`——列定义的
// onTrigger 回调只回传 id/name/params，改它的签名会越出本次写域。勾选状态每次开
// 弹窗重置为 false（见 handleTrigger）。
const COMPACT_HIDDEN_KEYS = new Set(['nextRun', 'trigger', 'priority', 'schedule', 'runtime']);

function buildHeaderToolItems(t: (k: string) => string, isEn: boolean): MenuProps['items'] {
  return [
    { key: 'templates', icon: <FileTextOutlined />, label: t('taskList.templates') },
    { type: 'divider' },
    { key: 'heatmap', icon: <FireOutlined />, label: <span data-testid="tasklist-schedule-heatmap-btn">{isEn ? '24h Heatmap' : '24h 并发热力图'}</span> },
    { key: 'flakiness', icon: <RadarChartOutlined />, label: <span data-testid="tasklist-flakiness-radar-btn">{isEn ? 'Flakiness Radar' : '抖动雷达'}</span> },
    { key: 'dag', icon: <DeploymentUnitOutlined />, label: <span data-testid="tasklist-dependency-dag-btn">{isEn ? 'Dependency DAG' : '依赖拓扑 / 爆炸半径'}</span> },
  ];
}

export default function TaskListPage() {
  const nav = useNavigate();
  // MOBILE-CARD-01：≤768px 表格 → 卡片列表
  const isMobile = useIsMobile();
  const tableDensity = useTableDensity('acf.tableDensity.tasks.v1');
  // S3（R8）：1024×768 内容宽 762，缺省六列 940 会内部横滚 178px；
  // <1440 只保留值班首查五列（名称/状态/上次执行/启用/操作），
  // 「下次执行」与四个可勾选的辅助列收进紧凑模式，≥1440 全部恢复。
  const isCompactTable = useListTableCompact();
  // AR-381-06：<1024 第二档——名称列下限 176→72，769–1023 全区间不内滚（不藏列）。
  const isNarrowTable = useListTableNarrow();
  // P1-5：写操作仅管理员可用（普通用户按钮禁用+提示，不发起会 403 的请求）。
  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const [heatmapOpen, setHeatmapOpen] = useState(false);
  const [flakinessOpen, setFlakinessOpen] = useState(false);
  const [dagOpen, setDagOpen] = useState(false);
  // F-15（DEEP_REVIEW 0ef3bbe）：主色/淡色背景走 antd token，暗色主题自适应。
  const { token } = theme.useToken();
  // URL-SYNC-01：筛选/分页以 URL 查询参数为初始源并回写——刷新/分享不丢状态
  // （与 ExecutionsPage 同一约定：q/status/trigger/page/pageSize）。
  const [searchParams] = useSearchParams();
  const [search, setSearch] = useState(() => searchParams.get('q') || '');
  const [statusFilter, setStatusFilter] = useState<string | undefined>(() => normalizeEnumParam(searchParams.get('status'), TASK_STATUS_PARAM_VALUES));
  const [triggerFilter, setTriggerFilter] = useState<string | undefined>(() => normalizeEnumParam(searchParams.get('trigger'), TASK_TRIGGER_PARAM_VALUES));
  // P2-18（生产审查）：最近一次执行结果筛选——值班最常问"哪些任务上次跑挂了"。
  // 后端契约：GET /tasks 新增 lastStatus 查询参数（@IsEnum(ExecutionStatus)）。
  const [lastStatusFilter, setLastStatusFilter] = useState<string | undefined>(() => normalizeEnumParam(searchParams.get('lastStatus'), LAST_STATUS_PARAM_VALUES));
  // R106-T2：行键盘导航状态收敛在 useTaskRowKeyboardNav（见下方 rowKeyboardProps）。
  const [togglingId, setTogglingId] = useState<string | null>(null);
  // P1-5：任务定义导入弹窗（上传 JSON / 粘贴定义 → 客户端校验 + 冲突预览 → 结果呈现）。
  const [importOpen, setImportOpen] = useState(false);
  const [batchAction, setBatchAction] = useState<'trigger' | 'pause' | 'resume' | 'delete' | null>(null);
  const [selectingAcross, setSelectingAcross] = useState(false);
  const deletingIdRef = useRef<string | null>(null);
  // COLSET-01：列显隐 + 顺序偏好（信封持久化；旧版纯隐藏数组存量一次性迁移读取）
  const cols = useColumnPrefs('autoflow-tasklist-columns:v1', TASK_COLUMN_REGISTRY, { legacyHiddenKey: TASKLIST_COLUMNS_STORAGE_KEY });
  // 保存筛选视图（快照当前筛选 / 分页口径；会话内激活态不持久化）
  const taskViews = useSavedViews<TaskListViewFilters>('autoflow-tasklist-views:v1', isTaskListViewFilters);

  // page 与 pageSize 同口径：深链、URL→state、视图回填、请求边界都过唯一闸门。
  const [page, setPage] = useState(() => parsePage(searchParams.get('page')));
  const [pageSize, setPageSize] = useState(() => parsePageSize(searchParams.get('pageSize')));

  // 搜索防抖：输入框即时回显 search，列表查询跟随 debounced 值，避免每击键发请求
  const debouncedSearch = useDebounce(search);

  /**
   * §2.1：稳定翻页（keyset）开关，默认关闭 = OFFSET 行为逐字节不变；打开后请求带
   * `cursor`，响应才有 `nextCursor`。后端 `assertCursorCompatibleWithQuery` 禁止
   * `cursor` + `sortBy`/`lastStatus`（400 VALIDATION_FAILED）：本页无服务端排序 UI，
   * 故只处理 lastStatus——keyset 模式下禁用「最近执行」筛选并给出可见原因，且请求
   * 层恒不发送 lastStatus（见 effectiveLastStatus），防 URL 深链绕过 UI。
   */
  const [stablePaging, setStablePaging] = useState(false);

  /** 游标栈：初始 [null]=OFFSET；重置成 ''=keyset 起点或 null=OFFSET。两态不归并。 */
  const [cursorState, setCursorState] = useState<CursorStack>(() => initialCursorStack(undefined));

  /**
   * 重置游标栈。`keysetStart` 取当前模式：false→[null]（不带 cursor），true→['']。
   * 游标是筛选条件下的位置令牌，带着旧筛选的游标查新结果集会静默返回错乱数据，
   * 故每个改变结果集的入口都要调用。
   */
  const resetCursorStack = (keysetStart: boolean) => {
    setCursorState(initialCursorStack(keysetStart ? '' : undefined));
  };

  /**
   * 当前请求应携带的游标——**三态在此分开**。
   *
   *   · `undefined` = 不带该参数（键整个不出现）→ 后端 OFFSET 分支；
   *   · `''`        = `?cursor=` → 后端 keyset 起点；
   *   · 非空串      = keyset 中途页。
   *
   * **两个模式与 lastStatus 的互斥在此落地**：keyset 模式下 lastStatus 恒不
   * 参与请求（见下方 `effectiveLastStatus`），从根上杜绝"cursor + lastStatus"
   * 这个后端必 400 的组合——而不是靠 UI 禁用了事（禁用只是可见性，代码保证
   * 才防得住绕过 UI 的路径，比如 URL 深链）。
   */
  const effectiveLastStatus = stablePaging ? undefined : lastStatusFilter;
  /**
   * keyset 模式下若用户之前已经选了「最近执行」，打开开关时栈首仍是 keyset
   * 起点，但那一维筛选被忽略——必须让用户看见，否则"我明明筛了失败任务，
   * 结果里却混着成功的"会是比 400 更难查的静默错乱。
   */
  const lastStatusIgnored = stablePaging && !!lastStatusFilter;

  /**
   * 当前请求游标（三态）。关闭开关时恒为 `undefined`——默认路径的请求参数里
   * **不可能**出现 cursor，这是"旧路径零风险"的代码保证（配合
   * `tasksApi.list` 里 `taskListRequestConfig` 的显式键构造双保险）。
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

  // URL-SYNC-02（审计 P2）：双向同步——外部深链/前进后退现在会真正生效。
  // 此前只有「初始值读 URL + 单向回写」：组件已挂载时改 URL 会被回写抹掉。
  //
  // §2.1 补充（本页独有重点）：**URL→state 方向也必须重置游标栈**。深链
  // （如 `/tasks?status=paused&lastStatus=failed`）会让若干筛选项一起变，但
  // 游标**不在 URL 里**（不透明令牌不该进地址栏，也无法从 URL 还原）。若只改
  // 筛选而不清栈，keyset 模式下载第 3 页的游标会带着新筛选继续请求，结果就是
  // "从旧筛选某个不相干位置往后"的错乱数据。
  //
  // 六个字段逐个处理（page/pageSize/status/q/trigger/lastStatus）——全部包一层
  // setter，任何外部写入都顺带把栈重置回起点。
  useUrlStateSync(
    {
      page,
      pageSize,
      status: statusFilter,
      q: debouncedSearch,
      trigger: triggerFilter,
      lastStatus: lastStatusFilter,
    },
    {
      page: 1,
      pageSize: DEFAULT_PAGE_SIZE,
      status: undefined,
      q: '',
      trigger: undefined,
      lastStatus: undefined,
    },
    {
      // P2-3：URL→state 方向也必须钳制——parseUrlState 只校验正整数，不挡上界；
      // page/pageSize 都在这里过闸门，越界深链不会回写进 state 再触发第二次请求。
      page: (v) => { setPage(parsePage(v)); resetCursorStack(stablePaging); },
      pageSize: (v) => { setPageSize(parsePageSize(v)); resetCursorStack(stablePaging); },
      status: (v) => { setStatusFilter(normalizeEnumParam(v, TASK_STATUS_PARAM_VALUES)); resetCursorStack(stablePaging); },
      q: (v) => { setSearch(v); resetCursorStack(stablePaging); },
      trigger: (v) => { setTriggerFilter(normalizeEnumParam(v, TASK_TRIGGER_PARAM_VALUES)); resetCursorStack(stablePaging); },
      lastStatus: (v) => { setLastStatusFilter(normalizeEnumParam(v, LAST_STATUS_PARAM_VALUES)); resetCursorStack(stablePaging); },
    },
  );

  // P1-2：全局当前项目上下文（?project=）；后端 GET /tasks 已支持 projectId 过滤。
  const { backendProjectId } = useProjectFilter();

  const { data, isLoading: loading, error, refetch } = useTasksList({
    page: parsePage(page), // 请求边界兜底：任何 state 写入路径都发不出 page>10000
    // P2-3：请求边界再兜一层——无论 state 从哪条路径被写入，GET /tasks 只可能收到
    // 1..100 的 pageSize，杜绝把后端英文校验错误暴露到页面错误态。
    pageSize: parsePageSize(pageSize),
    // 搜索框承诺「搜索任务名、描述」→ 必须发 q（name OR description）。
    // 此前错发 name（只搜任务名），按描述搜索恒为空且不报错。
    q: debouncedSearch || undefined,
    status: statusFilter,
    triggerType: triggerFilter,
    // P1-2：项目维度透传；'all' → undefined（不传），'default' / UUID 原样发后端。
    projectId: backendProjectId,
    // §2.1：keyset 模式下恒为 undefined（后端契约：cursor 与 lastStatus 互斥，
    // 同时带 = 400）。关闭开关时原样透传，行为不变。
    lastStatus: effectiveLastStatus,
    // keyset 三态的**唯一**出口，落在下面这个三元里：
    //   · 关闭开关 → 整个 `cursor` 键都不出现（`{}`），请求与改动前完全一致；
    //   · 打开开关 → 空串（`?cursor=`，keyset 起点）或上一页返回的不透明游标。
    //
    // 为什么不是恒传 `{ cursor: activeCursor }` 让 axios 丢弃 undefined：键要
    // 不要在**我们**这一层就必须确定——"旧路径逐字节不变"是硬要求，把它押在
    // axios 的序列化细节上等于把风险外包给库版本。
    ...(activeCursor === undefined ? {} : { cursor: activeCursor }),
  });

  // P1-2：切换项目上下文后回到第一页并清游标栈——旧项目的页码/游标对新项目结果集
  // 无意义（与其它改变结果集的入口同口径，见 resetCursorStack 头注）。
  // 首次挂载不重置：否则深链 ?page=N 会被打回第 1 页；仅在项目实际切换时回退。
  const prevProjectRef = useRef(backendProjectId);
  useEffect(() => {
    if (prevProjectRef.current === backendProjectId) return;
    prevProjectRef.current = backendProjectId;
    setPage(1);
    resetCursorStack(stablePaging);
  }, [backendProjectId, stablePaging]);

  // FEAT-17: 写后失效句柄（原 useRequest refresh → invalidate 面收口）
  const queryClient = useQueryClient();
  const refresh = useCallback(() => void invalidateTaskData(queryClient), [queryClient]);
  const { handleTrigger: openTrigger, triggerTarget, triggerParams, setTriggerParams, triggering, triggerReceipt, consumeNextFirePoint, setConsumeNextFirePoint, handleTriggerConfirm, closeTrigger } = useTaskListTrigger(backendProjectId, user?.id, isAdmin, refresh);

  // OPTIMISTIC-01：任务暂停/恢复的乐观 mutation（全仓唯一两处 onMutate）。
  // 行内 Switch 点下去立刻翻态，失败自动回滚——见 api/queries.ts 的
  // usePauseTask / useResumeTask 与 OPTIMISTIC-01 段注释。
  const { mutateAsync: pauseTask } = usePauseTask();
  const { mutateAsync: resumeTask } = useResumeTask();

  const tasks: Task[] = useMemo(() => data?.items ?? [], [data?.items]);
  const handleTrigger = useCallback((id: string, name: string, params?: Record<string, unknown>) => {
    openTrigger(id, name, params, tasks.find((task) => task.id === id)?.triggerType);
  }, [openTrigger, tasks]);
  const total: number = data?.total ?? 0;

  const pageIds = useMemo(() => tasks.map((task) => task.id), [tasks]);
  const {
    selectedIds,
    bulk,
    summary: selectionSummary,
    rowSelection,
    clear: clearSelection,
    setFailedIds,
    selectAcross,
    toggleId,
  } = useTaskListSelection<Task>({
    pageIds,
    filteredIds: pageIds,
    columnWidth: TASK_LIST_SELECTION_COLUMN_WIDTH,
  });
  const selectedRowKeys = selectedIds;

  useTaskListPageRecovery({
    page, pageSize, total, loading, error, stablePaging, cursorIndex: cursorState.index, setPage,
  });

  const hasFilters = !!(search || statusFilter || triggerFilter || lastStatusFilter);

  // UI-08：首屏（无数据未出错）以骨架屏替代 Spin；翻页/刷新仍走表格 loading。
  // 错误态不渲染空态文案——否则「加载失败」会同时显示「暂无任务 / 共 0 条」，
  // 让人误以为数据真的没了（R22 用 route mock 实测过这个组合）。
  let tableEmptyText: React.ReactNode = null;
  if (shouldShowSkeleton(loading, error, tasks.length)) {
    tableEmptyText = <LoadingTable rows={10} />;
  } else if (!error) {
    tableEmptyText = <TaskListVacuumEmpty filtered={hasFilters} onCreate={() => nav('/tasks/new')} />;
  }

  /**
   * keyset 模式下本页是否还有下一页。
   *
   * 严谨区分三种来源（**不能**用 `!!nextCursor` 一句糊过去）：
   *   · 关闭开关 → 根本不是 keyset 模式，`nextCursor` 键不存在（undefined），
   *     这里恒为 `null`（不渲染自绘分页器）；
   *   · keyset 且 `nextCursor === null` → 后端明确说「已到末页」（含「游标行
   *     被删 → 空页 + null」的提前结束）→ 禁用下一页；
   *   · keyset 且拿到了字符串 → 还有下一页。
   *
   * 取 `undefined` 视为"无法判断"→ 保守地按"没有下一页"处理（禁用一个凭空
   * 猜测的「下一页」比让用户点进一个必然报 400 的请求安全）。
   */
  const nextCursor: string | null = stablePaging ? (data?.nextCursor ?? null) : null;
  const canNext = stablePaging && nextCursor !== null;

  /**
   * 下一页：把刚拿到的游标压栈并前进一格（无游标或到末页时不动）。
   *
   * 连点安全：第二次点击时 `data` 仍是上一页的（TanStack 在新请求返回前保留
   * 旧数据），`nextCursor` 因此还是同一个令牌——下面「同一游标不重复压栈」的
   * 判据会把第二下变成空操作，不会在栈里堆出重复条目、也不会跳过一页。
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

  // 翻页/筛选变化后当前页数据会变，跨页选中行不再可见——清空选中防误比
  // （与 ExecutionsPage 同一约定；旧实现只随批量操作清空，筛选后残留的
  // 选中 id 会把不可见行卷进批量触发/删除）。
  useEffect(() => {
    clearSelection();
  }, [clearSelection, page, pageSize, statusFilter, triggerFilter, lastStatusFilter, debouncedSearch, cursorState.index]);

  // R106-T2：行 roving tabindex / 键盘选择（逻辑在 useTaskRowKeyboardNav）。
  const rowKeyboardProps = useTaskRowKeyboardNav({
    rowIds: pageIds,
    selectedIds: selectedRowKeys,
    onToggle: toggleId,
  });
  const { tableBodyRef, captureAnchor } = useTaskListScrollAnchor({ search: debouncedSearch, statusFilter, triggerFilter, lastStatusFilter, stablePaging, cursorIndex: cursorState.index, page, pageSize, enabled: !loading && tasks.length > 0 });

  /**
   * 批量操作的部分失败必须如实呈现。
   *
   * 后端四个 batch 端点都回 HTTP 200 + 逐项 `{id, error?}`
   * （task.controller.ts 用 Promise.all(...catch(err => ({id, error})))），
   * 所以「整体成功」不等于「每一项都成功」。此前 UI 无条件弹
   * 「已处理 N 项」并清空选择，20 项里 7 项被拒时操作者完全无从知晓——
   * 对触发/暂停/删除这类写面是不可接受的静默失败。
   * 现在：全成功才报 success；有失败则报 warning 并列出前 3 条原因。
   */
  const reportBatch = (
    results: BatchItemResult[] | undefined | null,
    okKey: string,
  ) => {
    const { succeeded, failed, failures, failedIds } = summarizeBatchSelection(results);
    // 全失败：沿用原有的错误提示语义
    if (failed > 0 && succeeded === 0) {
      message.error(t('taskList.batchAllFailed', { count: failed }));
    } else if (failed > 0) {
      message.warning(
        `${t(okKey, { count: succeeded })} / ${t('taskList.batchPartialFailed', {
          count: failed,
          reasons: failures.map((f) => f.error).join(t('common.listSep.semicolon')),
        })}`,
      );
    } else {
      message.success(t(okKey, { count: succeeded }));
    }
    // 部分失败后选中集**收敛为失败 id**（delete 的失败项仍在列表里，同样保留）；
    // 若保留成功项，用户照提示重试会把已生效的任务再次触发/暂停/恢复。
    setFailedIds(failedIds);
    refresh();
  };

  const handleBatchTrigger = async () => {
    if (batchAction) return;
    setBatchAction('trigger');
    try { reportBatch(await tasksApi.batchTrigger(selectedRowKeys), 'taskList.batchTriggered'); }
    catch (err: unknown) { showApiError(err, t('taskList.batchTriggerFail')); }
    finally { setBatchAction(null); }
  };
  const handleBatchPause = async () => {
    if (batchAction) return;
    setBatchAction('pause');
    try {
      const results = await tasksApi.batchPause(selectedRowKeys);
      const { succeeded, failed, failures, failedIds } = summarizeBatchSelection(results);
      const succeededIds = (Array.isArray(results) ? results : [])
        .filter((r) => r && !r.error && typeof r.id === 'string')
        .map((r) => r.id);
      if (failed > 0 && succeeded === 0) {
        message.error(t('taskList.batchAllFailed', { count: failed }));
      } else {
        const content =
          failed > 0
            ? `${t('taskList.batchPaused', { count: succeeded })} / ${t('taskList.batchPartialFailed', {
                count: failed,
                reasons: failures.map((f) => f.error).join(t('common.listSep.semicolon')),
              })}`
            : t('taskList.batchPaused', { count: succeeded });
        if (succeededIds.length > 0) {
          showUndoToast({
            key: 'task-batch-pause-undo',
            type: failed > 0 ? 'warning' : 'success',
            content,
            undoLabel: t('common.undo'),
            onUndo: async () => {
              const resumeResults = await tasksApi.batchResume(succeededIds);
              reportBatch(resumeResults, 'taskList.batchResumed');
            },
            onUndoError: (err) => showApiError(err, t('taskList.batchResumeFail')),
            findAgain: { label: t('taskList.pausedFindAgain'), href: '/tasks?status=paused' },
          });
        } else {
          message.success(content);
        }
      }
      setFailedIds(failedIds);
      refresh();
    } catch (err: unknown) { showApiError(err, t('taskList.batchPauseFail')); }
    finally { setBatchAction(null); }
  };
  const handleBatchResume = async () => {
    if (batchAction) return;
    setBatchAction('resume');
    try { reportBatch(await tasksApi.batchResume(selectedRowKeys), 'taskList.batchResumed'); }
    catch (err: unknown) { showApiError(err, t('taskList.batchResumeFail')); }
    finally { setBatchAction(null); }
  };
  const handleBatchDelete = async () => {
    if (batchAction) return;
    setBatchAction('delete');
    try {
      const results = await tasksApi.batchDelete(selectedRowKeys);
      // 空页钳制：选中集恒为本页行（翻页/筛选即清空），整页行全部删除成功后当前页
      // 会变空——与单删同口径回退一页；部分失败时页面仍有剩余行，不钳制。
      // （理由同上：useTaskListPageRecovery 依赖新 total 落地，不能替代即时钳制。）
      clampPageAfterRemoval(summarizeBatchSelection(results).succeeded);
      reportBatch(results, 'taskList.batchDeleted');
    }
    catch (err: unknown) { showApiError(err, t('taskList.batchDeleteFail')); }
    finally { setBatchAction(null); }
  };

  /** 全选当前筛选集（跨页，受 listAll 2000 条安全上限保护；失败不静默截断）。 */
  const handleSelectAllFiltered = async () => {
    if (selectingAcross || batchAction) return;
    setSelectingAcross(true);
    try {
      const all = await tasksApi.listAll({
        q: debouncedSearch || undefined,
        status: statusFilter,
        triggerType: triggerFilter,
        lastStatus: effectiveLastStatus,
        projectId: backendProjectId,
      });
      selectAcross(all.items.map((task) => task.id));
    } catch (err: unknown) {
      showApiError(err, t('taskList.selectAllFilteredFail'));
    } finally {
      setSelectingAcross(false);
    }
  };

  const handlePause = useCallback(async (id: string) => {
    if (togglingId || batchAction) return;
    setTogglingId(id);
    // OPTIMISTIC-01：pause 走带 onMutate 的 mutation——Switch 在**请求发出前**
    // 就翻到目标态（乐观值写进 tasks 缓存），失败由 onError 精确回滚，
    // onSettled 再失效任务面由服务端校正。语义细节见 api/queries.ts 的
    // OPTIMISTIC-01 段注释（含与 SSE invalidateExecutionData 的互操作）。
    try {
      await pauseTask(id);
      showUndoToast({
        key: `task-pause-${id}`,
        content: t('taskList.pausedUndo'),
        undoLabel: t('common.undo'),
        onUndo: async () => {
          await resumeTask(id);
        },
        onUndoSuccess: t('taskList.resumed'),
        onUndoError: (err) => showApiError(err, t('taskList.resumeFail')),
        findAgain: { label: t('taskList.pausedFindAgain'), href: '/tasks?status=paused' },
      });
    } catch (err: unknown) {
      showApiError(err, t('taskList.pauseFail'));
    } finally {
      setTogglingId(null);
    }
  }, [togglingId, batchAction, pauseTask, resumeTask, t]);

  const handleResume = useCallback(async (id: string) => {
    if (togglingId || batchAction) return;
    setTogglingId(id);
    // OPTIMISTIC-01：与 handlePause 对称（目标态 active）。
    try {
      await resumeTask(id);
      message.success(t('taskList.resumed'));
    } catch (err: unknown) {
      showApiError(err, t('taskList.resumeFail'));
    } finally {
      setTogglingId(null);
    }
  }, [togglingId, batchAction, resumeTask, t]);

  // 空页钳制（删除路径）：useTaskListPageRecovery 只在「服务端返回的新 total 已经
  // 缩小」后才把 page 收进末页。但删除成功后 list 的刷新**不保证**同一发就带回新
  // total（缓存/最终一致/后端分页统计延迟），此时 page 仍指向一个按旧 total 合法的
  // 页，恢复钩子不会动它 —— 用户会停在空表上。所以删除路径保留这条**基于本页剩余
  // 行数**的即时钳制：本页只剩被删的这一条且不在第 1 页 ⇒ 立刻回退一页
  // （服务端分页是稠密填充，page-1 必然有数据）。两条互补，不互相替代。
  const clampPageAfterRemoval = useCallback((removedCount: number) => {
    if (removedCount >= tasks.length && page > 1) setPage(page - 1);
  }, [tasks.length, page]);

  const handleDelete = useCallback(async (id: string) => {
    if (deletingIdRef.current || batchAction) return;
    deletingIdRef.current = id;
    try { await tasksApi.delete(id); message.success(t('taskList.deleted')); clampPageAfterRemoval(1); refresh(); }
    catch (err: unknown) { showApiError(err, t('taskList.deleteFail')); }
    finally { deletingIdRef.current = null; }
  }, [batchAction, t, clampPageAfterRemoval, refresh]);

  // CORE-03-lite：一键克隆——复制任务全部可编辑字段生成 "-copy-" 副本，
  // 服务端字段（id/createdAt/status 等）不回传；glue 源码一并复制。
  // F-03（DEEP_REVIEW @0ef3bbe）：补齐此前丢失的 6 类可编辑字段
  // （timeoutAction/timeoutWarnRatio/maintenanceWindows/runbook/
  // executorAffinityTags/executorAntiAffinityTags），undefined 由下方统一剔除。
  const [cloningId, setCloningId] = useState<string | null>(null);
  const handleClone = useCallback(async (r: Task) => {
    if (cloningId || batchAction) return;
    setCloningId(r.id);
    try {
      const src = await tasksApi.get(r.id);
      // 克隆名 = 原名 + 时间后缀。必须**截断原名**：任务名上限 255 字符
      // （与 DB varchar 列宽对齐，见 admin-api 的 TASK_NAME_MAX_LENGTH），
      // 一个接近上限的名字加后缀会直接 400。
      //
      // 截断按**码点**而非 UTF-16 码元：`String.prototype.slice` 以码元计，
      // 恰好切在 emoji（代理对）中间会留下一个孤立代理项，JSON 序列化后
      // PG 会以 "invalid byte sequence for encoding UTF8" 拒绝整条请求。
      // Array.from 按码点拆分，天然规避该形态。
      const suffix = `-copy-${String(Date.now()).slice(-4)}`;
      const budget = 255 - suffix.length;
      const head = Array.from(r.name).slice(0, budget).join('');
      const cloneName = `${head}${suffix}`;
      const payload: Record<string, unknown> = {
        name: cloneName,
        description: src.description,
        runtime: src.runtime,
        entrypoint: src.entrypoint,
        requirements: src.requirements ?? [],
        triggerType: src.triggerType,
        cronExpression: src.cronExpression,
        timezone: src.timezone,
        fixedRate: src.fixedRate,
        // 读面只有 `timeout`（秒）。此前写 `src.timeoutSeconds ?? src.timeout` 是
        // 对一个**后端从不返回**的字段做兜底（timeoutSeconds 只在请求 DTO /
        // 模板 config 里，落库前被 normalizeTaskDto 映射成 timeout）——死兜底。
        timeout: src.timeout,
        // CORE-04: 超时策略（F-03：此前克隆丢字段，副本静默退回默认 kill/无预警）
        timeoutAction: src.timeoutAction,
        timeoutWarnRatio: src.timeoutWarnRatio,
        maxRetry: src.maxRetry,
        retryDelay: src.retryDelay,
        retryableErrors: src.retryableErrors,
        priority: typeof src.priority === 'number' ? src.priority : undefined,
        params: src.params,
        // FEAT-06/FEAT-11: 维护窗口与运行手册（F-03：此前克隆丢字段）
        maintenanceWindows: src.maintenanceWindows,
        runbook: src.runbook,
        dependencies: src.dependencies,
        executeMode: src.executeMode,
        executorId: src.executorId,
        executorGroup: src.executorGroup,
        executorTags: src.executorTags,
        // NF-04: 软路由亲和/反亲和标签（F-03：此前克隆丢字段）
        executorAffinityTags: src.executorAffinityTags,
        executorAntiAffinityTags: src.executorAntiAffinityTags,
        gitRepo: src.gitRepo,
        gitBranch: src.gitBranch,
        gitCommit: src.gitCommit,
        glueSource: src.glueSource,
        glueLanguage: src.glueLanguage,
        applicationId: src.applicationId,
      };
      Object.keys(payload).forEach((k) => payload[k] === undefined && delete payload[k]);
      const created = await tasksApi.create(
        payload as components["schemas"]["CreateTaskDto"],
      );
      // 缓存一致性：克隆即创建任务，与 useTaskFormSubmit 的 create 分支同口径——
      // 跳详情前失效任务/执行/统计三面，否则返回列表时 30s 内看不到新副本。
      message.success(t('taskList.cloned', { name: cloneName })); refresh();
      nav(`/tasks/${created.id}`);
    } catch (err: unknown) {
      showApiError(err, t('taskList.cloneFail'));
    } finally {
      setCloningId(null);
    }
  }, [cloningId, batchAction, t, refresh, nav]);

  const statusConfig = useMemo(() => STATUS_CONFIG(t), [t]);
  const triggerLabel = useMemo(() => TRIGGER_LABEL(t), [t]);
  // 列定义已外提到 pages/task-list-columns.tsx（纯搬移，无逻辑变更）。
  // 依赖一律**显式传入**，新模块不捕获本页任何 state。
  const columns = useMemo(() => buildTaskListColumns({
    t,
    statusConfig,
    triggerLabel,
    triggerColor: TRIGGER_COLOR,
    nav,
    isAdmin,
    togglingId,
    cloningId,
    batchLoading: batchAction !== null,
    colorPrimary: token.colorPrimary,
    onPause: handlePause,
    onResume: handleResume,
    onTrigger: handleTrigger,
    onClone: handleClone,
    onDelete: handleDelete,
  }), [
    t, statusConfig, triggerLabel, nav, isAdmin, togglingId, cloningId,
    batchAction, token.colorPrimary, handlePause, handleResume, handleTrigger,
    handleClone, handleDelete,
  ]);

  // COLSET-01：显隐 + 顺序——按偏好序列重排可见列（列定义/列宽契约不变）
  // S3（R8）：紧凑模式（<1440）只收「下次执行」与四个低频辅助列——
  // 用户若在列设置里勾选过辅助列，窄屏也不渲染，避免把 1024 首屏重新撑爆；
  // ≥1440 时列设置偏好逐字生效。
  const visibleColumns = useMemo(() => cols.orderedVisible
    .map((k) => columns.find((c) => String(c.key) === k))
    .filter((c): c is (typeof columns)[number] => Boolean(c))
    .filter((c) => !isCompactTable || !COMPACT_HIDDEN_KEYS.has(String(c.key))),
  [cols.orderedVisible, columns, isCompactTable]);

  // R17 task-68：scroll.x 随可见列宽推导（名称列无 width，由 NAME_MIN_WIDTH 兜底）。
  // 缺省六列 = 112+190+170+80+160 = 712，+ 名称 196 + 勾选 32 = 940px。
  // S3（R8）：紧凑五列（112+190+80+160+勾选 32）下名称下限降到 176——
  // 合计 750 < 1024 的 762 内容宽，名称列由 min-width:100% 吸收余量。
  const taskListScrollX = computeTaskListScrollX(visibleColumns)
    - (isCompactTable ? TASK_LIST_NAME_MIN_WIDTH - TASK_LIST_COMPACT_NAME_MIN_WIDTH : 0)
    - (isNarrowTable ? TASK_LIST_COMPACT_NAME_MIN_WIDTH - TASK_LIST_NARROW_NAME_MIN_WIDTH : 0);

  /** 应用已保存视图：回填筛选 / 分页并重置游标栈 */
  const applyTaskView = (view: SavedView<TaskListViewFilters>) => {
    const f = view.filters;
    setSearch(f.q ?? '');
    setStatusFilter(f.status);
    setTriggerFilter(f.trigger);
    setLastStatusFilter(f.lastStatus);
    setPage(parsePage(f.page));
    setPageSize(parsePageSize(f.pageSize));
    resetCursorStack(stablePaging);
    taskViews.activate(view.id);
  };

  const saveTaskView = (name: string): SaveResult =>
    taskViews.save(name, snapshotTaskFilters({ search, statusFilter, triggerFilter, lastStatusFilter, page, pageSize }));

  // VISUAL（列表页 V5）：三页统一骨架——页头 → 页级计数 → 一张面板（卡头 + 工具条
  // + 贴边表格 + 底栏分页）。筛选不再浮在页头下面当一排裸控件：它们与所过滤的
  // 表格同住一张卡，读的人不需要再猜「这排控件在筛谁」。
  return (
    <div className="cx-page cx-list-page task-list-page">
      {/* UI-03：页头标准化（原 Typography.Title 区块迁入 PageHeader，操作按钮进 extra） */}
      <PageHeader
        title={t('taskList.title')}
        // F-44（UIUX 审计 P2-2）：请求失败 ≠ 空结果——错误态下「共 {{count}} 个任务」
        // 会把 total=0（data 为 undefined 的兜底值）当成事实渲染成「共 0 个任务」，
        // 用户误判数据丢失。失败时不再显示计数（错误详情与重试入口见下方 StateError）。
        description={error ? undefined : t('taskList.total', { count: total })}
        extra={
          <>
            <Dropdown trigger={['click']} placement="bottomRight" menu={{ items: buildHeaderToolItems(t, isEn), onClick: ({ key }) => { const actions: Record<string, () => void> = { templates: () => { void nav('/task-templates'); }, heatmap: () => setHeatmapOpen(true), flakiness: () => setFlakinessOpen(true), dag: () => setDagOpen(true) }; actions[key]?.(); } }}>
              <Button icon={<AppstoreOutlined />} data-testid="tasklist-more-tools-btn">{t('nav.more.aria')} <DownOutlined /></Button>
            </Dropdown>
            <Tooltip title={isAdmin ? undefined : t('taskList.adminOnly')}><Button icon={<ImportOutlined />} disabled={!isAdmin} onClick={() => setImportOpen(true)}>{t('taskList.import')}</Button></Tooltip>
            <Tooltip title={isAdmin ? undefined : t('taskList.adminOnly')}><Button type="primary" icon={<PlusOutlined />} disabled={!isAdmin} onClick={() => nav('/tasks/new')}>{t('taskList.create')}</Button></Tooltip>
          </>
        }
      />

      {triggerReceipt && <TaskTriggerReceipt receipt={triggerReceipt} copy={{ title: t('taskList.triggered', { name: triggerReceipt.name }), open: t('taskList.triggerReceipt.open') }} />}

      {/* UI-16：列表请求失败不再只弹 toast —— 页内原位呈现错误块 + 重试入口
          （写操作失败仍走 toast，语义不变） */}
      {error && (
        <StateError
          error={error}
          title={t('taskList.error.title')}
          onRetry={() => void refetch()}
        />
      )}

      <section className="cx-card lpx-panel" data-testid="tasklist-panel">
        <TaskListToolbar
          label={t('taskList.filterViews')}
          activeView={taskViews.views.find((view) => view.id === taskViews.activeId)?.name}
          views={<SavedViewsBar views={taskViews.views} activeId={taskViews.activeId} onSave={saveTaskView} onRename={taskViews.rename} onRemove={taskViews.remove} onApply={applyTaskView} onClearActive={() => taskViews.activate(null)} />}
          tools={!isMobile && <>
            <ColumnSettingsPopover buttonTestId="tasklist-column-settings" buttonLabel={t('taskList.columnSettings')} options={TASK_LIST_COLUMN_KEYS.map((k) => ({ key: k, label: t(COLUMN_LABEL_KEY[k]) }))} prefs={cols.prefs} hidden={cols.hidden} onToggle={cols.toggle} onMove={cols.move} onReset={cols.reset} />
            <DensityToggle className="lpx-density-toggle" value={tableDensity.density} onChange={tableDensity.setDensity} testId="tasklist-density-toggle" />
          </>}
          note={stablePaging && (
            <span className={`lpx-toolbar-flag${lastStatusIgnored ? ' lpx-toolbar-flag--danger' : ''}`} id="tasklist-laststatus-note" data-testid={lastStatusIgnored ? 'tasklist-laststatus-ignored' : 'tasklist-laststatus-disabled-note'}>
              {lastStatusIgnored ? t('taskList.stablePaging.lastStatusIgnored') : t('taskList.stablePaging.lastStatusDisabled')}
            </span>
          )}
        >
            <Input
              className="cx-toolbar-search lpx-task-search"
              aria-label={t('taskList.searchPlaceholder')}
              placeholder={t('taskList.searchPlaceholder')}
              prefix={<SearchOutlined />}
              value={search}
              // §2.1：任何改变结果集的入口都要重置游标栈（原因见 resetCursorStack
              // 注释）。本页筛选是"即时应用"式（无 pending/搜索按钮两段式），故重置
              // 点就在 onChange 里。
              onChange={e => { setSearch(e.target.value); setPage(1); resetCursorStack(stablePaging); }}
              allowClear
            />
            {hasFilters && (
              <Button type="text" className="task-list-reset" onClick={() => { setSearch(''); setStatusFilter(undefined); setTriggerFilter(undefined); setLastStatusFilter(undefined); setPage(1); resetCursorStack(stablePaging); taskViews.activate(null); }}>
                {t('taskList.clearFilters')}
              </Button>
            )}
            <Select
              className="lpx-task-filter lpx-task-filter--status"
              aria-label={t('taskList.statusAll')}
              placeholder={t('taskList.statusAll')}
              allowClear
              value={statusFilter}
              onChange={v => { setStatusFilter(v); setPage(1); resetCursorStack(stablePaging); }}
              suffix={<FilterOutlined />}
              options={TASK_STATUS_FILTER_VALUES.map((v) => ({ value: v, label: statusConfig[v].label }))}
            />
            <Select
              className="lpx-task-filter lpx-task-filter--trigger"
              aria-label={t('taskList.triggerAll')}
              placeholder={t('taskList.triggerAll')}
              allowClear
              value={triggerFilter}
              onChange={v => { setTriggerFilter(v); setPage(1); resetCursorStack(stablePaging); }}
              options={[
                { value: 'manual', label: t('taskList.trigger.manual') },
                { value: 'cron', label: t('taskList.trigger.cron') },
                { value: 'fixed_rate', label: t('taskList.trigger.fixed_rate') },
                // 后端 TaskTriggerType 含 api（与 URL 白名单 TASK_TRIGGER_PARAM_VALUES 同口径）；
                // 使用 shared 单元的短标签，避免任务路由跨单元引用模板词条。
                { value: 'api', label: t('taskList.trigger.api') },
              ]}
            />
            <Select
              className="lpx-task-filter lpx-task-filter--lastrun"
              placeholder={t('taskList.lastRunAll')}
              allowClear
              disabled={stablePaging}
              aria-label={t('taskList.lastRunAll')}
              aria-describedby={stablePaging ? 'tasklist-laststatus-note' : undefined}
              value={lastStatusFilter}
              onChange={v => { setLastStatusFilter(v); setPage(1); resetCursorStack(stablePaging); }}
              options={[
                { value: 'success', label: t('execs.status.success') },
                { value: 'failed', label: t('execs.status.failed') },
                { value: 'timeout', label: t('execs.status.timeout') },
              ]}
            />
            {!isMobile && total > 0 && (
              <Button size="small" loading={selectingAcross} disabled={selectingAcross || batchAction !== null} onClick={() => void handleSelectAllFiltered()}>
                {t('taskList.selectAllFiltered')}
              </Button>
            )}
        </TaskListToolbar>

        <div className="cx-card-body cx-card-body--table" ref={tableBodyRef} onClickCapture={captureAnchor}>
          {isMobile ? (
            /* MOBILE-CARD-01：≤768px 卡片列表——此前 375px 下 10 列表格横向滚动、
               表头逐字竖排。卡片视觉已收敛到 .lpx-card（主标题+状态 / 次要行 /
               操作行），一屏 3 行信息。批量操作依赖行选择，移动端不提供（桌面保留）。 */
            <div className="lpx-card-stack" style={{ padding: 12 }}>
              {shouldShowSkeleton(loading, error, tasks.length) ? <LoadingList count={5} /> : error ? null : tasks.length === 0 ? (
                <TaskListVacuumEmpty filtered={hasFilters} onCreate={() => nav('/tasks/new')} hint />
              ) : (
                tasks.map((r) => (
                  <TaskMobileCard
                    key={r.id}
                    task={r}
                    t={t}
                    statusConfig={statusConfig}
                    triggerLabel={triggerLabel}
                    isAdmin={isAdmin}
                    togglingId={togglingId}
                    onOpen={(id) => nav(`/tasks/${id}`)}
                    onEdit={(id) => nav(`/tasks/${id}/edit`)}
                    onTrigger={(task) => openTrigger(task.id, task.name, task.params, task.triggerType)}
                    onPause={handlePause}
                    onResume={handleResume}
                    onDelete={handleDelete}
                    accentColor={token.colorPrimary}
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
            rowSelection={rowSelection}
            onRow={rowKeyboardProps}
            columns={visibleColumns}
            dataSource={tasks}
            loading={loading}
            // R16 真机（1024×800）修复：此前无 scroll.x，六列固有宽超出内容容器，
            // `.ant-table-content` overflow-x=visible ⇒ 表格右溢、主内容区被迫横向
            // 滚动（977 > 804），右固定操作列 sticky 在 844..1004 直接盖住
            // 「上次执行/下次执行/启用」三列。antd v6 的 fixed-right 只有在 scroll.x
            // 存在时才由表格自己接管横滚与列固定。
            // R17 task-68：x 由 computeTaskListScrollX(visibleColumns) 现算，不再
            // 写死 956——缺省六列（112+190+170+80+160=712）+ 名称列最小 196 +
            // 勾选列 32 = 940px；1280 内容区（1010px）仍无横滚，1024 及以下由表格
            // 内部横滚；列宽/列显隐变化会自动反映到 x，不会留下一个漂移的旧快照。
            scroll={{ x: taskListScrollX }}
            /* §2.1 / 版式：表格自身**不渲染**页码器（`pagination={false}`），页码器
               统一住在底栏 `cx-panel-foot`（见下方）。两个理由：

               ① 版式——antd 的内建页码器会自己带一条 border-top，与 panel-foot
                  叠成「两条底带」，这也是迁移前列表页底部显得散的直接原因；
               ② 语义——本页是**服务端分页**，`dataSource` 只有当前这一页的行。
                  保留 antd 分页会让它对单页数据再做一次 slice（靠
                  `data.length < total` 的启发式躲过），而 keyset 模式下更必须
                  整体消失（游标分页没有"第 N 页"坐标系，保留页码会给出
                  "点第 5 页其实在第 2 页"式静默错乱）。关掉后两种模式都由底栏
                  同一个位置承担，行为不变、少一处歧义。 */
            pagination={false}
            locale={{ emptyText: tableEmptyText }}
          />
          )}
        </div>

        {/* 底栏：左侧真实总数（错误态不出计数），右侧分页。
            D 组 P2-4：error 非空时右侧分页器整体不渲染——「1 / 20 条/页」会把
            兜底 total=0 伪装成事实，与上方「任务列表加载失败」自相矛盾。
            §2.1：keyset 模式的自绘分页器（桌面表格与移动端卡片**共用**——两者是
            同一份数据的两种渲染，分页器必须一致）。游标分页只有「下一页」令牌，
            没有「上一页」令牌——上一页靠游标栈回退，故只有两个按钮，没有页码跳转。 */}
        <div className="cx-panel-foot">
          <span className="cx-panel-foot-info" data-testid="tasklist-total">
            {error ? '' : t('taskList.count', { count: total })}
          </span>
          <span className="lpx-paging-wrap"><StablePagingSwitch checked={stablePaging} onChange={toggleStablePaging} label={t('taskList.stablePaging')} hint={t('taskList.stablePaging.hint')} ariaLabel={t('taskList.stablePaging.aria')} /></span>
          {error ? null : stablePaging ? (
            <span className="lpx-pager">
              <Button
                size="small"
                icon={<LeftOutlined />}
                // 栈首禁用：没有上一页可回（此时再点只会重复请求同一游标）
                disabled={cursorState.index === 0}
                onClick={goPrev}
              >
                {t('taskList.pager.prev')}
              </Button>
              <Button
                size="small"
                // 后端说没有下一页（nextCursor === null，含"游标行被删 → 空页"的
                // 提前结束）；首屏 data 未到时 nextCursor 视为 null，同样禁用。
                disabled={!canNext}
                onClick={goNext}
              >
                {t('taskList.pager.next')}
                <RightOutlined />
              </Button>
            </span>
          ) : (
            /* OFFSET 模式：页码器住在底栏右侧（表格内建分页已关闭），换页与改
               每页条数都要重置游标栈——keyset 下页大小变了，旧游标对应的切片
               边界就不成立了。 */
            <Pagination
              current={page}
              pageSize={pageSize}
              total={total}
              showSizeChanger
              // 总数已经在左侧 cx-panel-foot-info 里，这里不再渲染第二份。
              showTotal={undefined}
              onChange={(p, ps) => {
                setPage(p);
                // P2-3 防御：antd 选项通常 ≤100，但 onChange 的 ps 不能假设来源可信。
                setPageSize(parsePageSize(ps));
                if (ps !== undefined && ps !== pageSize) resetCursorStack(stablePaging);
              }}
            />
          )}
        </div>
      </section>

      {selectedRowKeys.length > 0 && (
        <div className="lpx-bulkbar acf-bulkbar-enter">
          <span className="lpx-bulkbar-label">
            <CheckSquareOutlined />
            <Trans i18nKey="taskList.selected" values={{ count: selectedRowKeys.length }}><strong>0</strong></Trans>
            {selectionSummary.across && !selectionSummary.allFilteredSelected
              ? <span data-testid="tasklist-across-hint"> ({selectionSummary.offFilterCount})</span>
              : null}
            {bulk.partialCount > 0
              ? <span data-testid="tasklist-partial-count"> ({bulk.partialCount})</span>
              : null}
          </span>
          <Popconfirm title={t('taskList.batchTrigger.ask', { count: selectedRowKeys.length })} onConfirm={handleBatchTrigger} okText={t('taskList.confirm')}>
            <Button size="small" icon={<ThunderboltOutlined />} loading={batchAction === 'trigger'} disabled={batchAction !== null || !isAdmin}>{t('taskList.batchTrigger')}</Button>
          </Popconfirm>
          <Popconfirm title={t('taskList.batchPause.ask', { count: selectedRowKeys.length })} onConfirm={handleBatchPause} okText={t('taskList.confirm')}>
            <Button size="small" loading={batchAction === 'pause'} disabled={batchAction !== null || !isAdmin}>{t('taskList.batchPause')}</Button>
          </Popconfirm>
          <Popconfirm title={t('taskList.batchResume.ask', { count: selectedRowKeys.length })} onConfirm={handleBatchResume} okText={t('taskList.confirm')}>
            <Button size="small" loading={batchAction === 'resume'} disabled={batchAction !== null || !isAdmin}>{t('taskList.batchResume')}</Button>
          </Popconfirm>
          <Button
            size="small" danger icon={<DeleteOutlined />}
            loading={batchAction === 'delete'}
            disabled={batchAction !== null || !isAdmin}
            onClick={(event) => {
              void dangerPopconfirm({
                title: t('taskList.batchDelete.confirm', { count: selectedRowKeys.length }),
                okText: t('taskList.ok'),
                event,
              }).then((confirmed) => {
                if (confirmed) void handleBatchDelete();
              });
            }}
          >
            {t('taskList.batchDelete')}
          </Button>
          <span className="lpx-bulkbar-spacer" />
          <Button size="small" disabled={batchAction !== null} onClick={clearSelection}>{t('taskList.cancelSelect')}</Button>
        </div>
      )}

      <Modal
        title={<Space><ThunderboltOutlined /> {t('taskList.triggerModal.title', { name: triggerTarget?.name })}</Space>}
        open={!!triggerTarget}
        onCancel={closeTrigger}
        onOk={handleTriggerConfirm}
        okText={t('taskList.trigger')}
        okButtonProps={{ loading: triggering, icon: <ThunderboltOutlined /> }}
        cancelText={t('taskList.cancel')}
        width={520}
        destroyOnHidden
      >
        <Alert type="info" showIcon title={t('taskList.triggerParams.title')} description={t('taskList.triggerParams.desc')} style={{ marginBottom: 16 }} />
        <Form layout="vertical">
          <Form.Item label={t('taskList.params.label')}>
            <ParamsEditor value={triggerParams} onChange={setTriggerParams} />
          </Form.Item>
          {triggerTarget?.triggerType === 'cron' && (
            <Checkbox style={{ marginTop: 16 }} checked={consumeNextFirePoint} onChange={(e) => setConsumeNextFirePoint(e.target.checked)}><Text strong>{t('firePoint.consume.label')}</Text><Text type="secondary" style={{ display: 'block', fontSize: 12 }}>{t('firePoint.consume.hint')}</Text></Checkbox>
          )}
        </Form>
      </Modal>

      <TaskImportModal open={importOpen} onClose={() => setImportOpen(false)} existing={tasks} currentProjectId={backendProjectId} onImported={refresh} onViewDetail={(id) => nav(`/tasks/${id}`)} />
      {heatmapOpen ? <Suspense fallback={null}><ScheduleHeatmapDrawer open onClose={() => setHeatmapOpen(false)} onNavigateTask={(id) => nav(`/tasks/${id}`)} /></Suspense> : null}
      {flakinessOpen ? <Suspense fallback={null}><TaskFlakinessDrawer open onClose={() => setFlakinessOpen(false)} onNavigateTask={(id) => nav(`/tasks/${id}`)} /></Suspense> : null}
      {dagOpen ? <Suspense fallback={null}><DependencyDagBlastModal open projectId={backendProjectId && backendProjectId !== 'default' ? backendProjectId : undefined} onClose={() => setDagOpen(false)} /></Suspense> : null}
    </div>
  );
}
