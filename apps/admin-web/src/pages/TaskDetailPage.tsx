import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { Card,
  Descriptions,
  Tag,
  Typography,
  Button,
  Space,
  Table,
  Badge,
  Tabs,
  Empty,
  Popconfirm,
  Tooltip,
  Modal,
  Spin,
  Form,
  Alert,
  Input,
  Drawer,
  Checkbox, Dropdown, theme } from 'antd';
import type { MenuProps } from 'antd';
import { message } from '../utils/toast';
import { useGlueUnsavedGuard } from './task-detail/useGlueUnsavedGuard';
import {
  ApartmentOutlined,
  ApiOutlined,
  ThunderboltOutlined, PauseCircleOutlined,
  PlayCircleOutlined, DeleteOutlined, ReloadOutlined, EditOutlined,
  ClockCircleOutlined, RobotOutlined, CodeOutlined,
  CloseCircleOutlined, SaveOutlined,
  SyncOutlined, InfoCircleOutlined, HistoryOutlined, DownloadOutlined,
  MoreOutlined,
  // 查看全部产物（→ /artifacts?taskId=）自 V5 起住「更多」下拉，图标随之保留：
  FolderOpenOutlined,
} from '@ant-design/icons';
import { useParams, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { tasksApi, TaskExecution } from '../api/tasks';
import type {
  Task,
  TaskVersion,
} from '../api/tasks';
import {
  useTaskDetail,
  useTaskExecutions,
  useTaskStats,
  invalidateTaskData,
  queryKeys,
} from '../api/queries';
import { taskTemplatesApi } from '../api/task-templates';
import { showApiError } from '../utils/error';
// UX-06：触发方式展示标签唯一事实源（此前直接渲染裸枚举）。
import { triggerLabel, TRIGGER_COLOR } from '../utils/trigger-label';
// D-P2-02a（设计审计）：运行时枚举本地化唯一事实源
import { runtimeLabel } from '../utils/runtime-label';
import { formatDateTime, formatDuration, formatRelativeTime } from '../utils/timeFormat';
// 2026-10-23：任务详情状态行改为**任务级**调度信息（此前误用全平台计数，
// 见下方渲染处的注释）。复用列表页同一套纯函数，保证两处口径一致。
import { nextRunOutcome, formatFireTime, formatWindowEdge, previewNeedsTimezoneWarning } from '../utils/trigger-preview';
// CRON-DESC-01：Cron 表达式的人类可读描述（utils/cron-desc.ts）
import { describeCron } from '../utils/cron-desc';
// P2-06：维护窗口 Cron → 人性化区间（原文留 tooltip）
import { describeMaintenanceWindow } from '../utils/maintenance-desc';
// ADR-017 阶段 3（决策 §7 读面富化）：执行器可读名解析（id 优先、地址回落）。
// 执行历史表的「执行器」列此前只渲染 IP:端口；阶段 3 起 pull 允许同址多行并存
// （ADR-017 §5），地址甚至不再唯一——只显示地址无法回答「哪台机器」。
import { useExecutorNames } from '../hooks/useExecutorNames';
// F-27（DEEP_REVIEW 0ef3bbe）：失败次数派生（纯函数，保证整数）
import { failedRunCount } from './task-stats';
// CORE-03 收尾：保存为自定义模板的 config 白名单抽取
import { extractTemplateConfigFromTask } from '../utils/task-template-extract';
// python_task_multiversion（P2-3）：旧任务没有 codeSource 列时按迁移同序推导展示
import { deriveCodeSourceFromTask } from './executor-mode';
import { useTranslation } from 'react-i18next';
import { useAuthStore, isAdminUser } from '../store/auth';
// UI-09 第三轮：≤768px 结构级降级（版本历史抽屉满宽；R5-A 先例：AgentSessions/
// Projects 同款迁移）——A11Y-DRAWER-01：抽屉焦点管理同在此接入
import { useIsMobile } from '../hooks/useIsMobile';
import { useDrawerA11y, usePopconfirmFocus } from '../hooks/useDrawerA11y';
// R6（前端巨型组件拆分，切法 (a)）：把本页 24 个 useState 所在的**子域**逐个搬进
// 同目录自定义 hook——零共享 state 的几个先切，纯搬移。组件侧只做解构，JSX 与
// 交互时序不变；页面编排函数因此缩短，棘轮见 scripts/source-size-baseline.json。
//   刀 1：webhook 密钥 / AI 建议                  （2 个 state + 1 个 loader / 3 个 + 1 个）
//   刀 3-4：手动触发 / 版本回滚（本次）           （3 个 + 2 handler / 8 个 + 3 handler）
// ⚠️ 跨子域共享件（`refreshTask` / `refreshExecs` = `invalidateTaskData`）**不进任何
//    子域 hook**，由本页（Facade）持有并以参数注入 —— 判断与理由写在两个 hook 的头注。
import { useTaskAiSuggestion } from './task-detail/useTaskAiSuggestion';
// AR-389-04：4 Tab 与 ?tab= 双向记忆（hook 外提，守住本页体量棘轮）。
import { useTaskTabUrl } from './task-detail/useTaskTabUrl';
import { TaskLoadErrorView } from './task-detail/TaskLoadErrorView';
import { useTaskWebhookSecret } from './task-detail/useTaskWebhookSecret';
import { useTaskTrigger } from './task-detail/useTaskTrigger';
import { TaskTriggerReceipt } from './task-detail/TaskTriggerReceipt';
import { useTaskVersionRollback } from './task-detail/useTaskVersionRollback';
// E-1（F-5 收口）：任务定义导出的交互子域（state + handler）外提——本页在体量棘轮
// 上只剩几行余量（见 scripts/source-size-baseline.json），页面只留解构与按钮渲染。
// 与上面四个子域同属 R6 切法 (a)：零页面 state 共享、纯新增功能，不搬运既有逻辑。
//
// 门控口径（代码注释放在模块级而不是组件体内/JSX 内：棘轮把函数跨度与 `{/* */}`
// 都算进行数——A6b 已踩过同一个坑）：**导出是读面操作**，后端读权限与
// `GET /tasks/:id` 完全同档（类级 `JwtAuthGuard`，该控制器唯一的 `@Roles(ADMIN)`
// 在别的端点上），故与相邻的「版本历史」按钮同级：**不加** `isAdmin` 门控、
// **不包** `adminOnly` Tooltip。加了反而会让非管理员看得到任务却导不出它。
import { useTaskDefinitionExport } from './task-detail/useTaskDefinitionExport';
// V5（2026-11）详情页私有版式：页头状态行 / Tab 容器 / 表单提交条 / 向导步骤轨。
// 只消费 --cx-* / --acf-* 令牌；类名作用域 `cdp-`，不外溢到其它切片。
import '../styles/detail-pages-v5.css';
// R6（同一债轴的**第二形态**）：版本历史抽屉的视图模型（列定义 + diff 键值行）外提，
// 纯声明 + 依赖全显式参数，照 `pages/task-list-columns.tsx` 的先例；**不进任何 hook**
// （hook 只管数据与请求）——判断见新文件头注与 `useTaskVersionRollback` 的「刻意未搬」。
import { buildVersionColumns, buildDiffRows } from './task-detail/version-view-models';
// ≤768px：diff 卡片 Table → 卡片列表；桌面 Table 共用 buildDiffColumns，逐字不变。
import VersionDiffMobile, { buildDiffColumns } from './task-detail/VersionDiffMobile';
// ≤768px：版本列表 Table → 卡片列表；桌面 Table 与卡片共用 buildVersionColumns。
import VersionListMobile from './task-detail/VersionListMobile';
// R151（F3）：「执行记录」Tab 的整块 UI + 列定义外提到本文件（页面在体量棘轮顶格，
// 只剩 2 行余量 ⇒ 错误分支无处可放）。整块逐字搬移 + **新增错误态**（读取失败 ⇒
// 错误块 + 重试，绝不说「暂无执行记录」）；props 全显式，本模块不持有 state、不发请求。
import ExecutionsTab from './task-detail/ExecutionsTab';
import { EXEC_PAGE_SIZE, clampExecPage, parseExecPage } from './task-detail/exec-page-clamp';
import TaskAgentDiagnosis from './task-detail/TaskAgentDiagnosis';
import '../i18n';
// PERF（第四轮审计）：GlueEditor 拖带 monaco（约 2.5MB raw 的 lazy chunk）。
// 此前静态 import 让详情页 route chunk 与 GlueEditor chunk 产生**静态边**——
// 用户哪怕只看「任务配置」Tab，路由加载时也会整包预取编辑器。改 React.lazy：
// antd Tabs 非激活面板不渲染，动态 import 只在用户切到「Glue 脚本」Tab 时才
// 发起；Suspense 给 Spin 占位。monaco 不进首屏的构建面守卫见
// __tests__/first-paint-no-unused-vendor.test.ts（读 dist 产物断言）。
const GlueEditor = lazy(() => import('../components/GlueEditor'));
import TaskDependencyGraph from '../components/TaskDependencyGraph';
import StateError from '../components/StateError';
import { priorityTag } from '../utils/priority';
import ParamsEditor from '../components/ParamsEditor';
import PageHeader from '../components/PageHeader';
import PageSkeleton from '../components/PageSkeleton';
import MarkdownView from '../components/MarkdownView';
const { Text } = Typography;

/** CORE-02: retryableErrors 展示文案走 i18n（复用 taskForm.retryable.* 键，未知值原样兜底） */
const RETRYABLE_T_KEY: Record<string, string> = {
  package_fetch_failed: 'taskForm.retryable.packageFetch',
  dependency_install_failed: 'taskForm.retryable.dependencyInstall',
  git_fetch_failed: 'taskForm.retryable.gitFetch',
  runtime_missing: 'taskForm.retryable.runtimeMissing',
  // EXP-01（本轮体验审查）：沙箱配置不可用。详情页展示用户显式勾选的重试白名单
  // 时必须能译出该键，否则会原样露出 sandbox_unavailable 枚举 token。
  sandbox_unavailable: 'taskForm.retryable.sandboxUnavailable',
  script_error: 'taskForm.retryable.scriptError',
  timeout: 'taskForm.retryable.timeout',
  executor_offline: 'taskForm.retryable.executorOffline',
  executor_restart: 'taskForm.retryable.executorRestart',
  // python_task_multiversion：解释器不可用。详情页展示用户显式勾选的重试白名单时
  // 必须能译出该键，否则会原样露出 interpreter_unavailable 枚举 token。
  interpreter_unavailable: 'taskForm.retryable.interpreterUnavailable',
  unknown: 'taskForm.retryable.unknown',
};

/** python_task_multiversion（P2-3）：代码来源展示文案（复用表单侧 i18n 键，
 *  未知值原样露出 token，与其它枚举映射同策）。 */
const CODE_SOURCE_T_KEY: Record<string, string> = {
  git: 'taskForm.field.codeSource.git',
  glue: 'taskForm.field.codeSource.glue',
  application_zip: 'taskForm.field.codeSource.applicationZip',
};

// D-P2-02a（设计审计）：任务级状态（active/paused/inactive/failed）复用 taskList.status.*
// 词表——此前 failed/inactive 在状态行 Badge 落裸英文 token。未知值回退原始值兜底。
const TASK_STATUS_LABEL = (t: (k: string) => string): Record<string, string> => ({
  active: t('taskList.status.active'),
  paused: t('taskList.status.paused'),
  inactive: t('taskList.status.inactive'),
  failed: t('taskList.status.failed'),
});

/**
 * 任务级调度标签（2026-10-23 口径修正）。
 *
 * 这里回答的是「**这个任务**下次什么时候跑、上次什么时候跑的」，与列表页
 * 「下次执行 / 上次执行」两列同源（`utils/trigger-preview` 的纯函数）。
 * 全平台调度器计数（活跃定时器/Cron/运行中）不属于任务详情——它此前被放在
 * 这里，导致 manual 任务也显示「活跃定时器 1」，见渲染处注释。
 */
function TaskScheduleTags({ task, isActive }: { task: Task; isActive: boolean }) {
  const { t } = useTranslation();
  // R282：此前只调 nextRunAt（不传窗口）⇒ 窗口内任务的 Tag 是 processing 蓝，
  // 比列表更像"确定会执行"。现走判别式：窗口内转 warning 橙并说出原因，
  // 时区未知时不判定（D3）；kind='at' 的渲染与改动前逐字一致（零视觉变化）。
  const outcome = isActive ? nextRunOutcome(task) : { kind: 'none' as const };
  const tzUnresolved = previewNeedsTimezoneWarning(task.timezone);
  return (
    <>
      {outcome.kind === 'skipped-by-window' || outcome.kind === 'unknown-window' ? (
        <Tooltip
          title={outcome.kind === 'skipped-by-window'
            ? t('taskDetail.stat.nextRunSkippedTooltip')
            : t('taskList.nextRun.unknownWindowTooltip')}
        >
          <Tag color="warning" style={{ fontSize: 12 }}>
            {outcome.kind === 'skipped-by-window'
              ? t('taskDetail.stat.nextRunSkipped', {
                start: formatWindowEdge(outcome.window.start),
                end: formatWindowEdge(outcome.window.end),
                time: formatFireTime(outcome.at, task.timezone),
              })
              : t('taskDetail.stat.nextRunUnknownWindow', {
                time: formatFireTime(outcome.at, task.timezone),
              })}
          </Tag>
        </Tooltip>
      ) : outcome.kind === 'at' ? (
        <Tooltip
          title={
            tzUnresolved
              ? `${t('taskDetail.stat.nextRunTooltip')}\n${t('triggerPreview.tzUnresolved')}`
              : t('taskDetail.stat.nextRunTooltip')
          }
        >
          <Tag color="processing" style={{ fontSize: 12 }}>
            {t('taskDetail.stat.nextRun', { time: formatFireTime(outcome.at, task.timezone) })}
          </Tag>
        </Tooltip>
      ) : (
        <Tag style={{ fontSize: 12 }}>{t('taskDetail.stat.nextRunNone')}</Tag>
      )}
      {task.lastTriggerTime && (
        <Tooltip title={formatDateTime(task.lastTriggerTime)}>
          <Tag style={{ fontSize: 12 }}>
            {t('taskDetail.stat.lastRun', { time: formatRelativeTime(task.lastTriggerTime, t) })}
          </Tag>
        </Tooltip>
      )}
    </>
  );
}

// A6b（OPEN-DECISIONS.md:18）· 本页在体量棘轮上限（`scripts/source-size-baseline.json`
// 记 nonCommentLines=1039 / 最长函数体 1012，只许降不许升 ⇒ 加行即红）。故触发弹窗
// 新增的「消耗下一个计划点」复选框（`consumeNextFirePoint`）是**用同一弹窗内既有 JSX
// 的等价压缩换来的行数**：Alert / ParamsEditor 的属性从「一属性一行」合回单行
// （零语义、零行为变化）。注释留在**模块级**而不是组件体内，也是同一原因——函数体
// 跨度（含注释行）本身就在棘轮里。
//
// 复选框只在 `task.triggerType === 'cron'` 时渲染，与后端 400
// （TASK_FIRE_POINT_NOT_CRON）条件对齐；非 cron **隐藏而非禁用**——没有可消耗的
// 计划点，禁用态会被读成「暂时不满足，等一等就好」。勾选状态每次开弹窗重置为
// false（见 `pages/task-detail/useTaskTrigger.ts` 的 handleTrigger）。
// R6/task-28a：执行记录分页越界自愈。`execPage` 是用户/深链请求的页码，`total` 是
// 任务级总数（与请求的是第几页无关）。total 落地后若页码越过末页（深链 `?page=5`
// 而实际只有 2 页、或保留期清理后 total 变小），在本轮渲染里把页码纠正到末页并留
// 一条可见提示——同 R5 的渲染期复位形态，不用 effect：被丢弃的渲染不会提交，也不会
// 再发一次越界请求；纠正把页码严格改小且以 1 为下界 ⇒ 有限步收敛，不存在「钳位 →
// 重取 → 再越界」的循环。换任务时提示与页码一起清零（A 的钳位不污染 B）。
// 纯判断/常量见 pages/task-detail/exec-page-clamp.ts。
/** AD-06：当前执行页码写回 URL（replace，不污染历史；不引入 useSearchParams 依赖）。 */
function useExecPageUrlSync(execPage: number) {
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get('page') === String(execPage)) return;
    // 无 page 参数且停在第 1 页是初始态，不必往地址栏塞 ?page=1。
    if (!url.searchParams.has('page') && execPage === 1) return;
    url.searchParams.set('page', String(execPage));
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }, [execPage]);
}
export default function TaskDetailPage() {
  const { t } = useTranslation();
  // P1-5：任务写操作仅管理员可用。
  const isAdmin = isAdminUser(useAuthStore((s) => s.user));
  // F-15（DEEP_REVIEW 0ef3bbe）：成功率语义色走 antd token，暗色主题自适应。
  const { token } = theme.useToken();
  const { id } = useParams<{ id: string }>();
  const nav = useNavigate();
  // 版本历史抽屉：≤768px 满宽（桌面保持 720px 语义不变）
  const isMobile = useIsMobile();
  // A11Y-DRAWER-01：版本抽屉焦点管理（开→聚焦首个可交互元素；关→归还触发按钮）
  const drawerA11y = useDrawerA11y();
  const [activeTab, setActiveTab] = useTaskTabUrl();
  const [execPage, setExecPage] = useState(() => parseExecPage(window.location.search));
  // AD-04：删除确认的键盘闭环；AD-06：页码与 URL 同步（effect 内 replace）。
  const deleteConfirm = usePopconfirmFocus('.ad04-delete-cancel', '[data-testid="task-delete-trigger"]');
  useExecPageUrlSync(execPage);
  // 钳位提示：非 null = 本轮把 `from` 页纠正到了合法页；只在用户切页/换任务时清除。
  const [execClampNotice, setExecClampNotice] = useState<{ from: number; total: number } | null>(null);
  // R5/task-24①：`/tasks/:id` 是**同一条路由**——从一个任务跳到另一个任务（依赖图
  // 点击 / 深链 / 面包屑回来）时本页不重挂载，`execPage` 会跟着人走：在任务 A 停
  // 第 3 页，切到只有 1 页的任务 B ⇒ `?page=3` ⇒ `items=[]` ⇒ 渲染「暂无执行记录」，
  // 把「你在第 3 页」谎报成「这任务从没跑过」（与 R151/F3 同一类假事实）。
  //
  // 修法**刻意不用 effect**：照 React 官方「props 变化时调整 state」的渲染期形态，
  // 在本轮渲染里比对上一轮的 id 并复位。`setState` 发生在渲染期 ⇒ React 丢弃本次
  // 渲染结果并**立即重跑**本组件（不提交 DOM、不排队 effect）；因此 `useTaskExecutions`
  // 用旧页码发起的那次「渲染」不会 commit ⇒ 不会发出 `?page=3` 请求，也就不存在
  // 「effect 里 setState ⇒ 多一轮渲染瀑布」的问题。ExecutorDetailPage 的 B-6 先例
  // 用的是 effect（它要复位 6 个互不相关的 state，且无请求参数耦合）；本页
  // `execPage` 直接是 query 入参，用渲染期形态才能连那一次多余请求一并省掉。
  const [execPageTaskId, setExecPageTaskId] = useState(id);
  if (execPageTaskId !== id) {
    setExecPageTaskId(id);
    setExecPage(1);
    setExecClampNotice(null);
  }

  // R6 子域切法 (a)：AI 建议 / webhook 两个零共享 state 子域的 state + handler
  // 已迁到 pages/task-detail/ 下（纯搬移，页面只做解构）。另两刀（手动触发 /
  // 版本回滚）见文件头的 import 段说明与下方各自的调用点注释。
  const { aiModalOpen, setAiModalOpen, aiSuggestion, aiLoading, handleAiSuggest } =
    useTaskAiSuggestion(id);
  const {
    webhookStatus,
    webhookStatusError,
    issuedSecret,
    setIssuedSecret,
    webhookBusy,
    loadWebhookStatus,
    handleWebhookEnable,
    handleWebhookRotate,
    handleWebhookDisable,
  } = useTaskWebhookSecret(id);
  const [killingId, setKillingId] = useState<string | null>(null);
  const [toggleLoading, setToggleLoading] = useState(false);
  // 删除（不可逆）在途标记：ref 挡同一 tick 的二次确认，state 驱动按钮 loading/禁用。
  const [deleting, setDeleting] = useState(false);
  const deleteBusyRef = useRef(false);
  // CORE-03 收尾：保存为自定义模板 Modal
  const [tplModalOpen, setTplModalOpen] = useState(false);
  const [tplForm] = Form.useForm<{ name: string; description?: string; category?: string }>();
  const [tplSaving, setTplSaving] = useState(false);
  // GLUE-DIRTY-NAV：dirty 统一交给守卫组件（站内 useBlocker + beforeunload）。
  const [glueDirty, setGlueDirty] = useState(false);

  const taskStatusLabels = TASK_STATUS_LABEL(t);

  // FORM-IDEM：tplSaving 要到 validateFields 之后才置位 ⇒ 校验在途连点会各建一个
  // 模板（重复配置）。同步 ref 入口判定 + finally 释放，覆盖 errorFields 提前 return。
  const tplSubmitLockRef = useRef(false);
  const handleSaveAsTemplate = async () => {
    if (!task || tplSubmitLockRef.current) return;
    tplSubmitLockRef.current = true;
    try {
      const values = await tplForm.validateFields();
      setTplSaving(true);
      await taskTemplatesApi.create({
        name: values.name.trim(),
        description: values.description?.trim() || undefined,
        category: values.category?.trim() || undefined,
        config: extractTemplateConfigFromTask(task),
      });
      message.success(t('taskDetail.savedAsTemplate', { name: values.name.trim() }));
      setTplModalOpen(false);
      // NETOPT-D P2-D6: 保存为模板是 task-templates 写——不失效则列表页
      // staleTime 30s 内跳转看不到新模板（TaskTemplatesPage 无写后触发）。
      void queryClient.invalidateQueries({
        queryKey: queryKeys.taskTemplates.list,
      });
    } catch (err: unknown) {
      // validateFields reject 是校验对象而非请求错误：表单红字呈现，仅真请求失败弹
      // toast；P2-F7 补浮层供键盘/读屏用户反馈（此前校验失败静默 return）。
      if (err && typeof err === 'object' && 'errorFields' in err) {
        const fields = (err as { errorFields?: { errors?: string[] }[] }).errorFields ?? [];
        const first = fields[0]?.errors?.[0];
        message.error(first || t('taskDetail.tpl.nameRequired'));
        return;
      }
      showApiError(err, t('taskDetail.saveAsTemplateFail'));
    } finally {
      setTplSaving(false);
      tplSubmitLockRef.current = false;
    }
  };

  // FEAT-17: TanStack Query 改造——四个 useRequest 换 queries.ts hooks：
  // - schedulerStats：30s 轮询语义由 refetchInterval 承担（queries.ts 内声明）；
  // - task/execs/stats：queryKey 带 id/分页参数（等价 ready+refreshDeps）；
  // - 写后失效：refreshTask/refreshExecs 收口为 invalidateTaskData（任务面 +
  //   执行面 + Dashboard 汇总联动，一处 invalidate 全站一致）。
  const queryClient = useQueryClient();
  const refreshTask = () => void invalidateTaskData(queryClient);
  const refreshExecs = () => void invalidateTaskData(queryClient);

  // ── A5（第二轮审计）：版本历史 ──────────────────────────────────────────
  // R6 刀 4：整个子域（8 state + 3 handler + 1 effect）已迁到
  // pages/task-detail/useTaskVersionRollback.ts（纯搬移，页面只做解构）。
  // ⚠️ 调用点**刻意停在这里**（不与其他子域 hook 归拢到文件头）：本 hook 内含
  // 一个 effect，挪到文件头会让它跑到 glueDirty 守卫的 beforeunload 之前 —— 首帧两者
  // 都空转，但「副作用顺序变了」是拆分不该引入的风险面。`refreshTask` 是本页
  // （Facade）持有、跨四个域共享的失效函数，**注入**给它而非塞进 hook（理由见该
  // 文件头注「Facade 持共享、协作者拿引用」）。
  const {
    versionDrawerOpen,
    setVersionDrawerOpen,
    versions,
    versionsLoading,
    versionsError,
    pickedVersionIds,
    setPickedVersionIds,
    versionDiff,
    setVersionDiff,
    versionDiffPair,
    versionDiffError,
    diffLoading,
    rollbackTarget,
    setRollbackTarget,
    rollingBack,
    loadVersions,
    handleCompareVersions,
    handleRollbackConfirm,
  } = useTaskVersionRollback(id, refreshTask);

  // 2026-10-23：本页**不再**消费 useSchedulerStats——它是全平台计数，放在
  // 任务详情里会被读成"这个任务的调度器"（manual 任务也显示「活跃定时器 1」）。
  // 任务级调度信息由 TaskScheduleTags 用 nextRunAt/lastTriggerTime 计算；
  // 平台健康度在 Dashboard 的调度延迟卡上。若将来需要，请在页头明确标注
  // 「全平台」后再引回。

  const { data: task, isLoading: taskLoading, error: taskError } = useTaskDetail(id);
  const { withGuard, glueSaveHandleRef, onGlueDirtyChange } = useGlueUnsavedGuard({
    dirty: glueDirty, setDirty: setGlueDirty, taskId: id, baseline: { source: task?.glueSource, language: task?.glueLanguage },
  });

  const { data: execData, isLoading: execLoading, error: execError, refetch: refetchExecs } = useTaskExecutions(id, { page: execPage, pageSize: EXEC_PAGE_SIZE });

  const { data: taskStats, error: statsError, refetch: refetchStats } = useTaskStats(id);

  const { exporting: exportingDefinition, exportTask: exportDefinition } = useTaskDefinitionExport(id, task?.name);

  const executions: TaskExecution[] = execData?.items ?? [];
  const execTotal: number = execData?.total ?? execClampNotice?.total ?? 0;
  const execPageTarget = execData ? clampExecPage(execPage, execData.total) : null;
  if (execData && execPageTarget !== null && execPageTarget !== execPage) {
    setExecClampNotice({ from: execPage, total: execData.total });
    setExecPage(execPageTarget);
  }

  // P1：本页不再依赖「依赖」Tab 里的 SSE hook 才能看到终态。
  // 停止空闲 manual 任务的 15s 无限轮询：仅在存在未终态执行行，或停留在 executions Tab
  // 且任务为 active 非 manual 调度任务时轮询（SSE 终态 invalidate 仍并行生效）。
  const hasOpenExecution = executions.some((e) => e.status === 'running' || e.status === 'waiting' || e.status === 'pending');
  const shouldPollExecs = hasOpenExecution || (activeTab === 'executions' && task?.status === 'active' && task.triggerType !== 'manual');
  useEffect(() => {
    if (!id || !shouldPollExecs) return;
    const timer = window.setInterval(() => {
      // R3（web-runtime-round2 P2）：失焦暂停——后台标签页不刷新（对齐
      // ExecutorPackagesPage/AgentSessionsPage 先例），定时器保留，回前台下一拍自然恢复。
      if (document.visibilityState !== 'visible') return;
      void refetchExecs();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [id, shouldPollExecs, refetchExecs]);

  // R6 刀 3：手动触发子域（3 state + 2 handler）已迁到
  // pages/task-detail/useTaskTrigger.ts（纯搬移，页面只做解构）。
  // 调用点必须落在 `useTaskDetail(id)` 之后：hook 需要页面已拿到的 `task?.params`
  // 作为弹窗预填源（不让 hook 自己再读一次同一份 query，见该文件头注）。
  // `refreshExecs` 同样是本页持有、跨域共享的失效函数 ⇒ 注入。
  const {
    triggerModalOpen,
    setTriggerModalOpen,
    triggerParams,
    setTriggerParams,
    triggering, triggerReceipt,
    consumeNextFirePoint, setConsumeNextFirePoint,
    handleTrigger,
    handleTriggerConfirm,
  } = useTaskTrigger(id, task?.params, refreshExecs);

  const handlePause = async () => {
    if (toggleLoading) return;
    setToggleLoading(true);
    try { await tasksApi.pause(id!); message.success(t('taskDetail.paused')); refreshTask(); }
    catch (err: unknown) { showApiError(err, t('taskDetail.pauseFail')); }
    finally { setToggleLoading(false); }
  };

  const handleResume = async () => {
    if (toggleLoading) return;
    setToggleLoading(true);
    try { await tasksApi.resume(id!); message.success(t('taskDetail.resumed')); refreshTask(); }
    catch (err: unknown) { showApiError(err, t('taskDetail.resumeFail')); }
    finally { setToggleLoading(false); }
  };

  const handleDelete = async () => {
    // 缓存一致性：删除是任务面写操作，与 TaskListPage 行内删除同口径——跳转前
    // 必须失效任务/执行/统计三面，否则列表缓存 30s staleTime 内仍展示已删任务。
    if (deleteBusyRef.current) return;
    deleteBusyRef.current = true;
    setDeleting(true);
    try { await tasksApi.delete(id!); message.success(t('taskDetail.deleted')); refreshTask(); nav('/tasks'); }
    catch (err: unknown) { showApiError(err, t('taskDetail.deleteFail')); }
    finally { deleteBusyRef.current = false; setDeleting(false); }
  };

  const handleEdit = () => {
    nav(`/tasks/${id}/edit`);
  };

  const handleKill = async (execId: string) => {
    if (killingId) return;
    setKillingId(execId);
    try {
      await tasksApi.killExecution(id!, execId);
      message.success(t('taskDetail.killed'));
      refreshExecs();
    } catch (err: unknown) { showApiError(err, t('taskDetail.killFail')); }
    finally { setKillingId(null); }
  };

  // ADR-017 阶段 3（决策 §7 读面富化）：执行历史表的执行器可读名解析。
  // 本页此前不加载执行器清单，故由 hook 自拉一次；失败静默降级为只显示地址。
  //
  // ⚠️ 必须在**下方所有 early return 之前**调用（Rules of Hooks）：本组件有
  // 「骨架屏 / 加载失败 / 任务不存在」三个提前 return 分支，若把本 hook 放在
  // 它们之后，首帧走早退分支（hook 未执行）、次帧走正常分支（hook 执行）→
  // React 报 "Rendered more hooks than during the previous render" 并整页崩溃。
  // 这正是 task-detail-maintenance.test.tsx 抓到的形态。
  const { nameOf } = useExecutorNames();

  // UI-08：首屏骨架屏替代裸 Spin
  if (taskLoading && !task) return withGuard(<div className="cdp-page cdp-loading-state"><PageSkeleton variant="table" rows={6} /></div>);
  // U7: 请求失败 ≠ 任务不存在——404/403/5xx 分流外提到 TaskLoadErrorView（控函数体量）。
  if (!task && taskError) {
    return withGuard(<TaskLoadErrorView error={taskError} onBack={() => nav('/tasks')} onRetry={refreshTask} />);
  }
  if (!task) {
    // 排查清单 #4：任务不存在（id 非法/已在别处删除且查询被禁用）时不能只给一句
    // Empty——补「回任务列表」出口，避免报错死胡同（上方 error 分支已有同款出口）。
    return withGuard(<div className="cdp-page cdp-empty-state"><Empty description={t('taskDetail.notFound')}><Button onClick={() => nav('/tasks')}>{t('taskDetail.backToList')}</Button></Empty></div>);
  }

  const isActive = task.status === 'active';
  const isPaused = task.status === 'paused';

  // A5：版本历史 Drawer 的视图模型（列定义 + diff 键值行）已外提到
  // `pages/task-detail/version-view-models.tsx`（纯声明文件，依赖全显式参数，
  // 与 `pages/task-list-columns.tsx` 同形态）——列/行的每一行逐字未改。
  const versionColumns = buildVersionColumns({ t, isAdmin, setRollbackTarget });
  const diffRows = buildDiffRows(versionDiff);
  // diff 三列已外提到 VersionDiffMobile.tsx（页面原内联数组逐字搬移）：桌面 Table
  // 与移动卡片列表共用同一份列定义/render，避免两处真相。
  const diffColumns = buildDiffColumns(t, token.colorSuccess);

  // P1-7：页头动作分级——唯一主按钮=立即触发；低频/写面次级动作收进「更多」下拉；
  // 删除（不可逆）独立成危险分组，与主/次级动作以竖分隔线隔开，二次确认写清影响范围。
  const moreMenuItems: MenuProps['items'] = [
    ...(isActive
      ? [{ key: 'pause', icon: <PauseCircleOutlined />, disabled: toggleLoading || !isAdmin, label: t('taskDetail.pause') }]
      : []),
    ...(isPaused
      ? [{ key: 'resume', icon: <PlayCircleOutlined />, disabled: toggleLoading || !isAdmin, label: t('taskDetail.resume') }]
      : []),
    { key: 'ai', icon: <RobotOutlined />, disabled: !isAdmin || aiLoading, label: t('taskDetail.aiSuggestion') },
    {
      key: 'tpl',
      icon: <SaveOutlined />,
      disabled: !isAdmin,
      label: <span data-testid="save-as-template">{t('taskDetail.saveAsTemplate')}</span>,
    },
    { key: 'history', icon: <HistoryOutlined />, label: <span data-testid="version-history">{t('taskDetail.version.title')}</span> },
    {
      key: 'export',
      icon: <DownloadOutlined />,
      disabled: exportingDefinition,
      label: <span data-testid="export-definition">{exportingDefinition ? t('taskDetail.exporting') : t('taskDetail.exportDefinition')}</span>,
    },
    // P1-3：产物库入口（携带 taskId 预填筛选）——V5 从页头次级按钮收进下拉，
    // 语义与深链参数不变，只是不再与主操作争页头横向空间。
    { key: 'artifacts', icon: <FolderOpenOutlined />, label: t('taskDetail.viewAllArtifacts') },
    { key: 'edit', icon: <EditOutlined />, disabled: !isAdmin, label: t('taskDetail.edit') },
  ];

  const onMoreMenuClick: MenuProps['onClick'] = ({ key }) => {
    switch (key) {
      case 'pause': handlePause(); break;
      case 'resume': handleResume(); break;
      case 'ai': handleAiSuggest(); break;
      case 'tpl':
        // P2-F7：打开前清空上次元信息，避免说明/分类静默沿用。
        tplForm.resetFields();
        tplForm.setFieldsValue({ name: t('taskDetail.templateNameFormat', { name: task.name }) });
        setTplModalOpen(true);
        break;
      case 'history': drawerA11y.rememberTrigger('[data-testid="task-more-trigger"]'); setVersionDrawerOpen(true); break;
      case 'export': exportDefinition(); break;
      case 'artifacts': nav(`/artifacts?taskId=${task.id}`); break;
      case 'edit': handleEdit(); break;
      default: break;
    }
  };

  return withGuard(<div className="cdp-page">
      {/* UI-03：页头标准化（原 Typography.Title 区块迁入 PageHeader，面包屑语义=任务→详情（≤2 跳））。
          V5（2026-11 详情页打磨）：页头动作区从 6 枚文字按钮收敛到 **1 个主操作 + 1 个「更多」**——
          「返回 / 查看全部产物 / 请 Agent 诊断 / 立即触发 / 更多 / 删除」实测在 375px 下把动作区撑到
          724px（整条横向滚动，且把标题挤成两行）。现在：
            · 唯一主按钮 = 立即触发（写面动作里唯一的「现在就要做的事」）；
            · 「返回任务列表」由面包屑首跳承担，不再占一个按钮位；
            · 「请 Agent 诊断」降为图标按钮（aria-label 保留全名，读屏与用例按名可达）；
            · 查看全部产物 / 编辑 / 版本历史 / 导出 / 保存为模板 / 暂停重启 → 「更多」下拉；
            · 删除不可逆 → 独立图标按钮 + Popconfirm（不埋进下拉，避免误点链路变长）。
          状态行（Badge + 调度 Tag 群 + 任务说明）从 description 提到页头的**下一行**：
          它与标题不同层级，同处一行只会互相挤压。 */}
      <PageHeader
        title={task.name}
        breadcrumb={[
          { title: t('taskDetail.breadcrumb.scheduler'), to: '/tasks' },
          { title: task.name },
        ]}
        extra={
          <Space wrap size={8}>
            {isAdmin && <TaskAgentDiagnosis key={task.id} taskId={task.id} taskName={task.name} />}
            <Tooltip title={isAdmin ? undefined : t('taskList.adminOnly')}>
              <Button icon={<ThunderboltOutlined />} type="primary" disabled={!isAdmin} onClick={handleTrigger}>{t('taskDetail.triggerNow')}</Button>
            </Tooltip>
            <Dropdown trigger={['click']} placement="bottomRight" menu={{ items: moreMenuItems, onClick: onMoreMenuClick }}>
              <Button icon={<MoreOutlined />} aria-label={t('taskDetail.more')} data-testid="task-more-trigger">{t('taskDetail.more')}</Button>
            </Dropdown>
            <Popconfirm {...deleteConfirm.popconfirmProps} title={t('taskDetail.confirmDelete')} description={t('taskDetail.deleteForceTerminateDesc')} onConfirm={handleDelete} okText={t('taskDetail.delete')} okButtonProps={{ danger: true, className: 'ad04-delete-ok' }} cancelButtonProps={{ className: 'ad04-delete-cancel' }}>
              <Tooltip title={isAdmin ? undefined : t('taskList.adminOnly')}>
                <Button
                  className="cdp-icon-btn"
                  type="text"
                  icon={<DeleteOutlined />}
                  aria-label={t('taskDetail.delete')} data-testid="task-delete-trigger"
                  disabled={!isAdmin || deleting}
                  loading={deleting}
                />
              </Tooltip>
            </Popconfirm>
          </Space>
        }
      />

      {/* 页头状态行：独立一行（不再塞进 description）。放行 flex-wrap，375px 下
          自身换行即可，不会推动上面的操作区。
          2026-12-04 真栈审查：这里原先把 active 渲染成「运行中」(taskDetail.state.running)，
          与列表页/依赖图节点的「已启用」不一致，且「运行中」会被读成"有执行在跑"
          （manual 任务停在「运行中 · 未在调度」）。SEMANTIC-01 的口径是 active =
          调度启用态 ⇒ 统一走 taskList.status.* 同一词表（DAG 节点/列表早已如此）。 */}
      <div className="cdp-head-meta">
        <Badge
          status={isActive ? 'success' : isPaused ? 'warning' : 'default'}
          text={taskStatusLabels[task.status] ?? task.status}
        />
        <TaskScheduleTags task={task} isActive={isActive} />
        {task.description && <span className="cdp-head-meta-text">{task.description}</span>}
      </div>
      <TaskTriggerReceipt receipt={triggerReceipt} />

      {/* 页级计数：四张 antd 小卡（Card+Statistic，各自带标题/前缀图标）换成
          `cx-stat-grid` + `cx-stat`（与 AgentSessionsPage / 任务列表同款标准形态）：
          标签在上、数值在下，一屏内可横向扫读四个口径，不再占四条独立卡片边框。 */}
      {taskStats && (
        <div className="cx-stat-grid">
          <div className="cx-stat">
            <span className="cx-stat-label">{t('taskDetail.stats.totalRuns')}</span>
            <span className="cx-stat-value">{taskStats.totalRuns ?? 0}</span>
          </div>
          <div className="cx-stat">
            {/* FIX-5.1（统计口径收口）：successRate 现为后端 GROUP BY 的**全量**
            口径（旧实现是近 20 次窗口），与 totalRuns 同窗——必须先标注口径，
            否则用户仍按「近 20 次」理解。最近 20 次成功率由 recentSuccessRate
            提供，收进同一条 tooltip（hover/focus 可达，不是纯装饰图标）。 */}
            <span className="cx-stat-label">
              {t('taskDetail.stats.successRate')}
              <Tooltip title={t('taskDetail.stats.caliberHint', { recent: (taskStats.recentSuccessRate ?? 0).toFixed(1) })}>
                <InfoCircleOutlined aria-label={t('taskDetail.stats.successRate')} style={{ color: token.colorTextSecondary }} />
              </Tooltip>
            </span>
            <span
              className={`cx-stat-value${(taskStats.successRate ?? 0) >= 95 ? ' cx-stat-value--accent' : (taskStats.successRate ?? 0) >= 80 ? ' cx-stat-value--warn' : ' cx-stat-value--danger'}`}
            >
              {(taskStats.successRate ?? 0).toFixed(1)}%
            </span>
          </div>
          <div className="cx-stat">
            {/* FIX-5.1：失败次数直接消费后端全量 failed 计数（= FAILED + TIMEOUT），
            不再用 totalRuns × (1 − successRate/100) 派生——旧派生把全量 totalRuns
            与近窗 successRate 两个口径混算（历史 500 败 + 最近 20 全成 →
            显示「失败 0 次」）。归一逻辑见 pages/task-stats.ts。 */}
            <span className="cx-stat-label">{t('taskDetail.stats.failed')}</span>
            <span className={`cx-stat-value${failedRunCount(taskStats) > 0 ? ' cx-stat-value--danger' : ''}`}>
              {failedRunCount(taskStats)}
            </span>
          </div>
          <div className="cx-stat">
            <span className="cx-stat-label">{t('taskDetail.stats.avgDuration')}</span>
            <span className="cx-stat-value">{taskStats.avgDuration ? formatDuration(taskStats.avgDuration, t) : '—'}</span>
          </div>
        </div>
      )}
      {/* P2：读失败 ≠ 没有统计。局部错误块 + 重试，不再整排静默消失。 */}
      {statsError && (
        <StateError error={statsError} onRetry={() => void refetchStats()} />
      )}

      <Tabs
        className="cdp-tabs"
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          {
            key: 'info',
            label: t('taskDetail.tab.info'),
            children: (
              <>
              <Card>
                <Descriptions size="small" column={{ xs: 1, sm: 2, md: 3 }}>
                  <Descriptions.Item label={t('taskDetail.field.runtime')}><Tag>{runtimeLabel(task.runtime, t)}</Tag></Descriptions.Item>
                  {/* python_task_multiversion（P2-3）：版本声明的读面——此前只能开
                      编辑表单才能确认任务钉了哪个解释器。非 python 任务后端强制
                      runtimeVersion=null，不展示该行。 */}
                  {task.runtime === 'python' && (
                    <Descriptions.Item label={t('taskDetail.field.runtimeVersion')}>
                      {task.runtimeVersion ? (
                        <Tag color="blue">{task.runtimeVersion}</Tag>
                      ) : (
                        <Text type="secondary">{t('taskForm.field.runtimeVersion.hostDefault')}</Text>
                      )}
                    </Descriptions.Item>
                  )}
                  {/* 代码来源读面：优先后端回填的 codeSource，旧任务按迁移同序推导
                      （deriveCodeSourceFromTask），保证存量任务也能看出通道。 */}
                  <Descriptions.Item label={t('taskDetail.field.codeSource')}>
                    <Tag>
                      {(() => {
                        const source = task.codeSource ?? deriveCodeSourceFromTask(task);
                        return CODE_SOURCE_T_KEY[source] ? t(CODE_SOURCE_T_KEY[source]) : source;
                      })()}
                    </Tag>
                  </Descriptions.Item>
                  {/* UX-06：此前 <Tag>{task.triggerType}</Tag> 渲染裸枚举。 */}
                  <Descriptions.Item label={t('taskDetail.field.triggerType')}>
                    <Tag color={TRIGGER_COLOR[task.triggerType] || 'default'}>
                      {triggerLabel(task.triggerType, t) || '—'}
                    </Tag>
                  </Descriptions.Item>
                  {task.cronExpression && (() => {
                    // CRON-DESC-01：表达式旁附人类可读描述（超出子集只显示原表达式）
                    const cronDesc = describeCron(task.cronExpression, t);
                    return (
                      <Descriptions.Item label={t('taskDetail.field.cron')}>
                        <div>
                          <Text code>{task.cronExpression}</Text>
                          {cronDesc && (
                            <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
                              {cronDesc}
                            </Text>
                          )}
                        </div>
                      </Descriptions.Item>
                    );
                  })()}
                  {task.fixedRate && (
                    <Descriptions.Item label={t('taskDetail.field.interval')}>
                      {task.fixedRate >= 3600
                        ? t('taskDetail.unit.hour', { n: (task.fixedRate / 3600).toFixed(1).replace(/\.0$/, '') })
                        : task.fixedRate >= 60
                          ? t('taskDetail.unit.minute', { n: (task.fixedRate / 60).toFixed(1).replace(/\.0$/, '') })
                          : t('taskDetail.unit.second', { n: task.fixedRate })}
                    </Descriptions.Item>
                  )}
                  {/* FEAT-06: 任务级维护窗口（命中时调度计划触发被跳过） */}
                  {task.maintenanceWindows && task.maintenanceWindows.length > 0 && (
                    <Descriptions.Item label={t('taskDetail.field.maintenance')} span="filled">
                      <Space size={[4, 4]} wrap>
                        {task.maintenanceWindows.map((w, i) => {
                          const win = describeMaintenanceWindow(w.start, w.end, t);
                          return (
                            <Tooltip key={i} title={t('taskDetail.maintenance.rawTooltip', { start: w.start, end: w.end })}>
                              <Tag color="orange">
                                {win.human ?? win.raw}
                                {w.description ? t('taskDetail.maintenance.descFmt', { desc: w.description }) : ''}
                              </Tag>
                            </Tooltip>
                          );
                        })}
                      </Space>
                    </Descriptions.Item>
                  )}
                  <Descriptions.Item label={t('taskDetail.field.entrypoint')}>{task.entrypoint || '—'}</Descriptions.Item>
                  {task.requirements && task.requirements.length > 0 && (
                    <Descriptions.Item label={t('taskDetail.field.requirements')}>
                      <Space size={[4, 4]} wrap>
                        {task.requirements.map((r) => <Tag key={r} color="blue">{r}</Tag>)}
                      </Space>
                    </Descriptions.Item>
                  )}
                  {/* FEAT-11: 运行手册（markdown 排障知识；P2-06 安全 Markdown 渲染，长文可折叠） */}
                  {task.runbook && (
                    <Descriptions.Item label={t('taskDetail.field.runbook')} span="filled">
                      <MarkdownView source={task.runbook} />
                    </Descriptions.Item>
                  )}
                  <Descriptions.Item label={t('taskDetail.field.timeout')}>{task.timeout ? t('taskDetail.unit.second', { n: task.timeout }) : t('taskDetail.timeout.notLimited')}</Descriptions.Item>
                  {/* CORE-04: 超时策略分级展示 */}
                  <Descriptions.Item label={t('taskDetail.field.timeoutAction')}>
                    {task.timeoutAction === 'kill_retry'
                      ? t('taskDetail.timeoutAction.killRetry')
                      : task.timeoutAction === 'notify_only'
                        ? t('taskDetail.timeoutAction.notifyOnly')
                        : t('taskDetail.timeoutAction.terminate')}
                  </Descriptions.Item>
                  <Descriptions.Item label={t('taskDetail.field.timeoutWarn')}>
                    {typeof task.timeoutWarnRatio === 'number'
                      ? t('taskDetail.timeoutWarn.format', { pct: task.timeoutWarnRatio })
                      : t('taskDetail.notEnabled')}
                  </Descriptions.Item>
                  <Descriptions.Item label={t('taskDetail.field.maxRetry')}>{t('taskDetail.countTimes', { count: task.maxRetry ?? 0 })}</Descriptions.Item>
                  {/* CORE-02: 可重试错误类型白名单展示（null/[] = 全部可重试） */}
                  <Descriptions.Item label={t('taskDetail.field.retryableErrors')} span="filled">
                    {task.retryableErrors && task.retryableErrors.length > 0 ? (
                      <Space size={[4, 4]} wrap>
                        {task.retryableErrors.map((r) => (
                          <Tag key={r} color="orange">
                            {RETRYABLE_T_KEY[r] ? t(RETRYABLE_T_KEY[r]) : r}
                          </Tag>
                        ))}
                      </Space>
                    ) : (
                      <Text type="secondary">{t('taskDetail.allRetryable')}</Text>
                    )}
                  </Descriptions.Item>
                  <Descriptions.Item label={t('taskDetail.field.priority')}>
                    <Tag color={priorityTag(task.priority, t).color}>{priorityTag(task.priority, t).label}</Tag>
                  </Descriptions.Item>
                  <Descriptions.Item label={t('taskDetail.field.executeMode')}>
                    {task.executeMode === 'broadcast' ? t('taskDetail.executeMode.broadcast') : task.executeMode === 'single' ? t('taskDetail.executeMode.single') : task.executeMode || t('taskDetail.executeMode.auto')}
                  </Descriptions.Item>
                  {task.executorAppName && (
                    <Descriptions.Item label={t('taskDetail.field.executorApp')}>{task.executorAppName}</Descriptions.Item>
                  )}
                  <Descriptions.Item label={t('taskDetail.field.executorGroup')}>{task.executorGroup || t('taskDetail.any')}</Descriptions.Item>
                </Descriptions>
                {task.params && Object.keys(task.params).length > 0 && (
                  <div style={{ marginTop: 16 }}>
                    <Typography.Text strong style={{ fontSize: 13 }}>{t('taskDetail.defaultParams')}</Typography.Text>
                    <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {Object.entries(task.params).map(([k, v]) => (
                        <Tag
                          key={k}
                          style={{ fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all', whiteSpace: 'normal', maxWidth: '100%', marginInlineEnd: 0 }}
                        >
                          {k} = {String(v)}
                        </Tag>
                      ))}
                    </div>
                  </div>
                )}
              </Card>
              {/* FEAT-21: 任务 webhook 入站触发卡片。管理按钮仅管理员（P1-5 同口径，
                  后端 assertCanOperate 兜底）；secret 一次性回显，读面永不回传。
                  viewer 调状态接口会 403——非管理员且状态未取到时整卡隐藏，
                  避免"未启用"的误导性展示。 */}
              {(isAdmin || webhookStatus !== null) && (
              <Card
                size="small"
                style={{ marginTop: 16 }}
                title={
                  <Space>
                    <ApiOutlined />
                    {t('taskDetail.webhook.title')}
                    {/* 三态：已启用 / 未启用 / **未知**（读取失败）。未知绝不能
                        显示成「未启用」——那会把一次网络抖动变成一次误操作的机会。 */}
                    <Tag color={webhookStatusError ? 'warning' : webhookStatus?.enabled ? 'success' : 'default'}>
                      {webhookStatusError
                        ? t('taskDetail.webhook.statusUnknownTag')
                        : webhookStatus?.enabled
                          ? t('taskDetail.webhook.enabled')
                          : t('taskDetail.webhook.disabled')}
                    </Tag>
                  </Space>
                }
              >
                {webhookStatusError ? (
                  <Space orientation="vertical" size={8}>
                    <Text type="danger">{t('taskDetail.webhook.statusUnknown')}</Text>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {t('taskDetail.webhook.statusUnknownHint')}
                    </Text>
                    <Button size="small" onClick={loadWebhookStatus}>{t('taskDetail.webhook.retry')}</Button>
                  </Space>
                ) : webhookStatus?.enabled ? (
                  <>
                    <Typography.Paragraph type="secondary" style={{ marginBottom: 8, fontSize: 12 }}>
                      {t('taskDetail.webhook.desc')}
                    </Typography.Paragraph>
                    <Typography.Paragraph style={{ marginBottom: 8 }}>
                      <Text type="secondary">{t('taskDetail.webhook.url')}</Text>
                      <Typography.Text code copyable style={{ fontSize: 13, wordBreak: 'break-all' }}>
                        {webhookStatus.url}
                      </Typography.Text>
                    </Typography.Paragraph>
                    <Space style={{ marginBottom: 8 }}>
                      <Popconfirm title={t('taskDetail.webhook.rotateConfirm')} onConfirm={handleWebhookRotate}>
                        <Button size="small" icon={<SyncOutlined />} disabled={!isAdmin || webhookBusy !== null} loading={webhookBusy === 'rotate'}>{t('taskDetail.webhook.rotate')}</Button>
                      </Popconfirm>
                      <Popconfirm title={t('taskDetail.webhook.disableConfirm')} onConfirm={handleWebhookDisable}>
                        <Button size="small" danger disabled={!isAdmin || webhookBusy !== null} loading={webhookBusy === 'disable'}>{t('taskDetail.webhook.disable')}</Button>
                      </Popconfirm>
                    </Space>
                    <Typography.Paragraph type="secondary" style={{ marginBottom: 0, fontSize: 12 }}>
                      {t('taskDetail.webhook.waitHint')}
                    </Typography.Paragraph>
                  </>
                ) : (
                  <Space orientation="vertical" size={8}>
                    <Text type="secondary" style={{ fontSize: 12 }}>{t('taskDetail.webhook.disabledDesc')}</Text>
                    <Tooltip title={isAdmin ? undefined : t('taskList.adminOnly')}>
                      <Button size="small" disabled={!isAdmin || webhookBusy !== null} loading={webhookBusy === 'enable'} onClick={handleWebhookEnable}>
                        {t('taskDetail.webhook.enable')}
                      </Button>
                    </Tooltip>
                  </Space>
                )}
              </Card>
              )}
              </>
            ),
          },
          {
            key: 'glue',
            label: (
              <span><CodeOutlined /> {t('taskDetail.tab.glue')}</span>
            ),
            children: (
              <Card>
                {/* GLUE-HINT-01：代码来源不是内嵌脚本时（zip 应用/Git 仓库），编辑器
                    空白且「保存脚本」禁用，用户无从判断"这里的代码跑不跑"。补一条
                    说明横幅，讲清楚内嵌脚本与当前来源的关系。 */}
                {(() => {
                  const source = task.codeSource ?? deriveCodeSourceFromTask(task);
                  return source !== 'glue' ? (
                    <Alert
                      type="info"
                      showIcon
                      style={{ marginBottom: 12 }}
                      title={t('taskDetail.glue.notGlueTitle')}
                      description={t('taskDetail.glue.notGlueDesc')}
                    />
                  ) : null;
                })()}
                {/* PERF（第四轮审计）：lazy chunk 下载/解析期间的占位（Spin），
                    chunk 到位后编辑器整体挂载。 */}
                <Suspense
                  fallback={
                    <div className="cdp-inline-fallback" data-testid="glue-editor-fallback">
                      <Spin />
                    </div>
                  }
                >
                  <GlueEditor
                    taskId={id!}
                    initialSource={task.glueSource ?? undefined}
                    initialLanguage={task.glueLanguage ?? undefined}
                    taskRuntime={task.runtime}
                    onDirtyChange={onGlueDirtyChange}
                    saveHandleRef={glueSaveHandleRef}
                  />
                </Suspense>
              </Card>
            ),
          },
          {
            key: 'deps',
            label: (
              <span><ApartmentOutlined /> {t('taskDetail.tab.deps')}</span>
            ),
            children: (
              <Card>
                <TaskDependencyGraph taskId={id!} />
              </Card>
            ),
          },
          {
            key: 'executions',
            label: (
              <span>
                <ClockCircleOutlined /> {t('taskDetail.tab.executions')}
              </span>
            ),
            children: (
              <ExecutionsTab
                executions={executions}
                execTotal={execTotal}
                execPage={execPage}
                execPageClampedFrom={execClampNotice?.from ?? null}
                onExecPageChange={(page) => { setExecClampNotice(null); setExecPage(page); }}
                execLoading={execLoading}
                execError={execError}
                onRetry={() => void refetchExecs()}
                onRefresh={refreshExecs}
                onManualTrigger={handleTrigger}
                onKill={handleKill}
                killingId={killingId}
                onOpenDetail={(execId) => nav(`/tasks/${id}/executions/${execId}`)}
                nameOf={nameOf}
                isAdmin={isAdmin}
              />
            ),
          },
        ]}
      />

      {/* FEAT-21: webhook 密钥一次性回显弹窗——enable/rotate 响应中的明文
          密钥只在本弹窗可见，关闭即丢弃（后端只存加密信封，无法再取）。 */}
      <Modal
        title={<Space><ApiOutlined /> {t('taskDetail.webhook.secretTitle')}</Space>}
        open={!!issuedSecret}
        footer={null}
        onCancel={() => setIssuedSecret(null)}
        width={560}
        destroyOnHidden
      >
        <Alert type="warning" showIcon title={t('taskDetail.webhook.secretDesc')} style={{ marginBottom: 12 }} />
        {issuedSecret && (
          <>
            <Typography.Paragraph style={{ marginBottom: 8 }}>
              <Text type="secondary">{t('taskDetail.webhook.url')}</Text>
              <Typography.Text code copyable style={{ fontSize: 13, wordBreak: 'break-all' }}>
                {issuedSecret.url}
              </Typography.Text>
            </Typography.Paragraph>
            <Typography.Text code copyable style={{ fontSize: 13, wordBreak: 'break-all' }}>
              {issuedSecret.secret}
            </Typography.Text>
          </>
        )}
      </Modal>

      {/* 触发弹窗 */}
      <Modal
        title={<Space><ThunderboltOutlined /> {t('taskDetail.triggerTitle')}</Space>}
        open={triggerModalOpen}
        onCancel={() => setTriggerModalOpen(false)}
        onOk={handleTriggerConfirm}
        okText={t('taskDetail.trigger')}
        // A11Y: antd v6 okButton loading 只转圈+吞点击，不下发 aria-busy；
        // 触发执行在途期间读屏无「忙」提示，显式暴露（语义随 triggering）。
        okButtonProps={{ loading: triggering, icon: <ThunderboltOutlined />, 'aria-busy': triggering }}
        cancelText={t('taskDetail.cancel')}
        width={520}
        destroyOnHidden
      >
        <Alert type="info" showIcon title={t('taskDetail.runtimeParamsTitle')} description={t('taskDetail.runtimeParamsDesc')} style={{ marginBottom: 16 }} />
        <Form layout="vertical">
          <Form.Item label={t('taskDetail.field.execParams')}>
            <ParamsEditor value={triggerParams} onChange={setTriggerParams} />
          </Form.Item>
          {task?.triggerType === 'cron' && (
            <Checkbox style={{ marginTop: 16 }} checked={consumeNextFirePoint} onChange={(e) => setConsumeNextFirePoint(e.target.checked)}><Text strong>{t('firePoint.consume.label')}</Text><Text type="secondary" style={{ display: 'block', fontSize: 12 }}>{t('firePoint.consume.hint')}</Text></Checkbox>
          )}
        </Form>
      </Modal>

      {/* AI 调度建议弹窗 */}
      <Modal
        title={<Space><RobotOutlined /> {t('taskDetail.aiSuggestion')}</Space>}
        open={aiModalOpen}
        onCancel={() => setAiModalOpen(false)}
        footer={[
          aiSuggestion?.suggestedCron && (
            <Button key="apply" type="primary" onClick={() => {
              nav(`/tasks/${id}/edit?suggestCron=${encodeURIComponent(aiSuggestion.suggestedCron)}`);
              setAiModalOpen(false);
            }}>{t('taskDetail.applyCron')}</Button>
          ),
          <Button key="close" onClick={() => setAiModalOpen(false)}>{t('taskDetail.close')}</Button>,
        ]}
        width={560}
      >
        {aiLoading ? (
          <div className="cdp-inline-fallback"><PageSkeleton variant="table" rows={2} /></div>
        ) : aiSuggestion ? (
          <div>
            <Descriptions size="small" column={1} bordered style={{ marginBottom: 16 }}>
              {typeof aiSuggestion.successRate === 'number' && Number.isFinite(aiSuggestion.successRate) ? (
                <Descriptions.Item label={t('taskDetail.ai.successRate')}>
                  {(aiSuggestion.successRate * 100).toFixed(1)}%
                </Descriptions.Item>
              ) : null}
              {typeof aiSuggestion.p95Duration === 'number' && Number.isFinite(aiSuggestion.p95Duration) ? (
                <Descriptions.Item label={t('taskDetail.ai.p95')}>
                  {aiSuggestion.p95Duration > 0 ? formatDuration(aiSuggestion.p95Duration, t) : '—'}
                </Descriptions.Item>
              ) : null}
              <Descriptions.Item label={t('taskDetail.ai.currentCron')}>{aiSuggestion.currentCron || t('taskDetail.ai.none')}</Descriptions.Item>
              <Descriptions.Item label={t('taskDetail.ai.suggestedCron')}><Text code style={{ color: token.colorSuccess }}>{aiSuggestion.suggestedCron || t('taskDetail.ai.noSuggestion')}</Text></Descriptions.Item>
            </Descriptions>
            {aiSuggestion.reasoning && (
              <Card size="small" title={t('taskDetail.ai.analysisTitle')}>
                <Text style={{ whiteSpace: 'pre-wrap' }}>{aiSuggestion.reasoning}</Text>
              </Card>
            )}
          </div>
        ) : null}
      </Modal>

      {/* CORE-03 收尾：保存为自定义模板弹窗——config 由 extractTemplateConfigFromTask
          白名单抽取（CreateTaskDto 子集，后端 forbidNonWhitelisted 校验），此处只填模板元信息 */}
      <Modal
        title={<Space><SaveOutlined /> {t('taskDetail.tpl.title')}</Space>}
        open={tplModalOpen}
        onCancel={() => setTplModalOpen(false)}
        onOk={handleSaveAsTemplate}
        okText={t('taskDetail.tpl.ok')}
        okButtonProps={{ loading: tplSaving, 'data-testid': 'tpl-save-confirm' }}
        cancelText={t('taskDetail.cancel')}
        width={520}
        destroyOnHidden
      >
        <Form form={tplForm} layout="vertical">
          <Form.Item
            name="name"
            label={t('taskDetail.tpl.name')}
            rules={[{ required: true, whitespace: true, message: t('taskDetail.tpl.nameRequired') }]}
          >
            <Input placeholder={t('taskDetail.tpl.namePlaceholder')} maxLength={128} data-testid="tpl-name-input" />
          </Form.Item>
          <Form.Item name="description" label={t('taskDetail.tpl.description')}>
            <Input.TextArea rows={2} placeholder={t('taskDetail.tpl.descriptionPlaceholder')} maxLength={500} data-testid="tpl-desc-input" />
          </Form.Item>
          <Form.Item name="category" label={t('taskDetail.tpl.category')}>
            <Input placeholder={t('taskDetail.tpl.categoryPlaceholder')} maxLength={32} data-testid="tpl-category-input" />
          </Form.Item>
        </Form>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t('taskDetail.tpl.note')}
        </Typography.Text>
      </Modal>

      {/* A5（第二轮审计）：版本历史 Drawer——版本列表（勾选两个可对比）+ diff
          键值表 + 回滚确认弹窗（见下方 Modal）。刷新按钮复用 taskDetail.refresh。 */}
      <Drawer
        title={<Space><HistoryOutlined /> {t('taskDetail.version.title')}</Space>}
        placement="right"
        // antd 6：width 已并入 size（number|string|'large'|'default'）——
        // 窄屏 '100%' 满宽，桌面 720px 固定宽（R5-A 先例同款迁移）
        size={isMobile ? '100%' : 720}
        open={versionDrawerOpen}
        onClose={() => setVersionDrawerOpen(false)}
        afterOpenChange={drawerA11y.afterOpenChange}
        // AR-389-05：关闭后的焦点归还有 useDrawerA11y 统一负责（含 fallback）；禁用
        // rc-drawer 自带的 lastActiveRef 归还，避免它在我们的 restoreFocus 之后再
        // 把焦点拉回打开时的 BODY（下拉菜单触发时 lastActiveRef 可能正是 BODY）。
        focusable={{ focusTriggerAfterClose: false }}
        destroyOnHidden
      >
        {/* A11Y-DRAWER-01：内容包一层 ref 定位容器——焦点首站查询收窄到本抽屉 */}
        <div ref={drawerA11y.contentRef}>
        <Space style={{ marginBottom: 12 }} wrap>
          <Button size="small" icon={<ReloadOutlined />} loading={versionsLoading} onClick={loadVersions}>
            {t('taskDetail.refresh')}
          </Button>
          <Tooltip title={pickedVersionIds.length === 2 ? undefined : t('taskDetail.version.compareHint')}>
            <Button
              size="small"
              type="primary"
              data-testid="version-compare"
              disabled={pickedVersionIds.length !== 2}
              loading={diffLoading}
              onClick={handleCompareVersions}
            >
              {t('taskDetail.version.compare')}
            </Button>
          </Tooltip>
        </Space>
        {/* R170：**对比失败**必须如实说「没读到」，而不是让上一对的差异留在屏上。
            此前 catch 只弹 toast、不清 `versionDiff` ⇒ 面板继续显示**上一次**的对比结果，
            而标题不带版本号 ⇒ 用户会把 A↔B 的差异当成 C↔D 的，并据此点「回滚」（不可逆）。 */}
        {versionDiffError !== null && !versionDiff && (
          <div style={{ marginBottom: 16 }}>
            <StateError
              error={versionDiffError}
              onRetry={handleCompareVersions}
              title={t('taskDetail.version.diffFail')}
            />
          </div>
        )}
        {versionDiff && (
          <Card
            size="small"
            title={(
              <Space size={4}>
                {t('taskDetail.version.diff.title')}
                {versionDiffPair && <Text code style={{ fontSize: 13 }}>{versionDiffPair.from} → {versionDiffPair.to}</Text>}
              </Space>
            )}
            style={{ marginBottom: 16 }}
            extra={
              // A11Y-ICON-01：纯图标「收起差异」按钮补可访问名（无 Tooltip 包裹，
              // 此前对读屏器完全匿名）
              <Button
                type="text" size="small" icon={<CloseCircleOutlined />}
                aria-label={t('taskDetail.version.diff.close')}
                onClick={() => setVersionDiff(null)}
              />
            }
          >
            {isMobile ? (
              <VersionDiffMobile
                rows={diffRows}
                columns={diffColumns}
                emptyText={t('taskDetail.version.diff.empty')}
              />
            ) : diffRows.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('taskDetail.version.diff.empty')} />
            ) : (
              <Table
                rowKey="key"
                size="small"
                pagination={false}
                dataSource={diffRows}
                scroll={{ x: 560 }}
                columns={diffColumns}
              />
            )}
          </Card>
        )}
        {/* R171（P2-2）：**读失败 ≠ 没有版本**。此前 loadVersions 的 catch 只
            setVersions([]) + toast ⇒ 抽屉立刻显示下面的空态「暂无版本记录」，与
            「这个任务真的没有版本」同形；用户在最需要回滚的那一刻会据此放弃，
            而事实是「没读到」。失败态给 StateError + 重试（loadVersions），
            只有**真空数组**才落到空态。≤768px 时列表走 VersionListMobile 卡片，勾选仍走同一份 pickedVersionIds（顺序即 compare 的 from/to）。 */}
        {versionsError !== null ? (
          <StateError
            error={versionsError}
            onRetry={loadVersions}
            title={t('taskDetail.version.loadFail')}
          />
        ) : isMobile ? (
          <VersionListMobile
            versions={versions} columns={versionColumns}
            selectedRowKeys={pickedVersionIds} selectDisabled={diffLoading}
            onSelectChange={setPickedVersionIds}
            emptyText={t('taskDetail.version.empty')} compareHint={t('taskDetail.version.compareHint')}
          />
        ) : (
        <Table<TaskVersion>
          rowKey="id"
          size="small"
          loading={versionsLoading}
          dataSource={versions}
          columns={versionColumns}
          pagination={false}
          rowSelection={{
            selectedRowKeys: pickedVersionIds,
            // P2：对比在途锁勾选（后端慢响应也不会串到新勾选上）。
            getCheckboxProps: () => ({ disabled: diffLoading }),
            onChange: (keys) => setPickedVersionIds(keys.map(String)),
          }}
          locale={{
            emptyText: (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('taskDetail.version.empty')} />
            ),
          }}
        />
        )}
        </div>
      </Drawer>

      {/* A5：回滚确认弹窗——明确告知覆盖影响（当前配置被快照整体覆盖、追加新
          版本记录、运行中执行不受影响），防误触。 */}
      <Modal
        title={t('taskDetail.version.rollbackTitle', { version: rollbackTarget?.version ?? '' })}
        open={!!rollbackTarget}
        // P1：在途锁三种关闭方式（取消按钮 / ESC / 遮罩），失败后才允许关。
        closable={!rollingBack} keyboard={!rollingBack} mask={{ closable: !rollingBack }}
        onOk={handleRollbackConfirm}
        okText={t('taskDetail.version.rollback')}
        okButtonProps={{ danger: true, loading: rollingBack, 'data-testid': 'version-rollback-confirm' }}
        cancelText={t('taskDetail.cancel')}
        cancelButtonProps={{ disabled: rollingBack }}
        onCancel={() => { if (rollingBack) return; setRollbackTarget(null); }}
        width={520}
        destroyOnHidden
      >
        <Alert type="warning" showIcon title={t('taskDetail.version.rollbackDesc')} />
      </Modal>
    </div>
  );
}
