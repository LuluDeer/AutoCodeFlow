/**
 * 检查面板「事实」页签 —— 从 `WorkbenchInspector` 外提。
 *
 * 操作优先；会话与用量常驻。审批只读，处置仍回主时间线。
 */
import type { ReactNode } from 'react';
import { Button, Typography } from 'antd';
import { ArrowLeftOutlined, CodeOutlined, DownloadOutlined, EyeOutlined, InboxOutlined } from '@ant-design/icons';
import { WorkbenchEmptyState, WorkbenchStatusDot } from '@autocodeflow/workbench-ui';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { artifactsApi } from '../../../api/artifacts';
import type {
  WorkbenchApprovalItem,
  WorkbenchArtifact,
  WorkbenchSessionDetail,
} from '../../../pages/workbench/types-public';
import { clip, formatBytes, formatTime, parseArtifactUrl } from '../../../pages/workbench/format';
import { approvalDisplay, sessionStatusLabel } from '../statusLabel';
import { showApiError } from '../../../utils/error';
import { ContextUsageCard } from './ContextUsage';
import './InspectorFacts.css';

const { Text } = Typography;

export interface InspectorFactsProps {
  detail: WorkbenchSessionDetail | null;
  onFocusTimeline: () => void;
  onFocusApproval: (approvalKey: string) => void;
  onPreview: (artifact: WorkbenchArtifact, trigger: HTMLElement) => void;
  onOpenCanvas?: (artifact: WorkbenchArtifact) => void;
}

const VISIBLE_ITEMS = 3;

function FactRows({ children }: { children: ReactNode[] }) {
  const { t } = useTranslation();
  if (children.length <= VISIBLE_ITEMS) return children;
  return (
    <>
      {children.slice(0, VISIBLE_ITEMS)}
      <details className="cxwb-facts-more">
        <summary>{t('workbench.inspector.moreItems', { count: children.length - VISIBLE_ITEMS })}</summary>
        {children.slice(VISIBLE_ITEMS)}
      </details>
    </>
  );
}

function ApprovalRows({ items, onFocusApproval, collapsible = false }: {
  items: WorkbenchApprovalItem[];
  onFocusApproval: InspectorFactsProps['onFocusApproval'];
  collapsible?: boolean;
}) {
  const { t } = useTranslation();
  const rows = items.map((item) => (
    <button
      key={item.approvalKey}
      type="button"
      className="cxwb-inspector-row"
      data-testid="workbench-inspector-approval"
      title={`${t('workbench.inspector.jumpTimeline')} · ${item.toolName}${item.reason ? ` — ${item.reason}` : ''}`}
      onClick={() => onFocusApproval(item.approvalKey)}
    >
      <WorkbenchStatusDot tone={item.status === 'pending' ? 'warning' : 'neutral'} size="sm" />
      <span className="cxwb-inspector-row-main">
        <span className="cxwb-fact-name">{item.toolName}</span>
        {item.reason ? <span className="cxwb-inspector-row-sub">{clip(item.reason, 90)}</span> : null}
      </span>
      <span className="cxwb-inspector-row-tail">
        {item.status === 'pending'
          ? <ArrowLeftOutlined aria-label={t('workbench.inspector.jumpTimeline')} />
          : approvalDisplay(t, item).status}
      </span>
    </button>
  ));
  return collapsible ? <FactRows>{rows}</FactRows> : rows;
}

function ArtifactRow({ artifact, onPreview, onOpenCanvas }: {
  artifact: WorkbenchArtifact;
  onPreview: InspectorFactsProps['onPreview'];
  onOpenCanvas?: InspectorFactsProps['onOpenCanvas'];
}) {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const canvasLabel = isEn ? 'Live Canvas' : '实时画布';
  const parsed = parseArtifactUrl(artifact);
  return (
    <div data-testid="workbench-artifact" className="cxwb-artifact">
      <div className="cxwb-artifact-main">
        <div className="cxwb-artifact-name" title={artifact.name}>{artifact.name}</div>
        <div className="cxwb-artifact-meta">
          {formatBytes(artifact.size)} · {formatTime(artifact.createdAt)}
        </div>
      </div>
      {parsed ? (
        <div className="cxwb-fact-actions" role="group" aria-label={artifact.name}>
          <Button
            size="small"
            type="text"
            icon={<EyeOutlined aria-hidden />}
            aria-label={t('workbench.artifact.preview')}
            title={t('workbench.artifact.preview')}
            data-testid="workbench-artifact-preview"
            onClick={(event) => onPreview(artifact, event.currentTarget)}
          />
          {onOpenCanvas ? (
            <Button
              size="small"
              type="text"
              icon={<CodeOutlined aria-hidden />}
              aria-label={canvasLabel}
              title={canvasLabel}
              data-testid="workbench-artifact-live-canvas"
              onClick={() => onOpenCanvas(artifact)}
            />
          ) : null}
          <Button
            size="small"
            type="text"
            icon={<DownloadOutlined aria-hidden />}
            aria-label={t('workbench.artifact.download')}
            title={t('workbench.artifact.download')}
            data-testid="workbench-artifact-download"
            onClick={() => {
              void artifactsApi.downloadArtifact(parsed.execId, parsed.name).catch((error: unknown) => {
                showApiError(error, t('workbench.action.failed'));
              });
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

export default function InspectorFacts({
  detail,
  onFocusTimeline,
  onFocusApproval,
  onPreview,
  onOpenCanvas,
}: InspectorFactsProps) {
  const { t } = useTranslation();
  const artifactLabel = t('workbench.inspector.artifacts');

  if (!detail) {
    return (
      <div className="cxwb-inspector-scroll" data-testid="workbench-inspector-facts">
        {/*
         * R31 共享空态接入：无会话提示改由 @autocodeflow/workbench-ui 的
         * WorkbenchEmptyState 承担结构；根节点保留既有 data-testid 与
         * cx-empty / cxwb-inspector-zero 选择器，三个槽位仍走既有
         * cx-empty-title / cx-empty-desc / cxwb-intro-list 类与文案键，
         * 因此既有断言与视觉口径不变。
         */}
        <WorkbenchEmptyState
          className="cx-empty cxwb-inspector-zero"
          data-testid="workbench-inspector-zero"
          icon={<InboxOutlined />}
          title={<p className="cx-empty-title">{t('console.wb.inspectorEmpty')}</p>}
          description={<p className="cx-empty-desc">{t('console.wb.inspectorEmptyDesc')}</p>}
          action={(
            <ul className="cxwb-intro-list cxwb-inspector-zero-list">
              <li>{t('workbench.v2.planSummary')}</li>
              <li>{t('workbench.v2.pendingApprovals')}</li>
              <li>{artifactLabel}</li>
            </ul>
          )}
        />
      </div>
    );
  }

  const { sessionId, phase, waitingFor, conclusion } = detail;
  const approvalItems = detail.approvalItems ?? [];
  const artifacts = detail.artifacts ?? [];
  const pending = approvalItems.filter((item) => item.status === 'pending');
  const decided = approvalItems.filter((item) => item.status !== 'pending');
  const hasConclusion = conclusion != null && conclusion !== '';
  // 后端等待标记包含审批号。匹配时在待审批区展示，不再开一个仅含标记的「计划」区。
  const approvalId = waitingFor?.match(/^approval:(.+)$/)?.[1];
  const waitingOnPending = approvalId && pending.some((item) => item.approvalKey === approvalId);
  const planPhase = phase !== detail.status ? phase : undefined;
  const hasPlan = planPhase || (waitingFor && !waitingOnPending) || hasConclusion;
  const empty = !hasPlan && !approvalItems.length && !artifacts.length;
  const timelineJump = (
    <Button
      size="small"
      type="text"
      className="cxwb-inspector-jump"
      data-testid="workbench-inspector-approval-jump"
      onClick={onFocusTimeline}
    >
      {t('workbench.inspector.jumpTimeline')}
    </Button>
  );

  return (
    <div className="cxwb-inspector-scroll cxwb-facts" data-testid="workbench-inspector-facts">
      {pending.length > 0 ? (
        <section className="cxwb-section cxwb-facts-pending">
          <div className="cxwb-fact-heading">
            <h3 className="cxwb-section-head">
              <span className="cxwb-section-title">{t('workbench.v2.pendingApprovals')}</span>
              <span className="cxwb-section-count">{pending.length}</span>
            </h3>
            {timelineJump}
          </div>
          <ApprovalRows items={pending} onFocusApproval={onFocusApproval} />
          {waitingOnPending ? (
            <div className="cxwb-fact cxwb-fact-id">
              <span>{t('workbench.inspector.approvalId')}</span>
              <span className="cxwb-fact-value">{approvalId}</span>
            </div>
          ) : null}
        </section>
      ) : null}

      {artifacts.length > 0 ? (
        <section className="cxwb-section">
          <h3 className="cxwb-section-head">
            <span className="cxwb-section-title">{artifactLabel}</span>
            <span className="cxwb-section-count">{artifacts.length}</span>
          </h3>
          <div className="cxwb-artifact-list">
            <FactRows>
              {artifacts.map((artifact) => (
                <ArtifactRow key={artifact.id} artifact={artifact} onPreview={onPreview} onOpenCanvas={onOpenCanvas} />
              ))}
            </FactRows>
            <Link className="cxwb-inspector-link" to="/artifacts">
              {t('console.wb.artifactOpen')}
              <span aria-hidden="true">→</span>
            </Link>
          </div>
        </section>
      ) : null}

      {hasPlan ? (
        <section className="cxwb-section">
          <h3 className="cxwb-section-head cxwb-section-title">{t('workbench.inspector.plan')}</h3>
          <div className="cxwb-fact-list">
            {planPhase ? (
              <div className="cxwb-fact">
                <span>{t('workbench.inspector.phase')}</span>
                <span className="cxwb-fact-value">{planPhase}</span>
              </div>
            ) : null}
            {waitingFor && !waitingOnPending ? (
              <div className="cxwb-fact">
                <span>{approvalId ? t('workbench.inspector.awaitingApproval') : t('workbench.inspector.waiting')}</span>
                <span className="cxwb-fact-value">{approvalId ?? waitingFor}</span>
              </div>
            ) : null}
            {hasConclusion ? (
              <div className="cxwb-fact cxwb-fact--stack">
                <span>{t('workbench.timeline.conclusion')}</span>
                <span className="cxwb-fact-value cxwb-fact-value--block">
                  {typeof conclusion === 'string' ? conclusion : JSON.stringify(conclusion, null, 2)}
                </span>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {decided.length > 0 ? (
        <section className="cxwb-section">
          <h3 className="cxwb-section-head">
            <span className="cxwb-section-title">{t('workbench.inspector.decidedApprovals')}</span>
            <span className="cxwb-section-count">{decided.length}</span>
          </h3>
          <ApprovalRows items={decided} onFocusApproval={onFocusApproval} collapsible />
          {!pending.length ? timelineJump : null}
        </section>
      ) : null}

      <section className="cxwb-section cxwb-facts-meta">
        {phase && !planPhase ? (
          <div className="cxwb-facts-session">
            <span>{t('workbench.inspector.phase')}</span>
            <span className="cxwb-fact-value">{sessionStatusLabel(t, phase)}</span>
          </div>
        ) : null}
        <div className="cxwb-facts-session">
          <h3 className="cxwb-section-title">{t('workbench.inspector.session')}</h3>
          <Text className="cxwb-fact-value" copyable={{ text: sessionId }} title={sessionId}>
            {sessionId.length > 16 ? `${sessionId.slice(0, 8)}…${sessionId.slice(-4)}` : sessionId}
          </Text>
        </div>
        <ContextUsageCard detail={detail} />
      </section>
      {empty ? (
        <p className="cxwb-facts-empty" data-testid="workbench-inspector-empty-facts">
          <InboxOutlined aria-hidden />
          {t('workbench.inspector.emptyFacts')}
        </p>
      ) : null}
    </div>
  );
}
