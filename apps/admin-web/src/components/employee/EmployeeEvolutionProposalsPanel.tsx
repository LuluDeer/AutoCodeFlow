import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Alert, Button, Card, Empty, Input, Modal, Pagination, Progress,
  Segmented, Select, Space, Switch, Tag, Tooltip, Typography,
} from 'antd';
import {
  BulbOutlined, CheckCircleOutlined, ClockCircleOutlined, CloseCircleOutlined,
  CodeOutlined, ExperimentOutlined, FileTextOutlined, LinkOutlined,
  ReloadOutlined, SafetyCertificateOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import {
  DEFAULT_SALIENCE_THRESHOLD, employeeEvolutionApi,
  type ApproveEvolutionProposalResponse, type EvolutionEvidenceItem,
  type EvolutionEvidenceKind, type EvolutionPatchPayload, type EvolutionProposal,
  type EvolutionProposalStatus, type EvolutionProposalType,
  type ReflectionState, type RunReflectionResponse,
} from '../../api/employeeEvolution';
import LoadingState from '../LoadingState';
import StateError from '../StateError';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import { useRaceGuard } from '../../utils/raceGuard';

const { Text, Paragraph } = Typography;
const PAGE_SIZE = 10;
type StatusFilter = 'all' | EvolutionProposalStatus;

export interface EmployeeEvolutionProposalsPanelProps {
  /** 目标数字员工 UUID。 */
  employeeId: string;
  /** 员工已归档时禁用「批准并暂存草稿」操作。 */
  archived?: boolean;
  /** 批准提案暂存草稿后的回调（可供详情页刷新版本列表）。 */
  onStaged?: (result: ApproveEvolutionProposalResponse) => void;
}

const COPY = {
  zh: {
    salienceTitle: '反思显著性与自进化控制',
    salienceScoreLabel: '当前显著性分数',
    thresholdCrossed: '已达反思阈值',
    thresholdNormal: '观察累积中',
    cooldownActive: '冷却中至',
    cooldownReady: '可执行反思',
    lastReflected: '最近反思',
    neverReflected: '尚未反思',
    failures: '运行失败 (+3)',
    rejections: '审批拒绝 (+2)',
    negativeFeedback: '负向反馈 (+2)',
    forceLabel: '强制忽略冷却',
    forceTip: '开启后即使处于冷却窗口也立即执行确定性证据聚类反思',
    triggerReflection: '立即反思提炼',
    cooldownDisabledTip: '当前处于反思冷却期；如需立即运行，请先开启「强制忽略冷却」',
    refresh: '刷新',
    reflectSuccess: '反思完成',
    reflectSummary: (s: number, c: number, sup: number) =>
      `扫描 ${s} 条证据，生成 ${c} 条新草稿提案，取代 ${sup} 条过期草稿。`,
    reflectFail: '触发反思失败',
    loadFail: '加载自进化提案失败',
    filterAll: '全部',
    filterDraft: '草稿待审',
    filterApproved: '已批准',
    filterRejected: '已拒绝',
    filterSuperseded: '已取代',
    typeFilterPlaceholder: '按提案类型筛选',
    typeAppendLesson: '追加经验教训',
    typeRefineConstraint: '收紧行为约束',
    typeGraduateSop: '沉淀为 SOP 草稿',
    sourceReflection: '自动反思',
    sourceManual: '人工录入',
    rationaleLabel: '变更依据',
    patchLabel: '拟议提示词 / 策略补丁预览',
    toggleRawJson: '查看原始 JSON',
    hideRawJson: '收起原始 JSON',
    targetFieldLabel: '目标字段',
    sectionLabel: '章节',
    capabilityLabel: '关联能力',
    policyPatchLabel: '审批策略增量 (approvalPolicyPatch)',
    sopSlugLabel: 'SOP Slug',
    sopHintsLabel: '待补齐验收项',
    evidenceLabel: '回链证据',
    evidenceEmpty: '暂无关联证据条目',
    draftSafetyCallout:
      '安全保证：批准仅暂存新草稿版本或草稿 SOP，绝不静默修改线上已发布版本。',
    archivedTip: '数字员工已归档，无法通过进化提案暂存新草稿资产',
    approveBtn: '批准并暂存草稿',
    rejectBtn: '拒绝',
    approveFail: '批准提案失败',
    approveStagedVersion: (v: number | null | undefined) =>
      v != null
        ? `已批准并暂存草稿版本 v${v}（线上已发布版本未改动）`
        : '已批准并暂存新草稿版本（线上已发布版本未改动）',
    approveStagedSop: (slug: string | null | undefined) =>
      slug ? `已批准并暂存草稿 SOP（${slug}，未自动发布）` : '已批准并暂存草稿 SOP（未自动发布）',
    rejectModalTitle: '拒绝自进化提案',
    rejectModalHint: '拒绝后提案将转为 rejected 终态并写入审计日志（可填拒绝原因）。',
    rejectReasonPlaceholder: '请输入拒绝原因（选填，最多 2000 字符）…',
    rejectConfirm: '确认拒绝',
    cancel: '取消',
    rejectSuccess: '已拒绝该进化提案',
    rejectFail: '拒绝提案失败',
    resolvedAtLabel: '处理时间',
    resolutionNoteLabel: '审批说明',
    stagedAssetLabel: '已暂存草稿',
    viewStagedVersion: '查看版本草稿',
    viewStagedSop: '前往 SOP 列表',
    emptyProposals: '当前筛选条件下暂无自进化提案',
    totalProposals: (n: number) => `共 ${n} 条提案`,
    evidenceKinds: {
      trigger_run_failure: '定时运行失败',
      work_item_failure: '工作项失败',
      audit_rejection: '审计拒绝',
      negative_feedback: '负向反馈',
      memory_episode: '情境记忆',
      memory_experience: '经验记忆',
      manual_note: '人工备注',
    } as Record<EvolutionEvidenceKind, string>,
  },
  en: {
    salienceTitle: 'Reflection Salience & Self-Evolution',
    salienceScoreLabel: 'Salience Score',
    thresholdCrossed: 'Threshold Crossed',
    thresholdNormal: 'Accumulating',
    cooldownActive: 'Cooldown until',
    cooldownReady: 'Ready to Reflect',
    lastReflected: 'Last reflected',
    neverReflected: 'Never reflected',
    failures: 'Failures (+3)',
    rejections: 'Rejections (+2)',
    negativeFeedback: 'Negative Feedback (+2)',
    forceLabel: 'Force override cooldown',
    forceTip: 'Run deterministic evidence clustering even while inside the cooldown window',
    triggerReflection: 'Trigger Reflection',
    cooldownDisabledTip: 'Reflection is in cooldown; enable Force override to run immediately',
    refresh: 'Refresh',
    reflectSuccess: 'Reflection complete',
    reflectSummary: (s: number, c: number, sup: number) =>
      `Scanned ${s} evidence item(s), created ${c} draft proposal(s), superseded ${sup}.`,
    reflectFail: 'Failed to trigger reflection',
    loadFail: 'Failed to load evolution proposals',
    filterAll: 'All',
    filterDraft: 'Draft',
    filterApproved: 'Approved',
    filterRejected: 'Rejected',
    filterSuperseded: 'Superseded',
    typeFilterPlaceholder: 'Filter by proposal type',
    typeAppendLesson: 'Append Lesson',
    typeRefineConstraint: 'Refine Constraint',
    typeGraduateSop: 'Graduate to SOP',
    sourceReflection: 'Reflection',
    sourceManual: 'Manual',
    rationaleLabel: 'Rationale',
    patchLabel: 'Proposed Prompt / Policy Patch Preview',
    toggleRawJson: 'Raw JSON',
    hideRawJson: 'Hide JSON',
    targetFieldLabel: 'Target Field',
    sectionLabel: 'Section',
    capabilityLabel: 'Capabilities',
    policyPatchLabel: 'Approval Policy Patch',
    sopSlugLabel: 'SOP Slug',
    sopHintsLabel: 'Acceptance Hints',
    evidenceLabel: 'Evidence Lineage',
    evidenceEmpty: 'No linked evidence items',
    draftSafetyCallout:
      'Safety guarantee: approving stages a new draft version or draft SOP only — never mutates the live published version.',
    archivedTip: 'Archived digital employee cannot stage new draft assets',
    approveBtn: 'Approve & Stage Draft',
    rejectBtn: 'Reject',
    approveFail: 'Failed to approve proposal',
    approveStagedVersion: (v: number | null | undefined) =>
      v != null
        ? `Approved and staged draft version v${v} (live published version unchanged)`
        : 'Approved and staged new draft version (live published version unchanged)',
    approveStagedSop: (slug: string | null | undefined) =>
      slug ? `Approved and staged draft SOP (${slug}, not published)` : 'Approved and staged draft SOP (not published)',
    rejectModalTitle: 'Reject Evolution Proposal',
    rejectModalHint: 'Rejecting marks this proposal as rejected and records an audit entry.',
    rejectReasonPlaceholder: 'Optional rejection reason (max 2000 chars)…',
    rejectConfirm: 'Confirm Reject',
    cancel: 'Cancel',
    rejectSuccess: 'Evolution proposal rejected',
    rejectFail: 'Failed to reject proposal',
    resolvedAtLabel: 'Resolved',
    resolutionNoteLabel: 'Resolution note',
    stagedAssetLabel: 'Staged Draft',
    viewStagedVersion: 'View Draft Versions',
    viewStagedSop: 'Open SOPs',
    emptyProposals: 'No evolution proposals match the current filter',
    totalProposals: (n: number) => `${n} proposal(s)`,
    evidenceKinds: {
      trigger_run_failure: 'Trigger Failure',
      work_item_failure: 'Work Item Failure',
      audit_rejection: 'Audit Rejection',
      negative_feedback: 'Negative Feedback',
      memory_episode: 'Episode Memory',
      memory_experience: 'Experience Memory',
      manual_note: 'Manual Note',
    } as Record<EvolutionEvidenceKind, string>,
  },
} as const;

type CopyPack = (typeof COPY)['zh'] | (typeof COPY)['en'];

const STATUS_COLOR: Record<EvolutionProposalStatus, string> = {
  draft: 'processing',
  approved: 'success',
  rejected: 'error',
  superseded: 'default',
};

const TYPE_COLOR: Record<EvolutionProposalType, string> = {
  append_lesson: 'blue',
  refine_constraint: 'purple',
  graduate_to_sop: 'cyan',
};

const SURFACE_CARD_STYLE: CSSProperties = {
  background: 'var(--acf-color-surface)',
  borderColor: 'var(--acf-color-border)',
  borderRadius: 'var(--acf-radius-md)',
};

const PATCH_BOX_STYLE: CSSProperties = {
  background: 'var(--acf-color-surface-raised)',
  border: '1px solid var(--acf-color-border)',
  borderRadius: 'var(--acf-radius-sm)',
  padding: '10px 12px',
  fontFamily: 'var(--acf-font-family-mono)',
  fontSize: 'var(--acf-font-xs)',
  color: 'var(--acf-color-text)',
  overflowX: 'auto',
};

const DIFF_ADD_STYLE: CSSProperties = {
  background: 'var(--acf-color-success-bg)',
  borderLeft: '3px solid var(--acf-color-success)',
  color: 'var(--acf-color-success-text)',
  padding: '6px 10px',
  borderRadius: 'var(--acf-radius-sm)',
  whiteSpace: 'pre-wrap',
  margin: '6px 0 0',
};

const METRIC_CHIP_STYLE: CSSProperties = {
  background: 'var(--acf-color-surface-raised)',
  border: '1px solid var(--acf-color-border)',
  borderRadius: 'var(--acf-radius-sm)',
  padding: '6px 12px',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
};

const EVIDENCE_ITEM_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  flexWrap: 'wrap',
  padding: '6px 10px',
  borderRadius: 'var(--acf-radius-sm)',
  background: 'var(--acf-color-surface-raised)',
  border: '1px solid var(--acf-color-border)',
  transition: 'border-color var(--acf-dur-fast) var(--acf-ease)',
};

const FLEX_BETWEEN_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  flexWrap: 'wrap',
};

function resolveEvidenceRoute(
  employeeId: string,
  item: EvolutionEvidenceItem,
): { to: string; refLabel: string } {
  const empBase = `/employees/${encodeURIComponent(employeeId)}`;
  if (item.sessionId) {
    return {
      to: `/agent-sessions/${encodeURIComponent(item.sessionId)}/plan`,
      refLabel: `session:${item.sessionId.slice(0, 10)}`,
    };
  }
  if (item.workItemId || item.kind === 'work_item_failure') {
    const wid = item.workItemId || item.id;
    return {
      to: `${empBase}?tab=workItems&workItemId=${encodeURIComponent(wid)}`,
      refLabel: `workItem:${wid.slice(0, 10)}`,
    };
  }
  const routeByKind: Record<EvolutionEvidenceKind, string> = {
    trigger_run_failure: `${empBase}?tab=usage&triggerRunId=${encodeURIComponent(item.id)}`,
    work_item_failure: `${empBase}?tab=workItems&workItemId=${encodeURIComponent(item.id)}`,
    audit_rejection: `${empBase}?tab=audit&auditId=${encodeURIComponent(item.id)}`,
    negative_feedback: `${empBase}?tab=audit&feedbackId=${encodeURIComponent(item.id)}`,
    memory_episode: `${empBase}?tab=roleMemories&memoryId=${encodeURIComponent(item.id)}`,
    memory_experience: `${empBase}?tab=roleMemories&memoryId=${encodeURIComponent(item.id)}`,
    manual_note: `${empBase}?tab=overview`,
  };
  return { to: routeByKind[item.kind], refLabel: item.id.slice(0, 12) };
}

function SafeAppLink({
  to,
  children,
  testId,
}: {
  to: string;
  children: React.ReactNode;
  testId?: string;
}) {
  const inRouter = useInRouterContext();
  const style: CSSProperties = {
    color: 'var(--acf-color-link)',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    fontSize: 'var(--acf-font-xs)',
    fontFamily: 'var(--acf-font-family-mono)',
  };
  return inRouter ? (
    <Link to={to} style={style} data-testid={testId}>{children}</Link>
  ) : (
    <a href={to} style={style} data-testid={testId}>{children}</a>
  );
}

function SalienceMeterCard({
  state,
  copy,
  force,
  reflecting,
  loading,
  onForceChange,
  onReflect,
  onRefresh,
}: {
  state: ReflectionState | null;
  copy: CopyPack;
  force: boolean;
  reflecting: boolean;
  loading: boolean;
  onForceChange: (val: boolean) => void;
  onReflect: () => void;
  onRefresh: () => void;
}) {
  const score = state?.salienceScore ?? 0;
  const threshold = state?.threshold ?? DEFAULT_SALIENCE_THRESHOLD;
  const percent = Math.min(100, Math.round((score / Math.max(1, threshold)) * 100));
  const crossed = Boolean(state?.thresholdCrossed);
  const inCooldown = Boolean(state?.inCooldown);
  const reflectBlocked = inCooldown && !force;

  const metrics = [
    { id: 'failures', label: copy.failures, value: state?.failureCount ?? 0 },
    { id: 'rejections', label: copy.rejections, value: state?.rejectionCount ?? 0 },
    { id: 'feedback', label: copy.negativeFeedback, value: state?.negativeFeedbackCount ?? 0 },
  ];

  return (
    <Card
      size="small"
      style={SURFACE_CARD_STYLE}
      data-testid="evolution-salience-card"
      title={
        <Space size={8} wrap>
          <BulbOutlined style={{ color: 'var(--acf-color-primary)' }} />
          <span>{copy.salienceTitle}</span>
          <Tag color={crossed ? 'orange' : 'blue'}>
            {crossed ? copy.thresholdCrossed : copy.thresholdNormal}
          </Tag>
          {inCooldown ? (
            <Tag icon={<ClockCircleOutlined />} color="warning" data-testid="evolution-cooldown-tag">
              {copy.cooldownActive} {formatDateTime(state?.cooldownUntil)}
            </Tag>
          ) : (
            <Tag icon={<CheckCircleOutlined />} color="success">{copy.cooldownReady}</Tag>
          )}
        </Space>
      }
      extra={
        <Space size={10} wrap>
          <Tooltip title={copy.forceTip}>
            <Space size={6}>
              <Switch size="small" checked={force} onChange={onForceChange} data-testid="evolution-force-switch" />
              <Text style={{ fontSize: 'var(--acf-font-xs)' }}>{copy.forceLabel}</Text>
            </Space>
          </Tooltip>
          <Tooltip title={reflectBlocked ? copy.cooldownDisabledTip : undefined}>
            <Button
              type="primary"
              size="small"
              icon={<ThunderboltOutlined />}
              loading={reflecting}
              disabled={reflectBlocked}
              onClick={onReflect}
              data-testid="evolution-trigger-reflection-btn"
            >
              {copy.triggerReflection}
            </Button>
          </Tooltip>
          <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={onRefresh} data-testid="evolution-refresh-btn">
            {copy.refresh}
          </Button>
        </Space>
      }
    >
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        <div style={FLEX_BETWEEN_STYLE}>
          <Space size={8}>
            <Text type="secondary">{copy.salienceScoreLabel}:</Text>
            <Text strong data-testid="evolution-salience-ratio">{score} / {threshold}</Text>
          </Space>
          <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
            {copy.lastReflected}:{' '}
            {state?.lastReflectedAt ? formatDateTime(state.lastReflectedAt) : copy.neverReflected}
          </Text>
        </div>
        <Progress
          percent={percent}
          showInfo={false}
          strokeColor={crossed ? 'var(--acf-color-warning)' : 'var(--acf-color-primary)'}
          railColor="var(--acf-color-surface-raised)"
          size="small"
        />
        <Space size={8} wrap>
          {metrics.map((m) => (
            <div key={m.id} style={METRIC_CHIP_STYLE} data-testid={`evolution-salience-${m.id}`}>
              <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>{m.label}</Text>
              <Text strong>{m.value}</Text>
            </div>
          ))}
        </Space>
      </Space>
    </Card>
  );
}

function PatchPreviewBlock({ patch, copy }: { patch: EvolutionPatchPayload; copy: CopyPack }) {
  const [showRaw, setShowRaw] = useState(false);
  const policyJson = useMemo(
    () => (patch.approvalPolicyPatch ? JSON.stringify(patch.approvalPolicyPatch, null, 2) : null),
    [patch.approvalPolicyPatch],
  );
  const rawJson = useMemo(() => JSON.stringify(patch, null, 2), [patch]);
  const hasStructured = Boolean(
    patch.lessonMarkdown || patch.constraintRule || policyJson || patch.bodyMarkdown,
  );

  return (
    <div>
      <div style={{ ...FLEX_BETWEEN_STYLE, marginBottom: 6 }}>
        <Text strong style={{ fontSize: 'var(--acf-font-xs)' }}>
          <CodeOutlined /> {copy.patchLabel}
        </Text>
        <Button size="small" type="link" onClick={() => setShowRaw((prev) => !prev)}>
          {showRaw ? copy.hideRawJson : copy.toggleRawJson}
        </Button>
      </div>
      <div style={PATCH_BOX_STYLE}>
        {showRaw || !hasStructured ? (
          <pre style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{rawJson}</pre>
        ) : (
          <Space orientation="vertical" size={6} style={{ width: '100%' }}>
            {(patch.targetField || patch.sectionHeading) && (
              <Space size={8} wrap>
                {patch.targetField && <Tag>{copy.targetFieldLabel}: {patch.targetField}</Tag>}
                {patch.sectionHeading && <Tag color="blue">{copy.sectionLabel}: {patch.sectionHeading}</Tag>}
              </Space>
            )}
            {patch.lessonMarkdown && <pre style={DIFF_ADD_STYLE}>{`+ ${patch.lessonMarkdown}`}</pre>}
            {patch.constraintRule && <pre style={DIFF_ADD_STYLE}>{`+ ${patch.constraintRule}`}</pre>}
            {Array.isArray(patch.capabilityKeys) && patch.capabilityKeys.length > 0 && (
              <Space size={4} wrap>
                <Text type="secondary">{copy.capabilityLabel}:</Text>
                {patch.capabilityKeys.map((cap) => <Tag key={cap}>{cap}</Tag>)}
              </Space>
            )}
            {policyJson && (
              <div>
                <Text type="secondary">{copy.policyPatchLabel}:</Text>
                <pre style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap' }}>{policyJson}</pre>
              </div>
            )}
            {patch.slug && (
              <Space size={6} wrap>
                <Text type="secondary">{copy.sopSlugLabel}:</Text>
                <Text code>{patch.slug}</Text>
                {patch.title && <Text strong>{patch.title}</Text>}
              </Space>
            )}
            {patch.bodyMarkdown && <pre style={DIFF_ADD_STYLE}>{patch.bodyMarkdown}</pre>}
            {Array.isArray(patch.acceptanceHints) && patch.acceptanceHints.length > 0 && (
              <div>
                <Text type="secondary">{copy.sopHintsLabel}: </Text>
                <Text>{patch.acceptanceHints.join(' · ')}</Text>
              </div>
            )}
          </Space>
        )}
      </div>
    </div>
  );
}

function ProposalCard({
  proposal,
  employeeId,
  archived,
  approving,
  copy,
  onApprove,
  onOpenReject,
}: {
  proposal: EvolutionProposal;
  employeeId: string;
  archived: boolean;
  approving: boolean;
  copy: CopyPack;
  onApprove: (proposal: EvolutionProposal) => void;
  onOpenReject: (proposal: EvolutionProposal) => void;
}) {
  const typeLabelMap: Record<EvolutionProposalType, string> = {
    append_lesson: copy.typeAppendLesson,
    refine_constraint: copy.typeRefineConstraint,
    graduate_to_sop: copy.typeGraduateSop,
  };
  const statusLabelMap: Record<EvolutionProposalStatus, string> = {
    draft: copy.filterDraft,
    approved: copy.filterApproved,
    rejected: copy.filterRejected,
    superseded: copy.filterSuperseded,
  };
  const isDraft = proposal.status === 'draft';
  const stagedTo =
    proposal.proposalType === 'graduate_to_sop'
      ? '/sops'
      : `/employees/${encodeURIComponent(employeeId)}?tab=overview`;
  const evidence = proposal.evidenceJson ?? [];

  return (
    <Card
      size="small"
      style={SURFACE_CARD_STYLE}
      data-testid={`evolution-proposal-card-${proposal.id}`}
      title={
        <Space size={6} wrap>
          <Tag color={TYPE_COLOR[proposal.proposalType]}>{typeLabelMap[proposal.proposalType]}</Tag>
          <Tag color={STATUS_COLOR[proposal.status]}>{statusLabelMap[proposal.status]}</Tag>
          <Tag>{proposal.source === 'reflection' ? copy.sourceReflection : copy.sourceManual}</Tag>
          <Text strong>{proposal.title}</Text>
        </Space>
      }
      extra={
        <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
          {formatDateTime(proposal.createdAt)}
        </Text>
      }
    >
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        <div>
          <Text strong style={{ fontSize: 'var(--acf-font-xs)' }}>
            <FileTextOutlined /> {copy.rationaleLabel}
          </Text>
          <Paragraph style={{ margin: '4px 0 0', color: 'var(--acf-color-text-secondary)', whiteSpace: 'pre-wrap' }}>
            {proposal.rationale}
          </Paragraph>
        </div>

        <PatchPreviewBlock patch={proposal.patchJson ?? {}} copy={copy} />

        <div>
          <Text strong style={{ fontSize: 'var(--acf-font-xs)' }}>
            <ExperimentOutlined /> {copy.evidenceLabel} ({evidence.length})
          </Text>
          {evidence.length === 0 ? (
            <div style={{ marginTop: 4 }}>
              <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>{copy.evidenceEmpty}</Text>
            </div>
          ) : (
            <Space orientation="vertical" size={6} style={{ width: '100%', marginTop: 6 }}>
              {evidence.map((ev, idx) => {
                const navTarget = resolveEvidenceRoute(employeeId, ev);
                return (
                  <div key={`${ev.kind}-${ev.id}-${idx}`} style={EVIDENCE_ITEM_STYLE}>
                    <Space size={6} wrap style={{ flex: 1 }}>
                      <Tag style={{ marginInlineEnd: 0 }}>{copy.evidenceKinds[ev.kind] ?? ev.kind}</Tag>
                      <Text style={{ fontSize: 'var(--acf-font-xs)' }}>{ev.summary}</Text>
                    </Space>
                    <Space size={8}>
                      <SafeAppLink to={navTarget.to} testId={`evolution-evidence-link-${ev.id}`}>
                        <LinkOutlined />
                        <span>{navTarget.refLabel}</span>
                      </SafeAppLink>
                      <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                        {formatDateTime(ev.occurredAt)}
                      </Text>
                    </Space>
                  </div>
                );
              })}
            </Space>
          )}
        </div>

        {isDraft ? (
          <Space orientation="vertical" size={8} style={{ width: '100%' }}>
            <Alert type="info" showIcon icon={<SafetyCertificateOutlined />} title={copy.draftSafetyCallout} />
            <Space size={8} wrap>
              <Tooltip title={archived ? copy.archivedTip : undefined}>
                <Button
                  type="primary"
                  size="small"
                  icon={<CheckCircleOutlined />}
                  loading={approving}
                  disabled={archived}
                  onClick={() => onApprove(proposal)}
                  data-testid={`evolution-approve-btn-${proposal.id}`}
                >
                  {copy.approveBtn}
                </Button>
              </Tooltip>
              <Button
                size="small"
                danger
                icon={<CloseCircleOutlined />}
                disabled={approving}
                onClick={() => onOpenReject(proposal)}
                data-testid={`evolution-reject-btn-${proposal.id}`}
              >
                {copy.rejectBtn}
              </Button>
            </Space>
          </Space>
        ) : (
          <Space size={12} wrap style={{ fontSize: 'var(--acf-font-xs)' }}>
            {proposal.resolvedAt && (
              <Text type="secondary">{copy.resolvedAtLabel}: {formatDateTime(proposal.resolvedAt)}</Text>
            )}
            {proposal.resolutionNote && (
              <Text type="secondary">{copy.resolutionNoteLabel}: {proposal.resolutionNote}</Text>
            )}
            {proposal.stagedAssetId && (
              <Space size={6}>
                <Tag color="green">{copy.stagedAssetLabel}: {proposal.stagedAssetId.slice(0, 8)}</Tag>
                <SafeAppLink to={stagedTo}>
                  <LinkOutlined />
                  <span>{proposal.proposalType === 'graduate_to_sop' ? copy.viewStagedSop : copy.viewStagedVersion}</span>
                </SafeAppLink>
              </Space>
            )}
          </Space>
        )}
      </Space>
    </Card>
  );
}

export function EmployeeEvolutionProposalsPanel({
  employeeId,
  archived = false,
  onStaged,
}: EmployeeEvolutionProposalsPanelProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;
  const raceGuard = useRaceGuard();

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [typeFilter, setTypeFilter] = useState<EvolutionProposalType | undefined>(undefined);
  const [page, setPage] = useState(1);
  const [reloadTick, setReloadTick] = useState(0);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [proposals, setProposals] = useState<EvolutionProposal[]>([]);
  const [total, setTotal] = useState(0);
  const [reflectionState, setReflectionState] = useState<ReflectionState | null>(null);

  const [forceReflect, setForceReflect] = useState(false);
  const [reflecting, setReflecting] = useState(false);
  const [lastReflection, setLastReflection] = useState<RunReflectionResponse | null>(null);

  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<EvolutionProposal | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejecting, setRejecting] = useState(false);

  const triggerReload = useCallback(() => setReloadTick((v) => v + 1), []);

  useEffect(() => {
    const seq = raceGuard.next();
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    employeeEvolutionApi
      .list(
        employeeId,
        {
          page,
          pageSize: PAGE_SIZE,
          ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
          ...(typeFilter ? { proposalType: typeFilter } : {}),
        },
        controller.signal,
      )
      .then((res) => {
        if (!raceGuard.isLatest(seq)) return;
        setProposals(res.items ?? []);
        setTotal(res.total ?? 0);
        setReflectionState(res.reflectionState ?? null);
      })
      .catch((err: unknown) => {
        if (!raceGuard.isLatest(seq) || controller.signal.aborted) return;
        setLoadError(err);
      })
      .finally(() => {
        if (raceGuard.isLatest(seq)) setLoading(false);
      });
    return () => controller.abort();
  }, [employeeId, page, statusFilter, typeFilter, reloadTick, raceGuard]);

  const handleTriggerReflection = async () => {
    setReflecting(true);
    try {
      const res = await employeeEvolutionApi.reflect(employeeId, { force: forceReflect });
      setLastReflection(res);
      setReflectionState(res.reflectionState);
      message.success(copy.reflectSuccess);
      setPage(1);
      triggerReload();
    } catch (err: unknown) {
      showApiError(err, copy.reflectFail);
    } finally {
      setReflecting(false);
    }
  };

  const handleApprove = async (proposal: EvolutionProposal) => {
    setApprovingId(proposal.id);
    try {
      const res = await employeeEvolutionApi.approve(employeeId, proposal.id);
      const notice =
        res.stagedAsset.kind === 'employee_version_draft'
          ? copy.approveStagedVersion(res.stagedAsset.version)
          : copy.approveStagedSop(res.stagedAsset.slug);
      message.success(notice);
      onStaged?.(res);
      triggerReload();
    } catch (err: unknown) {
      showApiError(err, copy.approveFail);
    } finally {
      setApprovingId(null);
    }
  };

  const handleConfirmReject = async () => {
    if (!rejectTarget) return;
    setRejecting(true);
    try {
      const note = rejectReason.trim();
      await employeeEvolutionApi.reject(
        employeeId,
        rejectTarget.id,
        note ? { resolutionNote: note } : {},
      );
      message.success(copy.rejectSuccess);
      setRejectTarget(null);
      setRejectReason('');
      triggerReload();
    } catch (err: unknown) {
      showApiError(err, copy.rejectFail);
    } finally {
      setRejecting(false);
    }
  };

  const statusOptions = [
    { label: copy.filterAll, value: 'all' },
    { label: copy.filterDraft, value: 'draft' },
    { label: copy.filterApproved, value: 'approved' },
    { label: copy.filterRejected, value: 'rejected' },
    { label: copy.filterSuperseded, value: 'superseded' },
  ];
  const typeOptions = [
    { label: copy.typeAppendLesson, value: 'append_lesson' },
    { label: copy.typeRefineConstraint, value: 'refine_constraint' },
    { label: copy.typeGraduateSop, value: 'graduate_to_sop' },
  ];

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }} data-testid="employee-evolution-proposals-panel">
      <SalienceMeterCard
        state={reflectionState} copy={copy} force={forceReflect}
        reflecting={reflecting} loading={loading}
        onForceChange={setForceReflect}
        onReflect={() => void handleTriggerReflection()}
        onRefresh={triggerReload}
      />

      {lastReflection && (
        <Alert
          type="success" showIcon closable onClose={() => setLastReflection(null)}
          title={copy.reflectSuccess}
          description={copy.reflectSummary(
            lastReflection.scannedEvidenceCount,
            lastReflection.createdProposals.length,
            lastReflection.supersededProposalIds.length,
          )}
        />
      )}

      <div style={FLEX_BETWEEN_STYLE}>
        <Segmented
          value={statusFilter} options={statusOptions}
          onChange={(val) => { setStatusFilter(val as StatusFilter); setPage(1); }}
          data-testid="evolution-status-filter"
        />
        <Select<EvolutionProposalType>
          allowClear style={{ minWidth: 200 }} placeholder={copy.typeFilterPlaceholder}
          value={typeFilter} options={typeOptions}
          onChange={(val) => { setTypeFilter(val); setPage(1); }}
          data-testid="evolution-type-filter"
        />
      </div>

      {loadError !== null && !loading ? (
        <StateError error={loadError} title={copy.loadFail} onRetry={triggerReload} />
      ) : loading && proposals.length === 0 ? (
        <LoadingState />
      ) : proposals.length === 0 ? (
        <Card size="small" style={SURFACE_CARD_STYLE}>
          <Empty description={copy.emptyProposals} />
        </Card>
      ) : (
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          {proposals.map((proposal) => (
            <ProposalCard
              key={proposal.id} proposal={proposal} employeeId={employeeId}
              archived={archived} approving={approvingId === proposal.id} copy={copy}
              onApprove={(item) => void handleApprove(item)}
              onOpenReject={(item) => { setRejectTarget(item); setRejectReason(''); }}
            />
          ))}
          {total > PAGE_SIZE && (
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Pagination
                size="small" current={page} pageSize={PAGE_SIZE} total={total}
                showTotal={copy.totalProposals} onChange={setPage}
              />
            </div>
          )}
        </Space>
      )}

      <Modal
        title={copy.rejectModalTitle} open={rejectTarget !== null}
        confirmLoading={rejecting} okText={copy.rejectConfirm}
        okButtonProps={{ danger: true }} cancelText={copy.cancel}
        onOk={() => void handleConfirmReject()}
        onCancel={() => { setRejectTarget(null); setRejectReason(''); }}
        destroyOnHidden
      >
        <Space orientation="vertical" size={10} style={{ width: '100%' }}>
          {rejectTarget && <Text strong>{rejectTarget.title}</Text>}
          <Text type="secondary">{copy.rejectModalHint}</Text>
          <Input.TextArea
            rows={4} maxLength={2000} showCount value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder={copy.rejectReasonPlaceholder}
            data-testid="evolution-reject-reason-input"
          />
        </Space>
      </Modal>
    </Space>
  );
}

export default EmployeeEvolutionProposalsPanel;
