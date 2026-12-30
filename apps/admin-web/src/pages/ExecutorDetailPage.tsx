import { useParams, useNavigate, Link } from 'react-router-dom';
import { Card, Descriptions, Table, Badge, Button, Modal, Form, Input, InputNumber, Select, Statistic, Row, Col, Progress, Typography, Empty, Tooltip, Space, Alert, Result, theme, Divider, Dropdown } from 'antd';
import type { MenuProps } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { message } from '../utils/toast';
// MODAL-01：命令式 Modal.* 从 utils/modal 取（吃暗色主题 + i18n locale）；<Modal> JSX 仍用 antd。
import { Modal as confirmModal } from '../utils/modal';
import { confirmDanger } from '../utils/confirmDanger';
// R59：展示口径与「计数不一致」提示外提到组件（页面已到体量棘轮上限）。
import RunningMetricsCard from '../components/executor/RunningMetricsCard';
// 摘要头与 RunningMetricsCard/列表页同一换算（R62：三处一个口径）
import { resolveRunningCount } from '../utils/executor-metrics';
import { KeyOutlined, ReloadOutlined, DeleteOutlined, ArrowLeftOutlined, MoreOutlined, FileTextOutlined } from '@ant-design/icons';
// FEAT-04: 24h 资源趋势折线图（Tooltip 别名避开 antd Tooltip，DashboardPage 同法）
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip as RechartTooltip, Legend, ResponsiveContainer } from 'recharts';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { describeOfflineWindow, executorsApi, type ExecutorExecution, type ExecutorMetrics, type ExecutorRemovalImpact } from '../api/executors';
import { projectsApi } from '../api/projects';
// D-24 hotfix：queryKey 必须走工厂，不得内联裸写（否则失效方与读取方各自手拼后缀，
// 前缀相同但第二段不同 ⇒ 失效静默打不中）。
import { queryKeys } from '../api/queries';
import {
  useExecutorDetail,
  useExecutorMetrics,
  useExecutorExecutions,
  useExecutorRuntimeConfig,
  invalidateExecutorData,
} from '../api/queries';
import { getErrMsg } from '../utils/error';
// F-26（DEEP_REVIEW 0ef3bbe）：locale 单一来源 currentLocale() + 统一相对时间 formatRelativeTime()
import { currentLocale } from '../utils/locale';
import { formatRelativeTime, formatDurationShort, formatDateTime, formatDuration } from '../utils/timeFormat';
import { formatNumber, formatPercent } from '../utils/numberFormat';
// P2-5（executor lifecycle audit）：心跳陈旧判定与后端判死阈值同源
import { HEARTBEAT_TIMEOUT_FALLBACK_MS, isHeartbeatStale } from '../utils/executorLiveness';
// ARCH-33（ADR-016）：pull 控制面可用性判据（UI-18 判据的修订版）
import { isControlPlaneUnavailable } from '../utils/control-plane';
// D-P2-02a：运行时枚举本地化唯一事实源（裸 `python/node/shell` 不再直出）
// F-36（DEEP_REVIEW 0ef3bbe）：编辑弹窗字段白名单（回填/提交都不再整体快照透传）。
import { executorEditFormValues, pickExecutorEditPayload, type ExecutorEditValues } from './executor-edit';
import { useAuthStore, isAdminUser } from '../store/auth';
import { useThemeStore, selectResolvedTheme } from '../theme/store';
import { CHART_COLORS, SEMANTIC_TEXT } from '../theme/tokens';
// 基础信息面板外提（本页棘轮已顶格；该块六组「未上报 ≠ 0」三态判据是页内分支最密的一段）
import ExecutorBaseInfoCard from './executors/ExecutorBaseInfoCard';
// 执行历史 ≤768px 结构级降级：Table → 卡片列表（桌面表格列定义原样复用）
import ExecutorExecutionsMobileList from './executor-detail/ExecutorExecutionsMobileList';
import ExecutorOpsLogsDrawer from './executor-detail/ExecutorOpsLogsDrawer';
import ExecutorRetentionBadge from './executor-detail/ExecutorRetentionBadge';
import { useIsMobile } from '../hooks/useIsMobile';
// R30：<1440 收掉耗时/退出码两个次要列（1024 首屏保住任务/状态/开始时间/错误）。
import { useListTableCompact, useListTableNarrow } from './task-list/useListTableCompact';
import PageHeader from '../components/PageHeader';
import PageSkeleton from '../components/PageSkeleton';
// R149-F2：页内标准错误块 + 重试入口（与 ExecutorPackagesPage/SopsPage 同一件）
import StateError from '../components/StateError';
import { useState, useMemo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../i18n';
import '../styles/resource-pages-v5.css';

const { Text } = Typography;

/** AUTH-05 交接：高危操作 reason 上限（对齐 admin-api DTO 契约：≤200 字符） */
const MAX_REASON_LENGTH = 200;

// F-26（DEEP_REVIEW 0ef3bbe）：原此处自写的 relativeTime() 已删除——与
// utils/timeFormat.ts 的 formatRelativeTime() 语义重复，且无 key 回退时输出中文硬编码；
// 统一改用 formatRelativeTime（见 line 206 heartbeatText）。
//
// P2-5（executor lifecycle audit）：原本文件内还有一个硬编码 5 分钟的
// isHeartbeatStale()，而后端判死阈值是 heartbeatInterval × multiplier
// （默认 30s×3=90s）——后端判死后最长约 3.5 分钟里详情页同时显示离线
// Alert 与绿色「刚刚」。已删除本地实现，改用 utils/executorLiveness 的
// 同源判定，阈值取 GET /executors/runtime-config。

/** Returns Ant Design token color based on usage percent and thresholds.
 * F-15（DEEP_REVIEW 0ef3bbe）：语义色改由 antd token 提供（双主题自适应）。 */
type AntdToken = ReturnType<typeof theme.useToken>['token'];
function usageColor(token: AntdToken, value: number, warn = 60, danger = 80): string {
  if (value >= danger) return token.colorError;
  if (value >= warn) return token.colorWarning;
  return token.colorSuccess;
}

/**
 * NUM-02：摘要头负载百分比的安全钳制（与 ResourceMetricList 同口径）。
 * 后端 cpuUsage/memUsage 无 0–100 校验（心跳 DTO 仅 ApiPropertyOptional），
 * 越界值会直接渲染成 "120%"；非有限值经 `?? 0` 拦不住，会渲染成 "NaN%"。
 * 二者统一钳到 [0,100]，非有限值回落 0；正常区间逐字不变。
 */
function safeUsagePercent(value: number | null | undefined): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

/** FEAT-04: 折线图 X 轴刻度——按小时:分钟显示（样本桶距 15 分钟起） */
function trendTickFormatter(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** FEAT-04: Tooltip 标题——完整本地时间，区分同日/跨日 */
function trendTooltipLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const sameDay = d.toDateString() === new Date().toDateString();
  // 豁免说明（时间格式收敛 2026-10-03）：同日分支刻意保留 toLocaleTimeString——
  // 这是「仅时刻」（HH:MM:SS）形态，共享设施没有对应函数，改用 formatDateTime
  // 会把 tooltip 变成带日期的完整时间，改变展示语义；跨日分支已收敛 formatDateTime。
  // 源码守卫（time-format-source-guard.test.ts）只禁 toLocaleString/toLocaleDateString。
  return sameDay
    ? d.toLocaleTimeString(currentLocale(), { hour12: false })
    : formatDateTime(d);
}

/**
 * R285：「成功 / 失败 / 超时 / 其他」计数行。
 *
 * 缺陷（本函数的存在理由）：后端 7 日统计只数 `FAILED` 桶，10 条 timeout 时面板
 * 显示「成功 0 / 失败 0 / **其他 10**」——「其他」把「全是超时」这个事实藏了起来，
 * 用户只能猜是 killed/cancelled 还是数据异常。现在超时单独成桶（与 `failed`
 * 互斥：回调上报落 `TIMEOUT`，stale sweep 判死落 `FAILED`）。
 *
 * **缺失语义（关键，同 R278 的 `null ≠ 0` 纪律）**：`timedOut` 不是 number
 * （旧后端 / 部署未升级的接口缓存里无此键）⇒ **退回旧文案**，绝不渲染
 * 「超时 0」——那是凭空断言出来的事实。`0` 本身是合法真值，所以判据必须是
 * `typeof === 'number'`，不能写 `if (!timedOut)` / `?? 0`。
 *
 * 「其他」= total − succ − failed (− timedOut)，clamp ≥ 0：`totalExecutions`
 * 不过滤状态、含未终态行，非原子快照下差额可为负。
 */
function statsCountsLine(
  s: ExecutorMetrics['sevenDayStats'],
  t: import('i18next').TFunction,
): string {
  const timedOut = s.timedOut;
  const counted = s.totalExecutions - s.successful - s.failed;
  if (typeof timedOut !== 'number') {
    return t('executorDetail.stats.succFail', {
      succ: s.successful,
      fail: s.failed,
      other: Math.max(counted, 0),
    });
  }
  return t('executorDetail.stats.succFailTimeout', {
    succ: s.successful,
    fail: s.failed,
    timeout: timedOut,
    other: Math.max(counted - timedOut, 0),
  });
}

export default function ExecutorDetailPage() {
  const { t } = useTranslation();
  // F-15（DEEP_REVIEW 0ef3bbe）：语义色走 antd token，暗色主题自适应。
  const { token } = theme.useToken();
  // MOBILE-CARD-01：≤768px 时执行历史由 Table 切换为卡片列表（结构级降级）。
  const isMobile = useIsMobile();
  const isCompactTable = useListTableCompact();
  const isNarrowTable = useListTableNarrow();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  // W2 对齐 → N-02③（ADR-013 2026-10-02 温和下放）：编辑/配置热更新对
  // 「执行器所属项目 editor+」放行；设置离线/轮换 Token/删除仍 ADMIN-only。
  // 非 admin 按项目角色判定入口可见性，避免"可见但点击 403"（R5 门控模式）。
  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);
  // N-02③：当前用户具备 editor+ 角色的项目集合（非成员/查询失败 = 空集，
  // 保守方向：只会少显示入口，不会多显示）。
  const { data: myRoles } = useQuery({
    queryKey: queryKeys.projects.myRoles,
    queryFn: () => projectsApi.listMyRoles(),
    staleTime: 60_000,
  });
  const editorPlusProjectIds = useMemo(() => {
    const set = new Set<string>();
    (myRoles?.memberships ?? []).forEach((m) => {
      if (m.role === 'editor' || m.role === 'admin') set.add(m.projectId);
    });
    return set;
  }, [myRoles]);
  // UI-02：资源趋势图双主题（网格线/轴文字）
  const isDark = useThemeStore(selectResolvedTheme) === 'dark';
  const [editOpen, setEditOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [oplogOpen, setOplogOpen] = useState(false);
  const [execPage, setExecPage] = useState(1);
  // AUTH-05 交接：单台高危操作二次确认（受控 Modal，含可选 reason ≤200）
  const [rotateOpen, setRotateOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  // DEEP-AUDIT B·1.1：删除影响面预览（打开确认框时拉取；失败降级为 null，
  // 弹窗回落通用警示文案——拿不到影响面不该把删除入口整个堵死）。
  const [removeImpact, setRemoveImpact] = useState<ExecutorRemovalImpact | null>(null);
  const [removeImpactLoading, setRemoveImpactLoading] = useState(false);
  const [editForm] = Form.useForm();
  const [configForm] = Form.useForm();
  const [rotateForm] = Form.useForm();
  const [removeForm] = Form.useForm();
  // 编辑弹窗「最大并发数」的实时值（仅编辑弹窗消费；配置热更弹窗是另一套
  // 语义——留空提交=重置为服务端默认值，见 B-1，不加本提示）。
  const editMaxConcurrentWatch = Form.useWatch('maxConcurrentTasks', editForm);

  // B-6：同路由组件（/executors/:id）在 id 变化时**不重挂载**——上一个执行器
  // 留下的弹窗开合、执行历史分页、删除影响面等局部状态会「跟人走」到下一个
  // 执行器（读到的还是旧 id 拉的影响面/分页）。显式监听 id 变化整体重置。
  useEffect(() => {
    setExecPage(1);
    setEditOpen(false);
    setConfigOpen(false);
    setOplogOpen(false);
    setRotateOpen(false);
    setRemoveOpen(false);
    setRemoveImpact(null);
    setRemoveImpactLoading(false);
  }, [id]);

  // FEAT-17: TanStack Query 改造——读侧三个 useRequest 换 queries.ts hooks
  // （metrics 30s 轮询由 refetchInterval 承担；分页参数进 queryKey）。
  const { data: executor, isLoading: loadingExecutor, error: executorError } = useExecutorDetail(id);
  // N-02③：编辑/配置热更入口判定（projectId=null 的平台级执行器非 ADMIN 恒
  // 不可见——与后端 assertCanManageMetadata 同语义）。
  const canManageMetadata =
    isAdmin ||
    (!!executor?.projectId && editorPlusProjectIds.has(executor.projectId));

  // R149-F2：两个重查询的 error 此前被丢弃 ⇒ 读取失败被渲染成「没有数据/没采样/
  // 没执行」。现在解构 error + refetch：失败走 StateError（可重试），不再借用空态。
  const { data: metrics, isLoading: loadingMetrics, error: metricsError, refetch: refetchMetrics } = useExecutorMetrics(id);

  const {
    data: executions,
    isLoading: loadingExecutions,
    error: executionsError,
    refetch: refetchExecutions,
  } = useExecutorExecutions(id, {
    page: execPage,
    pageSize: 20,
  });

  // P2-5 / R279：两个**不同**的数，不得混用——
  //   · heartbeatTimeoutMs：单次墙钟（interval × multiplier，默认 90s），用于心跳
  //     「新鲜度着色」（心跳过期 ≠ 已被判死）；
  //   · offlineWindow：真实判死窗口（墙钟 × 迟滞确认轮数，默认 180s），用于渲染
  //     「多久判离线」。此前 UI 拿墙钟当判死窗口，把 180s 报成 90s（偏小一半）。
  const { data: runtimeConfig } = useExecutorRuntimeConfig();
  const heartbeatTimeoutMs = runtimeConfig?.heartbeatTimeoutMs ?? HEARTBEAT_TIMEOUT_FALLBACK_MS;
  const offlineWindow = describeOfflineWindow(runtimeConfig);

  // 写后失效：原 useRequest refresh → invalidateExecutorData（执行器面 +
  // 指标面；NETOPT-D P3-4 起不再联动任务面——删执行器不改任务定义，tasks.all
  // 过宽，低频自愈 ≤30s 由 ExecutorsPage 自身轮询承担）。
  const queryClient = useQueryClient();
  const refreshExecutor = () => void invalidateExecutorData(queryClient);

  // F-16（DEEP_REVIEW 0ef3bbe）：写操作从 ahooks useRequest 统一迁到 TanStack
  // Query useMutation（项目主栈）。onSuccess/onError 与原 useRequest 语义一一对应，
  // 写后失效仍走 invalidateExecutorData。
  const updateExecMut = useMutation({
    mutationFn: (values: ExecutorEditValues) => executorsApi.update(id!, values),
    onSuccess: () => { message.success(t('executorDetail.updateSuccess')); setEditOpen(false); refreshExecutor(); },
  });
  // F-36（DEEP_REVIEW 0ef3bbe）：onFinish 提交前按白名单裁剪——只发可编辑字段，
  // 不把整行 executor 快照（id/status/lastHeartbeat/cpuUsage 等只读/敏感字段）回传。
  const updateExecutor = (values: Record<string, unknown>) => updateExecMut.mutate(pickExecutorEditPayload(values));
  const updating = updateExecMut.isPending;

  const reloadConfigMut = useMutation({
    mutationFn: (values: Record<string, unknown>) => executorsApi.reloadConfig(id!, values),
    // NETOPT-D P2-D4: 推送配置（maxConcurrentTasks/taskTimeout/heartbeatInterval）
    // 后执行器热更生效——此前漏失效，详情页无 refetchInterval，最长滞后 30s。
    // B-5：pull 执行器（协议 ≥2，ADR-016 控制面走 pull 通道）后端返回
    // {queued:true,commandId}——配置只是入队、下次拉取才生效，按响应体分支
    // 如实提示，不与 push 的「已推送」混为一谈。
    onSuccess: (res) => {
      if (res && res.queued) {
        message.success(t('executorDetail.config.queued'));
      } else {
        message.success(t('executorDetail.configPushed'));
      }
      setConfigOpen(false);
      refreshExecutor();
    },
    // P2-3（UI 审计）：补失败分支——旧实现无 onError，推送失败时弹窗不关、
    // 零反馈，TanStack Query 默认把错误吞进 mutation.state。对照同页
    // rotate/remove 的既有形态（getErrMsg 归一 + 弹窗保留供重试）：失败只提示、
    // 不关弹窗，用户可直接再点 OK 重试。
    onError: (e) => { message.error(t('executorDetail.config.pushFail', { err: getErrMsg(e, t('executorDetail.retry')) })); },
  });
  // B-1：onFinish 提交前检查空体——所有字段均未填时（此前打开即空表单且
  // 直接 submit），一键推送空配置体会把执行器配置**静默重置**为服务端默认值
  // （BatchActionBar 对该语义有明文记载）。有值提交维持原流程；空体必须先
  // 二次确认，明示后果。
  const reloadConfig = (values: Record<string, unknown>) => {
    const hasAnyValue = Object.values(values).some((v) => v !== undefined && v !== null && v !== '');
    if (!hasAnyValue) {
      void confirmDanger({
        title: t('executorDetail.config.emptyPushConfirmTitle'),
        content: t('executorDetail.config.emptyPushConfirmContent'),
        confirmText: t('executorDetail.confirm'),
        cancelText: t('executorDetail.cancel'),
      }).then((confirmed) => {
        if (confirmed) reloadConfigMut.mutate(values);
      });
      return;
    }
    reloadConfigMut.mutate(values);
  };
  const reloading = reloadConfigMut.isPending;

  // AUTH-05 交接：轮换请求体携带可选 reason（≤200，审计 executor.rotate_token）
  // NETOPT-E P3-4 / NETOPT-G P3: rotate 是执行器面写操作——onSuccess 关弹窗+
  // 展示新 token 后调用 refreshExecutor()（:146），页面级测试已锁死该刷新必须
  // 发生（executor-detail-highrisk.test.tsx 断言 invalidate ['executors']+
  // ['metrics'] 双前缀）。旧注释"从不 refreshExecutor"与实现/测试三方矛盾，
  // 已改正。
  const rotateTokenMut = useMutation({
    mutationFn: (reason?: string) => executorsApi.rotateToken(id!, reason?.trim() || undefined),
    onSuccess: (res) => {
      setRotateOpen(false);
      rotateForm.resetFields();
      refreshExecutor();
      confirmModal.success({
        title: t('executorDetail.rotate.newTokenTitle'),
        content: (
          <Space>
            {/* 明文 Token 一次性回显：展示截断到前缀防长串撑破弹窗，复制按钮仍带全量值（与列表批量轮换结果弹窗同口径） */}
            <Text code copyable={{ text: res.token }} style={{ fontSize: 12 }}>{res.token.length > 8 ? `${res.token.slice(0, 8)}…` : res.token}</Text>
          </Space>
        ),
      });
    },
    onError: (e) => { message.error(t('executorDetail.rotate.rotateFail', { err: getErrMsg(e, t('executorDetail.retry')) })); },
  });
  const rotateToken = (reason?: string) => rotateTokenMut.mutate(reason);
  const rotating = rotateTokenMut.isPending;

  // AUTH-05 交接：删除执行器（此前前端无删除入口）。reason 可选随 body 写审计
  const removeExecMut = useMutation({
    mutationFn: (reason?: string) => executorsApi.remove(id!, reason?.trim() || undefined),
    onSuccess: () => {
      message.success(t('executorDetail.remove.removeSuccess'));
      // NETOPT-C P3: remove 是执行器面终态写——此前只 navigate 完全不走失效，
      // 列表页残留已删行直到轮询自愈。与其余写操作对齐走 invalidateExecutorData。
      refreshExecutor();
      navigate('/executors');
    },
    onError: (e) => { message.error(t('executorDetail.remove.removeFail', { err: getErrMsg(e, t('executorDetail.retry')) })); },
  });
  const removeExecutor = (reason?: string) => removeExecMut.mutate(reason);
  const removing = removeExecMut.isPending;

  const setOfflineMut = useMutation({
    mutationFn: () => executorsApi.setOffline(id!),
    onSuccess: () => { message.success(t('executorDetail.offline.offlineSuccess')); refreshExecutor(); },
    // UX-11（本轮体验审查）：此前直接取 `e.message`，绕过了全站的错误消息归一。
    // axios 错误的 `message` 是 **"Request failed with status code 400"** 这类
    // 英文技术串，而后端给用户看的原因在 `response.data.message` 里（如
    // 「执行器正在运行任务，无法置为离线」）。后果：同一次失败，本页显示英文
    // 技术串，而**同一文件第 161 行**（removeExecutor）已是正确的 getErrMsg
    // 写法——同一页面两种错误文案。
    // 直接取 `e.message` 还有个隐患：`e` 若是非 Error 值（reject 了字符串或
    // 普通对象）会得到 `undefined`，页面上直接出现 "undefined"。
    onError: (e) => { message.error(t('executorDetail.offline.offlineFail', { err: getErrMsg(e) })); },
  });
  const setOffline = () => setOfflineMut.mutate();
  const settingOffline = setOfflineMut.isPending;

  // UI-08：首屏骨架屏替代裸 Spin
  if (loadingExecutor && !executor) return <div className="cx-page cx-res-page cx-res-loading-state"><PageSkeleton variant="table" rows={6} /></div>;
  // U7: 请求失败 ≠ 执行器不存在——错误态给重试入口，数据确空才显示 Empty
  if (!executor && executorError) {
    return (
      <Result
        status="error"
        title={t('executorDetail.loadErrorTitle')}
        subTitle={getErrMsg(executorError, t('executorDetail.loadErrorFallback'))}
        extra={
          <Space>
            <Button onClick={() => navigate('/executors')}>{t('executorDetail.backToList')}</Button>
            <Button type="primary" icon={<ReloadOutlined />} onClick={refreshExecutor}>{t('executorDetail.retryBtn')}</Button>
          </Space>
        }
      />
    );
  }
  if (!executor) return <div className="cx-page cx-res-page cx-res-empty-state"><Empty description={t('executorDetail.notFound')} /></div>;

  const isOnline = executor.status === 'online';
  const retentionMeta = executor as { logRetentionDays?: number | null; oldestLogAt?: string | null };
  const maxConcurrent = executor.maxConcurrentTasks ?? 0;
  // FEAT-04: 24h 资源趋势采样点（后端 15 分钟 AVG 桶，≤96 点，升序；
  // history 缺失（旧响应）与空数组同视——走空态兜底）。
  const historyPoints = metrics?.history ?? [];
  // U5: CPU/内存/运行计数取 30s 轮询的 metrics.current（首轮返回前回退进页快照）。
  // diskUsage/lastHeartbeat/runningExecutionIds 不在 metrics 接口内，仍来自 get 快照，
  // 活性区（最后心跳/运行中执行）在 UI 标注快照语义。
  const liveCpu = metrics?.current?.cpuUsage ?? executor.cpuUsage ?? 0;
  const liveMem = metrics?.current?.memUsage ?? executor.memUsage ?? 0;
  // NUM-02：摘要头与 ResourceMetricList 同一钳制口径；原始 liveCpu/liveMem
  // 仍供下方 Progress/antd 自钳路径使用，不改其语义。
  const cpuPct = safeUsagePercent(liveCpu);
  const memPct = safeUsagePercent(liveMem);
  const loadPct = Math.max(cpuPct, memPct);
  // E-01-RPT（生产实证：RPA5 恒显「当前运行任务 1/10」「活性上报 0 条，与运行
  // 计数 1 不一致」，而设备上无任务在跑）：
  //
  // runningTaskCount 是**已占槽位**——它含 E-01 防超卖机制在 pull 长轮询窗口内
  // 预留的那个槽位（执行器在发起 25s 长轮询【之前】先原子 +1，见 executor-node
  // pull.ts）。而 runningExecutionIds 是**在跑执行**（来自另一个账本，只有真正
  // 领取到的执行才有 id）。空闲 pull 执行器几乎始终处在长轮询窗口内，于是稳态
  // 上报恒为「1 + []」：两个数字都对，却度量了不同的东西。
  //
  // 故此处把「已占槽位」拆成两个量：
  //   - occupiedSlots = 已占槽位（含预留）= 服务端派发闸门读的那个数；
  //   - runningCount  = 实际在跑 = occupiedSlots − reservedSlots，用于展示与
  //                     与 runningExecutionIds.length 交叉核对。
  //
  // 兼容性：reservedSlots 为 null/undefined（旧版执行器未上报）时回落旧口径
  // （reserved = 0，runningCount === occupiedSlots），行为与引入前逐字节一致。
  //
  // 注意**不可**反过来用 runningExecutionIds.length 去覆盖 runningTaskCount：
  // 那会让中台在预留窗口内误判有空槽 → push 派发进已被预留的槽位 → 执行器
  // accept 返回 429 → 任务被误判永久失败，恰是 E-01 要关闭的竞态。
  const reservedSlots = metrics?.current?.reservedSlots ?? executor.reservedSlots ?? null;
  // 防御：预留是「已占槽位」的子集，上报异常（> 已占）时钳到 0 而不是显示负数。
  const occupiedSlots = metrics?.current?.runningTaskCount ?? executor.runningTaskCount ?? 0;
  // R18/R59：换算（下限钳 0）、进度条百分比、满载判定与「计数不一致」提示全部
  // 收敛进 `RunningMetricsCard`（展示口径的唯一落点；判据与钳制同源）。
  // 摘要头同理——复用同一纯函数，不在页面里另写一份减法（否则预留窗口内
  // 摘要头与下方指标卡会给出两个不同的「在跑」数）。
  const summaryRunning = resolveRunningCount(occupiedSlots, reservedSlots);

  // CONSISTENCY-02: 执行器心跳上报的运行中 executionId（null = 旧版未上报）。
  // 与**实际在跑数**（runningCount，已扣除 E-01 预留）交叉核对：长期不一致提示
  // 执行器计数或回调链路异常。
  const reportedIds = executor.runningExecutionIds;
  const reportedCount = reportedIds?.length;

  // 遗留 P1-24：离线原因三态（manual / stale_timeout / 未知）。键必须保持**字面量**
  // ——查表式 `t(变量)` 会命中 i18n 动态键守卫（静态不可判）；未知值仍落到
  // reasonUnknown（未知态不能被压成「超时判死」，否则旧执行器会被误读成故障）。
  const offlineReason = (executor as { offlineReason?: string | null }).offlineReason;
  const offlineReasonText = offlineReason === 'manual' ? t('executorDetail.offline.reasonManual')
    : offlineReason === 'stale_timeout' ? t('executorDetail.offline.reasonStale')
      : t('executorDetail.offline.reasonUnknown');
  const heartbeatStale = executor.lastHeartbeat
    ? isHeartbeatStale(new Date(executor.lastHeartbeat).getTime(), Date.now(), heartbeatTimeoutMs)
    : false;
  const heartbeatText = executor.lastHeartbeat ? formatRelativeTime(executor.lastHeartbeat, t) : '—';
  const heartbeatAbsolute = executor.lastHeartbeat ? formatDateTime(executor.lastHeartbeat) : '';

  type BadgeStatus = 'success' | 'processing' | 'error' | 'default' | 'warning';
  const STATUS_MAP = (t: (k: string) => string): Record<string, { badge: BadgeStatus; label: string }> => ({
    pending:   { badge: 'default',    label: t('executorDetail.status.pending') },
    running:   { badge: 'processing', label: t('executorDetail.status.running') }, waiting:  { badge: 'warning',    label: t('execs.status.waiting') },
    success:   { badge: 'success',    label: t('executorDetail.status.success') },
    failed:    { badge: 'error',      label: t('executorDetail.status.failed') },
    timeout:   { badge: 'warning',    label: t('executorDetail.status.timeout') },
    killed:    { badge: 'error',      label: t('executorDetail.status.killed') },
    cancelled: { badge: 'default',    label: t('executorDetail.status.cancelled') },
  });
  const statusMap = STATUS_MAP(t);
  const execColumns: ColumnsType<ExecutorExecution> = [
    // U10: 补任务名/退出码列，行点击直达执行详情页
    { title: t('executorDetail.history.col.task'), dataIndex: 'taskName', key: 'taskName', ellipsis: true, minWidth: 175, render: (v: string | undefined, r: ExecutorExecution) => (
      // F-33（DEEP_REVIEW 0ef3bbe）：原 <a onClick> 无 href——键盘不可达、读屏不识别；
      // 改 react-router <Link>（渲染真实 href、SPA 跳转，行为/视觉不变），保留行点击
      // 的 stopPropagation 避免双跳。
      <Link to={`/tasks/${r.taskId}/executions/${r.id}`} onClick={(e) => e.stopPropagation()}>{v || r.taskId}</Link>
    )},
    { title: t('executorDetail.history.col.status'), dataIndex: 'status', key: 'status', width: 116, render: (v: string) => {
      const cfg = statusMap[v] || { badge: 'default' as BadgeStatus, label: v };
      return <Badge status={cfg.badge} text={cfg.label} />;
    }},
    { title: t('executorDetail.history.col.startTime'), dataIndex: 'startTime', key: 'startTime', width: 170, render: (v: string) => v ? formatDateTime(v) : '—' },
    // F-35（DEEP_REVIEW 0ef3bbe）：时长格式统一走 formatDurationShort（含小时档）
    // UI-09 第三轮：时长/退出码是次要列——窄屏（≤768px）由媒体查询隐藏
    // （onHeaderCell/onCell 双端挂类，对齐 mobile-ui09 既有模式），
    // 值班关键列（任务名/状态/开始时间/错误）+ scroll.x 横滚兜底保留。
    {
      title: t('executorDetail.history.col.duration'),
      dataIndex: 'duration',
      key: 'duration',
      width: 90,
      render: (v: number) => formatDurationShort(v),
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
    },
    {
      title: t('executorDetail.history.col.exitCode'),
      dataIndex: 'exitCode',
      key: 'exitCode',
      width: 80,
      render: (v: number | null | undefined) => v != null ? <Text type={v !== 0 ? 'danger' : undefined} code>{v}</Text> : '—',
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
    },
    { title: t('executorDetail.history.col.error'), dataIndex: 'errorMessage', key: 'errorMessage', ellipsis: true, minWidth: 175, render: (v: string) => v ? <Text type="danger" style={{ fontSize: 12 }}>{v}</Text> : '—' },
  ];
  // R30：1024 内容宽 726，全列 scroll.x=780 会内滚 54；<1440 收掉耗时/退出码后
  // 固定列 116+170 + 两个弹性列下限 175×2 = 636，≤1440 全列恢复。
  const visibleExecColumns = isCompactTable
    ? execColumns.filter((column) => {
        const key = String(column.key);
        return key !== 'duration' && key !== 'exitCode';
      })
    : execColumns;
  const execScrollX = isNarrowTable ? 540 : isCompactTable ? 636 : 780;

  // P1-7：页头动作分级——唯一主按钮=编辑（元数据主管理流程）；配置热更新收进
  // 「更多」下拉；离线/轮换/删除独立成危险分组：离线=普通状态动作（不标红），
  // 轮换=warning，删除=danger（红色只留给不可逆/破坏性动作）。
  const moreMenuItems: MenuProps['items'] = [
    {
      key: 'config',
      icon: <ReloadOutlined />,
      disabled: isControlPlaneUnavailable(executor),
      label: (
        <Tooltip title={isControlPlaneUnavailable(executor) ? t('executorDetail.config.pullDisabledTooltip') : undefined}>
          {t('executorDetail.configHotReload')}
        </Tooltip>
      ),
    },
  ];
  const onMoreMenuClick: MenuProps['onClick'] = ({ key }) => {
    if (key !== 'config') return;
    configForm.resetFields();
    configForm.setFieldsValue({ maxConcurrentTasks: executor.maxConcurrentTasks ?? undefined });
    setConfigOpen(true);
  };

  const warnColor = SEMANTIC_TEXT.warning[isDark ? 'dark' : 'light'];
  const trendDot = historyPoints.length <= 1 ? { r: 4 } : false;

  return (
    // UI-09 第三轮：页面根挂 ui09-exec-detail 作用域（与 ExecutionDetailPage
    // 同源复用既有媒体查询规则：面包屑 li 允许收缩，本页无新增 CSS）。
    <div className="ui09-exec-detail cx-page cx-list-page cx-res-page">
      {/* UI-03：页头标准化（原裸 Breadcrumb 与 Card title/操作区收口进 PageHeader，
          对齐 ExecutionDetailPage/ApplicationDetailPage 详情页形态：面包屑声明层级、
          描述行承载实体名、返回与管理操作进 extra。按钮组自 Card extra 原样迁移，
          可见性判定（N-02③/AUTH-05）与各提示语义不变。） */}
      <PageHeader
        title={
          <span className="cx-res-executor-heading">
            <span className="ui09-pageheader-description" title={executor.appName}>{executor.appName}</span>
            <Badge status={isOnline ? 'success' : 'default'} text={`${isOnline ? t('execList.status.online') : t('execList.status.offline')}\u200B`} />
            <ExecutorRetentionBadge logRetentionDays={retentionMeta.logRetentionDays} oldestLogAt={retentionMeta.oldestLogAt} />
          </span>
        }
        breadcrumb={[
          { title: t('executorDetail.breadcrumb.list'), to: '/executors' },
          // UI-09 第二轮同款：超长不可断执行器名会撑破面包屑（li min-width:auto
          // 不收缩），窄屏由 .ui09-crumb-ellipsis 收敛为省略号（title 保全文）
          { title: <span className="ui09-crumb-ellipsis" title={executor.appName}>{executor.appName}</span> },
          { title: t('executorDetail.title') },
        ]}
        extra={
          <div className="cx-res-executor-actions">
            <Button aria-label={t('executorDetail.backToList')} title={t('executorDetail.backToList')} icon={<ArrowLeftOutlined />} onClick={() => navigate('/executors')}>{!isMobile && t('executorDetail.backToList')}</Button>
            {isAdmin && (
              <Button icon={<FileTextOutlined />} onClick={() => setOplogOpen(true)}>{t('executorDetail.oplog.title')}</Button>
            )}
            {canManageMetadata && (
              <>
                <Dropdown trigger={['click']} placement="bottomRight" menu={{ items: moreMenuItems, onClick: onMoreMenuClick }}>
                  <Button icon={<MoreOutlined />}>{t('executorDetail.more')}</Button>
                </Dropdown>
                <Button type="primary" onClick={() => { editForm.setFieldsValue(executorEditFormValues(executor)); setEditOpen(true); }}>
                  {t('executorDetail.edit')}
                </Button>
              </>
            )}
            {isAdmin && (
              <div className="cx-res-executor-management">
                {!isMobile && <Divider orientation="vertical" style={{ margin: 0 }} />}
                {/* 危险分组①：设置离线是普通状态动作（不标红）——心跳回来会自动翻回在线 */}
                <Button
                  disabled={!isOnline}
                  loading={settingOffline}
                  onClick={() => {
                    void confirmDanger({
                      title: t('executorDetail.offline.confirmTitle'),
                      content: t('executorDetail.offline.confirmContent'),
                      confirmText: t('executorDetail.confirm'),
                      cancelText: t('executorDetail.cancel'),
                    }).then((confirmed) => {
                      if (confirmed) setOffline();
                    });
                  }}
                >
                  {t('executorDetail.offline.setOffline')}
                </Button>
                {/* 危险分组②：轮换 Token = warning（旧令牌立即失效、执行器短暂重注册，非不可逆） */}
                <Tooltip title={t('executorDetail.rotate.oldTokenInvalidTip')}>
                  <Button
                    icon={!isMobile && <KeyOutlined />}
                    style={{ color: warnColor, borderColor: warnColor }}
                    onClick={() => { rotateForm.resetFields(); setRotateOpen(true); }}
                  >{t('executorDetail.rotate.rotateToken')}</Button>
                </Tooltip>
                {/* 危险分组③：删除 = danger（不可逆；影响面在确认弹窗内回显） */}
                <Tooltip title={t('executorDetail.remove.reRegisterTip')}>
                  <Button
                    danger
                    icon={!isMobile && <DeleteOutlined />}
                    onClick={() => {
                      removeForm.resetFields();
                      setRemoveOpen(true);
                      // DEEP-AUDIT B·1.1：打开确认框即拉取影响面——钉定/appName 绑定
                      // 的任务数与 pull 队列深度一并回显，删除前用户看得见后果。
                      setRemoveImpactLoading(true);
                      executorsApi
                        .removalImpact(id!)
                        .then(setRemoveImpact)
                        .catch(() => setRemoveImpact(null))
                        .finally(() => setRemoveImpactLoading(false));
                    }}
                  >{t('executorDetail.remove.delete')}</Button>
                </Tooltip>
              </div>
            )}
          </div>
        }
      />

      {/* 资源域 V5：一屏摘要头 —— 此前进页后要先在 3 张 Card + 指标块里拼凑
          「这台机器到底健不健康」。这里把 在线/心跳/负载/在跑任务/派发/版本
          六个判据收成一行，正文再展开细项。数值/色阶仍走语义令牌。 */}
      <div className="cx-res-summary cx-res-summary--executor" data-testid="executor-summary-head">
        {/* 在线/离线**不**在这里重复：页头标题旁已有状态 Badge（唯一事实源）。
            V5 原则「一个数字只出现一次」——重复一次就是两处需要同步的措辞。 */}
        <div className="cx-res-summary-cell">
          <span className="cx-res-summary-label">{t('executorDetail.field.address')}</span>
          <span className="cx-res-summary-value cx-res-summary-value--text">{executor.address}</span>
          <span className="cx-res-summary-foot">{executor.groupName || '—'}</span>
        </div>
        <div className="cx-res-summary-cell">
          <span className="cx-res-summary-label">{t('resPg.execDetail.summary.heartbeat')}</span>
          <Tooltip title={heartbeatAbsolute}>
            <span className={`cx-res-summary-value cx-res-summary-value--text${heartbeatStale ? ' cx-res-summary-value--warn' : ''}`}>
              {executor.lastHeartbeat ? heartbeatText : t('resPg.execDetail.summary.noHeartbeat')}
            </span>
          </Tooltip>
          <span className="cx-res-summary-foot">
            {typeof executor.consecutiveHeartbeatMisses === 'number'
              ? t('resPg.execDetail.summary.misses', { count: executor.consecutiveHeartbeatMisses })
              : t('resPg.execDetail.summary.notReported')}
          </span>
        </div>
        <div className="cx-res-summary-cell">
          <span className="cx-res-summary-label">{t('resPg.execDetail.summary.load')}</span>
          <span className={`cx-res-summary-value${loadPct > 80 ? ' cx-res-summary-value--danger' : loadPct > 60 ? ' cx-res-summary-value--warn' : ''}`}>
            {formatPercent(loadPct, 0)}
          </span>
          <span className="cx-res-summary-foot">
            {t('resPg.execDetail.summary.loadHint', { cpu: formatPercent(cpuPct, 0), mem: formatPercent(memPct, 0) })}
          </span>
        </div>
        <div className="cx-res-summary-cell">
          <span className="cx-res-summary-label">{t('resPg.execDetail.summary.running')}</span>
          <span className={`cx-res-summary-value${summaryRunning > 0 ? ' cx-res-summary-value--accent' : ''}`}>
            {`${formatNumber(summaryRunning)}${executor.maxConcurrentTasks != null ? ` / ${formatNumber(executor.maxConcurrentTasks)}` : ''}`}
          </span>
          <span className="cx-res-summary-foot">
            {executor.maxConcurrentTasks != null
              ? t('resPg.execDetail.summary.runningHint', { max: executor.maxConcurrentTasks })
              : t('executorDetail.unlimited')}
          </span>
        </div>
      </div>

      {/* UI 打磨：列数随断点收敛（全站 Descriptions 惯例），窄屏不再三列挤压 */}
      <Card
        className="cx-res-panel cx-res-attributes"
        title={<div><div>{t('resPg.execDetail.panelTitle')}</div><div className="cx-res-hint">{t('resPg.execDetail.panelSub')}</div></div>}
      >
        <ExecutorBaseInfoCard
          executor={executor}
          metrics={metrics}
          isOnline={isOnline}
          heartbeatText={heartbeatText}
          heartbeatAbsolute={heartbeatAbsolute}
          heartbeatStale={heartbeatStale}
          reportedIds={reportedIds}
          reportedCount={reportedCount}
          token={token}
        />
      </Card>

      {/* P1-24（UX-AUDIT-2026-09-21）：「为什么离线」必须可回答。
          旧实现只渲染一句通用文案（executorDetail.offline.alert），阈值取到手后
          只用于染色、数值从不渲染，用户无法判断「手动下线还是超时判死？静默多久
          了？91s 抖动还是 3 天故障？」。
          现 Alert 带上：①**真实判死窗口**（秒，R279：effectiveOfflineAfterMs，
          不是单次墙钟 90s）+ 迟滞成因（连续 N 次未确认）②最后心跳绝对时刻
          ③已静默时长（相对）。成因写在页面上，省得运维去读源码问「为什么 180」。
          注：后端区分优雅 markOffline 与 stale sweep 两条路径，但 GET /executors/:id
          响应里**没有**区分字段——不编造字段，只呈现确实可得的三个事实，由用户推断；
          后端缺口见交付报告。 */}
      {!isOnline && (
        <Alert
          type="warning"
          showIcon
          title={t('executorDetail.offline.alert')}
          description={
            <Space orientation="vertical" size={2} style={{ fontSize: 12 }}>
              {/* 遗留 P1-24：消费后端 offlineReason（manual/stale_timeout），区分
                  优雅下线与心跳超时判死——此前 GET /:id 无此字段，只能笼统说离线。 */}
              <div>{offlineReasonText}</div>
              <div>{t('executorDetail.offline.threshold', { seconds: offlineWindow.windowSeconds })}</div>
              {/* R279：把判死窗口的成因摆在页面上（180 而不是 90 只会逼人去读源码）。 */}
              <div>{t('executorDetail.offline.hysteresis', { seconds: offlineWindow.windowSeconds, single: offlineWindow.singleTimeoutSeconds, confirmations: offlineWindow.confirmations })}</div>
              {executor.lastHeartbeat && (
                <div>
                  {t('executorDetail.offline.lastSeen', {
                    absolute: heartbeatAbsolute,
                    silent: heartbeatText,
                  })}
                </div>
              )}
            </Space>
          }
        />
      )}

      {/* UI 打磨：窄屏两卡纵向堆叠（xs=24）、md 起并排且等高 */}
      <Row gutter={[16, 16]} align="stretch">
        <Col xs={24} md={12}>
          <Card
            title={t('executorDetail.live.title')}
            loading={loadingMetrics && !metrics}
            style={{ height: '100%' }}
            extra={<Text type={metricsError ? 'warning' : 'secondary'} style={{ fontSize: 12 }}>{metricsError ? t('executorDetail.live.pollInterrupted') : t('executorDetail.live.pollInterval')}</Text>}
          >
            {/* R149-F2：轮询未停但本轮读失败 ⇒ 数值是进页快照，改标「中断」+ 就地重试 */}
            {metricsError !== null && (
              <Alert type="warning" showIcon style={{ marginBottom: 8 }} title={t('executorDetail.live.staleSnapshot')}
                action={<Button size="small" onClick={() => void refetchMetrics()}>{t('stateError.retry')}</Button>}
              />
            )}
            <Row gutter={16}>
              {([
                { title: t('executorDetail.live.cpu'), value: liveCpu, warn: 60, danger: 80 },
                { title: t('executorDetail.live.memory'), value: liveMem, warn: 60, danger: 80 },
                // DISK-UNREPORTED：diskUsage 缺失即「未上报」，不塌成绿色 0%
                { title: t('executorDetail.live.disk'), value: executor.diskUsage ?? t('execList.res.diskUnreported'), warn: 70, danger: 90 },
              ] as const).map(({ title, value, warn, danger }) => (
                <Col span={8} key={title}>
                  <Statistic title={title} value={value} suffix={typeof value === 'number' ? '%' : undefined} precision={1} styles={{ content: { color: typeof value === 'number' ? usageColor(token, value, warn, danger) : undefined } }} />
                  {typeof value === 'number' && <Progress percent={Math.round(value)} showInfo={false} strokeColor={usageColor(token, value, warn, danger)} style={{ marginTop: 8 }} />}
                </Col>
              ))}
            </Row>
          </Card>
        </Col>
        <Col xs={24} md={12}>
          <Card title={t('executorDetail.stats.title')} loading={loadingMetrics && !metrics} style={{ height: '100%' }}>
            {metricsError ? (
              <StateError error={metricsError} title={t('executorDetail.stats.loadFail')} onRetry={() => void refetchMetrics()} />
            ) : metrics ? (
              <Row gutter={16}>
                <Col span={8}><Statistic title={t('executorDetail.stats.totalExecutions')} value={metrics.sevenDayStats.totalExecutions} /></Col>
                <Col span={8}>
                  <Statistic title={t('executorDetail.stats.successRate')} value={metrics.sevenDayStats.successRate} suffix="%" styles={{ content: { color: token.colorSuccess } }} precision={1} />
                  {/* METRIC-01：分母含超时/已终止等非成功/失败终态，计数行补「其他」，
                      避免 85.7% 与「成功 6 / 失败 0」对不上。
                      R285：超时单独成桶（缺失时退回旧文案），见 statsCountsLine */}
                  <Text type="secondary" style={{ fontSize: 12 }}>{statsCountsLine(metrics.sevenDayStats, t).split(' / ').map((seg, i) => <span key={i}>{i > 0 && ' / '}<span style={{ whiteSpace: 'nowrap' }}>{seg}</span></span>)}</Text>
                </Col>
                {/* EXEC-DETAIL-01：337,261ms 这类裸毫秒不可读，与全站统一走
                    formatDuration 人性化（5分37秒/1小时2分） */}
                <Col span={8}><Statistic title={t('executorDetail.stats.avgDuration')} value={formatDuration(metrics.sevenDayStats.averageDurationMs, t)} /></Col>
              </Row>
            ) : (
              !loadingMetrics && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('executorDetail.stats.empty')} />
            )}
          </Card>
        </Col>
      </Row>

      {/* FEAT-04: 24h 资源趋势——CPU/内存（左轴 %）与并发任务数（右轴）。
          数据随 metrics 端点 30s 轮询顺带刷新（后端 15 分钟聚合桶，变化慢）；
          空数据显示显式空态（执行器新建或历史采样未启用时为常态）。 */}
      <Card
        title={t('executorDetail.resourceTrend')}
        loading={loadingMetrics && !metrics}
        extra={<Text type="secondary" style={{ fontSize: 12 }}>{t('executorDetail.resourceTrendExtra')}</Text>}
      >
        {metricsError ? (
          <StateError error={metricsError} title={t('executorDetail.history.loadFail')} onRetry={() => void refetchMetrics()} />
        ) : historyPoints.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('executorDetail.history.empty')} />
        ) : (
          <>
            <ResponsiveContainer width="100%" height={260}>
              <LineChart data={historyPoints} margin={{ top: 5, right: 8, left: 0, bottom: 0 }}>
                {/* UI-02：网格/轴随双主题切换 */}
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={CHART_COLORS.grid(isDark)} />
                <XAxis dataKey="timestamp" tickFormatter={trendTickFormatter} tick={{ fontSize: 11, fill: CHART_COLORS.axisText(isDark) }} minTickGap={32} interval="preserveStartEnd" />
                {/* 左轴：CPU/内存百分比；右轴：并发任务数（独立量纲） */}
                <YAxis yAxisId="pct" domain={[0, 100]} width={36} tick={{ fontSize: 11, fill: CHART_COLORS.axisText(isDark) }} />
                <YAxis yAxisId="cnt" orientation="right" allowDecimals={false} width={36} tick={{ fontSize: 11, fill: CHART_COLORS.axisText(isDark) }} />
                <RechartTooltip contentStyle={CHART_COLORS.tooltip(isDark)} labelFormatter={(label) => trendTooltipLabel(String(label))} labelStyle={{ fontSize: 12 }} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line yAxisId="pct" type="monotone" dataKey="cpuUsage" name={t('executorDetail.trend.cpu')} stroke={CHART_COLORS.cpu} strokeWidth={1.5} dot={trendDot} connectNulls />
                <Line yAxisId="pct" type="monotone" dataKey="memUsage" name={t('executorDetail.trend.mem')} stroke={CHART_COLORS.memory} strokeWidth={1.5} dot={trendDot} connectNulls />
                <Line yAxisId="cnt" type="monotone" dataKey="runningTaskCount" name={t('executorDetail.trend.concurrent')} stroke={CHART_COLORS.concurrent} strokeWidth={1.5} dot={trendDot} connectNulls />
              </LineChart>
            </ResponsiveContainer>
            {historyPoints.length === 1 && <Text type="secondary" style={{ display: 'block', fontSize: 12, marginTop: 8, textAlign: 'center' }}>{t('executorDetail.trend.singlePointHint')}</Text>}
          </>
        )}
      </Card>

      {/* UI 打磨：窄屏三卡纵向堆叠（xs=24）、sm 起三等分且等高 */}
      <Row gutter={[16, 16]} align="stretch">
        <Col xs={24} sm={8}>
          <RunningMetricsCard
            occupiedSlots={occupiedSlots}
            reservedSlots={reservedSlots}
            reportedCount={reportedCount}
            maxConcurrent={maxConcurrent}
            maxConcurrentTasks={executor.maxConcurrentTasks}
          />
        </Col>
        <Col xs={24} sm={8}>
          <Card style={{ height: '100%' }}><Statistic title={t('executorDetail.totalTasks')} value={executor.totalTaskCount ?? t('executorDetail.notReported')} /></Card>
        </Col>
        <Col xs={24} sm={8}>
          <Card style={{ height: '100%' }}><Statistic title={t('executorDetail.failedTasks')} value={executor.failedTaskCount ?? t('executorDetail.notReported')} styles={{ content: { color: token.colorError } }} /></Card>
        </Col>
      </Row>

      <Card title={t('executorDetail.historyTitle')}>
        {/* R149-F2：执行历史查询失败时给页内错误块 + 重试；空态文案同时撤掉，
            否则「读取失败」又被表格说成「该执行器暂无历史执行记录」。 */}
        {executionsError !== null && (
          <StateError error={executionsError} title={t('executorDetail.history.loadFailList')} onRetry={() => void refetchExecutions()} style={{ marginBottom: 16 }} />
        )}
        {isMobile ? (
          <ExecutorExecutionsMobileList
            rows={executions?.items ?? []}
            columns={execColumns}
            loading={loadingExecutions}
            page={execPage}
            total={executions?.total ?? 0}
            onPageChange={setExecPage}
            onOpen={(row) => navigate(`/tasks/${row.taskId}/executions/${row.id}`)}
            emptyText={executionsError ? null : t('executorDetail.history.emptyList')}
          />
        ) : (
          <Table
            rootClassName="cx-table-scroll"
            rowKey="id"
            columns={visibleExecColumns}
            dataSource={executions?.items ?? []}
            loading={loadingExecutions}
            // UI 打磨：固定列合计 430 + 两个弹性列（任务名/错误摘要）最小 ≈175 → 窄屏横向滚动兜底
            // R30：紧凑 636 / 窄屏 540，1024 不再内滚；≥1440 仍为全列 780。
            scroll={{ x: execScrollX }}
            onRow={(r: ExecutorExecution) => ({
              onClick: () => navigate(`/tasks/${r.taskId}/executions/${r.id}`),
              style: { cursor: 'pointer' },
            })}
            pagination={{
              total: executions?.total,
              pageSize: 20,
              current: execPage,
              onChange: (page) => setExecPage(page),
              showTotal: (total) => t('executorDetail.history.total', { total }),
            }}
            locale={{ emptyText: executionsError ? null : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('executorDetail.history.emptyList')} /> }}
          />
        )}
      </Card>

      <Modal title={t('executorDetail.editModal.title')} open={editOpen} onCancel={() => setEditOpen(false)} onOk={() => editForm.submit()} confirmLoading={updating}>
        <Form form={editForm} layout="vertical" onFinish={updateExecutor}>
          {/* P3-2（UI 审计）：输入端限长防超长值撑爆详情布局——后端 PATCH /executors/:id
              的 body 不走 class-validator（内联 Partial<Executor>），无明确列上限，
              取 300/1000 的合理档位。 */}
          <Form.Item name="groupName" label={t('executorDetail.editModal.groupName')}><Input maxLength={300} /></Form.Item>
          <Form.Item name="tags" label={t('executorDetail.editModal.tags')} tooltip={t('executorDetail.editModal.tagsTip')}><Select mode="tags" tokenSeparators={[',', ' ']} placeholder={t('executorDetail.editModal.tagsPlaceholder')} /></Form.Item>
          <Form.Item name="description" label={t('executorDetail.editModal.description')}><Input.TextArea rows={3} maxLength={1000} /></Form.Item>
          <Form.Item name="ownerNote" label={t('executorDetail.editModal.ownerNote')}><Input.TextArea rows={2} maxLength={1000} /></Form.Item>
          {/* P1-2（UI 审计）：在线执行器的心跳白名单含 maxConcurrentTasks（设备侧
              last-writer-wins，≤30s 回写一次）——编辑弹窗改这个值会被下一次心跳
              静默覆盖。放在字段上方而不是 Form.Item extra：extra 已承载「清空=保留
              旧值」提示且页面测试钉住了 extra 的有/无语义，两组提示互不掺和。
              仅在线时出现；离线执行器无心跳覆盖，不打扰。 */}
          {isOnline && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 8 }}
              title={t('executorDetail.editModal.maxConcurrentHeartbeatHint')}
            />
          )}
          <Form.Item
            name="maxConcurrentTasks"
            label={t('executorDetail.editModal.maxConcurrent')}
            extra={
              /* 显性化 PATCH 语义：清空该字段提交时，请求体省略 maxConcurrentTasks
                 键 = 服务端保留旧值——用户极易误读为「清空 = 不限制」。仅当原值
                 非空且当前输入为空时提示（原值本就为空则清空无歧义，不打扰）。
                 语义本身不改（改 PATCH 有破坏风险），只把后果说清楚。 */
              executor.maxConcurrentTasks != null &&
              (editMaxConcurrentWatch == null || editMaxConcurrentWatch === '')
                ? t('executorDetail.editModal.maxConcurrentKeepHint', { value: executor.maxConcurrentTasks })
                : undefined
            }
          >
            <InputNumber min={1} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal title={t('executorDetail.config.title')} open={configOpen} onCancel={() => setConfigOpen(false)} onOk={() => configForm.submit()} confirmLoading={reloading}>
        <Form form={configForm} layout="vertical" onFinish={reloadConfig}>
          <Form.Item name="maxConcurrentTasks" label={t('executorDetail.editModal.maxConcurrent')}><InputNumber min={1} /></Form.Item>
          <Form.Item name="taskTimeoutSeconds" label={t('executorDetail.config.taskTimeout')}><InputNumber min={1} /></Form.Item>
          <Form.Item name="heartbeatIntervalSeconds" label={t('executorDetail.config.heartbeatInterval')}><InputNumber min={5} /></Form.Item>
          <Form.Item name="adminApiUrl" label={t('executorDetail.config.adminApiUrl')}><Input placeholder={t('executorDetail.config.adminApiUrlPlaceholder')} /></Form.Item>
          <Form.Item name="adminApiUrlInternal" label={t('executorDetail.config.adminApiUrlInternal')}><Input placeholder={t('executorDetail.config.adminApiUrlInternalPlaceholder')} /></Form.Item>
          <Form.Item name="adminApiUrlExternal" label={t('executorDetail.config.adminApiUrlExternal')}><Input placeholder={t('executorDetail.config.adminApiUrlExternalPlaceholder')} /></Form.Item>
        </Form>
      </Modal>

      {/* AUTH-05 交接：单台轮换 Token 二次确认（受控 Modal——列出影响 + reason
          可选 ≤200 随请求体发送写审计；批量版形态见 BatchActionBar，本单台版
          增强点 = reason 输入与超限校验） */}
      <Modal
        title={t('executorDetail.rotate.confirmTitle')}
        open={rotateOpen}
        onCancel={() => setRotateOpen(false)}
        onOk={() => rotateForm.submit()}
        confirmLoading={rotating}
        okText={t('executorDetail.rotate.confirmOk')}
        // A11Y: antd v6 confirmLoading 只转圈+吞点击，不下发 aria-busy；读屏在
        // 旧令牌立即失效的轮换在途期间无「忙」提示，故显式暴露（语义随 rotating）。
        okButtonProps={{ danger: true, 'aria-busy': rotating }}
        cancelText={t('executorDetail.cancel')}
        width={520}
        destroyOnHidden
      >
        <Alert
          type="warning"
          showIcon
          title={t('executorDetail.highrisk.title')}
          description={t('executorDetail.rotate.desc')}
          style={{ marginBottom: 12 }}
        />
        <Descriptions size="small" column={1} style={{ marginBottom: 12 }}>
          <Descriptions.Item label={t('executorDetail.field.executor')}>{executor.appName}</Descriptions.Item>
          <Descriptions.Item label={t('executorDetail.field.address')}><Text code>{executor.address}</Text></Descriptions.Item>
          <Descriptions.Item label={t('executorDetail.field.impact')}>{t('executorDetail.rotate.impactValue')}</Descriptions.Item>
        </Descriptions>
        <Form form={rotateForm} layout="vertical" onFinish={(v: { reason?: string }) => rotateToken(v.reason)}>
          <Form.Item
            name="reason"
            label={t('executorDetail.reasonLabel')}
            rules={[{ max: MAX_REASON_LENGTH, message: t('executorDetail.reasonMax', { max: MAX_REASON_LENGTH }) }]}
          >
            <Input.TextArea
              rows={2}
              maxLength={MAX_REASON_LENGTH}
              showCount
              placeholder={t('executorDetail.rotate.reasonPlaceholder')}
            />
          </Form.Item>
        </Form>
      </Modal>

      {/* AUTH-05 交接：删除执行器二次确认（删除不可恢复 + reason 可选写审计） */}
      <Modal
        title={t('executorDetail.remove.confirmTitle')}
        open={removeOpen}
        onCancel={() => setRemoveOpen(false)}
        onOk={() => removeForm.submit()}
        confirmLoading={removing}
        okText={t('executorDetail.remove.confirmOk')}
        // A11Y: 不可逆删除在途期间读屏无「忙」提示（antd v6 loading 不带
        // aria-busy），显式暴露；语义随 removing，loading 行为不变。
        okButtonProps={{ danger: true, 'aria-busy': removing }}
        cancelText={t('executorDetail.cancel')}
        width={520}
        destroyOnHidden
      >
        <Alert
          type="warning"
          showIcon
          title={t('executorDetail.highrisk.irreversible')}
          description={t('executorDetail.remove.desc')}
          style={{ marginBottom: 12 }}
        />
        {/* DEEP-AUDIT B·1.1：影响面如实展示——钉定/appName 绑定的任务在删除后
            派发即失败且无重试，用户必须在确认框里看到这个后果再决定。 */}
        {removeImpact && (removeImpact.pinnedTasks > 0 || removeImpact.appNameBoundTasks > 0) && (
          <Alert
            type="error"
            showIcon
            title={t('executorDetail.remove.impactBoundTitle', {
              pinned: removeImpact.pinnedTasks,
              byName: removeImpact.appNameBoundTasks,
            })}
            description={t('executorDetail.remove.impactBoundDesc')}
            style={{ marginBottom: 12 }}
          />
        )}
        <Descriptions size="small" column={1} style={{ marginBottom: 12 }}>
          <Descriptions.Item label={t('executorDetail.field.executor')}>{executor.appName}</Descriptions.Item>
          <Descriptions.Item label={t('executorDetail.field.address')}><Text code>{executor.address}</Text></Descriptions.Item>
          <Descriptions.Item label={t('executorDetail.field.impact')}>
            {removeImpactLoading ? (
              <Text type="secondary">{t('executorDetail.remove.impactLoading')}</Text>
            ) : removeImpact ? (
              <Text>
                {t('executorDetail.remove.impactDetail', {
                  pinned: removeImpact.pinnedTasks,
                  byName: removeImpact.appNameBoundTasks,
                  pull: removeImpact.pendingPullItems,
                })}
              </Text>
            ) : (
              <Text type="secondary">{t('executorDetail.remove.impactValue')}</Text>
            )}
          </Descriptions.Item>
        </Descriptions>
        <Form form={removeForm} layout="vertical" onFinish={(v: { reason?: string }) => removeExecutor(v.reason)}>
          <Form.Item
            name="reason"
            label={t('executorDetail.reasonLabel')}
            rules={[{ max: MAX_REASON_LENGTH, message: t('executorDetail.reasonMax', { max: MAX_REASON_LENGTH }) }]}
          >
            <Input.TextArea
              rows={2}
              maxLength={MAX_REASON_LENGTH}
              showCount
              placeholder={t('executorDetail.remove.reasonPlaceholder')}
            />
          </Form.Item>
        </Form>
      </Modal>

      <ExecutorOpsLogsDrawer
        open={oplogOpen}
        onClose={() => setOplogOpen(false)}
        executorId={executor.id}
        executorName={executor.appName}
        isOnline={isOnline}
        dispatchMode={executor.dispatchMode}
      />
    </div>
  );
}
