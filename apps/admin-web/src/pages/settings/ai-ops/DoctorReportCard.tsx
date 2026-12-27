// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1162 > 900、DoctorReportCard@L351 函数体 874 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Card,
  Checkbox,
  Col,
  Collapse,
  Modal,
  Row,
  Skeleton,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  ApiOutlined,
  BranchesOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  CloseCircleOutlined,
  ClusterOutlined,
  CodeOutlined,
  CopyOutlined,
  DollarOutlined,
  ExclamationCircleOutlined,
  FileMarkdownOutlined,
  IdcardOutlined,
  KeyOutlined,
  LockOutlined,
  MedicineBoxOutlined,
  PlayCircleOutlined,
  QuestionCircleOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  ToolOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import {
  DOCTOR_CHECK_IDS,
  doctorApi,
  type DoctorCheckId,
  type DoctorCheckItem,
  type DoctorReport,
  type DoctorState,
} from '../../../api/doctor';
import StateError from '../../../components/StateError';
import { selectResolvedTheme, useThemeStore } from '../../../theme/store';
import {
  DARK_TOKENS,
  FONT_STACKS,
  LIGHT_TOKENS,
  SEMANTIC_COLORS,
  SEMANTIC_TEXT,
} from '../../../theme/tokens';
import { copyText } from '../../../utils/clipboard';
import { showApiError } from '../../../utils/error';
import { formatDateTime, formatDuration } from '../../../utils/timeFormat';
import { message } from '../../../utils/toast';

export interface DoctorReportCardProps {
  /** 组件挂载后是否自动执行一次零消耗全量体检（默认 true）。 */
  autoRun?: boolean;
  /** 每次体检完成后的可选回调。 */
  onReportChange?: (report: DoctorReport) => void;
}

const COPY = {
  zh: {
    cardTitle: '控制面全栈体检（Doctor）',
    cardSubtitle:
      '覆盖基础设施、AI Key 池、路由与单价、用户凭据、MCP Server 与静态加密主密钥的只读诊断，输出脱敏配置指纹与工单摘要。',
    zeroTokenBadge: '零 Token 消耗 · 纯只读',
    zeroTokenTooltip:
      '绝对只读：仅执行只读查询与内存态健康读取；零写库、零状态变更、零远端 LLM/MCP 探测、零 Token 消耗。',
    runNow: '立即体检',
    runSelected: (n: number) => `复检已选 (${n}/${DOCTOR_CHECK_IDS.length})`,
    runFull: '全量体检',
    selectAtLeastOneTip: '请至少勾选 1 个检查项',
    copyMarkdown: '复制脱敏工单报告 (Markdown)',
    copiedMarkdown: '已复制工单报告',
    previewMarkdown: '预览 Markdown',
    markdownModalTitle: '脱敏工单体检报告（Markdown）',
    markdownModalHint:
      '该报告已彻底脱敏（不含密钥、密码、原始凭据或完整敏感 URL），可直接粘贴至工单或巡检群。',
    close: '关闭',
    fingerprintLabel: '配置指纹',
    fingerprintTooltip:
      '基于脱敏配置快照计算的稳定 SHA-256（前 16 位十六进制），用于跨环境比对配置漂移，绝不含密钥。',
    copyFingerprintTip: '复制配置指纹',
    copiedFingerprintToast: '配置指纹已复制',
    copiedMarkdownToast: '脱敏 Markdown 工单报告已复制',
    copiedMetricsToast: '检查项指标 JSON 已复制',
    copyFailedToast: '复制失败，请手动选中复制',
    lastRunAt: '最近体检',
    totalDuration: '总耗时',
    scopedRunTag: (done: number, total: number) => `局部复检 · ${done}/${total} 项`,
    fullRunTag: (total: number) => `全量体检 · ${total}/${total} 项`,
    idleHeading: '尚未执行体检',
    idleDesc: '点击右侧「立即体检」发起一次零消耗只读全栈诊断。',
    runningBanner: '正在执行控制面只读体检…',
    scopeTitle: '诊断项范围',
    selectAll: (selected: number, total: number) => `全选 (${selected}/${total})`,
    selectIssuesOnly: (count: number) => `仅勾选异常/告警 (${count})`,
    expandAllMetrics: '展开全部指标',
    collapseAllMetrics: '收起全部指标',
    recheckSingleTip: '单独复检此项（零消耗）',
    remediationLabel: '修复建议',
    metricsLabel: (keysCount: number) => `详细指标 JSON（${keysCount} 字段）`,
    copyMetricsJson: '复制 JSON',
    cachedSnapshotTag: '上次快照',
    cachedSnapshotTip: '本次仅执行了局部复检，此卡片保留上一次体检快照。',
    pendingStateTag: '待体检',
    notExecutedHint: '此检查项尚未纳入体检，可勾选后执行或点击右上角刷新按钮单独复检。',
    errorTitle: '控制面体检请求失败',
    states: {
      ok: '正常',
      warn: '告警',
      problem: '异常',
      unknown: '未知',
    } as Record<DoctorState, string>,
    overallHeadings: {
      ok: '控制面状态健康',
      warn: '检测到告警项，建议关注',
      problem: '发现异常项，需及时处置',
      unknown: '部分检查状态未知',
    } as Record<DoctorState, string>,
    checks: {
      infra: {
        title: '基础设施健康',
        desc: 'DB / Redis / 队列 / 执行器 / 调度器 / 磁盘 / 内存',
      },
      key_pools: {
        title: 'AI Key 池状态',
        desc: '多 Key 池可用性与冷却分布',
      },
      route_coverage: {
        title: '路由与别名覆盖',
        desc: 'Provider / 别名链 / 默认用途路由校验',
      },
      pricing_coverage: {
        title: '模型单价覆盖',
        desc: '近 7 天活跃模型与 model_prices 核对',
      },
      credentials: {
        title: '用户凭据健康',
        desc: '刷新失败与 7 天临期凭据统计',
      },
      mcp: {
        title: 'MCP Server 状态',
        desc: '已启用外部 MCP 连通性与认证状态',
      },
      encryption: {
        title: '静态加密主密钥',
        desc: 'SEC_SECRETS_KEY 格式与加密模式校验',
      },
    } as Record<DoctorCheckId, { title: string; desc: string }>,
  },
  en: {
    cardTitle: 'Control Plane Doctor',
    cardSubtitle:
      'Read-only diagnostics covering infrastructure, AI key pools, route & pricing coverage, credentials, MCP servers, and encryption key with redacted config fingerprint and ticket summary.',
    zeroTokenBadge: 'Zero-Token · Read-Only',
    zeroTokenTooltip:
      'Strictly read-only: performs SELECT queries and in-memory health reads only. Zero DB writes, zero state mutations, zero remote LLM/MCP probes, zero token cost.',
    runNow: 'Run Doctor',
    runSelected: (n: number) => `Re-check Selected (${n}/${DOCTOR_CHECK_IDS.length})`,
    runFull: 'Full Check',
    selectAtLeastOneTip: 'Select at least 1 check to run',
    copyMarkdown: 'Copy Sanitized Report (Markdown)',
    copiedMarkdown: 'Report Copied',
    previewMarkdown: 'Preview Markdown',
    markdownModalTitle: 'Sanitized Ticket Report (Markdown)',
    markdownModalHint:
      'Fully redacted (no secrets, passwords, raw credentials, or sensitive URLs) — ready to paste into incident tickets or ops channels.',
    close: 'Close',
    fingerprintLabel: 'Config Fingerprint',
    fingerprintTooltip:
      'Stable 16-hex SHA-256 fingerprint of the redacted control-plane snapshot for cross-environment drift comparison. Never contains secrets.',
    copyFingerprintTip: 'Copy config fingerprint',
    copiedFingerprintToast: 'Config fingerprint copied',
    copiedMarkdownToast: 'Sanitized Markdown report copied',
    copiedMetricsToast: 'Metrics JSON copied',
    copyFailedToast: 'Copy failed — please select and copy manually',
    lastRunAt: 'Generated',
    totalDuration: 'Duration',
    scopedRunTag: (done: number, total: number) => `Scoped · ${done}/${total}`,
    fullRunTag: (total: number) => `Full · ${total}/${total}`,
    idleHeading: 'Doctor Not Run Yet',
    idleDesc: 'Click "Run Doctor" to run a zero-cost read-only diagnostic scan.',
    runningBanner: 'Running read-only control plane diagnostics…',
    scopeTitle: 'Check Scope',
    selectAll: (selected: number, total: number) => `Select All (${selected}/${total})`,
    selectIssuesOnly: (count: number) => `Issues Only (${count})`,
    expandAllMetrics: 'Expand All Metrics',
    collapseAllMetrics: 'Collapse All Metrics',
    recheckSingleTip: 'Re-check this item only (zero-token)',
    remediationLabel: 'Remediation',
    metricsLabel: (keysCount: number) => `Detailed metrics JSON (${keysCount} keys)`,
    copyMetricsJson: 'Copy JSON',
    cachedSnapshotTag: 'Cached snapshot',
    cachedSnapshotTip:
      'Latest run was scoped to other items; this card shows the previous diagnostic snapshot.',
    pendingStateTag: 'Pending',
    notExecutedHint:
      'Not executed yet. Check this item and run diagnostics, or click the refresh icon to check it individually.',
    errorTitle: 'Control Plane Doctor Request Failed',
    states: {
      ok: 'OK',
      warn: 'Warn',
      problem: 'Problem',
      unknown: 'Unknown',
    } as Record<DoctorState, string>,
    overallHeadings: {
      ok: 'Control Plane Healthy',
      warn: 'Warnings Detected',
      problem: 'Problems Detected — Action Required',
      unknown: 'Some Checks Returned Unknown',
    } as Record<DoctorState, string>,
    checks: {
      infra: {
        title: 'Infrastructure Health',
        desc: 'DB / Redis / Queue / Executors / Scheduler / Disk / Memory',
      },
      key_pools: {
        title: 'AI Key Pools',
        desc: 'Multi-key availability & cooldown distribution',
      },
      route_coverage: {
        title: 'Route & Alias Coverage',
        desc: 'Providers, alias chains & default purpose routes',
      },
      pricing_coverage: {
        title: 'Model Pricing Coverage',
        desc: '7-day active models vs model_prices catalog',
      },
      credentials: {
        title: 'User Credentials',
        desc: 'Refresh failures & 7-day expiring credentials',
      },
      mcp: {
        title: 'MCP Servers',
        desc: 'Enabled external MCP connectivity & auth status',
      },
      encryption: {
        title: 'Encryption Master Key',
        desc: 'SEC_SECRETS_KEY format & AES-256-GCM validation',
      },
    } as Record<DoctorCheckId, { title: string; desc: string }>,
  },
} as const;

type CopyPack = (typeof COPY)['zh'] | (typeof COPY)['en'];

const CHECK_ICONS: Record<DoctorCheckId, ReactNode> = {
  infra: <ClusterOutlined />,
  key_pools: <KeyOutlined />,
  route_coverage: <BranchesOutlined />,
  pricing_coverage: <DollarOutlined />,
  credentials: <IdcardOutlined />,
  mcp: <ApiOutlined />,
  encryption: <LockOutlined />,
};

interface StateVisual {
  dotColor: string;
  tagColor: string;
  icon: ReactNode;
  bannerBg: string;
  bannerBorder: string;
  remediationBg: string;
  remediationBorder: string;
  remediationText: (dark: boolean) => string;
}

const STATE_VISUALS: Record<DoctorState, StateVisual> = {
  ok: {
    dotColor: SEMANTIC_COLORS.success,
    tagColor: 'success',
    icon: <CheckCircleOutlined />,
    bannerBg: 'rgba(34, 197, 94, 0.08)',
    bannerBorder: 'rgba(34, 197, 94, 0.30)',
    remediationBg: 'rgba(34, 197, 94, 0.07)',
    remediationBorder: 'rgba(34, 197, 94, 0.24)',
    remediationText: (dark) =>
      dark ? SEMANTIC_TEXT.success.dark : SEMANTIC_TEXT.success.light,
  },
  warn: {
    dotColor: SEMANTIC_COLORS.warning,
    tagColor: 'warning',
    icon: <ExclamationCircleOutlined />,
    bannerBg: 'rgba(245, 158, 11, 0.09)',
    bannerBorder: 'rgba(245, 158, 11, 0.34)',
    remediationBg: 'rgba(245, 158, 11, 0.08)',
    remediationBorder: 'rgba(245, 158, 11, 0.32)',
    remediationText: (dark) =>
      dark ? SEMANTIC_TEXT.warning.dark : SEMANTIC_TEXT.warning.light,
  },
  problem: {
    dotColor: SEMANTIC_COLORS.error,
    tagColor: 'error',
    icon: <CloseCircleOutlined />,
    bannerBg: 'rgba(239, 68, 68, 0.09)',
    bannerBorder: 'rgba(239, 68, 68, 0.35)',
    remediationBg: 'rgba(239, 68, 68, 0.08)',
    remediationBorder: 'rgba(239, 68, 68, 0.32)',
    remediationText: (dark) =>
      dark ? SEMANTIC_TEXT.danger.dark : SEMANTIC_TEXT.danger.light,
  },
  unknown: {
    dotColor: SEMANTIC_COLORS.neutral,
    tagColor: 'default',
    icon: <QuestionCircleOutlined />,
    bannerBg: 'rgba(148, 163, 184, 0.09)',
    bannerBorder: 'rgba(148, 163, 184, 0.32)',
    remediationBg: 'rgba(148, 163, 184, 0.09)',
    remediationBorder: 'rgba(148, 163, 184, 0.30)',
    remediationText: (dark) =>
      dark ? DARK_TOKENS.textSecondary : LIGHT_TOKENS.textSecondary,
  },
};

function formatMetricsJson(metrics: Record<string, unknown>): string {
  try {
    return JSON.stringify(metrics, null, 2);
  } catch {
    return '{}';
  }
}

/**
 * UI-32：控制面零消耗全栈体检（Doctor）自包含面板。
 *
 * 对接 `GET /api/health/doctor?checks=`：
 * - 顶部总览横幅：总体状态灯、零 Token 只读徽标、可复制配置指纹、一键体检与脱敏 Markdown 工单报告；
 * - 7 项诊断子卡片网格：支持单项/多选/全量复检，展示状态色、耗时、脱敏摘要、修复建议与可折叠 metrics JSON。
 */
export default function DoctorReportCard({
  autoRun = true,
  onReportChange,
}: DoctorReportCardProps) {
  const { i18n } = useTranslation();
  const isZh = !(i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy: CopyPack = isZh ? COPY.zh : COPY.en;

  const dark = useThemeStore(selectResolvedTheme) === 'dark';
  const surfaceBg = dark ? DARK_TOKENS.container : LIGHT_TOKENS.container;
  const mutedBg = dark ? DARK_TOKENS.background : LIGHT_TOKENS.muted;
  const borderColor = dark ? DARK_TOKENS.border : LIGHT_TOKENS.border;
  const textSecondary = dark
    ? DARK_TOKENS.textSecondary
    : LIGHT_TOKENS.textSecondary;

  const [report, setReport] = useState<DoctorReport | null>(null);
  const [checkSnapshots, setCheckSnapshots] = useState<
    Partial<Record<DoctorCheckId, DoctorCheckItem>>
  >({});
  const [selectedIds, setSelectedIds] = useState<DoctorCheckId[]>([
    ...DOCTOR_CHECK_IDS,
  ]);
  const [runningIds, setRunningIds] = useState<DoctorCheckId[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [expandedMetricIds, setExpandedMetricIds] = useState<DoctorCheckId[]>(
    [],
  );
  const [markdownPreviewOpen, setMarkdownPreviewOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<'fingerprint' | 'markdown' | null>(
    null,
  );

  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onReportChangeRef = useRef(onReportChange);
  onReportChangeRef.current = onReportChange;

  const flashCopied = useCallback((kind: 'fingerprint' | 'markdown') => {
    setCopiedKey(kind);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopiedKey((curr) => (curr === kind ? null : curr));
    }, 2000);
  }, []);

  const runChecks = useCallback(async (targetIds?: readonly DoctorCheckId[]) => {
    const normalizedTargets: DoctorCheckId[] =
      targetIds && targetIds.length > 0
        ? DOCTOR_CHECK_IDS.filter((id) => targetIds.includes(id))
        : [...DOCTOR_CHECK_IDS];

    if (normalizedTargets.length === 0) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setLoading(true);
    setLoadError(null);
    setRunningIds(normalizedTargets);

    try {
      const result = await doctorApi.run({
        checks:
          normalizedTargets.length === DOCTOR_CHECK_IDS.length
            ? undefined
            : normalizedTargets,
        signal: controller.signal,
      });

      if (seq !== requestSeqRef.current) return;

      setReport(result);
      setCheckSnapshots((prev) => {
        const next: Partial<Record<DoctorCheckId, DoctorCheckItem>> = {
          ...prev,
        };
        for (const item of result.checks) {
          next[item.id] = item;
        }
        return next;
      });
      onReportChangeRef.current?.(result);
    } catch (err) {
      if (isCancel(err) || controller.signal.aborted) return;
      if (seq !== requestSeqRef.current) return;
      setLoadError(err);
      showApiError(err, copy.errorTitle);
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
        setRunningIds([]);
      }
    }
  }, [copy.errorTitle]);

  useEffect(() => {
    if (autoRun) {
      void runChecks(DOCTOR_CHECK_IDS);
    }
    return () => {
      abortRef.current?.abort();
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
    // 仅在挂载或 autoRun 切换为 true 时触发自动首检，避免语言切换重复发请求。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun]);

  const executedSet = useMemo(
    () => new Set<DoctorCheckId>(report?.checksExecuted ?? []),
    [report],
  );
  const runningSet = useMemo(() => new Set<DoctorCheckId>(runningIds), [runningIds]);
  const selectedSet = useMemo(
    () => new Set<DoctorCheckId>(selectedIds),
    [selectedIds],
  );

  const issueCheckIds = useMemo(
    () =>
      DOCTOR_CHECK_IDS.filter((id) => {
        const item = checkSnapshots[id];
        return item != null && item.state !== 'ok';
      }),
    [checkSnapshots],
  );

  const totalDurationMs = useMemo(() => {
    if (!report) return null;
    return report.checks.reduce((sum, item) => sum + (item.durationMs || 0), 0);
  }, [report]);

  const allSelected = selectedIds.length === DOCTOR_CHECK_IDS.length;
  const someSelected =
    selectedIds.length > 0 && selectedIds.length < DOCTOR_CHECK_IDS.length;
  const isScopedReport =
    report != null && report.checksExecuted.length < DOCTOR_CHECK_IDS.length;

  const availableSnapshotIds = useMemo(
    () => DOCTOR_CHECK_IDS.filter((id) => checkSnapshots[id] != null),
    [checkSnapshots],
  );
  const allMetricsExpanded =
    availableSnapshotIds.length > 0 &&
    availableSnapshotIds.every((id) => expandedMetricIds.includes(id));

  const toggleCheckSelection = useCallback((id: DoctorCheckId, checked: boolean) => {
    setSelectedIds((prev) => {
      if (checked) {
        if (prev.includes(id)) return prev;
        return DOCTOR_CHECK_IDS.filter((cid) => cid === id || prev.includes(cid));
      }
      return prev.filter((cid) => cid !== id);
    });
  }, []);

  const toggleAllSelection = useCallback((checked: boolean) => {
    setSelectedIds(checked ? [...DOCTOR_CHECK_IDS] : []);
  }, []);

  const handleSelectIssuesOnly = useCallback(() => {
    if (issueCheckIds.length === 0) return;
    setSelectedIds([...issueCheckIds]);
  }, [issueCheckIds]);

  const handleToggleAllMetrics = useCallback(() => {
    if (allMetricsExpanded) {
      setExpandedMetricIds([]);
    } else {
      setExpandedMetricIds([...availableSnapshotIds]);
    }
  }, [allMetricsExpanded, availableSnapshotIds]);

  const handleRunFull = useCallback(() => {
    setSelectedIds([...DOCTOR_CHECK_IDS]);
    void runChecks(DOCTOR_CHECK_IDS);
  }, [runChecks]);

  const handleCopyFingerprint = useCallback(async () => {
    if (!report?.configFingerprint) return;
    const ok = await copyText(report.configFingerprint);
    if (ok) {
      flashCopied('fingerprint');
      message.success(copy.copiedFingerprintToast);
    } else {
      message.error(copy.copyFailedToast);
    }
  }, [
    copy.copiedFingerprintToast,
    copy.copyFailedToast,
    flashCopied,
    report?.configFingerprint,
  ]);

  const handleCopyMarkdown = useCallback(async () => {
    if (!report?.summaryMarkdown) return;
    const ok = await copyText(report.summaryMarkdown);
    if (ok) {
      flashCopied('markdown');
      message.success(copy.copiedMarkdownToast);
    } else {
      message.error(copy.copyFailedToast);
    }
  }, [
    copy.copiedMarkdownToast,
    copy.copyFailedToast,
    flashCopied,
    report?.summaryMarkdown,
  ]);

  const handleCopyMetrics = useCallback(
    async (e: MouseEvent, item: DoctorCheckItem) => {
      e.stopPropagation();
      const ok = await copyText(formatMetricsJson(item.metrics));
      if (ok) {
        message.success(copy.copiedMetricsToast);
      } else {
        message.error(copy.copyFailedToast);
      }
    },
    [copy.copiedMetricsToast, copy.copyFailedToast],
  );

  const overallVisual = report
    ? STATE_VISUALS[report.overallState]
    : STATE_VISUALS.unknown;

  const isFirstLoading = loading && !report && availableSnapshotIds.length === 0;

  return (
    <Card
      size="small"
      data-testid="doctor-report-card"
      title={
        <Space size={8} wrap>
          <MedicineBoxOutlined style={{ color: SEMANTIC_COLORS.info }} />
          <span>{copy.cardTitle}</span>
          <Tooltip title={copy.zeroTokenTooltip}>
            <Tag
              color="blue"
              icon={<SafetyCertificateOutlined />}
              style={{ marginInlineEnd: 0 }}
            >
              {copy.zeroTokenBadge}
            </Tag>
          </Tooltip>
        </Space>
      }
      extra={
        <Space size={8} wrap>
          {!allSelected && (
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={loading && runningIds.length === DOCTOR_CHECK_IDS.length}
              onClick={handleRunFull}
            >
              {copy.runFull}
            </Button>
          )}
          <Tooltip
            title={selectedIds.length === 0 ? copy.selectAtLeastOneTip : undefined}
          >
            <Button
              type="primary"
              size="small"
              icon={<PlayCircleOutlined />}
              loading={loading}
              disabled={selectedIds.length === 0}
              onClick={() => void runChecks(selectedIds)}
            >
              {allSelected ? copy.runNow : copy.runSelected(selectedIds.length)}
            </Button>
          </Tooltip>
          <Button
            size="small"
            icon={copiedKey === 'markdown' ? <CheckOutlined /> : <CopyOutlined />}
            disabled={!report?.summaryMarkdown}
            onClick={() => void handleCopyMarkdown()}
          >
            {copiedKey === 'markdown' ? copy.copiedMarkdown : copy.copyMarkdown}
          </Button>
          {report?.summaryMarkdown && (
            <Tooltip title={copy.previewMarkdown}>
              <Button
                size="small"
                icon={<FileMarkdownOutlined />}
                aria-label={copy.previewMarkdown}
                onClick={() => setMarkdownPreviewOpen(true)}
              />
            </Tooltip>
          )}
        </Space>
      }
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
          {copy.cardSubtitle}
        </Typography.Paragraph>

        {/* 顶部总览横幅 */}
        <div
          data-testid="doctor-overview-banner"
          style={{
            borderRadius: 10,
            border: `1px solid ${overallVisual.bannerBorder}`,
            background: overallVisual.bannerBg,
            padding: '14px 16px',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <Space size={12} align="start" wrap>
            <span
              aria-hidden="true"
              style={{
                width: 14,
                height: 14,
                borderRadius: '50%',
                marginTop: 5,
                flexShrink: 0,
                backgroundColor: overallVisual.dotColor,
                boxShadow: `0 0 0 4px ${overallVisual.bannerBorder}`,
                display: 'inline-block',
              }}
            />
            <Space orientation="vertical" size={4}>
              <Space size={8} wrap align="center">
                <Typography.Text strong style={{ fontSize: 15 }}>
                  {loading && !report
                    ? copy.runningBanner
                    : report
                      ? copy.overallHeadings[report.overallState]
                      : copy.idleHeading}
                </Typography.Text>
                {report && (
                  <Tag
                    color={overallVisual.tagColor}
                    icon={overallVisual.icon}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {copy.states[report.overallState]}
                  </Tag>
                )}
                {report && (
                  <Tag
                    color={isScopedReport ? 'processing' : 'default'}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {isScopedReport
                      ? copy.scopedRunTag(
                          report.checksExecuted.length,
                          DOCTOR_CHECK_IDS.length,
                        )
                      : copy.fullRunTag(DOCTOR_CHECK_IDS.length)}
                  </Tag>
                )}
              </Space>

              {report ? (
                <Space size={[8, 4]} wrap style={{ fontSize: 12 }}>
                  <Tag
                    color={report.counts.problem > 0 ? 'error' : 'default'}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {copy.states.problem}: {report.counts.problem}
                  </Tag>
                  <Tag
                    color={report.counts.warn > 0 ? 'warning' : 'default'}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {copy.states.warn}: {report.counts.warn}
                  </Tag>
                  <Tag
                    color="default"
                    style={{
                      marginInlineEnd: 0,
                      opacity: report.counts.unknown > 0 ? 1 : 0.65,
                    }}
                  >
                    {copy.states.unknown}: {report.counts.unknown}
                  </Tag>
                  <Tag
                    color={report.counts.ok > 0 ? 'success' : 'default'}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {copy.states.ok}: {report.counts.ok}
                  </Tag>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.lastRunAt}: {formatDateTime(report.generatedAt)}
                  </Typography.Text>
                  {totalDurationMs != null && (
                    <Typography.Text
                      type="secondary"
                      style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}
                    >
                      {copy.totalDuration}: {formatDuration(totalDurationMs)}
                    </Typography.Text>
                  )}
                </Space>
              ) : (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.idleDesc}
                </Typography.Text>
              )}
            </Space>
          </Space>

          {/* 配置指纹复制芯片 */}
          {report?.configFingerprint && (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 10px',
                borderRadius: 8,
                background: surfaceBg,
                border: `1px solid ${borderColor}`,
              }}
            >
              <Tooltip title={copy.fingerprintTooltip}>
                <Typography.Text
                  type="secondary"
                  style={{ fontSize: 12, cursor: 'help' }}
                >
                  {copy.fingerprintLabel}
                </Typography.Text>
              </Tooltip>
              <Typography.Text
                strong
                data-testid="doctor-config-fingerprint"
                style={{
                  fontFamily: FONT_STACKS.mono,
                  fontSize: 12,
                  letterSpacing: '0.02em',
                }}
              >
                {report.configFingerprint}
              </Typography.Text>
              <Tooltip title={copy.copyFingerprintTip}>
                <Button
                  type="text"
                  size="small"
                  aria-label={copy.copyFingerprintTip}
                  icon={
                    copiedKey === 'fingerprint' ? (
                      <CheckOutlined style={{ color: SEMANTIC_COLORS.success }} />
                    ) : (
                      <CopyOutlined />
                    )
                  }
                  onClick={() => void handleCopyFingerprint()}
                />
              </Tooltip>
            </div>
          )}
        </div>

        {/* 失败内联态（不吞掉已有快照，同时给出重试 + 复制错误） */}
        {loadError != null && (
          <StateError
            error={loadError}
            title={copy.errorTitle}
            onRetry={() => void runChecks(selectedIds)}
          />
        )}

        {/* 检查范围勾选与快捷操作栏 */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '8px 12px',
            borderRadius: 8,
            background: mutedBg,
            border: `1px solid ${borderColor}`,
          }}
        >
          <Space size={12} wrap>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {copy.scopeTitle}
            </Typography.Text>
            <Checkbox
              indeterminate={someSelected}
              checked={allSelected}
              onChange={(e) => toggleAllSelection(e.target.checked)}
            >
              {copy.selectAll(selectedIds.length, DOCTOR_CHECK_IDS.length)}
            </Checkbox>
            <Button
              size="small"
              disabled={issueCheckIds.length === 0}
              onClick={handleSelectIssuesOnly}
            >
              {copy.selectIssuesOnly(issueCheckIds.length)}
            </Button>
          </Space>

          <Button
            size="small"
            type="text"
            icon={<CodeOutlined />}
            disabled={availableSnapshotIds.length === 0}
            onClick={handleToggleAllMetrics}
          >
            {allMetricsExpanded
              ? copy.collapseAllMetrics
              : copy.expandAllMetrics}
          </Button>
        </div>

        {/* 7 项诊断子卡片网格 */}
        {isFirstLoading ? (
          <Row gutter={[12, 12]}>
            {DOCTOR_CHECK_IDS.map((id) => (
              <Col key={id} xs={24} lg={12} xxl={8}>
                <Card size="small" styles={{ body: { padding: 14 } }}>
                  <Skeleton active paragraph={{ rows: 2 }} title={{ width: '55%' }} />
                </Card>
              </Col>
            ))}
          </Row>
        ) : (
          <Row gutter={[12, 12]}>
            {DOCTOR_CHECK_IDS.map((id) => {
              const item = checkSnapshots[id];
              const meta = copy.checks[id];
              const isSelected = selectedSet.has(id);
              const isCheckingThis = runningSet.has(id);
              const isCachedFromPriorRun =
                item != null && report != null && !executedSet.has(id);
              const visual = item ? STATE_VISUALS[item.state] : null;
              const accentColor = visual ? visual.dotColor : borderColor;
              const metricKeys = item ? Object.keys(item.metrics ?? {}) : [];
              const displayTitle = meta.title;
              const isMetricsOpen = expandedMetricIds.includes(id);

              return (
                <Col key={id} xs={24} lg={12} xxl={8}>
                  <Card
                    size="small"
                    data-testid={`doctor-check-card-${id}`}
                    style={{
                      height: '100%',
                      borderLeft: `4px solid ${accentColor}`,
                      opacity: isCachedFromPriorRun ? 0.86 : 1,
                    }}
                    styles={{
                      body: {
                        padding: 14,
                        height: '100%',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                      },
                    }}
                  >
                    {/* 子卡片头部：勾选框 + 图标标题 + 状态徽标 + 耗时 + 单项复检 */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <Space size={8} align="start" style={{ minWidth: 0, flex: 1 }}>
                        <Checkbox
                          checked={isSelected}
                          aria-label={displayTitle}
                          onChange={(e) =>
                            toggleCheckSelection(id, e.target.checked)
                          }
                          style={{ marginTop: 2 }}
                        />
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <Space size={6} wrap align="center">
                            <span style={{ color: visual?.dotColor ?? textSecondary }}>
                              {CHECK_ICONS[id]}
                            </span>
                            <Typography.Text strong style={{ fontSize: 13 }}>
                              {displayTitle}
                            </Typography.Text>
                          </Space>
                          <div style={{ marginTop: 2 }}>
                            <Space size={6} wrap align="center">
                              <Typography.Text
                                code
                                style={{
                                  fontFamily: FONT_STACKS.mono,
                                  fontSize: 11,
                                  margin: 0,
                                }}
                              >
                                {id}
                              </Typography.Text>
                              <Typography.Text
                                type="secondary"
                                style={{ fontSize: 11 }}
                              >
                                {meta.desc}
                              </Typography.Text>
                            </Space>
                          </div>
                        </div>
                      </Space>

                      <Space size={4} align="center" style={{ flexShrink: 0 }}>
                        {item ? (
                          <Tag
                            color={visual?.tagColor}
                            icon={visual?.icon}
                            style={{ marginInlineEnd: 0 }}
                          >
                            {copy.states[item.state]}
                          </Tag>
                        ) : (
                          <Tag style={{ marginInlineEnd: 0 }}>
                            {copy.pendingStateTag}
                          </Tag>
                        )}
                        {item && (
                          <Typography.Text
                            type="secondary"
                            style={{
                              fontFamily: FONT_STACKS.mono,
                              fontSize: 11,
                              minWidth: 36,
                              textAlign: 'right',
                            }}
                          >
                            {formatDuration(item.durationMs)}
                          </Typography.Text>
                        )}
                        <Tooltip title={copy.recheckSingleTip}>
                          <Button
                            type="text"
                            size="small"
                            aria-label={`${copy.recheckSingleTip}: ${id}`}
                            icon={<ReloadOutlined />}
                            loading={isCheckingThis}
                            disabled={loading && !isCheckingThis}
                            onClick={() => void runChecks([id])}
                          />
                        </Tooltip>
                      </Space>
                    </div>

                    {/* 子卡片正文：摘要 + 缓存提示 + 修复建议 */}
                    <div style={{ flex: 1 }}>
                      {isCheckingThis && !item ? (
                        <div style={{ padding: '8px 0' }}>
                          <Spin size="small" />
                        </div>
                      ) : item ? (
                        <Space
                          orientation="vertical"
                          size={8}
                          style={{ width: '100%' }}
                        >
                          {isCachedFromPriorRun && (
                            <Tooltip title={copy.cachedSnapshotTip}>
                              <Tag
                                style={{
                                  marginInlineEnd: 0,
                                  fontSize: 11,
                                  cursor: 'help',
                                }}
                              >
                                {copy.cachedSnapshotTag}
                              </Tag>
                            </Tooltip>
                          )}

                          <Typography.Text
                            style={{
                              fontSize: 13,
                              lineHeight: 1.55,
                              wordBreak: 'break-word',
                            }}
                          >
                            {item.summary}
                          </Typography.Text>

                          {item.remediation && visual && (
                            <div
                              data-testid={`doctor-remediation-${id}`}
                              style={{
                                borderRadius: 6,
                                padding: '8px 10px',
                                background: visual.remediationBg,
                                border: `1px solid ${visual.remediationBorder}`,
                                fontSize: 12,
                                lineHeight: 1.55,
                              }}
                            >
                              <Typography.Text
                                strong
                                style={{
                                  color: visual.remediationText(dark),
                                  fontSize: 12,
                                  marginRight: 6,
                                }}
                              >
                                <ToolOutlined style={{ marginRight: 4 }} />
                                {copy.remediationLabel}
                                {isZh ? '：' : ': '}
                              </Typography.Text>
                              <Typography.Text
                                style={{
                                  fontSize: 12,
                                  wordBreak: 'break-word',
                                }}
                              >
                                {item.remediation}
                              </Typography.Text>
                            </div>
                          )}
                        </Space>
                      ) : (
                        <Typography.Text
                          type="secondary"
                          style={{ fontSize: 12 }}
                        >
                          {copy.notExecutedHint}
                        </Typography.Text>
                      )}
                    </div>

                    {/* 折叠查看详细 metrics JSON */}
                    {item && (
                      <div
                        style={{
                          borderTop: `1px solid ${borderColor}`,
                          paddingTop: 6,
                        }}
                      >
                        <Collapse
                          size="small"
                          ghost
                          activeKey={isMetricsOpen ? ['metrics'] : []}
                          onChange={(keys) => {
                            const opened = Array.isArray(keys)
                              ? keys.includes('metrics')
                              : keys === 'metrics';
                            setExpandedMetricIds((prev) =>
                              opened
                                ? prev.includes(id)
                                  ? prev
                                  : [...prev, id]
                                : prev.filter((k) => k !== id),
                            );
                          }}
                          items={[
                            {
                              key: 'metrics',
                              label: (
                                <Space size={6}>
                                  <CodeOutlined style={{ color: textSecondary }} />
                                  <Typography.Text
                                    type="secondary"
                                    style={{ fontSize: 12 }}
                                  >
                                    {copy.metricsLabel(metricKeys.length)}
                                  </Typography.Text>
                                </Space>
                              ),
                              extra: (
                                <Button
                                  type="text"
                                  size="small"
                                  icon={<CopyOutlined />}
                                  style={{ fontSize: 11, height: 22 }}
                                  onClick={(e) => void handleCopyMetrics(e, item)}
                                >
                                  {copy.copyMetricsJson}
                                </Button>
                              ),
                              children: (
                                <pre
                                  data-testid={`doctor-metrics-${id}`}
                                  style={{
                                    margin: 0,
                                    padding: '10px 12px',
                                    borderRadius: 6,
                                    background: mutedBg,
                                    border: `1px solid ${borderColor}`,
                                    fontFamily: FONT_STACKS.mono,
                                    fontSize: 11.5,
                                    lineHeight: 1.5,
                                    maxHeight: 240,
                                    overflow: 'auto',
                                    whiteSpace: 'pre-wrap',
                                    wordBreak: 'break-word',
                                  }}
                                >
                                  {formatMetricsJson(item.metrics)}
                                </pre>
                              ),
                            },
                          ]}
                        />
                      </div>
                    )}
                  </Card>
                </Col>
              );
            })}
          </Row>
        )}
      </Space>

      {/* 脱敏 Markdown 工单报告预览弹窗 */}
      <Modal
        open={markdownPreviewOpen}
        title={copy.markdownModalTitle}
        width={760}
        onCancel={() => setMarkdownPreviewOpen(false)}
        footer={
          <Space>
            <Button onClick={() => setMarkdownPreviewOpen(false)}>
              {copy.close}
            </Button>
            <Button
              type="primary"
              icon={
                copiedKey === 'markdown' ? <CheckOutlined /> : <CopyOutlined />
              }
              disabled={!report?.summaryMarkdown}
              onClick={() => void handleCopyMarkdown()}
            >
              {copiedKey === 'markdown' ? copy.copiedMarkdown : copy.copyMarkdown}
            </Button>
          </Space>
        }
      >
        <Space orientation="vertical" size="small" style={{ width: '100%' }}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {copy.markdownModalHint}
          </Typography.Text>
          <pre
            style={{
              margin: 0,
              padding: '12px 14px',
              borderRadius: 8,
              background: mutedBg,
              border: `1px solid ${borderColor}`,
              fontFamily: FONT_STACKS.mono,
              fontSize: 12,
              lineHeight: 1.55,
              maxHeight: 420,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {report?.summaryMarkdown ?? ''}
          </pre>
        </Space>
      </Modal>
    </Card>
  );
}
