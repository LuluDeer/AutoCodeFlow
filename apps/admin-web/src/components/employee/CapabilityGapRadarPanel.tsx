import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  Button,
  Card,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Progress,
  Segmented,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  BulbOutlined,
  CheckCircleOutlined,
  ExperimentOutlined,
  FileAddOutlined,
  RadarChartOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  fetchCapabilityGapRadar,
  promoteCraftMemoryToSop,
} from '../../api/capabilityGapRadar';
import LoadingState from '../LoadingState';
import StateError from '../StateError';
import { showApiError } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  formatConfidencePct,
  formatFailRatePct,
  healthScoreTone,
  type CapabilityGapItem,
  type CapabilityGapRadarPanelProps,
  type CapabilityGapRadarReport,
  type GapCategory,
  type GapRadarWindow,
  type GapSeverity,
  type MemoryPromotionCandidate,
  type PromoteMemoryResult,
} from './capabilityGapTypes';

const { Text, Paragraph } = Typography;
type SeverityFilter = 'all' | GapSeverity;

const COPY = {
  zh: {
    title: '能力缺口雷达与技能沉淀',
    subtitle: '聚合工具摩擦 / 审批阻断 / 高延迟信号识别 P0/P1/P2 缺口并支持高复用记忆沉淀为草稿 SOP',
    window7d: '近 7 天',
    window14d: '近 14 天',
    window30d: '近 30 天',
    refreshBtn: '刷新',
    updatedAtLabel: '分析时间',
    healthScoreTitle: '能力健康评分',
    healthGood: '健康稳定',
    healthWarn: '存在缺口',
    healthDanger: '急需治理',
    gapTotalLabel: '检出缺口总数',
    p0Label: 'P0 严重缺口',
    p1Label: 'P1 高频缺口',
    p2Label: 'P2 观察项',
    gapsHeading: '能力缺口诊断卡片',
    filterAll: '全部',
    categoryLabels: {
      tool_friction: '工具摩擦',
      approval_friction: '审批阻断',
      error_bottleneck: '高错瓶颈',
      latency_bottleneck: '高延迟瓶颈',
    } as Record<GapCategory, string>,
    failuresChip: (n: number) => `异常 ${groupDigits(n)} 次`,
    callsChip: (n: number) => `总调用 ${groupDigits(n)}`,
    p95Chip: (ms: number) => `P95 ${groupDigits(ms)}ms`,
    remediationLabel: '可执行修复建议',
    suggestedCapLabel: '推荐绑定能力',
    lastSeenLabel: '最近出现',
    emptyGaps: '当前统计窗口内未发现能力缺口',
    craftHeading: 'Craft-to-Skill 记忆沉淀工作台',
    craftSubtitle: '高复用角色记忆可先干跑预览草稿 SOP 再受控写入草稿库',
    colMemory: '高复用经验记忆',
    colReuse: '复用 / 置信度',
    colMeta: '范围 / 分类',
    colUpdatedAt: '最近更新',
    colActions: '沉淀操作',
    previewSopBtn: '干跑预览 SOP',
    createSopBtn: '生成草稿 SOP',
    promotedTag: (slug: string) => `已沉淀 ${slug}`,
    readOnlyTip: '当前账号仅具备只读权限',
    emptyCraft: '暂无达到沉淀阈值的高复用员工记忆',
    createConfirmTitle: '确认生成草稿 SOP',
    createConfirmDesc: '仅创建 draft 态 SOP 供审核发布 - 不会直接上线生效',
    confirmOk: '确认生成',
    cancelBtn: '取消',
    previewModalTitle: 'SOP 草稿干跑预览',
    fieldSopTitle: 'SOP 草稿标题',
    fieldSopSlug: '生成 Slug',
    capabilitiesLabel: '推断能力清单',
    markdownHeading: '草稿 Markdown 预览',
    closeBtn: '关闭',
    previewFail: '获取 SOP 干跑预览失败',
    createFail: '生成草稿 SOP 失败',
    createSuccess: (slug: string) => `已生成草稿 SOP (${slug})`,
  },
  en: {
    title: 'Capability Gap Radar & Craft-to-Skill',
    subtitle: 'Aggregate tool/approval friction and bottlenecks into P0/P1/P2 gaps and promote high-reuse memories to draft SOPs',
    window7d: '7d',
    window14d: '14d',
    window30d: '30d',
    refreshBtn: 'Refresh',
    updatedAtLabel: 'Analyzed',
    healthScoreTitle: 'Health Score',
    healthGood: 'Healthy',
    healthWarn: 'Attention Needed',
    healthDanger: 'Critical Gaps',
    gapTotalLabel: 'Detected Gaps',
    p0Label: 'P0 Critical',
    p1Label: 'P1 High',
    p2Label: 'P2 Medium',
    gapsHeading: 'Detected Capability Gaps',
    filterAll: 'All',
    categoryLabels: {
      tool_friction: 'Tool Friction',
      approval_friction: 'Approval Friction',
      error_bottleneck: 'Error Bottleneck',
      latency_bottleneck: 'Latency Bottleneck',
    } as Record<GapCategory, string>,
    failuresChip: (n: number) => `${groupDigits(n)} failures`,
    callsChip: (n: number) => `${groupDigits(n)} calls`,
    p95Chip: (ms: number) => `P95 ${groupDigits(ms)}ms`,
    remediationLabel: 'Actionable Remediation',
    suggestedCapLabel: 'Suggested Capability',
    lastSeenLabel: 'Last seen',
    emptyGaps: 'No capability gaps detected in this time window',
    craftHeading: 'Craft-to-Skill Promotion',
    craftSubtitle: 'Dry-run preview a draft SOP from high-reuse employee memories before creating a draft SOP',
    colMemory: 'High-Reuse Memory',
    colReuse: 'Reuse / Confidence',
    colMeta: 'Scope / Kind',
    colUpdatedAt: 'Updated At',
    colActions: 'Actions',
    previewSopBtn: 'Preview SOP Draft',
    createSopBtn: 'Create Draft SOP',
    promotedTag: (slug: string) => `Promoted ${slug}`,
    readOnlyTip: 'Read-only access for current user',
    emptyCraft: 'No high-reuse memories ready for SOP promotion',
    createConfirmTitle: 'Create Draft SOP',
    createConfirmDesc: 'Stages a draft SOP for review - never publishes automatically',
    confirmOk: 'Create Draft',
    cancelBtn: 'Cancel',
    previewModalTitle: 'Dry-Run SOP Draft Preview',
    fieldSopTitle: 'Draft SOP Title',
    fieldSopSlug: 'Generated Slug',
    capabilitiesLabel: 'Inferred Capabilities',
    markdownHeading: 'Draft Markdown Preview',
    closeBtn: 'Close',
    previewFail: 'Failed to preview SOP draft',
    createFail: 'Failed to create draft SOP',
    createSuccess: (slug: string) => `Draft SOP created (${slug})`,
  },
} as const;

type RadarCopy = (typeof COPY)['zh'] | (typeof COPY)['en'];

const METRIC_TILE_STYLE: CSSProperties = {
  background: 'var(--acf-color-surface)',
  border: '1px solid var(--acf-color-border)',
  borderRadius: 'var(--acf-radius-md)',
  padding: '12px 14px',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
};

function severityTokens(severity: GapSeverity) {
  if (severity === 'p0') {
    return {
      border: 'var(--acf-color-danger-border)',
      text: 'var(--acf-color-danger-text)',
      tagColor: 'error' as const,
      label: 'P0',
    };
  }
  if (severity === 'p1') {
    return {
      border: 'var(--acf-color-warning-border)',
      text: 'var(--acf-color-warning-text)',
      tagColor: 'warning' as const,
      label: 'P1',
    };
  }
  return {
    border: 'var(--acf-color-info-border)',
    text: 'var(--acf-color-info-text)',
    tagColor: 'processing' as const,
    label: 'P2',
  };
}

function GapCard({ gap, copy }: { gap: CapabilityGapItem; copy: RadarCopy }) {
  const tone = severityTokens(gap.severity);
  const failPct = formatFailRatePct(gap.failRate);
  return (
    <div
      data-testid={`capability-gap-card-${gap.id}`}
      style={{
        background: 'var(--acf-color-surface)',
        border: `1px solid ${tone.border}`,
        borderLeft: `4px solid ${tone.text}`,
        borderRadius: 'var(--acf-radius-md)',
        padding: 14,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
        <Space size={6} wrap>
          <Tag color={tone.tagColor}>{tone.label}</Tag>
          <Tag>{copy.categoryLabels[gap.category]}</Tag>
          <Tag style={{ fontFamily: 'var(--acf-font-family-mono)' }}>{gap.toolName}</Tag>
        </Space>
        <Space size={4} wrap>
          <Tag color={tone.tagColor}>{copy.failuresChip(gap.count)}</Tag>
          {gap.totalCalls > 0 && <Tag>{copy.callsChip(gap.totalCalls)}</Tag>}
          {failPct && <Tag color={tone.tagColor}>{failPct}</Tag>}
          {gap.p95Ms != null && <Tag>{copy.p95Chip(gap.p95Ms)}</Tag>}
        </Space>
      </div>

      {gap.sampleError && (
        <Paragraph
          type="secondary"
          style={{
            marginBottom: 0,
            fontSize: 'var(--acf-font-xs)',
            fontFamily: 'var(--acf-font-family-mono)',
          }}
          ellipsis={{ rows: 2, expandable: true }}
        >
          {gap.sampleError}
        </Paragraph>
      )}

      <div
        style={{
          background: 'var(--acf-color-surface-raised)',
          border: '1px solid var(--acf-color-border)',
          borderRadius: 'var(--acf-radius-sm)',
          padding: '8px 10px',
        }}
      >
        <Space size={6}>
          <BulbOutlined style={{ color: 'var(--acf-color-warning)' }} />
          <Text strong style={{ fontSize: 'var(--acf-font-xs)' }}>
            {copy.remediationLabel}
          </Text>
          {gap.recommendation.suggestedCapabilityKey && (
            <Tag color="blue" style={{ fontFamily: 'var(--acf-font-family-mono)' }}>
              {`${copy.suggestedCapLabel} ${gap.recommendation.suggestedCapabilityKey}`}
            </Tag>
          )}
        </Space>
        <div style={{ marginTop: 4 }}>
          <Text style={{ fontSize: 'var(--acf-font-sm)' }}>
            {gap.recommendation.summary || gap.recommendation.action}
          </Text>
        </div>
      </div>

      {gap.lastSeenAt && (
        <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
          {`${copy.lastSeenLabel} · ${formatDateTime(gap.lastSeenAt)}`}
        </Text>
      )}
    </div>
  );
}

function RadarHealthStrip({
  report,
  copy,
}: {
  report: CapabilityGapRadarReport;
  copy: RadarCopy;
}) {
  const scoreTone = healthScoreTone(report.healthScore);
  const ringStroke =
    scoreTone === 'success'
      ? 'var(--acf-color-success)'
      : scoreTone === 'warning'
        ? 'var(--acf-color-warning)'
        : 'var(--acf-color-danger)';

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(220px, 270px) repeat(auto-fit, minmax(145px, 1fr))',
        gap: 12,
      }}
      data-testid="gap-radar-health-strip"
    >
      <div
        style={{
          ...METRIC_TILE_STYLE,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 14,
        }}
        data-testid="gap-radar-health-score"
      >
        <Progress
          type="circle"
          percent={report.healthScore}
          size={66}
          strokeColor={ringStroke}
          format={(p) => `${p ?? 0}`}
        />
        <div>
          <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)', display: 'block' }}>
            {copy.healthScoreTitle}
          </Text>
          <Tag color={scoreTone === 'danger' ? 'error' : scoreTone} style={{ marginTop: 4 }}>
            {scoreTone === 'success'
              ? copy.healthGood
              : scoreTone === 'warning'
                ? copy.healthWarn
                : copy.healthDanger}
          </Tag>
          <div style={{ marginTop: 4 }}>
            <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
              {`${copy.updatedAtLabel} · ${formatDateTime(report.generatedAt)}`}
            </Text>
          </div>
        </div>
      </div>

      <div style={METRIC_TILE_STYLE}>
        <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
          {copy.p0Label}
        </Text>
        <Text strong style={{ fontSize: 'var(--acf-font-xl)', color: 'var(--acf-color-danger-text)' }}>
          {groupDigits(report.p0Count)}
        </Text>
      </div>

      <div style={METRIC_TILE_STYLE}>
        <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
          {copy.p1Label}
        </Text>
        <Text strong style={{ fontSize: 'var(--acf-font-xl)', color: 'var(--acf-color-warning-text)' }}>
          {groupDigits(report.p1Count)}
        </Text>
      </div>

      <div style={METRIC_TILE_STYLE}>
        <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
          {copy.p2Label}
        </Text>
        <Text strong style={{ fontSize: 'var(--acf-font-xl)', color: 'var(--acf-color-info-text)' }}>
          {groupDigits(report.p2Count)}
        </Text>
      </div>

      <div style={METRIC_TILE_STYLE}>
        <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
          {copy.gapTotalLabel}
        </Text>
        <Text strong style={{ fontSize: 'var(--acf-font-xl)' }}>
          {groupDigits(report.gapCount)}
        </Text>
      </div>
    </div>
  );
}

function SopPreviewModal({
  preview,
  copy,
  canManage,
  creating,
  onClose,
  onConfirmCreate,
}: {
  preview: PromoteMemoryResult | null;
  copy: RadarCopy;
  canManage: boolean;
  creating: boolean;
  onClose: () => void;
  onConfirmCreate: (title: string) => Promise<void>;
}) {
  const [title, setTitle] = useState('');

  useEffect(() => {
    if (!preview) return;
    setTitle(preview.title);
  }, [preview]);

  return (
    <Modal
      open={Boolean(preview)}
      title={copy.previewModalTitle}
      width={680}
      destroyOnHidden
      onCancel={onClose}
      footer={
        <Space>
          <Button onClick={onClose}>{copy.closeBtn}</Button>
          {preview && !preview.created && (
            <Tooltip title={!canManage ? copy.readOnlyTip : undefined}>
              <Button
                type="primary"
                icon={<FileAddOutlined />}
                disabled={!canManage}
                loading={creating}
                data-testid="craft-modal-create-sop-btn"
                onClick={() => void onConfirmCreate(title.trim() || preview.title)}
              >
                {copy.createSopBtn}
              </Button>
            </Tooltip>
          )}
        </Space>
      }
    >
      {preview && (
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <Text strong>{copy.fieldSopTitle}</Text>
              <Input
                style={{ marginTop: 6 }}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                aria-label={copy.fieldSopTitle}
                maxLength={160}
              />
            </div>
            <div>
              <Text strong>{copy.fieldSopSlug}</Text>
              <div style={{ marginTop: 10 }}>
                <Text code>{preview.slug}</Text>
              </div>
            </div>
          </div>
          {preview.frontMatter.capabilities.length > 0 && (
            <div>
              <Text strong style={{ display: 'block', marginBottom: 6 }}>
                {copy.capabilitiesLabel}
              </Text>
              <Space size={6} wrap>
                {preview.frontMatter.capabilities.map((cap) => (
                  <Tag key={cap} style={{ fontFamily: 'var(--acf-font-family-mono)' }}>
                    {cap}
                  </Tag>
                ))}
              </Space>
            </div>
          )}
          <div>
            <Text strong>{copy.markdownHeading}</Text>
            <pre
              data-testid="craft-sop-markdown-preview"
              style={{
                marginTop: 6,
                padding: 12,
                borderRadius: 'var(--acf-radius-sm)',
                background: 'var(--acf-color-surface-raised)',
                border: '1px solid var(--acf-color-border)',
                color: 'var(--acf-color-text)',
                fontFamily: 'var(--acf-font-family-mono)',
                fontSize: 'var(--acf-font-xs)',
                maxHeight: 260,
                overflow: 'auto',
                whiteSpace: 'pre-wrap',
              }}
            >
              {preview.markdown}
            </pre>
          </div>
        </Space>
      )}
    </Modal>
  );
}

function buildCraftColumns(
  copy: RadarCopy,
  canManage: boolean,
  previewingId: string | null,
  creatingId: string | null,
  promotedSlugs: Record<string, string>,
  onPreview: (row: MemoryPromotionCandidate) => void,
  onCreate: (memoryId: string, title: string) => void,
): ColumnsType<MemoryPromotionCandidate> {
  return [
    {
      title: copy.colMemory,
      key: 'memory',
      render: (_val, row) => (
        <div>
          <Text strong style={{ display: 'block' }}>{row.suggestedTitle}</Text>
          <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>{row.excerpt}</Text>
        </div>
      ),
    },
    {
      title: copy.colReuse,
      key: 'reuse',
      width: 150,
      render: (_val, row) => (
        <Space size={4} wrap>
          <Tag color="blue">{`${groupDigits(row.accessCount)}x`}</Tag>
          <Tag>{formatConfidencePct(row.confidenceScore)}</Tag>
        </Space>
      ),
    },
    {
      title: copy.colMeta,
      key: 'meta',
      width: 170,
      render: (_val, row) => {
        const promotedSlug = promotedSlugs[row.memoryId];
        return promotedSlug ? (
          <Tag icon={<CheckCircleOutlined />} color="success">{copy.promotedTag(promotedSlug)}</Tag>
        ) : (
          <Space size={4} wrap>
            <Tag>{row.scope}</Tag>
            <Tag color="processing">{row.kind}</Tag>
          </Space>
        );
      },
    },
    {
      title: copy.colUpdatedAt,
      dataIndex: 'updatedAt',
      key: 'updatedAt',
      width: 165,
      render: (val: string) => (
        <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>{formatDateTime(val)}</Text>
      ),
    },
    {
      title: copy.colActions,
      key: 'actions',
      width: 265,
      render: (_val, row) => {
        const alreadyPromoted = Boolean(promotedSlugs[row.memoryId]);
        return (
          <Space size={6} wrap>
            <Tooltip title={!canManage ? copy.readOnlyTip : undefined}>
              <Button size="small" icon={<ExperimentOutlined />} disabled={!canManage} loading={previewingId === row.memoryId} data-testid={`craft-preview-btn-${row.memoryId}`} onClick={() => onPreview(row)}>
                {copy.previewSopBtn}
              </Button>
            </Tooltip>
            <Tooltip title={!canManage ? copy.readOnlyTip : undefined}>
              <Popconfirm
                title={copy.createConfirmTitle}
                description={copy.createConfirmDesc}
                okText={copy.confirmOk}
                cancelText={copy.cancelBtn}
                disabled={!canManage || alreadyPromoted}
                onConfirm={() => onCreate(row.memoryId, row.suggestedTitle)}
              >
                <Button size="small" type="primary" icon={<FileAddOutlined />} disabled={!canManage || alreadyPromoted} loading={creatingId === row.memoryId} data-testid={`craft-create-btn-${row.memoryId}`}>
                  {copy.createSopBtn}
                </Button>
              </Popconfirm>
            </Tooltip>
          </Space>
        );
      },
    },
  ];
}

export function CapabilityGapRadarPanel({
  employeeId,
  canManage = true,
  onSopCreated,
}: CapabilityGapRadarPanelProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;
  const raceGuard = useRaceGuard();

  const [windowKey, setWindowKey] = useState<GapRadarWindow>('14d');
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('all');
  const [reloadTick, setReloadTick] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [report, setReport] = useState<CapabilityGapRadarReport | null>(null);

  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [creatingId, setCreatingId] = useState<string | null>(null);
  const [previewDraft, setPreviewDraft] = useState<PromoteMemoryResult | null>(null);
  const [promotedSlugs, setPromotedSlugs] = useState<Record<string, string>>({});

  const triggerReload = useCallback(() => setReloadTick((v) => v + 1), []);

  useEffect(() => {
    const seq = raceGuard.next();
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    fetchCapabilityGapRadar(employeeId, windowKey, controller.signal)
      .then((res) => {
        if (!raceGuard.isLatest(seq)) return;
        setReport(res);
      })
      .catch((err: unknown) => {
        if (!raceGuard.isLatest(seq) || controller.signal.aborted) return;
        setLoadError(err);
      })
      .finally(() => {
        if (raceGuard.isLatest(seq)) setLoading(false);
      });
    return () => controller.abort();
  }, [employeeId, windowKey, reloadTick, raceGuard]);

  const handlePreviewSop = async (candidate: MemoryPromotionCandidate) => {
    if (!canManage) return;
    setPreviewingId(candidate.memoryId);
    try {
      const res = await promoteCraftMemoryToSop(employeeId, {
        memoryId: candidate.memoryId,
        targetKind: 'sop_draft',
        title: candidate.suggestedTitle,
        dryRun: true,
      });
      setPreviewDraft(res);
    } catch (err: unknown) {
      showApiError(err, copy.previewFail);
    } finally {
      setPreviewingId(null);
    }
  };

  const handleCreateSop = async (memoryId: string, title: string) => {
    if (!canManage) return;
    setCreatingId(memoryId);
    try {
      const res = await promoteCraftMemoryToSop(employeeId, {
        memoryId,
        targetKind: 'sop_draft',
        title,
        dryRun: false,
      });
      message.success(copy.createSuccess(res.slug));
      setPreviewDraft(null);
      setPromotedSlugs((prev) => ({ ...prev, [memoryId]: res.slug }));
      onSopCreated?.(res);
    } catch (err: unknown) {
      showApiError(err, copy.createFail);
    } finally {
      setCreatingId(null);
    }
  };

  const filteredGaps = useMemo(() => {
    const list = report?.gaps ?? [];
    return severityFilter === 'all' ? list : list.filter((g) => g.severity === severityFilter);
  }, [report, severityFilter]);

  const craftColumns = useMemo(
    () =>
      buildCraftColumns(
        copy,
        canManage,
        previewingId,
        creatingId,
        promotedSlugs,
        (row) => { void handlePreviewSop(row); },
        (memoryId, title) => { void handleCreateSop(memoryId, title); },
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [copy, canManage, previewingId, creatingId, promotedSlugs, employeeId],
  );

  return (
    <Space
      orientation="vertical"
      size={16}
      style={{ width: '100%' }}
      data-testid="capability-gap-radar-panel"
    >
      <Card variant="outlined">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <div>
            <Space size={8}>
              <RadarChartOutlined style={{ color: 'var(--acf-color-primary)' }} />
              <Text strong style={{ fontSize: 'var(--acf-font-lg)' }}>
                {copy.title}
              </Text>
            </Space>
            <div>
              <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                {copy.subtitle}
              </Text>
            </div>
          </div>

          <Space wrap>
            <Segmented
              value={windowKey}
              onChange={(val) => setWindowKey(val as GapRadarWindow)}
              data-testid="gap-radar-window-selector"
              options={[
                { label: copy.window7d, value: '7d' },
                { label: copy.window14d, value: '14d' },
                { label: copy.window30d, value: '30d' },
              ]}
            />
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={triggerReload}
              aria-label={copy.refreshBtn}
            >
              {copy.refreshBtn}
            </Button>
          </Space>
        </div>
      </Card>

      {loading && !report ? (
        <LoadingState />
      ) : loadError ? (
        <StateError error={loadError} onRetry={triggerReload} />
      ) : report ? (
        <>
          <RadarHealthStrip report={report} copy={copy} />

          <Card
            variant="outlined"
            title={copy.gapsHeading}
            extra={
              <Segmented
                size="small"
                value={severityFilter}
                onChange={(val) => setSeverityFilter(val as SeverityFilter)}
                options={[
                  { label: copy.filterAll, value: 'all' },
                  { label: 'P0', value: 'p0' },
                  { label: 'P1', value: 'p1' },
                  { label: 'P2', value: 'p2' },
                ]}
              />
            }
          >
            {filteredGaps.length === 0 ? (
              <Empty description={copy.emptyGaps} />
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
                  gap: 12,
                }}
              >
                {filteredGaps.map((gap) => (
                  <GapCard key={gap.id} gap={gap} copy={copy} />
                ))}
              </div>
            )}
          </Card>

          <Card
            variant="outlined"
            title={copy.craftHeading}
            extra={
              <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                {copy.craftSubtitle}
              </Text>
            }
          >
            <Table
              rowKey="memoryId"
              size="small"
              columns={craftColumns}
              dataSource={report.promotionCandidates}
              pagination={{ pageSize: 8, hideOnSinglePage: true }}
              scroll={{ x: 820 }}
              locale={{ emptyText: <Empty description={copy.emptyCraft} /> }}
            />
          </Card>
        </>
      ) : null}

      <SopPreviewModal
        preview={previewDraft}
        copy={copy}
        canManage={canManage}
        creating={Boolean(previewDraft && creatingId === previewDraft.memoryId)}
        onClose={() => setPreviewDraft(null)}
        onConfirmCreate={(title) =>
          previewDraft ? handleCreateSop(previewDraft.memoryId, title) : Promise.resolve()
        }
      />
    </Space>
  );
}

export default CapabilityGapRadarPanel;
