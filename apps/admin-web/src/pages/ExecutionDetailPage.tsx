import { Tag, Typography, Button, Space, Badge, Alert, Popconfirm, Result, Tabs, theme, Modal, Card, Checkbox } from 'antd';
import { message } from '../utils/toast';
import { ArrowLeftOutlined, SyncOutlined, RedoOutlined, StopOutlined, RobotOutlined, FieldTimeOutlined, AppstoreOutlined, CopyOutlined, ExperimentOutlined, LinkOutlined } from '@ant-design/icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { tasksApi } from '../api/tasks';
import {
  useExecutionDetail,
  useExecutionReport,
  useExecutionRetryChain,
  useTaskDetail,
  invalidateExecutionData,
} from '../api/queries';
import { getErrMsg, showApiError } from '../utils/error';
import { hasAiAnalysis } from '../utils/ai-analysis-result';
import {
  buildFailureDiagnosisText,
  failureReasonColor,
  failureReasonExplanation,
  failureReasonLabel,
  FAILURE_REASON_T_KEYS,
} from '../utils/failure-reason-label';
import { formatDateTime } from '../utils/timeFormat';
import { useTranslation } from 'react-i18next';
import '../i18n';
// OBS-04: 分析报告/时间线面板（核心展示逻辑独立成组件文件，便于单独测试）
import ExecutionReportPanel from '../components/ExecutionReportPanel';
import PageHeader from '../components/PageHeader';
import PageSkeleton from '../components/PageSkeleton';
// FEAT-05 UI 半场：产物列表（003 产出组件，本任务作为「参数与产物」Tab 单点接入）
import ArtifactsList from '../components/ArtifactsList';
// REFACTOR-EXEC-01/02/03：信息卡 / 重试链 / 日志子系统（本页只保留编排与页级动作）
import ExecutionInfoCard from '../components/ExecutionInfoCard';
import ExecutionRetryChain from '../components/ExecutionRetryChain';
import ExecutionContextParams from '../components/ExecutionContextParams';
import { useRetryPanelData } from '../hooks/useRetryPanelData';
import ExecutionLogSection from '../components/ExecutionLogSection';
// CORE-02: 重试链纯逻辑（Card 迁入重试 Tab 时沿用）
import { buildRetryChain, nextPendingRetryAt, type RetryChainLink } from './retry-chain';
// 失败诊断卡片与日志 Tab 内的失败卡片共用同一份 runbook 纯逻辑，避免两套建议动作漂移。
import { failureRunbookAction, FAILURE_CARD_STATUSES } from './failure-runbook';

// REFACTOR-EXEC-01 兼容导出：ui09-mobile-pages.test 从本页锚定列数配置
// （常量的事实源已随信息卡迁至 components/ExecutionInfoCard.tsx）。
export { UI09_DESCRIPTIONS_COLUMN } from '../components/ExecutionInfoCard';

// REFACTOR-EXEC-01 兼容导出：ui09-mobile-pages.test 从本页锚定列数配置
// （常量的事实源已随信息卡迁至 components/ExecutionInfoCard.tsx）。

const { Text } = Typography;

const STATUS_MAP = (t: (k: string) => string): Record<string, { color: string; label: string }> => ({
  pending: { color: 'default', label: t('execDetail.status.pending') },
  running: { color: 'processing', label: t('execDetail.status.running') },
  waiting: { color: 'orange', label: t('execDetail.status.waiting') },
  success: { color: 'green', label: t('execDetail.status.success') },
  failed: { color: 'red', label: t('execDetail.status.failed') },
  timeout: { color: 'orange', label: t('execDetail.status.timeout') },
  killed: { color: 'volcano', label: t('execDetail.status.killed') },
  cancelled: { color: 'default', label: t('execDetail.status.cancelled') },
});

// UI-05: Tab key 与 URL ?tab= 双向记忆（ApplicationDetailPage 先例）——
// 刷新/分享链接回到原 Tab；非法值回退默认 Tab（日志）。
const TAB_KEY_DEFAULT = 'logs';
const TAB_KEYS = ['logs', 'report', 'retry', 'context'] as const;
type TabKey = (typeof TAB_KEYS)[number];

/** RETRIGGER-TERMINAL：允许「重新触发」的失败类终态（failed/timeout/killed）。 */
const RETRIGGERABLE_STATUSES = ['failed', 'timeout', 'killed'];

function normalizeTabKey(raw: string | null): TabKey {
  return (TAB_KEYS as readonly string[]).includes(raw || '') ? (raw as TabKey) : TAB_KEY_DEFAULT;
}

interface FailureDiagnosisCardProps {
  taskId: string;
  execId: string;
  statusLabel: string;
  errorCode: string;
  categoryLabel: string;
  reasonText: string;
  actionText: string;
  timeText: string;
  aiAnalysis: string | null | undefined;
  canAnalyze: boolean;
  analyzing: boolean;
  canRetrigger: boolean;
  retriggering: boolean;
  onAnalyze: () => void;
  onViewLogs: () => void;
  onViewTimeline: () => void;
  onOpenTask: () => void;
  onRetrigger: () => void;
}

/** 页首诊断卡：把分类、原因、下一步、AI 根因与复制入口放在同一视野。 */
function FailureDiagnosisCard({
  taskId,
  execId,
  statusLabel,
  errorCode,
  categoryLabel,
  reasonText,
  actionText,
  timeText,
  aiAnalysis,
  canAnalyze,
  analyzing,
  canRetrigger,
  retriggering,
  onAnalyze,
  onViewLogs,
  onViewTimeline,
  onOpenTask,
  onRetrigger,
}: FailureDiagnosisCardProps) {
  const { t } = useTranslation();
  const [copyFeedback, setCopyFeedback] = useState<'ok' | 'error' | null>(null);

  function legacyCopy(text: string): void {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    if (!ok) throw new Error('clipboard execCommand returned false');
  }

  async function copyDiagnosis(): Promise<void> {
    const text = buildFailureDiagnosisText({
      errorCode,
      categoryLabel,
      reasonText,
      actionText,
      taskId,
      execId,
      timeText,
      aiAnalysis,
    }, t);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        legacyCopy(text);
      }
      setCopyFeedback('ok');
      message.success(t('diagfail.copied'));
    } catch {
      setCopyFeedback('error');
      message.error(t('diagfail.copyFailed'));
    }
  }

  return (
    <Card
      data-testid="failure-diagnosis-card"
      style={{ marginBottom: 16 }}
      title={
        <Space size={8} wrap>
          <ExperimentOutlined />
          <span>{t('diagfail.title')}</span>
          <Tag color={failureReasonColor(errorCode)} data-testid="diagfail-category-tag">
            {categoryLabel || statusLabel}
          </Tag>
        </Space>
      }
      extra={
        <Space size={8} wrap>
          <Button
            size="small"
            icon={<CopyOutlined />}
            data-testid="diagfail-copy"
            onClick={() => void copyDiagnosis()}
          >
            {t('diagfail.copy')}
          </Button>
          {copyFeedback && (
            <Text
              data-testid="diagfail-copy-feedback"
              type={copyFeedback === 'ok' ? 'success' : 'danger'}
            >
              {copyFeedback === 'ok' ? t('diagfail.copied') : t('diagfail.copyFailed')}
            </Text>
          )}
        </Space>
      }
    >
      <div style={{ marginBottom: 8 }}>
        <Text type="secondary" style={{ fontSize: 12 }}>{t('diagfail.subtitle')}</Text>
      </div>
      <div style={{ marginBottom: 8 }}>
        <Text strong>{t('diagfail.reasonLabel.colon')}</Text>
        <Text data-testid="diagfail-reason-text">{reasonText}</Text>
      </div>
      <div style={{ marginBottom: 8 }}>
        <Text strong>{t('diagfail.actionLabel.colon')}</Text>
        <Text data-testid="diagfail-action-text">{actionText}</Text>
      </div>
      <Space size={8} wrap style={{ marginBottom: 8 }}>
        <Text type="secondary">{t('diagfail.errorCodeLabel')}:</Text>
        <Text code data-testid="diagfail-error-code">{errorCode}</Text>
        <Text type="secondary">{t('diagfail.taskIdLabel')}:</Text>
        <Text code>{taskId}</Text>
        <Text type="secondary">{t('diagfail.executionIdLabel')}:</Text>
        <Text code>{execId}</Text>
        <Text type="secondary">{t('diagfail.timeLabel')}:</Text>
        <Text>{timeText}</Text>
      </Space>
      <Space size={4} wrap>
        <Button type="link" size="small" icon={<LinkOutlined />} onClick={onViewLogs}>
          {t('diagfail.viewLogs')}
        </Button>
        <Button type="link" size="small" icon={<FieldTimeOutlined />} onClick={onViewTimeline}>
          {t('diagfail.viewTimeline')}
        </Button>
        <Button type="link" size="small" icon={<AppstoreOutlined />} onClick={onOpenTask}>
          {t('diagfail.openTask')}
        </Button>
        {canRetrigger && (
          <Button type="link" size="small" icon={<RedoOutlined />} loading={retriggering} onClick={onRetrigger}>
            {t('diagfail.retrigger')}
          </Button>
        )}
      </Space>
      <div data-testid="diagfail-ai-section" style={{ marginTop: 8 }}>
        {aiAnalysis ? (
          <>
            <Text strong>{t('diagfail.aiTitle.colon')}</Text>
            <Text
              data-testid="diagfail-ai-text"
              style={{ display: 'block', whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginTop: 4, maxHeight: 160, overflow: 'auto' }}
            >
              {aiAnalysis}
            </Text>
            <Button type="link" size="small" icon={<FieldTimeOutlined />} onClick={onViewTimeline} style={{ paddingInline: 0 }}>
              {t('diagfail.aiView')}
            </Button>
          </>
        ) : (
          <Space size={8} wrap>
            <Text strong>{t('diagfail.aiTitle.colon')}</Text>
            <Text type="secondary">{t('diagfail.aiEmpty')} {t('diagfail.aiHint')}</Text>
            {canAnalyze && (
              <Button size="small" icon={<RobotOutlined />} loading={analyzing} onClick={onAnalyze}>
                {t('diagfail.aiGenerate')}
              </Button>
            )}
          </Space>
        )}
      </div>
    </Card>
  );
}

export default function ExecutionDetailPage() {
  const { t } = useTranslation();
  // F-15（DEEP_REVIEW 0ef3bbe）：语义色/边框走 antd token，暗色主题自适应。
  const { token: antdToken } = theme.useToken();
  const statusMap = STATUS_MAP(t);
  const { taskId, execId } = useParams<{ taskId: string; execId: string }>();
  const nav = useNavigate();
  const [retrying, setRetrying] = useState(false);
  // P1-26：重新触发确认 Modal 可见性
  const [retriggerOpen, setRetriggerOpen] = useState(false);
  // 技术债 A 组（2026-10-01）·按原版本重放：Modal 内复选框状态——勾选后
  // trigger 携带 { version: 原执行的 taskVersion 数字 }，后端按该版本快照
  // 派发本次执行（任务当前配置不受影响）。
  const [replayPinned, setReplayPinned] = useState(false);
  const [killing, setKilling] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const analyzeInFlightRef = useRef(false);
  // REFACTOR-EXEC-03：SSE 生命周期由 ExecutionLogSection 上报（页头「实时更新」
  // 徽标与断流告警条的消费端在页头，DOM 位置无法随日志子系统迁移）。
  const [streamStatus, setStreamStatus] = useState({ streaming: false, disconnected: false });
  const handleStreamStatusChange = useCallback((s: { streaming: boolean; disconnected: boolean }) => {
    setStreamStatus((prev) => (prev.streaming === s.streaming && prev.disconnected === s.disconnected ? prev : s));
  }, []);
  // 断流告警「重新连接」：递增键 → 日志子系统重建 SSE（内部自行复位断流标记）
  const [reconnectKey, setReconnectKey] = useState(0);

  // UI-05: Tab 记忆走 searchParams（?tab=），与 ApplicationDetailPage 同款；
  // 页面自身路由无 hash 语义冲突，选实现稳的 searchParams 方案。
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = normalizeTabKey(searchParams.get('tab'));

  // FEAT-17: 主执行数据换 useExecutionDetail（queryKey 带 taskId+execId，
  // 等价 refreshDeps）；refresh 语义保留给 SSE done/断流轮询兜底调用方。
  const { data, refetch: refresh, isLoading: loading, error } = useExecutionDetail(taskId, execId);
  const queryClient = useQueryClient();
  const isLive = data?.status === 'running' || data?.status === 'pending';

  // ===== UI-05: 重试链数据（CORE-02 语义原样迁移，Card 移入「重试链」Tab）=====
  // FEAT-17: 两个 Query 由 React Query 管理，切页/卸载共享 AbortSignal 取消底层请求。
  const { taskData, siblings, retryPanelLoadError, retryPanelRetry } = useRetryPanelData(taskId, useTaskDetail, useExecutionRetryChain); // R169：次查询 error 此前无人解构

  const retryChain: RetryChainLink[] = useMemo(
    () => (data ? buildRetryChain(siblings, { id: data.id, retryCount: data.retryCount ?? 0 }) : []),
    [siblings, data],
  );
  const pendingRetry = useMemo(() => nextPendingRetryAt(retryChain), [retryChain]);
  const taskMaxRetry = taskData?.maxRetry ?? 0;

  // ===== OBS-04: 分析报告 / 时间线 =====
  // 一次性拉取 report 端点（execution 行 + DB 时间戳映射的 timeline +
  // execution_reports 当日聚合行；缺行 report=null 属正常态，面板内降级）。
  // Query 在路由切换/卸载时将 signal 传到底层 axios。
  const {
    data: reportPayload,
    isLoading: reportLoading,
    error: reportErr,
    refetch: refreshReport,
  } = useExecutionReport(taskId, execId);
  const reportError = reportErr ? getErrMsg(reportErr, t('execDetail.reportLoadFail')) : null;
  // F-17（DEEP_REVIEW 0ef3bbe）：修复挂载即双发 report。useExecutionReport 的
  // useQuery 已在挂载时首取一次；旧 effect 在 deps 里无条件 refreshReport()，
  // mount 即再发一废请求。现用 ref 跳过首帧（prevStatus 初始 undefined），
  // 仅在执行状态真正变化时重拉 report（running→success 等）。
  const prevReportStatusRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const status = data?.status;
    if (prevReportStatusRef.current === undefined) {
      prevReportStatusRef.current = status;
      return;
    }
    if (prevReportStatusRef.current !== status) {
      prevReportStatusRef.current = status;
      void refreshReport();
    }
  }, [data?.status, refreshReport]);

  const handleKill = async () => {
    setKilling(true);
    try {
      await tasksApi.killExecution(taskId!, execId!);
      message.success(t('execDetail.killed'));
      refresh();
      // NETOPT-C P2-4: kill 是终态写——只 refetch 本行的话，跳回 /executions
      // 该行仍显示 running（详情页无 SSE 消费者）。与 ExecutionsPage 对齐，
      // 双面失效（executions.all + metrics.all）。
      await invalidateExecutionData(queryClient);
    } catch (err: unknown) {
      showApiError(err, t('execDetail.killFail'));
    } finally {
      setKilling(false);
    }
  };

  // P1-26（UX-AUDIT-2026-09-21）：「重新触发」此前静默丢弃本次执行参数
  // （trigger(taskId!) 不传第二参 params），且成功后立刻 nav() 离开现场。
  // 现：① 携带本次执行的 params 重跑；② 触发前 Modal 告知参数差异；③ 不再自动导航。
  // 技术债 A 组（2026-10-01）：新增「按原版本重放」——勾选时 trigger 带上
  // 原执行的 taskVersion（"v3" → 3），后端钉定该版本快照派发。
  const openRetrigger = () => {
    setReplayPinned(false); // 每次打开确认框回到默认（不钉定），防上一次勾选残留
    setRetriggerOpen(true);
  };
  // 原执行版本号（taskVersion 形如 "v3"；解析不出有效正整数则不提供钉定）。
  const retriggerPinnedVersion = (() => {
    const raw = data?.taskVersion?.replace(/^v/i, '');
    const n = raw != null && raw !== '' ? Number.parseInt(raw, 10) : Number.NaN;
    return Number.isInteger(n) && n >= 1 ? n : null;
  })();
  const doRetrigger = async () => {
    setRetrying(true);
    try {
      // 不钉定时保持旧两参调用形态（「不传 version 行为完全不变」落到调用
      // 契约本身，既有两参断言用例不因尾部 undefined 而破）。
      if (replayPinned && retriggerPinnedVersion != null) {
        await tasksApi.trigger(taskId!, data?.params ?? undefined, retriggerPinnedVersion);
      } else {
        await tasksApi.trigger(taskId!, data?.params ?? undefined);
      }
      message.success(t('execDetail.retriggered'));
      setRetriggerOpen(false);
    } catch (err: unknown) {
      showApiError(err, t('execDetail.triggerFail'));
    } finally {
      setRetrying(false);
    }
  };

  // P1-26：本次执行参数 vs 任务当前默认参数，供 Modal 内展示差异。
  const retriggerThisParams = data?.params && Object.keys(data.params).length > 0 ? data.params : null;
  const retriggerDefaultParams = taskData?.params && Object.keys(taskData.params).length > 0 ? taskData.params : null;
  const retriggerParamsDiffer = retriggerThisParams != null
    && JSON.stringify(retriggerThisParams) !== JSON.stringify(retriggerDefaultParams ?? {});

  if (loading && !data) {
    // UI-08：首屏骨架屏替代裸 Spin（仅此加载区块；Tab 结构与业务 JSX 不动）
    return <PageSkeleton variant="table" rows={6} style={{ padding: 24 }} />;
  }

  // U7: 请求失败 ≠ 记录不存在——给出错误态与重试，而非全 '-' 空壳
  if (!data && error) {
    return (
      <Result
        status="error"
        title={t('execDetail.loadErrorTitle')}
        subTitle={getErrMsg(error, t('execDetail.loadErrorDesc'))}
        extra={
          <Space>
            <Button onClick={() => nav(`/tasks/${taskId}`)}>{t('execDetail.backToTask')}</Button>
            <Button type="primary" icon={<SyncOutlined />} onClick={() => void refresh()}>{t('execDetail.retry')}</Button>
          </Space>
        }
      />
    );
  }

  const status = statusMap[data?.status || ''] || { color: 'default', label: data?.status };

  /** UI-05: Tab 切换写回 ?tab=（非法值 normalize 已兜底） */
  const handleTabChange = (key: string) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('tab', normalizeTabKey(key));
      return next;
    }, { replace: true });
  };

  // FAILDIAG-01: 终态失败类统一在页首给「是什么 / 为什么 / 下一步」。
  // failureReason 为裸 token 时保留完整码，标签仍走既有截断策略，避免吞掉可搜索信息。
  const showDiagnosis = FAILURE_CARD_STATUSES.includes(data?.status as string);
  const diagnosisErrorCode = data?.failureReason?.trim()
    || (data?.status === 'cancelled' ? 'cancelled' : 'unknown');
  const diagnosisCategoryLabel = data?.failureReason
    ? failureReasonLabel(data.failureReason, t)
    : status.label;
  const diagnosisReasonText = FAILURE_REASON_T_KEYS[diagnosisErrorCode] || diagnosisErrorCode === 'cancelled'
    ? failureReasonExplanation(diagnosisErrorCode, t)
    : `${failureReasonExplanation(diagnosisErrorCode, t)}（${diagnosisErrorCode}）`;
  const diagnosisActionText = failureRunbookAction(
    data?.failureReason,
    t,
    data?.status,
    data?.synthetic,
  ).action;
  const diagnosisTimeText = formatDateTime(data?.endTime ?? data?.startTime ?? data?.createdAt);
  const canAnalyze = ['failed', 'timeout'].includes(data?.status as string);

  /** AI 根因入口：页头按钮与诊断区块共用同一动作，避免两处各自发请求。 */
  const handleAnalyze = async () => {
    if (analyzeInFlightRef.current) return;
    analyzeInFlightRef.current = true;
    setAnalyzing(true);
    try {
      const analysis = await tasksApi.analyzeExecution(taskId!, execId!);
      // UX-AUDIT：后端 analyze 走「永不抛错」封装，空串结果照常 200 返回——
      // 此前无条件 success 会把「没产出报告」谎报成「分析完成」。
      if (hasAiAnalysis(analysis)) message.success(t('execDetail.aiAnalyzeDone'));
      else message.warning(t('aiAnalysis.notReady'));
      refresh(); handleTabChange('report');
    } catch (err: unknown) {
      showApiError(err, t('execDetail.aiAnalyzeFail'));
    } finally {
      setAnalyzing(false);
      analyzeInFlightRef.current = false;
    }
  };

  return (
    // UI-09：页面根类承载窄屏工具类作用域（面包屑收缩/工具条换行见 index.css）
    <div className="ui09-exec-detail">
      {/* UI-03：页头标准化（面包屑/返回/状态标签/操作按钮迁入 PageHeader；
          终止/重新触发/AI 分析/刷新原样保留于 extra，语义不变） */}
      <PageHeader
        title={
          <Space size={8} align="center">
            <span className="ui09-pageheader-description" title={data?.taskName}>{data?.taskName || t('execDetail.title')}</span>
            <Tag color={status.color} style={{ fontSize: 14, padding: '2px 10px' }}>{status.label}</Tag>
          </Space>
        }
        description={data?.startTime ? `#${execId?.slice(0, 8)} · ${data.startTime}` : `#${execId?.slice(0, 8)}`}
        breadcrumb={[
          { title: t('execDetail.breadcrumb.executions'), to: '/executions' },
          // UI-09：超长不可断任务名（构建号/英文长名）会撑破面包屑（li
          // min-width:auto 不收缩），窄屏由 .ui09-crumb-ellipsis 收敛为省略号
          { title: <span className="ui09-crumb-ellipsis" title={data?.taskName}>{data?.taskName || t('execDetail.breadcrumb.taskFallback')}</span> },
          { title: t('execDetail.title') },
        ]}
        extra={
          <>
            <Button icon={<ArrowLeftOutlined />} onClick={() => nav(`/tasks/${taskId}`)}>{t('execDetail.backToTask')}</Button>
            {data?.status === 'running' && !streamStatus.disconnected && (
              <Badge status="processing" text={<Text type="secondary">{t('execDetail.liveUpdating')}</Text>} />
            )}
            {(isLive || data?.status === 'waiting') && (
              // KILL-WAITING：waiting（互斥排队）也是打开态——后端
              // OPEN_EXECUTION_STATUSES（execution-terminal.ts, MUTEX-01）允许
              // 把排队中的执行人工终态化；前端补上按钮，排队不再只能干等。
              <Popconfirm
                title={t('execDetail.killConfirmTitle')}
                description={
                  data?.status === 'waiting'
                    ? t('execDetail.killConfirmDescWaiting')
                    : t('execDetail.killConfirmDesc')
                }
                onConfirm={handleKill}
                okText={t('execDetail.killAction')} okButtonProps={{ danger: true }}
              >
                <Button icon={<StopOutlined />} danger loading={killing}>
                  {t('execDetail.killButton')}
                </Button>
              </Popconfirm>
            )}
            {RETRIGGERABLE_STATUSES.includes(data?.status as string) && (
              // RETRIGGER-TERMINAL：超时/被终止的执行同样是"任务没跑成"，
              // 重新触发按钮此前只对 failed 显示——用户在 timeout/killed 详情页
              // 找不到重跑入口（只能回任务页手动触发）。
              <Button icon={<RedoOutlined />} type="primary" loading={retrying} onClick={openRetrigger}>
                {t('execDetail.retrigger')}
              </Button>
            )}
            {canAnalyze && (
              <Button
                icon={<RobotOutlined />}
                loading={analyzing}
                onClick={() => void handleAnalyze()}
              >
                {t('execDetail.aiAnalyze')}
              </Button>
            )}
            <Button icon={<SyncOutlined />} onClick={() => void refresh()} loading={loading}>{t('execDetail.refresh')}</Button>
          </>
        }
      />

      {streamStatus.disconnected && isLive && (
        <Alert
          type="warning"
          showIcon
          title={t('execDetail.streamDisconnected')}
          style={{ marginBottom: 16 }}
          action={
            <Button
              size="small"
              icon={<SyncOutlined />}
              onClick={() => { setReconnectKey((k) => k + 1); refresh(); }}
            >
              {t('execDetail.reconnect')}
            </Button>
          }
        />
      )}

      {/* KILL-WAITING：排队原因文案补「可终止」提示——waiting 执行只会显示
          互斥排队徽标，用户不知道能主动终止。信息卡上方常驻一条说明。 */}
      {data?.status === 'waiting' && (
        <Alert
          type="warning"
          showIcon
          title={t('execDetail.waitingNotice')}
          style={{ marginBottom: 16 }}
        />
      )}

      {/* FAILDIAG-01: 页首诊断区——失败终态一眼看到分类、原因、下一步与 AI 根因。 */}
      {showDiagnosis && (
        <FailureDiagnosisCard
          taskId={taskId!}
          execId={execId!}
          statusLabel={String(status.label ?? diagnosisErrorCode)}
          errorCode={diagnosisErrorCode}
          categoryLabel={diagnosisCategoryLabel || diagnosisErrorCode}
          reasonText={diagnosisReasonText}
          actionText={diagnosisActionText}
          timeText={diagnosisTimeText}
          aiAnalysis={data?.aiAnalysis}
          canAnalyze={canAnalyze}
          analyzing={analyzing}
          canRetrigger={RETRIGGERABLE_STATUSES.includes(data?.status as string)}
          retriggering={retrying}
          onAnalyze={() => void handleAnalyze()}
          onViewLogs={() => handleTabChange('logs')}
          onViewTimeline={() => handleTabChange('report')}
          onOpenTask={() => nav(`/tasks/${taskId}`)}
          onRetrigger={openRetrigger}
        />
      )}

      {/* UI-05: 信息卡保留 Tab 外顶部——执行状态/耗时/执行器常驻视野
          （REFACTOR-EXEC-01：展示逻辑在 ExecutionInfoCard，本页只传数据） */}
      <ExecutionInfoCard taskId={taskId!} data={data} />

      {/* UI-05: Tab 化信息架构——日志（默认）/时间线·报告/重试链/参数与产物 */}
      <Tabs
        activeKey={activeTab}
        onChange={handleTabChange}
        data-testid="execution-detail-tabs"
        items={[
          {
            key: 'logs',
            label: <span data-testid="tab-label-logs">{t('execDetail.tab.logs')}</span>,
            // REFACTOR-EXEC-03：日志子系统（SSE 流/级别过滤/完整日志/窗口化渲染/
            // 失败定位卡片）整体在 ExecutionLogSection，本页只传接缝 props。
            children: (
              <ExecutionLogSection
                taskId={taskId!}
                execId={execId!}
                data={data}
                refresh={refresh}
                isLive={isLive}
                onStreamStatusChange={handleStreamStatusChange}
                reconnectKey={reconnectKey}
                runbookText={taskData?.runbook || null}
                statusLabel={status.label}
                onRetrigger={openRetrigger}
                retriggering={retrying}
                onJumpToReport={() => handleTabChange('report')}
              />
            ),
          },
          {
            key: 'report',
            label: <span data-testid="tab-label-report"><FieldTimeOutlined /> {t('execDetail.tab.report')}</span>,
            children: (
              <>
                {data?.aiAnalysis && (
                  <Card
                    title={t('execDetail.report.aiAnalysisTitle')}
                    style={{ borderColor: antdToken.colorPrimary, marginBottom: 16 }}
                    styles={{ header: { background: `linear-gradient(90deg, ${antdToken.colorPrimaryBg}, ${antdToken.colorPrimaryBgHover})`, color: antdToken.colorPrimary } }}
                  >
                    <Text style={{ whiteSpace: 'pre-wrap', fontSize: 14, lineHeight: 1.8 }}>
                      {data.aiAnalysis}
                    </Text>
                  </Card>
                )}
                {/* OBS-04: 分析报告 / 时间线——核心逻辑在独立组件 ExecutionReportPanel
                    （时间线映射/AI 分析段/当日报告段），本页仅做一次数据拉取与
                    最小挂载（原页尾纵向堆叠整体迁入本 Tab）。 */}
                <ExecutionReportPanel
                  payload={reportPayload}
                  loadError={reportError}
                  loading={reportLoading}
                  chainLength={retryChain.length}
                  onShowRetry={() => handleTabChange('retry')}
                />
              </>
            ),
          },
          {
            key: 'retry',
            label: <span data-testid="tab-label-retry">{t('execDetail.tab.retry')}</span>,
            // REFACTOR-EXEC-02：重试链展示面板（构建逻辑仍在 pages/retry-chain.ts）
            children: (
              <ExecutionRetryChain
                taskId={taskId!}
                data={data}
                taskMaxRetry={taskMaxRetry}
                retryChain={retryChain}
                pendingRetry={pendingRetry}
                loadError={retryPanelLoadError} onRetry={retryPanelRetry}
              />
            ),
          },
          {
            key: 'context',
            label: <span data-testid="tab-label-context"><AppstoreOutlined /> {t('execDetail.tab.context')}</span>,
            children: (
              <>
                <ExecutionContextParams
                  params={taskData?.params}
                  loadError={retryPanelLoadError}
                  onRetry={retryPanelRetry}
                  runbook={taskData?.runbook ?? null}
                />
                {/* FEAT-05 UI 半场（003）：产物列表组件单点接入——
                    空清单整段不渲染（组件内 return null），故外层不包空态。 */}
                <Card title={t('execDetail.context.artifactsTitle')}>
                  <ArtifactsList execId={execId!} />
                </Card>
              </>
            ),
          },
        ]}
      />

      {/* P1-26：重新触发确认 Modal——展示本次执行参数（即将沿用）与任务默认参数的差异 */}
      <Modal
        title={t('execDetail.retriggerConfirm.title')}
        open={retriggerOpen}
        onCancel={() => setRetriggerOpen(false)}
        onOk={doRetrigger}
        confirmLoading={retrying}
        okText={t('execDetail.retriggerConfirm.ok')}
      >
        <div style={{ marginBottom: 12 }}>{t('execDetail.retriggerConfirm.body')}</div>
        {/* RETRIGGER-TERMINAL：重跑永远执行任务的「当前版本」，不是原执行的
            版本快照——超时/killed 后先改了代码再重跑的场景里，这是用户最容易
            误判的点（以为重跑的还是原来那份代码）。原执行版本取执行行的
            taskVersion（派发时刻任务 currentVersion 快照）。技术债 A 组
            （2026-10-01）：现提供「按原版本重放」显式选项——默认仍执行当前
            版本，勾选复选框才钉定原版本快照（后端按快照覆盖派发载荷，
            versionDiffers 提示随之隐藏避免自相矛盾）。 */}
        {(taskData?.currentVersion || data?.taskVersion) && (
          <div style={{ marginBottom: 12 }}>
            <Text strong>
              {replayPinned && retriggerPinnedVersion != null
                ? t('execDetail.retriggerConfirm.versionPinned', {
                    version: `v${retriggerPinnedVersion}`,
                  })
                : t('execDetail.retriggerConfirm.version', {
                    current: taskData?.currentVersion ?? '—',
                    executed: data?.taskVersion ?? '—',
                  })}
            </Text>
            {taskData?.currentVersion &&
              data?.taskVersion &&
              taskData.currentVersion !== data.taskVersion &&
              !replayPinned && (
                <Alert
                  type="info"
                  showIcon
                  title={t('execDetail.retriggerConfirm.versionDiffers')}
                  style={{ marginTop: 8 }}
                />
              )}
          </div>
        )}
        {/* 技术债 A 组（2026-10-01）·按原版本重放：原执行 taskVersion 可解析
            为版本号时提供钉定选项；老数据无 taskVersion 不渲染，行为与旧版
            完全一致。 */}
        {retriggerPinnedVersion != null && (
          <div style={{ marginBottom: 12 }}>
            <Checkbox
              data-testid="retrigger-replay-pinned"
              checked={replayPinned}
              onChange={(e) => setReplayPinned(e.target.checked)}
            >
              {t('execDetail.retriggerConfirm.replayPinned', {
                version: `v${retriggerPinnedVersion}`,
              })}
            </Checkbox>
            {replayPinned && (
              <Alert
                type="info"
                showIcon
                title={t('execDetail.retriggerConfirm.replayPinnedActive', {
                  version: `v${retriggerPinnedVersion}`,
                })}
                style={{ marginTop: 8 }}
              />
            )}
          </div>
        )}
        {retriggerThisParams ? (
          <>
            <Text strong>{t('execDetail.retriggerConfirm.thisParams')}</Text>
            <pre
              style={{
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                padding: 8,
                borderRadius: 6,
                fontSize: 12,
                background: 'var(--log-bg)',
                color: 'var(--log-text)',
                fontFamily: 'var(--font-mono)',
                margin: '8px 0',
              }}
            >
              {Object.entries(retriggerThisParams).map(([k, v]) => `${k} = ${String(v)}`).join('\n')}
            </pre>
            {retriggerParamsDiffer && (
              <Alert
                type="warning"
                showIcon
                title={t('execDetail.retriggerConfirm.differs')}
                style={{ marginTop: 8 }}
              />
            )}
          </>
        ) : (
          <Text type="secondary">{t('execDetail.retriggerConfirm.noParams')}</Text>
        )}
      </Modal>
    </div>
  );
}
