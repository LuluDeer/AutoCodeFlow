import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  Alert, Button, Card, Empty, Input, InputNumber, Modal, Segmented,
  Select, Slider, Space, Switch, Table, Tag, Tooltip, Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckCircleOutlined, ExperimentOutlined, PlusOutlined, ReloadOutlined,
  RocketOutlined, SafetyCertificateOutlined, SwapOutlined, WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  checkAndPromoteShadowCampaign, createShadowCampaign, listShadowCampaigns,
  listShadowComparisons, setShadowComparisonVerdict,
} from '../../api/employeeShadow';
import LoadingState from '../LoadingState';
import StateError from '../StateError';
import { showApiError } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  SHADOW_MAX_RUNS_DEFAULT, SHADOW_MAX_RUNS_MAX, SHADOW_MAX_RUNS_MIN,
  SHADOW_PANEL_COPY, SHADOW_SAMPLE_RATE_DEFAULT, deriveReadinessLevel,
  formatCostDeltaMicroUsd, formatDivergenceScorePct, formatLatencyDeltaMs,
  formatSampleRatePct,
  type EmployeeShadowRunPanelProps, type PromoteCheckResponse, type PromoteReadinessLevel,
  type ShadowCampaign, type ShadowComparison, type ShadowComparisonSummary,
  type ShadowPanelCopy, type ShadowResolvedVerdict, type ShadowVerdict,
  type ShadowVersionOption,
} from './employeeShadowTypes';

const { Text } = Typography;
type VerdictFilter = 'all' | ShadowVerdict;

const KPI_CARD_STYLE: CSSProperties = {
  background: 'var(--acf-color-surface)',
  border: '1px solid var(--acf-color-border)',
  borderRadius: 'var(--acf-radius-md)',
  padding: '12px 14px',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
};

const EMPTY_SUMMARY: ShadowComparisonSummary = {
  total: 0, pending: 0, better: 0, equivalent: 0,
  regressed: 0, avgDivergenceScore: 0, readyToPromote: false,
};

function readinessStyle(level: PromoteReadinessLevel) {
  if (level === 'ready') {
    return {
      bg: 'var(--acf-color-success-bg)',
      border: 'var(--acf-color-success-border)',
      color: 'var(--acf-color-success-text)',
    };
  }
  if (level === 'blocked') {
    return {
      bg: 'var(--acf-color-danger-bg)',
      border: 'var(--acf-color-danger-border)',
      color: 'var(--acf-color-danger-text)',
    };
  }
  if (level === 'caution') {
    return {
      bg: 'var(--acf-color-warning-bg)',
      border: 'var(--acf-color-warning-border)',
      color: 'var(--acf-color-warning-text)',
    };
  }
  return {
    bg: 'var(--acf-color-neutral-bg)',
    border: 'var(--acf-color-neutral-border)',
    color: 'var(--acf-color-neutral-text)',
  };
}

function statusMeta(status: ShadowCampaign['status'], copy: ShadowPanelCopy) {
  switch (status) {
    case 'active': return { color: 'processing', label: copy.statusActive };
    case 'promoted': return { color: 'success', label: copy.statusPromoted };
    case 'paused': return { color: 'warning', label: copy.statusPaused };
    case 'completed': return { color: 'blue', label: copy.statusCompleted };
    default: return { color: 'error', label: copy.statusAborted };
  }
}

function versionDisplayLabel(versionId: string, versions: ReadonlyArray<ShadowVersionOption>): string {
  const found = versions.find((v) => v.id === versionId);
  return found ? `v${found.version}` : versionId.slice(0, 8);
}

function ShadowHeaderCard({
  copy, campaigns, selectedCampaignId, activeCampaign, versions,
  canManage, loadingCampaigns, promoteChecking,
  onSelectCampaign, onRefresh, onOpenCreate, onPromoteCheck,
}: {
  copy: ShadowPanelCopy;
  campaigns: ShadowCampaign[];
  selectedCampaignId: string | null;
  activeCampaign: ShadowCampaign | null;
  versions: ReadonlyArray<ShadowVersionOption>;
  canManage: boolean;
  loadingCampaigns: boolean;
  promoteChecking: boolean;
  onSelectCampaign: (id: string) => void;
  onRefresh: () => void;
  onOpenCreate: () => void;
  onPromoteCheck: () => void;
}) {
  const activeStatus = activeCampaign ? statusMeta(activeCampaign.status, copy) : null;
  return (
    <Card variant="outlined">
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <div>
          <Space size={8}>
            <ExperimentOutlined style={{ color: 'var(--acf-color-primary)' }} />
            <Text strong style={{ fontSize: 'var(--acf-font-lg)' }}>{copy.title}</Text>
          </Space>
          <div><Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>{copy.subtitle}</Text></div>
        </div>
        <Space wrap>
          <Select
            style={{ minWidth: 240 }}
            placeholder={copy.selectPlaceholder}
            value={selectedCampaignId ?? undefined}
            onChange={onSelectCampaign}
            disabled={campaigns.length === 0}
            aria-label={copy.selectPlaceholder}
            options={campaigns.map((c) => ({
              value: c.id,
              label: `${c.name} · ${formatSampleRatePct(c.sampleRate)}`,
            }))}
          />
          <Button icon={<ReloadOutlined />} onClick={onRefresh} loading={loadingCampaigns} aria-label={copy.refreshBtn}>
            {copy.refreshBtn}
          </Button>
          <Tooltip title={!canManage ? copy.readOnlyTip : undefined}>
            <Button type="primary" icon={<PlusOutlined />} disabled={!canManage} data-testid="shadow-create-campaign-btn" onClick={onOpenCreate}>
              {copy.newCampaignBtn}
            </Button>
          </Tooltip>
          <Tooltip title={!canManage ? copy.readOnlyTip : undefined}>
            <Button icon={<RocketOutlined />} disabled={!activeCampaign || !canManage} loading={promoteChecking} data-testid="shadow-promote-check-btn" onClick={onPromoteCheck}>
              {copy.promoteCheckBtn}
            </Button>
          </Tooltip>
        </Space>
      </div>
      {activeCampaign && activeStatus && (
        <Space wrap size={8} style={{ marginTop: 12 }}>
          <Tag color={activeStatus.color}>{activeStatus.label}</Tag>
          <Tag icon={<SwapOutlined />} style={{ fontFamily: 'var(--acf-font-family-mono)' }}>
            {`${versionDisplayLabel(activeCampaign.prodVersionId, versions)} -> ${versionDisplayLabel(activeCampaign.candidateVersionId, versions)}`}
          </Tag>
          <Tag>{`${copy.fieldSampleRate} ${formatSampleRatePct(activeCampaign.sampleRate)}`}</Tag>
          <Tag color={activeCampaign.interceptMutatingTools ? 'success' : 'warning'}>
            {activeCampaign.interceptMutatingTools ? copy.interceptOnTag : copy.interceptOffTag}
          </Tag>
        </Space>
      )}
    </Card>
  );
}

function ShadowKpiStrip({
  campaign, summary, copy,
}: {
  campaign: ShadowCampaign;
  summary: ShadowComparisonSummary;
  copy: ShadowPanelCopy;
}) {
  const readiness = deriveReadinessLevel(campaign, summary);
  const rTone = readinessStyle(readiness);
  const readinessLabel =
    readiness === 'ready' ? copy.readinessReady
      : readiness === 'caution' ? copy.readinessCaution
        : readiness === 'blocked' ? copy.readinessBlocked
          : copy.readinessInsufficient;
  const avgPct = summary.avgDivergenceScore * 100;

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }} data-testid="shadow-kpi-strip">
      <div style={KPI_CARD_STYLE}>
        <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>{copy.kpiTotal}</Text>
        <Text strong style={{ fontSize: 'var(--acf-font-xl)' }}>{groupDigits(summary.total)}</Text>
        <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>{`${groupDigits(summary.total)} / ${groupDigits(campaign.maxShadowRuns)}`}</Text>
      </div>
      <div style={KPI_CARD_STYLE}>
        <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>{copy.kpiAvgDivergence}</Text>
        <Text
          strong
          style={{
            fontSize: 'var(--acf-font-xl)',
            color: avgPct >= 50 ? 'var(--acf-color-danger-text)' : avgPct >= 20 ? 'var(--acf-color-warning-text)' : 'var(--acf-color-success-text)',
          }}
        >
          {formatDivergenceScorePct(summary.avgDivergenceScore)}
        </Text>
        <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>{`${copy.verdictPending} ${groupDigits(summary.pending)}`}</Text>
      </div>
      <div style={KPI_CARD_STYLE}>
        <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>{copy.kpiVerdicts}</Text>
        <Space size={6} wrap>
          <Tag color="success">{`${copy.verdictBetter} ${summary.better}`}</Tag>
          <Tag color="blue">{`${copy.verdictEquivalent} ${summary.equivalent}`}</Tag>
          <Tag color="error">{`${copy.verdictRegressed} ${summary.regressed}`}</Tag>
        </Space>
      </div>
      <div style={{ ...KPI_CARD_STYLE, background: rTone.bg, borderColor: rTone.border }} data-testid="shadow-readiness-badge">
        <Text style={{ fontSize: 'var(--acf-font-xs)', color: rTone.color }}>{copy.kpiReadiness}</Text>
        <Text strong style={{ fontSize: 'var(--acf-font-lg)', color: rTone.color }}>{readinessLabel}</Text>
      </div>
    </div>
  );
}

function CreateCampaignModal({
  open, copy, versions, submitting, onCancel, onSubmit,
}: {
  open: boolean;
  copy: ShadowPanelCopy;
  versions: ReadonlyArray<ShadowVersionOption>;
  submitting: boolean;
  onCancel: () => void;
  onSubmit: (values: {
    name: string; prodVersionId: string; candidateVersionId: string;
    sampleRate: number; maxShadowRuns: number; interceptMutatingTools: boolean;
  }) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [prodVersionId, setProdVersionId] = useState('');
  const [candidateVersionId, setCandidateVersionId] = useState('');
  const [sampleRatePct, setSampleRatePct] = useState(Math.round(SHADOW_SAMPLE_RATE_DEFAULT * 100));
  const [maxShadowRuns, setMaxShadowRuns] = useState(SHADOW_MAX_RUNS_DEFAULT);
  const [interceptMutatingTools, setInterceptMutatingTools] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    const published = versions.find((v) => v.status === 'published') ?? versions[0];
    const candidate = versions.find((v) => v.id !== published?.id);
    setProdVersionId((prev) => prev || published?.id || '');
    setCandidateVersionId((prev) => prev || candidate?.id || '');
  }, [open, versions]);

  const versionOptions = useMemo(
    () => versions.map((v) => ({ value: v.id, label: `v${v.version}${v.status ? ` (${v.status})` : ''}` })),
    [versions],
  );

  const handleOk = async () => {
    if (!name.trim()) { setFormError(copy.createValidationName); return; }
    if (!prodVersionId.trim() || !candidateVersionId.trim() || prodVersionId.trim() === candidateVersionId.trim()) {
      setFormError(copy.createValidationVersions); return;
    }
    setFormError(null);
    await onSubmit({
      name: name.trim(), prodVersionId: prodVersionId.trim(), candidateVersionId: candidateVersionId.trim(),
      sampleRate: Math.min(1, Math.max(0.01, sampleRatePct / 100)), maxShadowRuns, interceptMutatingTools,
    });
    setName('');
  };

  return (
    <Modal open={open} title={copy.createModalTitle} okText={copy.createConfirm} cancelText={copy.cancelBtn} confirmLoading={submitting} destroyOnHidden onCancel={onCancel} onOk={() => void handleOk()}>
      <Space orientation="vertical" size={14} style={{ width: '100%' }}>
        {formError && <Alert type="error" showIcon title={formError} />}
        <div>
          <Text strong>{copy.fieldName}</Text>
          <Input style={{ marginTop: 6 }} value={name} onChange={(e) => setName(e.target.value)} placeholder={copy.fieldNamePlaceholder} aria-label={copy.fieldName} maxLength={120} />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div>
            <Text strong>{copy.fieldProdVersion}</Text>
            {versionOptions.length > 0 ? (
              <Select style={{ width: '100%', marginTop: 6 }} value={prodVersionId || undefined} onChange={setProdVersionId} options={versionOptions} placeholder={copy.fieldVersionPlaceholder} aria-label={copy.fieldProdVersion} />
            ) : (
              <Input style={{ marginTop: 6 }} value={prodVersionId} onChange={(e) => setProdVersionId(e.target.value)} placeholder={copy.fieldVersionPlaceholder} aria-label={copy.fieldProdVersion} />
            )}
          </div>
          <div>
            <Text strong>{copy.fieldCandidateVersion}</Text>
            {versionOptions.length > 0 ? (
              <Select style={{ width: '100%', marginTop: 6 }} value={candidateVersionId || undefined} onChange={setCandidateVersionId} options={versionOptions} placeholder={copy.fieldVersionPlaceholder} aria-label={copy.fieldCandidateVersion} />
            ) : (
              <Input style={{ marginTop: 6 }} value={candidateVersionId} onChange={(e) => setCandidateVersionId(e.target.value)} placeholder={copy.fieldVersionPlaceholder} aria-label={copy.fieldCandidateVersion} />
            )}
          </div>
        </div>
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text strong>{copy.fieldSampleRate}</Text>
            <Text code>{`${sampleRatePct}%`}</Text>
          </div>
          <Slider min={1} max={100} value={sampleRatePct} onChange={setSampleRatePct} aria-label={copy.fieldSampleRate} />
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <Text strong>{copy.fieldMaxRuns}</Text>
          <InputNumber min={SHADOW_MAX_RUNS_MIN} max={SHADOW_MAX_RUNS_MAX} value={maxShadowRuns} onChange={(val) => setMaxShadowRuns(typeof val === 'number' ? val : SHADOW_MAX_RUNS_DEFAULT)} aria-label={copy.fieldMaxRuns} />
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '10px 12px', borderRadius: 'var(--acf-radius-sm)', background: 'var(--acf-color-surface-raised)', border: '1px solid var(--acf-color-border)' }}>
          <div>
            <Text strong>{copy.fieldIntercept}</Text>
            <div><Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>{copy.fieldInterceptHint}</Text></div>
          </div>
          <Switch checked={interceptMutatingTools} onChange={setInterceptMutatingTools} aria-label={copy.fieldIntercept} />
        </div>
      </Space>
    </Modal>
  );
}

function PromoteGateModal({
  result, copy, canManage, promoting, onClose, onConfirmPromote,
}: {
  result: PromoteCheckResponse | null;
  copy: ShadowPanelCopy;
  canManage: boolean;
  promoting: boolean;
  onClose: () => void;
  onConfirmPromote: () => Promise<void>;
}) {
  return (
    <Modal
      open={Boolean(result)}
      title={copy.promoteModalTitle}
      destroyOnHidden
      onCancel={onClose}
      footer={
        <Space>
          <Button onClick={onClose}>{copy.closeBtn}</Button>
          {result && !result.promoted && (
            <Button type="primary" icon={<RocketOutlined />} disabled={!canManage || !result.ready} loading={promoting} data-testid="shadow-promote-confirm-btn" onClick={() => void onConfirmPromote()}>
              {copy.promoteConfirmBtn}
            </Button>
          )}
        </Space>
      }
    >
      {result && (
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <Alert
            type={result.promoted || result.ready ? 'success' : 'warning'}
            showIcon
            icon={result.promoted || result.ready ? <CheckCircleOutlined /> : <WarningOutlined />}
            title={result.promoted ? copy.promoteAlreadyBanner : result.ready ? copy.promoteReadyBanner : copy.promoteBlockedBanner}
            description={copy.promoteSummaryLine(result.summary.total, result.summary.better, result.summary.equivalent, result.summary.regressed, result.summary.pending)}
          />
          {result.blockers.map((blocker, idx) => (
            <Alert key={`${idx}-${blocker}`} type="error" showIcon title={blocker} />
          ))}
        </Space>
      )}
    </Modal>
  );
}

function buildComparisonColumns(
  copy: ShadowPanelCopy, canManage: boolean, verdictSubmittingId: string | null,
  onVerdict: (row: ShadowComparison, verdict: ShadowResolvedVerdict) => void,
): ColumnsType<ShadowComparison> {
  return [
    {
      title: copy.colTimeInput, key: 'input', width: 240,
      render: (_value, row) => (
        <div>
          <Text strong style={{ display: 'block' }} ellipsis={{ tooltip: row.sourceEventRef }}>{row.sourceEventRef}</Text>
          <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>{formatDateTime(row.createdAt)}</Text>
        </div>
      ),
    },
    {
      title: copy.colDivergence, dataIndex: 'divergenceScore', key: 'divergence', width: 105,
      render: (score: number) => (
        <Tag color={score >= 0.5 ? 'error' : score >= 0.2 ? 'warning' : 'success'}>
          {formatDivergenceScorePct(score)}
        </Tag>
      ),
    },
    {
      title: copy.colToolDiff, key: 'toolDiff',
      render: (_value, row) => {
        const { addedTools, removedTools } = row.divergenceSummary;
        if (addedTools.length === 0 && removedTools.length === 0) return <Text type="secondary">{copy.noToolDiff}</Text>;
        return (
          <Space size={4} wrap>
            {addedTools.map((tool) => (<Tag key={`add-${tool}`} color="success" style={{ fontFamily: 'var(--acf-font-family-mono)' }}>{`+${tool}`}</Tag>))}
            {removedTools.map((tool) => (<Tag key={`rem-${tool}`} color="error" style={{ fontFamily: 'var(--acf-font-family-mono)' }}>{`-${tool}`}</Tag>))}
          </Space>
        );
      },
    },
    {
      title: copy.colIntercepted, key: 'intercepted', width: 130,
      render: (_value, row) => {
        const count = row.divergenceSummary.mutatingInterceptedCount;
        const mutatingNames = row.shadowIntendedToolCalls.filter((c) => c.mutating).map((c) => c.toolName);
        return count > 0 ? (
          <Tooltip title={mutatingNames.join(', ') || undefined}>
            <Tag icon={<SafetyCertificateOutlined />} color="warning">{copy.interceptedBadge(count)}</Tag>
          </Tooltip>
        ) : <Text type="secondary">{copy.interceptedSafe}</Text>;
      },
    },
    {
      title: copy.colDeltas, key: 'deltas', width: 145,
      render: (_value, row) => {
        const { latencyDeltaMs, costDeltaMicroUsd } = row.divergenceSummary;
        return (
          <div style={{ fontFamily: 'var(--acf-font-family-mono)', fontSize: 'var(--acf-font-xs)' }}>
            <div style={{ color: latencyDeltaMs > 250 ? 'var(--acf-color-danger-text)' : latencyDeltaMs < 0 ? 'var(--acf-color-success-text)' : 'var(--acf-color-text-secondary)' }}>
              {formatLatencyDeltaMs(latencyDeltaMs)}
            </div>
            <div style={{ color: 'var(--acf-color-text-secondary)' }}>{formatCostDeltaMicroUsd(costDeltaMicroUsd)}</div>
          </div>
        );
      },
    },
    {
      title: copy.colVerdict, key: 'verdict', width: 240,
      render: (_value, row) => {
        const busy = verdictSubmittingId === row.id;
        return (
          <Space size={4} wrap>
            {([
              { key: 'better', label: copy.verdictBetter, danger: false },
              { key: 'equivalent', label: copy.verdictEquivalent, danger: false },
              { key: 'regressed', label: copy.verdictRegressed, danger: true },
            ] as const).map((opt) => (
              <Button key={opt.key} size="small" type={row.verdict === opt.key ? 'primary' : 'default'} danger={opt.danger && row.verdict === opt.key} disabled={!canManage} loading={busy} data-testid={`shadow-verdict-${row.id}-${opt.key}`} onClick={() => onVerdict(row, opt.key)}>
                {opt.label}
              </Button>
            ))}
          </Space>
        );
      },
    },
  ];
}

export function EmployeeShadowRunPanel({
  employeeId, versions = [], canManage = true, onPromoted,
}: EmployeeShadowRunPanelProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? SHADOW_PANEL_COPY.en : SHADOW_PANEL_COPY.zh;
  const campaignRace = useRaceGuard();
  const comparisonRace = useRaceGuard();

  const [campaigns, setCampaigns] = useState<ShadowCampaign[]>([]);
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(null);
  const [loadingCampaigns, setLoadingCampaigns] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [comparisons, setComparisons] = useState<ShadowComparison[]>([]);
  const [summary, setSummary] = useState<ShadowComparisonSummary>(EMPTY_SUMMARY);
  const [loadingComparisons, setLoadingComparisons] = useState(false);
  const [verdictFilter, setVerdictFilter] = useState<VerdictFilter>('all');
  const [verdictSubmittingId, setVerdictSubmittingId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [promoteChecking, setPromoteChecking] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [promoteResult, setPromoteResult] = useState<PromoteCheckResponse | null>(null);

  const triggerReload = useCallback(() => setReloadTick((v) => v + 1), []);

  useEffect(() => {
    const seq = campaignRace.next();
    const controller = new AbortController();
    setLoadingCampaigns(true);
    setLoadError(null);
    listShadowCampaigns(employeeId, undefined, controller.signal)
      .then((res) => {
        if (!campaignRace.isLatest(seq)) return;
        setCampaigns(res.items);
        setSelectedCampaignId((prev) =>
          prev && res.items.some((c) => c.id === prev) ? prev : res.items[0]?.id ?? null,
        );
      })
      .catch((err: unknown) => {
        if (!campaignRace.isLatest(seq) || controller.signal.aborted) return;
        setLoadError(err);
      })
      .finally(() => { if (campaignRace.isLatest(seq)) setLoadingCampaigns(false); });
    return () => controller.abort();
  }, [employeeId, reloadTick, campaignRace]);

  const activeCampaign = useMemo(
    () => campaigns.find((c) => c.id === selectedCampaignId) ?? null,
    [campaigns, selectedCampaignId],
  );

  useEffect(() => {
    if (!selectedCampaignId) { setComparisons([]); setSummary(EMPTY_SUMMARY); return; }
    const seq = comparisonRace.next();
    const controller = new AbortController();
    setLoadingComparisons(true);
    listShadowComparisons(employeeId, selectedCampaignId, undefined, controller.signal)
      .then((res) => {
        if (!comparisonRace.isLatest(seq)) return;
        setComparisons(res.items);
        setSummary(res.summary);
      })
      .catch((err: unknown) => {
        if (!comparisonRace.isLatest(seq) || controller.signal.aborted) return;
        showApiError(err, copy.loadFail);
      })
      .finally(() => { if (comparisonRace.isLatest(seq)) setLoadingComparisons(false); });
    return () => controller.abort();
  }, [employeeId, selectedCampaignId, reloadTick, comparisonRace, copy.loadFail]);

  const handleCreateCampaign = async (values: {
    name: string; prodVersionId: string; candidateVersionId: string;
    sampleRate: number; maxShadowRuns: number; interceptMutatingTools: boolean;
  }) => {
    setCreating(true);
    try {
      const created = await createShadowCampaign(employeeId, values);
      message.success(copy.createSuccess);
      setCreateOpen(false);
      setCampaigns((prev) => [created, ...prev]);
      setSelectedCampaignId(created.id);
    } catch (err: unknown) {
      showApiError(err, copy.createFail);
    } finally { setCreating(false); }
  };

  const handleVerdict = async (comparison: ShadowComparison, verdict: ShadowResolvedVerdict) => {
    if (!selectedCampaignId || !canManage) return;
    setVerdictSubmittingId(comparison.id);
    try {
      const updated = await setShadowComparisonVerdict(employeeId, selectedCampaignId, comparison.id, { verdict });
      setComparisons((prev) => prev.map((row) => (row.id === comparison.id ? updated : row)));
      message.success(copy.verdictSaved);
      triggerReload();
    } catch (err: unknown) {
      showApiError(err, copy.verdictFail);
    } finally { setVerdictSubmittingId(null); }
  };

  const handlePromoteCheck = async (confirmPromote: boolean) => {
    if (!selectedCampaignId || !canManage) return;
    if (confirmPromote) setPromoting(true); else setPromoteChecking(true);
    try {
      const res = await checkAndPromoteShadowCampaign(employeeId, selectedCampaignId, { confirmPromote });
      setPromoteResult(res);
      setSummary(res.summary);
      if (res.promoted) { message.success(copy.promoteSuccess); onPromoted?.(res); triggerReload(); }
    } catch (err: unknown) {
      showApiError(err, copy.promoteFail);
    } finally { setPromoteChecking(false); setPromoting(false); }
  };

  const filteredComparisons = useMemo(
    () => verdictFilter === 'all' ? comparisons : comparisons.filter((row) => row.verdict === verdictFilter),
    [comparisons, verdictFilter],
  );

  const columns = useMemo(
    () => buildComparisonColumns(copy, canManage, verdictSubmittingId, (row, v) => { void handleVerdict(row, v); }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [copy, canManage, verdictSubmittingId, selectedCampaignId, employeeId],
  );

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }} data-testid="employee-shadow-run-panel">
      <ShadowHeaderCard
        copy={copy} campaigns={campaigns} selectedCampaignId={selectedCampaignId}
        activeCampaign={activeCampaign} versions={versions} canManage={canManage}
        loadingCampaigns={loadingCampaigns} promoteChecking={promoteChecking}
        onSelectCampaign={setSelectedCampaignId} onRefresh={triggerReload}
        onOpenCreate={() => setCreateOpen(true)} onPromoteCheck={() => void handlePromoteCheck(false)}
      />

      {loadingCampaigns && campaigns.length === 0 ? <LoadingState /> : loadError ? (
        <StateError error={loadError} onRetry={triggerReload} />
      ) : !activeCampaign ? (
        <Card variant="outlined">
          <Empty description={<Space orientation="vertical" size={4}><Text strong>{copy.emptyTitle}</Text><Text type="secondary">{copy.emptyDesc}</Text></Space>} />
        </Card>
      ) : (
        <>
          <ShadowKpiStrip campaign={activeCampaign} summary={summary} copy={copy} />
          <Card
            variant="outlined"
            title={copy.comparisonsHeading}
            extra={
              <Segmented
                size="small"
                value={verdictFilter}
                onChange={(val) => setVerdictFilter(val as VerdictFilter)}
                options={[
                  { label: copy.verdictAll, value: 'all' },
                  { label: copy.verdictPending, value: 'pending' },
                  { label: copy.verdictBetter, value: 'better' },
                  { label: copy.verdictEquivalent, value: 'equivalent' },
                  { label: copy.verdictRegressed, value: 'regressed' },
                ]}
              />
            }
          >
            <Table
              rowKey="id" size="small" loading={loadingComparisons} columns={columns}
              dataSource={filteredComparisons} pagination={{ pageSize: 10, hideOnSinglePage: true }}
              scroll={{ x: 860 }} locale={{ emptyText: <Empty description={copy.emptyComparisons} /> }}
            />
          </Card>
        </>
      )}

      <CreateCampaignModal open={createOpen} copy={copy} versions={versions} submitting={creating} onCancel={() => setCreateOpen(false)} onSubmit={handleCreateCampaign} />
      <PromoteGateModal result={promoteResult} copy={copy} canManage={canManage} promoting={promoting} onClose={() => setPromoteResult(null)} onConfirmPromote={() => handlePromoteCheck(true)} />
    </Space>
  );
}

export default EmployeeShadowRunPanel;
