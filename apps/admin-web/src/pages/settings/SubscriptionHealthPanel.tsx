// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1467 > 900、SubscriptionHealthPanel@L466 函数体 1050 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Descriptions,
  Drawer,
  Empty,
  Popconfirm,
  Progress,
  Segmented,
  Select,
  Skeleton,
  Space,
  Statistic,
  Table,
  Tag,
  Timeline,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { TimelineProps } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  ExclamationCircleOutlined,
  HistoryOutlined,
  PauseCircleOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SyncOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import '../../i18n';
import { EVENT_TYPE_OPTIONS } from '../../api/event-subscriptions';
import {
  eventSubscriptionHealthApi,
  type EventSubscriptionHealthItemDto,
  type EventSubscriptionHealthSampleDto,
  type EventSubscriptionHealthStatus,
  type EventSubscriptionSampleOutcome,
  type ReplayAllDeadLettersResponseDto,
} from '../../api/eventSubscriptionHealth';
import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { formatDateTime, formatRelativeTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text } = Typography;

type StatusFilter = 'all' | EventSubscriptionHealthStatus;
type EnabledFilter = 'all' | 'enabled' | 'disabled';

interface ReplayBannerState {
  subscriptionId: string;
  url: string;
  result: ReplayAllDeadLettersResponseDto;
}

interface CopyBundle {
  panelTitle: string;
  panelSubtitle: string;
  totalMeta: (total: number, enabled: number) => string;
  refresh: string;
  resetFilters: string;
  kpi: {
    healthy: string;
    degraded: string;
    failing: string;
    idle: string;
    pending: string;
    retrying: string;
    deadLetters: string;
    filterHint: string;
  };
  filter: {
    all: string;
    failing: string;
    degraded: string;
    healthy: string;
    idle: string;
    enabledAll: string;
    enabledOnly: string;
    disabledOnly: string;
    eventTypePlaceholder: string;
  };
  statusLabel: Record<EventSubscriptionHealthStatus, string>;
  outcomeLabel: Record<EventSubscriptionSampleOutcome, string>;
  sourceLabel: Record<'outbox' | 'dead_letter', string>;
  col: {
    url: string;
    eventTypes: string;
    status: string;
    successRate24h: string;
    backlog: string;
    consecutiveFailures: string;
    lastDeliveryAndError: string;
    actions: string;
  };
  disabledTag: string;
  enabledTag: string;
  no24hTraffic: string;
  rateDetail: (delivered: number, failed: number) => string;
  backlogPending: string;
  backlogRetrying: string;
  backlogDeadLetter: string;
  lastDeliveredLabel: string;
  lastFailedLabel: string;
  neverDelivered: string;
  noRecentError: string;
  viewRecentBtn: string;
  replayAllBtn: string;
  replayAllNoDeadLetters: string;
  replayAllConfirmTitle: string;
  replayAllConfirmDesc: (count: number) => string;
  confirmOk: string;
  confirmCancel: string;
  replayNoneMsg: string;
  replayAllSuccessMsg: (r: ReplayAllDeadLettersResponseDto) => string;
  replayAllPartialMsg: (r: ReplayAllDeadLettersResponseDto) => string;
  replayAllFailedMsg: (r: ReplayAllDeadLettersResponseDto) => string;
  replayBannerTitle: (url: string) => string;
  replayBannerDesc: (r: ReplayAllDeadLettersResponseDto) => string;
  replayAllReqFail: string;
  loadFail: string;
  emptyFiltered: string;
  emptyAll: string;
  drawer: {
    title: string;
    urlLabel: string;
    statusLabel: string;
    eventsLabel: string;
    rate24hLabel: string;
    backlogLabel: string;
    consecutiveFailLabel: string;
    lastDeliveredLabel: string;
    lastErrorTitle: string;
    timelineTitle: string;
    timelineDesc: string;
    detailLoadFail: string;
    recentEventsEmpty: string;
    attempts: (n: number) => string;
    nextAttempt: (time: string) => string;
    eventIdPrefix: string;
  };
}

const COPY: Record<'zh' | 'en', CopyBundle> = {
  zh: {
    panelTitle: '投递健康与积压治理',
    panelSubtitle: '实时观测过去 24h 投递成功率、在途积压、重试队列与死信堆积，支持单订阅排障与一键批量重放死信',
    totalMeta: (total, enabled) => `共 ${total} 条可见订阅 · ${enabled} 条已启用`,
    refresh: '刷新',
    resetFilters: '重置筛选',
    kpi: {
      healthy: '健康订阅',
      degraded: '降级订阅',
      failing: '异常订阅',
      idle: '空闲订阅',
      pending: '在途积压',
      retrying: '重试中',
      deadLetters: '当前死信总数',
      filterHint: '点击按状态筛选',
    },
    filter: {
      all: '全部',
      failing: '异常',
      degraded: '降级',
      healthy: '健康',
      idle: '空闲',
      enabledAll: '启用状态：全部',
      enabledOnly: '仅已启用',
      disabledOnly: '仅已停用',
      eventTypePlaceholder: '按事件类型筛选',
    },
    statusLabel: {
      healthy: '健康',
      degraded: '降级',
      failing: '异常',
      idle: '空闲',
    },
    outcomeLabel: {
      delivered: '已送达 (delivered)',
      pending: '待派发 (pending)',
      retrying: '重试中 (retrying)',
      dead_letter: '死信 (dead_letter)',
    },
    sourceLabel: {
      outbox: 'outbox 队列',
      dead_letter: '死信表',
    },
    col: {
      url: '回调 URL',
      eventTypes: '事件类型',
      status: '健康状态',
      successRate24h: '24h 成功率',
      backlog: '在途 / 重试 / 死信',
      consecutiveFailures: '连续失败',
      lastDeliveryAndError: '最近送达与脱敏错误',
      actions: '操作',
    },
    disabledTag: '已停用',
    enabledTag: '已启用',
    no24hTraffic: '24h 无样本',
    rateDetail: (delivered, failed) => `成功 ${delivered} · 失败 ${failed}`,
    backlogPending: '在途',
    backlogRetrying: '重试',
    backlogDeadLetter: '死信',
    lastDeliveredLabel: '最近送达',
    lastFailedLabel: '最近失败',
    neverDelivered: '尚无送达记录',
    noRecentError: '无近期错误',
    viewRecentBtn: '查看近期投递',
    replayAllBtn: '一键批量重放死信',
    replayAllNoDeadLetters: '当前订阅暂无死信可重放',
    replayAllConfirmTitle: '确认批量重放该订阅的死信？',
    replayAllConfirmDesc: (count) =>
      `将按最新优先重放最近最多 50 条死信（当前共 ${count} 条），使用订阅当前 URL 与签名密钥执行单次投递；成功将删除死信，失败保留。`,
    confirmOk: '确认重放',
    confirmCancel: '取消',
    replayNoneMsg: '当前订阅暂无可重放的死信',
    replayAllSuccessMsg: (r) =>
      `批量重放完成：共尝试 ${r.attempted} 条，成功 ${r.succeeded} 条，失败 ${r.failed} 条`,
    replayAllPartialMsg: (r) =>
      `批量重放部分成功：共尝试 ${r.attempted} 条，成功 ${r.succeeded} 条，失败 ${r.failed} 条`,
    replayAllFailedMsg: (r) =>
      `批量重放全部失败：共尝试 ${r.attempted} 条，成功 ${r.succeeded} 条，失败 ${r.failed} 条`,
    replayBannerTitle: (url) => `批量重放结果 · ${url}`,
    replayBannerDesc: (r) =>
      `尝试重放 ${r.attempted} 条死信 · 成功 ${r.succeeded} 条（已清理）· 失败 ${r.failed} 条（已保留）`,
    replayAllReqFail: '批量重放死信请求失败',
    loadFail: '加载事件订阅健康数据失败',
    emptyFiltered: '当前筛选条件下没有匹配的事件订阅',
    emptyAll: '暂无可观测的事件订阅',
    drawer: {
      title: '近期投递与死信样本',
      urlLabel: '回调地址',
      statusLabel: '当前状态',
      eventsLabel: '监听事件',
      rate24hLabel: '24h 成功率',
      backlogLabel: '在途 / 重试 / 死信',
      consecutiveFailLabel: '连续失败',
      lastDeliveredLabel: '最近送达',
      lastErrorTitle: '最近一次脱敏错误摘要',
      timelineTitle: '最近 10 条投递 / 死信时间线',
      timelineDesc: '按时间倒序展示 outbox 投递与死信样本，错误摘要已脱敏截断',
      detailLoadFail: '加载单订阅健康详情失败',
      recentEventsEmpty: '该订阅近期暂无投递或死信样本',
      attempts: (n) => `已尝试 ${n} 次`,
      nextAttempt: (time) => `下次计划重试：${time}`,
      eventIdPrefix: '事件键',
    },
  },
  en: {
    panelTitle: 'Delivery Health & Backlog Governance',
    panelSubtitle:
      'Monitor 24h delivery success rates, in-flight queues, retries, and dead letters with per-subscription timeline diagnostics and one-click batch replay',
    totalMeta: (total, enabled) => `${total} visible · ${enabled} enabled`,
    refresh: 'Refresh',
    resetFilters: 'Reset Filters',
    kpi: {
      healthy: 'Healthy',
      degraded: 'Degraded',
      failing: 'Failing',
      idle: 'Idle',
      pending: 'In-Flight Pending',
      retrying: 'Retrying',
      deadLetters: 'Total Dead Letters',
      filterHint: 'Click to filter by status',
    },
    filter: {
      all: 'All',
      failing: 'Failing',
      degraded: 'Degraded',
      healthy: 'Healthy',
      idle: 'Idle',
      enabledAll: 'State: All',
      enabledOnly: 'Enabled Only',
      disabledOnly: 'Disabled Only',
      eventTypePlaceholder: 'Filter by event type',
    },
    statusLabel: {
      healthy: 'Healthy',
      degraded: 'Degraded',
      failing: 'Failing',
      idle: 'Idle',
    },
    outcomeLabel: {
      delivered: 'Delivered (delivered)',
      pending: 'Pending (pending)',
      retrying: 'Retrying (retrying)',
      dead_letter: 'Dead Letter (dead_letter)',
    },
    sourceLabel: {
      outbox: 'outbox',
      dead_letter: 'dead_letter',
    },
    col: {
      url: 'Callback URL',
      eventTypes: 'Event Types',
      status: 'Health',
      successRate24h: '24h Success Rate',
      backlog: 'Pending / Retrying / DLQ',
      consecutiveFailures: 'Consecutive Fails',
      lastDeliveryAndError: 'Last Delivery & Sanitized Error',
      actions: 'Actions',
    },
    disabledTag: 'Disabled',
    enabledTag: 'Enabled',
    no24hTraffic: 'No 24h samples',
    rateDetail: (delivered, failed) => `${delivered} ok · ${failed} fail`,
    backlogPending: 'Pending',
    backlogRetrying: 'Retrying',
    backlogDeadLetter: 'DLQ',
    lastDeliveredLabel: 'Last delivered',
    lastFailedLabel: 'Last failed',
    neverDelivered: 'No deliveries yet',
    noRecentError: 'No recent errors',
    viewRecentBtn: 'Recent Events',
    replayAllBtn: 'Replay Dead Letters',
    replayAllNoDeadLetters: 'No dead letters available to replay',
    replayAllConfirmTitle: 'Replay all dead letters for this subscription?',
    replayAllConfirmDesc: (count) =>
      `Replays up to the 50 most recent dead letters (${count} currently queued) using the current URL and signing secret. Succeeded entries are deleted; failed ones remain.`,
    confirmOk: 'Replay Now',
    confirmCancel: 'Cancel',
    replayNoneMsg: 'No dead letters to replay for this subscription',
    replayAllSuccessMsg: (r) =>
      `Batch replay succeeded: ${r.attempted} attempted, ${r.succeeded} succeeded, ${r.failed} failed`,
    replayAllPartialMsg: (r) =>
      `Batch replay partially succeeded: ${r.attempted} attempted, ${r.succeeded} succeeded, ${r.failed} failed`,
    replayAllFailedMsg: (r) =>
      `Batch replay failed: ${r.attempted} attempted, ${r.succeeded} succeeded, ${r.failed} failed`,
    replayBannerTitle: (url) => `Batch replay result · ${url}`,
    replayBannerDesc: (r) =>
      `Attempted ${r.attempted} dead letters · ${r.succeeded} succeeded (cleared) · ${r.failed} failed (retained)`,
    replayAllReqFail: 'Batch dead-letter replay request failed',
    loadFail: 'Failed to load event subscription health data',
    emptyFiltered: 'No subscriptions match the current filter criteria',
    emptyAll: 'No visible event subscriptions yet',
    drawer: {
      title: 'Recent Deliveries & Dead Letters',
      urlLabel: 'Callback URL',
      statusLabel: 'Health Status',
      eventsLabel: 'Event Types',
      rate24hLabel: '24h Success Rate',
      backlogLabel: 'Pending / Retrying / DLQ',
      consecutiveFailLabel: 'Consecutive Failures',
      lastDeliveredLabel: 'Last Delivered',
      lastErrorTitle: 'Latest Sanitized Error Summary',
      timelineTitle: 'Recent 10 Delivery / Dead-Letter Events',
      timelineDesc: 'Most recent first across outbox and dead letters; error messages are sanitized',
      detailLoadFail: 'Failed to load subscription health detail',
      recentEventsEmpty: 'No recent delivery or dead-letter samples for this subscription',
      attempts: (n) => `${n} attempt(s)`,
      nextAttempt: (time) => `Next scheduled retry: ${time}`,
      eventIdPrefix: 'Event ID',
    },
  },
};

function renderHealthStatusTag(
  status: EventSubscriptionHealthStatus,
  copy: CopyBundle,
) {
  switch (status) {
    case 'healthy':
      return (
        <Tag color="success" icon={<CheckCircleOutlined aria-hidden />}>
          {copy.statusLabel.healthy}
        </Tag>
      );
    case 'degraded':
      return (
        <Tag color="warning" icon={<ExclamationCircleOutlined aria-hidden />}>
          {copy.statusLabel.degraded}
        </Tag>
      );
    case 'failing':
      return (
        <Tag color="error" icon={<CloseCircleOutlined aria-hidden />}>
          {copy.statusLabel.failing}
        </Tag>
      );
    case 'idle':
    default:
      return (
        <Tag color="default" icon={<PauseCircleOutlined aria-hidden />}>
          {copy.statusLabel.idle}
        </Tag>
      );
  }
}

function getOutcomeMeta(
  outcome: EventSubscriptionSampleOutcome,
  copy: CopyBundle,
): {
  tagColor: string;
  dotColor: 'green' | 'blue' | 'red' | 'gray';
  icon: React.ReactNode;
  label: string;
} {
  switch (outcome) {
    case 'delivered':
      return {
        tagColor: 'success',
        dotColor: 'green',
        icon: <CheckCircleOutlined aria-hidden />,
        label: copy.outcomeLabel.delivered,
      };
    case 'pending':
      return {
        tagColor: 'processing',
        dotColor: 'blue',
        icon: <ClockCircleOutlined aria-hidden />,
        label: copy.outcomeLabel.pending,
      };
    case 'retrying':
      return {
        tagColor: 'warning',
        dotColor: 'blue',
        icon: <SyncOutlined aria-hidden />,
        label: copy.outcomeLabel.retrying,
      };
    case 'dead_letter':
    default:
      return {
        tagColor: 'error',
        dotColor: 'red',
        icon: <CloseCircleOutlined aria-hidden />,
        label: copy.outcomeLabel.dead_letter,
      };
  }
}

function getSuccessRateVisual(
  rate: number,
  colors: { error: string; warning: string; success: string },
): { strokeColor: string; status: 'exception' | 'normal' | 'success' } {
  if (rate < 50) {
    return { strokeColor: colors.error, status: 'exception' };
  }
  if (rate < 95) {
    return { strokeColor: colors.warning, status: 'normal' };
  }
  return { strokeColor: colors.success, status: 'success' };
}

/**
 * UI-12：事件订阅投递健康、24h 成功率与积压治理面板（对接 W44-3 后端健康契约）。
 *
 * 自包含组件，无必填 props，可直接嵌入设置页「事件订阅」Tab 或独立挂载：
 * - 顶部 7 项健康总览 KPI 卡片（健康/降级/异常/空闲订阅数 + 在途积压/重试中/死信总数）
 * - 状态 / 启用态 / 事件类型筛选工具栏
 * - 逐订阅健康表格（URL、事件标签、健康状态、24h 成功率 Progress、积压指标、连续失败、最近送达与脱敏错误）
 * - 行操作：右侧抽屉查看最近 10 条投递/死信样本时间线 + Popconfirm 一键批量重放死信
 */
export default function SubscriptionHealthPanel() {
  const { token } = theme.useToken();
  const { i18n } = useTranslation();
  const qc = useQueryClient();

  const isEn = (i18n.language || 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [enabledFilter, setEnabledFilter] = useState<EnabledFilter>('all');
  const [eventTypeFilter, setEventTypeFilter] = useState<string | undefined>(undefined);

  const [selectedSubId, setSelectedSubId] = useState<string | null>(null);
  const [selectedRowFallback, setSelectedRowFallback] =
    useState<EventSubscriptionHealthItemDto | null>(null);
  const [replayingSubId, setReplayingSubId] = useState<string | null>(null);
  const [replayBanner, setReplayBanner] = useState<ReplayBannerState | null>(null);

  const queryParams = useMemo(
    () => ({
      status: statusFilter === 'all' ? undefined : statusFilter,
      enabled:
        enabledFilter === 'all'
          ? undefined
          : enabledFilter === 'enabled'
            ? true
            : false,
      eventType: eventTypeFilter,
    }),
    [statusFilter, enabledFilter, eventTypeFilter],
  );

  const {
    data: healthData,
    isLoading,
    isFetching,
    error: listError,
    refetch: refetchList,
  } = useQuery({
    queryKey: ['event-subscription-health', queryParams],
    queryFn: ({ signal }) => eventSubscriptionHealthApi.list(queryParams, signal),
  });

  const {
    data: detailData,
    isLoading: isDetailLoading,
    isFetching: isDetailFetching,
    error: detailError,
    refetch: refetchDetail,
  } = useQuery({
    queryKey: ['event-subscription-health-detail', selectedSubId],
    queryFn: ({ signal }) =>
      eventSubscriptionHealthApi.detail(selectedSubId as string, signal),
    enabled: Boolean(selectedSubId),
  });

  const replayAllMut = useMutation({
    mutationFn: ({ subscriptionId }: { subscriptionId: string; url: string }) =>
      eventSubscriptionHealthApi.replayAllDeadLetters(subscriptionId),
    onMutate: ({ subscriptionId }) => {
      setReplayingSubId(subscriptionId);
    },
    onSuccess: (res, vars) => {
      setReplayBanner({
        subscriptionId: vars.subscriptionId,
        url: vars.url,
        result: res,
      });
      if (res.attempted === 0) {
        message.info(copy.replayNoneMsg);
      } else if (res.failed === 0) {
        message.success(copy.replayAllSuccessMsg(res));
      } else if (res.succeeded > 0) {
        message.warning(copy.replayAllPartialMsg(res));
      } else {
        message.error(copy.replayAllFailedMsg(res));
      }
      // 同步刷新健康总览、单订阅详情抽屉及既有订阅列表 / 死信列表缓存
      void qc.invalidateQueries({ queryKey: ['event-subscription-health'] });
      void qc.invalidateQueries({
        queryKey: ['event-subscription-health-detail', vars.subscriptionId],
      });
      void qc.invalidateQueries({ queryKey: ['event-subscriptions'] });
      void qc.invalidateQueries({ queryKey: ['event-dead-letters'] });
    },
    onError: (err: unknown) => {
      showApiError(err, copy.replayAllReqFail);
    },
    onSettled: () => {
      setReplayingSubId(null);
    },
  });

  const summary = healthData?.summary;
  const items = healthData?.items ?? [];
  const hasActiveFilter =
    statusFilter !== 'all' ||
    enabledFilter !== 'all' ||
    Boolean(eventTypeFilter);

  const toggleStatusCard = (target: EventSubscriptionHealthStatus) => {
    setStatusFilter((prev) => (prev === target ? 'all' : target));
  };

  const openDetailDrawer = (record: EventSubscriptionHealthItemDto) => {
    setSelectedRowFallback(record);
    setSelectedSubId(record.subscriptionId);
  };

  const closeDetailDrawer = () => {
    setSelectedSubId(null);
    setSelectedRowFallback(null);
  };

  const resetFilters = () => {
    setStatusFilter('all');
    setEnabledFilter('all');
    setEventTypeFilter(undefined);
  };

  const kpiLoading = isLoading && !summary;

  const statusKpis: Array<{
    key: EventSubscriptionHealthStatus;
    label: string;
    value: number;
    color: string;
    icon: React.ReactNode;
  }> = [
    {
      key: 'healthy',
      label: copy.kpi.healthy,
      value: summary?.healthyCount ?? 0,
      color: token.colorSuccess,
      icon: <CheckCircleOutlined aria-hidden />,
    },
    {
      key: 'degraded',
      label: copy.kpi.degraded,
      value: summary?.degradedCount ?? 0,
      color: token.colorWarning,
      icon: <ExclamationCircleOutlined aria-hidden />,
    },
    {
      key: 'failing',
      label: copy.kpi.failing,
      value: summary?.failingCount ?? 0,
      color: token.colorError,
      icon: <CloseCircleOutlined aria-hidden />,
    },
    {
      key: 'idle',
      label: copy.kpi.idle,
      value: summary?.idleCount ?? 0,
      color: token.colorTextSecondary,
      icon: <PauseCircleOutlined aria-hidden />,
    },
  ];

  const queueKpis: Array<{
    key: string;
    label: string;
    value: number;
    color: string;
    icon: React.ReactNode;
  }> = [
    {
      key: 'pending',
      label: copy.kpi.pending,
      value: summary?.totalPendingCount ?? 0,
      color:
        (summary?.totalPendingCount ?? 0) > 0
          ? token.colorInfo
          : token.colorText,
      icon: <ClockCircleOutlined aria-hidden />,
    },
    {
      key: 'retrying',
      label: copy.kpi.retrying,
      value: summary?.totalRetryingCount ?? 0,
      color:
        (summary?.totalRetryingCount ?? 0) > 0
          ? token.colorWarning
          : token.colorText,
      icon: <SyncOutlined aria-hidden />,
    },
    {
      key: 'deadLetters',
      label: copy.kpi.deadLetters,
      value: summary?.totalDeadLetterCount ?? 0,
      color:
        (summary?.totalDeadLetterCount ?? 0) > 0
          ? token.colorError
          : token.colorText,
      icon: <WarningOutlined aria-hidden />,
    },
  ];

  const columns: ColumnsType<EventSubscriptionHealthItemDto> = [
    {
      title: copy.col.url,
      dataIndex: 'url',
      key: 'url',
      width: 240,
      render: (url: string, record: EventSubscriptionHealthItemDto) => (
        <Space orientation="vertical" size={2} style={{ maxWidth: 230 }}>
          <Tooltip title={url}>
            <Text
              code
              ellipsis
              style={{ maxWidth: 224, display: 'inline-block', fontSize: 12 }}
            >
              {url}
            </Text>
          </Tooltip>
          {!record.enabled && (
            <Tag color="default" style={{ marginInlineEnd: 0 }}>
              {copy.disabledTag}
            </Tag>
          )}
        </Space>
      ),
    },
    {
      title: copy.col.eventTypes,
      dataIndex: 'eventTypes',
      key: 'eventTypes',
      width: 200,
      render: (eventTypes: string[]) => {
        const list = eventTypes ?? [];
        const shown = list.slice(0, 2);
        const rest = list.slice(2);
        return (
          <Space size={4} wrap>
            {shown.map((et) => (
              <Tag key={et} style={{ marginInlineEnd: 0 }}>
                {et}
              </Tag>
            ))}
            {rest.length > 0 && (
              <Tooltip title={rest.join(', ')}>
                <Tag style={{ marginInlineEnd: 0 }}>+{rest.length}</Tag>
              </Tooltip>
            )}
          </Space>
        );
      },
    },
    {
      title: copy.col.status,
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (status: EventSubscriptionHealthStatus) =>
        renderHealthStatusTag(status, copy),
    },
    {
      title: copy.col.successRate24h,
      dataIndex: 'successRate24h',
      key: 'successRate24h',
      width: 175,
      render: (
        rate: number | null,
        record: EventSubscriptionHealthItemDto,
      ) => {
        if (rate === null) {
          return (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.no24hTraffic}
            </Text>
          );
        }
        const rounded = Math.round(rate * 10) / 10;
        const visual = getSuccessRateVisual(rounded, {
          error: token.colorError,
          warning: token.colorWarning,
          success: token.colorSuccess,
        });
        return (
          <div style={{ minWidth: 130 }}>
            <Progress
              percent={rounded}
              size="small"
              status={visual.status}
              strokeColor={visual.strokeColor}
              format={(p) => `${p ?? 0}%`}
            />
            <Text type="secondary" style={{ fontSize: 11 }}>
              {copy.rateDetail(record.delivered24h, record.failed24h)}
            </Text>
          </div>
        );
      },
    },
    {
      title: copy.col.backlog,
      key: 'backlog',
      width: 170,
      render: (_: unknown, record: EventSubscriptionHealthItemDto) => (
        <Space size={4} wrap>
          <Tooltip title={`${copy.backlogPending}: ${record.pendingCount}`}>
            <Tag
              color={record.pendingCount > 0 ? 'blue' : 'default'}
              style={{ marginInlineEnd: 0 }}
            >
              {copy.backlogPending} {record.pendingCount}
            </Tag>
          </Tooltip>
          <Tooltip title={`${copy.backlogRetrying}: ${record.retryingCount}`}>
            <Tag
              color={record.retryingCount > 0 ? 'orange' : 'default'}
              style={{ marginInlineEnd: 0 }}
            >
              {copy.backlogRetrying} {record.retryingCount}
            </Tag>
          </Tooltip>
          <Tooltip
            title={`${copy.backlogDeadLetter}: ${record.deadLetterCount}`}
          >
            <Tag
              color={record.deadLetterCount > 0 ? 'red' : 'default'}
              style={{ marginInlineEnd: 0 }}
            >
              {copy.backlogDeadLetter} {record.deadLetterCount}
            </Tag>
          </Tooltip>
        </Space>
      ),
    },
    {
      title: copy.col.consecutiveFailures,
      dataIndex: 'consecutiveFailures',
      key: 'consecutiveFailures',
      width: 100,
      align: 'center',
      render: (count: number) => {
        if (count >= 3) {
          return <Tag color="error">{count}</Tag>;
        }
        if (count > 0) {
          return <Tag color="warning">{count}</Tag>;
        }
        return <Text type="secondary">0</Text>;
      },
    },
    {
      title: copy.col.lastDeliveryAndError,
      key: 'lastDeliveryAndError',
      width: 240,
      render: (_: unknown, record: EventSubscriptionHealthItemDto) => (
        <Space orientation="vertical" size={2} style={{ maxWidth: 230 }}>
          {record.lastDeliveredAt ? (
            <Tooltip title={formatRelativeTime(record.lastDeliveredAt)}>
              <Text style={{ fontSize: 12 }}>
                {formatDateTime(record.lastDeliveredAt)}
              </Text>
            </Tooltip>
          ) : (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.neverDelivered}
            </Text>
          )}
          {record.lastError ? (
            <Tooltip
              title={
                <div>
                  {record.lastFailedAt && (
                    <div style={{ marginBottom: 4, opacity: 0.85 }}>
                      {copy.lastFailedLabel}:{' '}
                      {formatDateTime(record.lastFailedAt)}
                    </div>
                  )}
                  <div style={{ wordBreak: 'break-word' }}>
                    {record.lastError}
                  </div>
                </div>
              }
            >
              <Text
                type="danger"
                ellipsis
                style={{
                  maxWidth: 224,
                  display: 'inline-block',
                  fontSize: 11,
                }}
              >
                {record.lastError}
              </Text>
            </Tooltip>
          ) : (
            <Text type="secondary" style={{ fontSize: 11 }}>
              {copy.noRecentError}
            </Text>
          )}
        </Space>
      ),
    },
    {
      title: copy.col.actions,
      key: 'actions',
      width: 230,
      fixed: 'right',
      render: (_: unknown, record: EventSubscriptionHealthItemDto) => {
        const isReplaying = replayingSubId === record.subscriptionId;
        const noDeadLetters = record.deadLetterCount <= 0;
        const replayButton = (
          <Button
            size="small"
            icon={<ThunderboltOutlined aria-hidden />}
            disabled={noDeadLetters}
            loading={isReplaying}
            data-testid={`health-replay-all-${record.subscriptionId}`}
          >
            {copy.replayAllBtn}
          </Button>
        );

        return (
          <Space size={6} wrap>
            <Button
              size="small"
              icon={<HistoryOutlined aria-hidden />}
              onClick={() => openDetailDrawer(record)}
              data-testid={`health-view-recent-${record.subscriptionId}`}
            >
              {copy.viewRecentBtn}
            </Button>
            {noDeadLetters ? (
              <Tooltip title={copy.replayAllNoDeadLetters}>
                <span>{replayButton}</span>
              </Tooltip>
            ) : (
              <Popconfirm
                title={copy.replayAllConfirmTitle}
                description={copy.replayAllConfirmDesc(record.deadLetterCount)}
                okText={copy.confirmOk}
                cancelText={copy.confirmCancel}
                onConfirm={() =>
                  replayAllMut.mutate({
                    subscriptionId: record.subscriptionId,
                    url: record.url,
                  })
                }
              >
                {replayButton}
              </Popconfirm>
            )}
          </Space>
        );
      },
    },
  ];

  const activeDetail: EventSubscriptionHealthItemDto | null =
    detailData ?? selectedRowFallback;

  const timelineItems: NonNullable<TimelineProps['items']> = useMemo(() => {
    const events: EventSubscriptionHealthSampleDto[] =
      detailData?.recentEvents ?? [];
    return events.map((ev) => {
      const outcomeMeta = getOutcomeMeta(ev.outcome, copy);
      return {
        key: `${ev.source}-${ev.id}`,
        color: outcomeMeta.dotColor,
        icon: outcomeMeta.icon,
        content: (
          <div
            data-testid={`recent-event-${ev.id}`}
            data-outcome={ev.outcome}
            style={{
              paddingBottom: 6,
            }}
          >
            <Space size={6} wrap style={{ marginBottom: 4 }}>
              <Tag color={outcomeMeta.tagColor} style={{ marginInlineEnd: 0 }}>
                {outcomeMeta.label}
              </Tag>
              <Tag style={{ marginInlineEnd: 0 }}>{ev.eventType}</Tag>
              <Tag color="default" style={{ marginInlineEnd: 0 }}>
                {copy.sourceLabel[ev.source]}
              </Tag>
            </Space>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '4px 12px',
                fontSize: 12,
                color: token.colorTextSecondary,
              }}
            >
              <span>{formatDateTime(ev.occurredAt)}</span>
              <span>{copy.drawer.attempts(ev.attempts)}</span>
              {ev.nextAttemptAt && (
                <span>
                  {copy.drawer.nextAttempt(formatDateTime(ev.nextAttemptAt))}
                </span>
              )}
              {ev.eventId && (
                <span>
                  {copy.drawer.eventIdPrefix}:{' '}
                  <Text code style={{ fontSize: 11 }}>
                    {ev.eventId}
                  </Text>
                </span>
              )}
            </div>
            {ev.error && (
              <div
                style={{
                  marginTop: 6,
                  padding: '6px 10px',
                  borderRadius: token.borderRadiusSM,
                  background: token.colorErrorBg,
                  border: `1px solid ${token.colorErrorBorder}`,
                  color: token.colorErrorText,
                  fontSize: 12,
                  lineHeight: 1.45,
                  wordBreak: 'break-word',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {ev.error}
              </div>
            )}
          </div>
        ),
      };
    });
  }, [detailData?.recentEvents, copy, token]);

  const segmentedOptions = useMemo(
    () => [
      {
        label: `${copy.filter.all} (${summary?.totalSubscriptions ?? 0})`,
        value: 'all' as StatusFilter,
      },
      {
        label: (
          <Space size={4}>
            <Badge status="error" />
            <span>
              {copy.filter.failing} ({summary?.failingCount ?? 0})
            </span>
          </Space>
        ),
        value: 'failing' as StatusFilter,
      },
      {
        label: (
          <Space size={4}>
            <Badge status="warning" />
            <span>
              {copy.filter.degraded} ({summary?.degradedCount ?? 0})
            </span>
          </Space>
        ),
        value: 'degraded' as StatusFilter,
      },
      {
        label: (
          <Space size={4}>
            <Badge status="success" />
            <span>
              {copy.filter.healthy} ({summary?.healthyCount ?? 0})
            </span>
          </Space>
        ),
        value: 'healthy' as StatusFilter,
      },
      {
        label: (
          <Space size={4}>
            <Badge status="default" />
            <span>
              {copy.filter.idle} ({summary?.idleCount ?? 0})
            </span>
          </Space>
        ),
        value: 'idle' as StatusFilter,
      },
    ],
    [copy, summary],
  );

  const replayBannerType = replayBanner
    ? replayBanner.result.attempted === 0
      ? 'info'
      : replayBanner.result.failed === 0
        ? 'success'
        : replayBanner.result.succeeded > 0
          ? 'warning'
          : 'error'
    : 'info';

  return (
    <div data-testid="subscription-health-panel">
      <Card
        size="small"
        title={
          <Space orientation="vertical" size={2}>
            <Space size={8} wrap>
              <SafetyCertificateOutlined
                aria-hidden
                style={{ color: token.colorPrimary }}
              />
              <Text strong style={{ fontSize: token.fontSizeLG }}>
                {copy.panelTitle}
              </Text>
              {summary && (
                <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                  {copy.totalMeta(
                    summary.totalSubscriptions,
                    summary.enabledSubscriptions,
                  )}
                </Tag>
              )}
            </Space>
            <Text type="secondary" style={{ fontSize: token.fontSizeSM, fontWeight: 400 }}>
              {copy.panelSubtitle}
            </Text>
          </Space>
        }
        extra={
          <Button
            size="small"
            icon={<ReloadOutlined aria-hidden />}
            loading={isFetching}
            onClick={() => {
              void refetchList();
            }}
            data-testid="health-refresh-btn"
          >
            {copy.refresh}
          </Button>
        }
        styles={{ body: { paddingTop: token.padding } }}
      >
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          {/* 顶部健康总览 KPI 卡片：健康/降级/异常/空闲订阅数 + 在途积压/重试中/死信总数 */}
          <div
            data-testid="health-kpi-grid"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))',
              gap: 12,
            }}
          >
            {statusKpis.map((kpi) => {
              const active = statusFilter === kpi.key;
              return (
                <Tooltip key={kpi.key} title={copy.kpi.filterHint}>
                  <Card
                    size="small"
                    hoverable
                    role="button"
                    tabIndex={0}
                    aria-pressed={active}
                    data-testid={`health-kpi-${kpi.key}`}
                    onClick={() => toggleStatusCard(kpi.key)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        toggleStatusCard(kpi.key);
                      }
                    }}
                    style={{
                      cursor: 'pointer',
                      borderColor: active ? token.colorPrimary : undefined,
                      boxShadow: active
                        ? `0 0 0 1px ${token.colorPrimary}`
                        : undefined,
                    }}
                    styles={{ body: { padding: '12px 14px' } }}
                  >
                    <Statistic
                      loading={kpiLoading}
                      title={
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {kpi.label}
                        </Text>
                      }
                      value={kpi.value}
                      prefix={kpi.icon}
                      styles={{
                        content: {
                          color: kpi.color,
                          fontSize: 22,
                          fontWeight: 600,
                        },
                      }}
                    />
                  </Card>
                </Tooltip>
              );
            })}

            {queueKpis.map((kpi) => (
              <Card
                key={kpi.key}
                size="small"
                data-testid={`health-kpi-${kpi.key}`}
                styles={{ body: { padding: '12px 14px' } }}
              >
                <Statistic
                  loading={kpiLoading}
                  title={
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {kpi.label}
                    </Text>
                  }
                  value={kpi.value}
                  prefix={kpi.icon}
                  styles={{
                    content: {
                      color: kpi.color,
                      fontSize: 22,
                      fontWeight: 600,
                    },
                  }}
                />
              </Card>
            ))}
          </div>

          {replayBanner && (
            <Alert
              type={replayBannerType}
              showIcon
              closable
              onClose={() => setReplayBanner(null)}
              data-testid="health-replay-result-banner"
              title={copy.replayBannerTitle(replayBanner.url)}
              description={copy.replayBannerDesc(replayBanner.result)}
            />
          )}

          {/* 状态 / 启用态 / 事件类型筛选栏 */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <Segmented<StatusFilter>
              value={statusFilter}
              onChange={(val) => setStatusFilter(val)}
              options={segmentedOptions}
              data-testid="health-status-filter"
            />
            <Space size={8} wrap>
              <Select<EnabledFilter>
                size="small"
                value={enabledFilter}
                onChange={setEnabledFilter}
                style={{ width: 148 }}
                data-testid="health-enabled-filter"
                options={[
                  { label: copy.filter.enabledAll, value: 'all' },
                  { label: copy.filter.enabledOnly, value: 'enabled' },
                  { label: copy.filter.disabledOnly, value: 'disabled' },
                ]}
              />
              <Select<string>
                size="small"
                allowClear
                showSearch
                placeholder={copy.filter.eventTypePlaceholder}
                value={eventTypeFilter}
                onChange={(val) => setEventTypeFilter(val || undefined)}
                style={{ width: 220 }}
                data-testid="health-event-type-filter"
                options={EVENT_TYPE_OPTIONS.map((opt) => ({
                  label: opt.value,
                  value: opt.value,
                }))}
              />
              {hasActiveFilter && (
                <Button size="small" onClick={resetFilters}>
                  {copy.resetFilters}
                </Button>
              )}
            </Space>
          </div>

          {/* 订阅健康表格（含失败态 / 空态 / 加载态） */}
          {listError ? (
            <StateError
              error={listError}
              title={copy.loadFail}
              onRetry={() => {
                void refetchList();
              }}
            />
          ) : (
            <Table<EventSubscriptionHealthItemDto>
              rowKey="subscriptionId"
              size="small"
              columns={columns}
              dataSource={items}
              loading={isLoading || isFetching}
              scroll={{ x: 1420 }}
              pagination={{
                pageSize: 10,
                showSizeChanger: true,
                hideOnSinglePage: items.length <= 10,
              }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={
                      hasActiveFilter ? copy.emptyFiltered : copy.emptyAll
                    }
                  >
                    {hasActiveFilter && (
                      <Button size="small" onClick={resetFilters}>
                        {copy.resetFilters}
                      </Button>
                    )}
                  </Empty>
                ),
              }}
            />
          )}
        </Space>
      </Card>

      {/* 右侧抽屉：单订阅健康详情 + 最近 10 条投递/死信时间线 */}
      <Drawer
        open={Boolean(selectedSubId)}
        onClose={closeDetailDrawer}
        size={580}
        destroyOnHidden
        data-testid="subscription-health-detail-drawer"
        title={
          <Space size={8} wrap>
            <HistoryOutlined aria-hidden />
            <span>{copy.drawer.title}</span>
            {activeDetail && renderHealthStatusTag(activeDetail.status, copy)}
          </Space>
        }
        extra={
          activeDetail && (
            <Space size={8}>
              <Button
                size="small"
                icon={<ReloadOutlined aria-hidden />}
                loading={isDetailFetching}
                onClick={() => {
                  void refetchDetail();
                }}
              >
                {copy.refresh}
              </Button>
              {activeDetail.deadLetterCount > 0 ? (
                <Popconfirm
                  title={copy.replayAllConfirmTitle}
                  description={copy.replayAllConfirmDesc(
                    activeDetail.deadLetterCount,
                  )}
                  okText={copy.confirmOk}
                  cancelText={copy.confirmCancel}
                  onConfirm={() =>
                    replayAllMut.mutate({
                      subscriptionId: activeDetail.subscriptionId,
                      url: activeDetail.url,
                    })
                  }
                >
                  <Button
                    size="small"
                    type="primary"
                    icon={<ThunderboltOutlined aria-hidden />}
                    loading={replayingSubId === activeDetail.subscriptionId}
                    data-testid="drawer-replay-all-btn"
                  >
                    {copy.replayAllBtn} ({activeDetail.deadLetterCount})
                  </Button>
                </Popconfirm>
              ) : (
                <Tooltip title={copy.replayAllNoDeadLetters}>
                  <Button
                    size="small"
                    icon={<ThunderboltOutlined aria-hidden />}
                    disabled
                  >
                    {copy.replayAllBtn}
                  </Button>
                </Tooltip>
              )}
            </Space>
          )
        }
      >
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          {activeDetail && (
            <Descriptions
              size="small"
              bordered
              column={1}
              styles={{ label: { width: 132 } }}
            >
              <Descriptions.Item label={copy.drawer.urlLabel}>
                <Text code copyable style={{ wordBreak: 'break-all' }}>
                  {activeDetail.url}
                </Text>
              </Descriptions.Item>
              <Descriptions.Item label={copy.drawer.statusLabel}>
                <Space size={6} wrap>
                  {renderHealthStatusTag(activeDetail.status, copy)}
                  <Tag color={activeDetail.enabled ? 'blue' : 'default'}>
                    {activeDetail.enabled ? copy.enabledTag : copy.disabledTag}
                  </Tag>
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={copy.drawer.eventsLabel}>
                <Space size={4} wrap>
                  {(activeDetail.eventTypes ?? []).map((et) => (
                    <Tag key={et} style={{ marginInlineEnd: 0 }}>
                      {et}
                    </Tag>
                  ))}
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={copy.drawer.rate24hLabel}>
                {activeDetail.successRate24h === null ? (
                  <Text type="secondary">{copy.no24hTraffic}</Text>
                ) : (
                  <Space orientation="vertical" size={2} style={{ width: '100%' }}>
                    <Progress
                      percent={Math.round(activeDetail.successRate24h * 10) / 10}
                      size="small"
                      {...getSuccessRateVisual(activeDetail.successRate24h, {
                        error: token.colorError,
                        warning: token.colorWarning,
                        success: token.colorSuccess,
                      })}
                      format={(p) => `${p ?? 0}%`}
                    />
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.rateDetail(
                        activeDetail.delivered24h,
                        activeDetail.failed24h,
                      )}
                    </Text>
                  </Space>
                )}
              </Descriptions.Item>
              <Descriptions.Item label={copy.drawer.backlogLabel}>
                <Space size={6} wrap>
                  <Tag color={activeDetail.pendingCount > 0 ? 'blue' : 'default'}>
                    {copy.backlogPending}: {activeDetail.pendingCount}
                  </Tag>
                  <Tag
                    color={activeDetail.retryingCount > 0 ? 'orange' : 'default'}
                  >
                    {copy.backlogRetrying}: {activeDetail.retryingCount}
                  </Tag>
                  <Tag
                    color={activeDetail.deadLetterCount > 0 ? 'red' : 'default'}
                  >
                    {copy.backlogDeadLetter}: {activeDetail.deadLetterCount}
                  </Tag>
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={copy.drawer.consecutiveFailLabel}>
                <Tag
                  color={
                    activeDetail.consecutiveFailures >= 3
                      ? 'error'
                      : activeDetail.consecutiveFailures > 0
                        ? 'warning'
                        : 'default'
                  }
                >
                  {activeDetail.consecutiveFailures}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label={copy.drawer.lastDeliveredLabel}>
                {activeDetail.lastDeliveredAt
                  ? formatDateTime(activeDetail.lastDeliveredAt)
                  : copy.neverDelivered}
              </Descriptions.Item>
            </Descriptions>
          )}

          {activeDetail?.lastError && (
            <Alert
              type="error"
              showIcon
              title={copy.drawer.lastErrorTitle}
              description={
                <Space orientation="vertical" size={4} style={{ width: '100%' }}>
                  {activeDetail.lastFailedAt && (
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.lastFailedLabel}:{' '}
                      {formatDateTime(activeDetail.lastFailedAt)}
                    </Text>
                  )}
                  <Text style={{ wordBreak: 'break-word', fontSize: 12 }}>
                    {activeDetail.lastError}
                  </Text>
                </Space>
              }
            />
          )}

          <Card
            size="small"
            title={
              <Space orientation="vertical" size={0}>
                <Text strong>{copy.drawer.timelineTitle}</Text>
                <Text
                  type="secondary"
                  style={{ fontSize: 12, fontWeight: 400 }}
                >
                  {copy.drawer.timelineDesc}
                </Text>
              </Space>
            }
          >
            {isDetailLoading ? (
              <Skeleton active paragraph={{ rows: 6 }} />
            ) : detailError ? (
              <StateError
                error={detailError}
                title={copy.drawer.detailLoadFail}
                onRetry={() => {
                  void refetchDetail();
                }}
              />
            ) : timelineItems.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={copy.drawer.recentEventsEmpty}
              />
            ) : (
              <Timeline items={timelineItems} />
            )}
          </Card>
        </Space>
      </Drawer>
    </div>
  );
}
