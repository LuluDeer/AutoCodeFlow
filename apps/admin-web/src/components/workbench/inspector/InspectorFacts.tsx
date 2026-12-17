/**
 * 检查面板「事实」页签 —— 从 `WorkbenchInspector` 外提。
 *
 * 为什么单独成文件：`WorkbenchInspector` 的主函数体已越过 300 行的函数体上限
 * （探测器按**最长函数体**计，页内局部 `renderXxx()` 不减少任何行）。这一页签
 * 是纯展示：3 个统计块 + 计划/审批/产物/文件上下文四段行化列表，全部只依赖
 * 传入的 `detail` 与两个跳转回调，没有自己的 state。
 *
 * 纯搬移：`data-testid`（workbench-inspector-facts / -zero / inspector-approval /
 * workbench-artifact / -preview / -download / -approval-jump）、CSS 类名、
 * `clip(...)` 截断长度（90 / 120 不适用本文件）、`parseArtifactUrl` 的可用性判据
 * 与 `Button` 的属性一律逐字保留。
 */
import { Button, Typography } from 'antd';
import { DownloadOutlined, EyeOutlined, InboxOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { artifactsApi } from '../../../api/artifacts';
import type {
  WorkbenchApprovalItem,
  WorkbenchArtifact,
  WorkbenchSessionDetail,
} from '../../../pages/workbench/types-public';
import { clip, formatBytes, formatTime, parseArtifactUrl } from '../../../pages/workbench/format';
import { approvalStatusLabel } from '../statusLabel';
import { ContextUsageCard } from './ContextUsage';

const { Text } = Typography;

export interface InspectorFactsProps {
  detail: WorkbenchSessionDetail | null;
  hasPlan: boolean;
  approvals: WorkbenchApprovalItem[];
  artifacts: WorkbenchArtifact[];
  pendingApprovals: number;
  decidedApprovals: number;
  artifactLabel: string;
  onFocusTimeline: () => void;
  onFocusApproval: (approvalKey: string) => void;
  onPreview: (artifact: WorkbenchArtifact) => void;
}

export default function InspectorFacts({
  detail,
  hasPlan,
  approvals,
  artifacts,
  pendingApprovals,
  decidedApprovals,
  artifactLabel,
  onFocusTimeline,
  onFocusApproval,
  onPreview,
}: InspectorFactsProps) {
  const { t } = useTranslation();

  if (!detail) {
    return (
      <div className="cxwb-inspector-scroll" data-testid="workbench-inspector-facts">
        <div className="cx-empty cxwb-inspector-zero" data-testid="workbench-inspector-zero">
          <span className="cx-empty-icon" aria-hidden="true"><InboxOutlined /></span>
          <p className="cx-empty-title">{t('console.wb.inspectorEmpty')}</p>
          <p className="cx-empty-desc">{t('console.wb.inspectorEmptyDesc')}</p>
          <ul className="cxwb-intro-list cxwb-inspector-zero-list">
            <li>{t('workbench.v2.planSummary')}</li>
            <li>{t('workbench.v2.pendingApprovals')}</li>
            <li>{t('workbench.inspector.artifacts', { count: '' }).replace(/[（(]\s*[）)]/, '')}</li>
          </ul>
        </div>
      </div>
    );
  }

  return (
    <div className="cxwb-inspector-scroll" data-testid="workbench-inspector-facts">
      <div className="cxwb-stat-grid" aria-label={t('workbench.v2.sessionHead')}>
        <div className="cxwb-stat">
          <span className="cxwb-stat-value">{hasPlan ? 1 : 0}</span>
          <span className="cxwb-stat-label">{t('workbench.inspector.plan')}</span>
        </div>
        <div className="cxwb-stat">
          <span className={`cxwb-stat-value${pendingApprovals > 0 ? ' cxwb-stat-value--warn' : ''}`}>{pendingApprovals}</span>
          <span className="cxwb-stat-label">{t('workbench.v2.pendingApprovals')}</span>
        </div>
        <div className="cxwb-stat">
          <span className="cxwb-stat-value">{artifacts.length}</span>
          <span className="cxwb-stat-label">{artifactLabel}</span>
        </div>
      </div>

      <ContextUsageCard detail={detail} />

      <div className="cxwb-section">
        <div className="cxwb-section-head">
          <span className="cxwb-section-title">{t('workbench.inspector.session')}</span>
        </div>
        <div className="cxwb-fact">
          <Text className="cxwb-fact-value" copyable={{ text: detail.sessionId }}>
            {detail.sessionId.slice(0, 8)}…
          </Text>
        </div>
      </div>

      <div className="cxwb-section">
        <div className="cxwb-section-head">
          <span className="cxwb-section-title">{t('workbench.inspector.plan')}</span>
        </div>
        {hasPlan ? (
          <div className="cxwb-fact-list">
            {detail?.phase ? (
              <div className="cxwb-fact">
                <span>{t('workbench.inspector.phase')}</span>
                <span className="cxwb-fact-value">{detail.phase}</span>
              </div>
            ) : null}
            {detail?.waitingFor ? (
              <div className="cxwb-fact">
                <span>{t('workbench.inspector.waiting')}</span>
                <span className="cxwb-fact-value">{detail.waitingFor}</span>
              </div>
            ) : null}
            {detail?.conclusion ? (
              <div className="cxwb-fact cxwb-fact--stack">
                <span>{t('workbench.timeline.conclusion')}</span>
                <span className="cxwb-fact-value cxwb-fact-value--block">
                  {typeof detail.conclusion === 'string'
                    ? detail.conclusion
                    : JSON.stringify(detail.conclusion, null, 2)}
                </span>
              </div>
            ) : null}
          </div>
        ) : <p className="cxwb-section-empty cxwb-section-empty--inline">{t('workbench.inspector.noPlan')}</p>}
      </div>

      <div className="cxwb-section">
        <div className="cxwb-section-head">
          <span className="cxwb-section-title">{t('workbench.v2.pendingApprovals')}</span>
          <span className="cxwb-section-count">{approvals.length}</span>
        </div>
        {approvals.length > 0 ? (
          <>
            <div className="cxwb-fact">
              <span>{t('workbench.inspector.approvalSummary', { pending: pendingApprovals, decided: decidedApprovals })}</span>
            </div>
            {approvals.map((item) => (
              <button
                key={item.approvalKey}
                type="button"
                className="cxwb-inspector-row"
                data-testid="workbench-inspector-approval"
                title={t('workbench.inspector.jumpTimeline')}
                onClick={() => onFocusApproval(item.approvalKey)}
              >
                <span className={`cxwb-dot cxwb-dot--${item.status === 'pending' ? 'warning' : 'default'}`} aria-hidden="true" />
                <span className="cxwb-inspector-row-main">
                  <span className="cxwb-fact-name">{item.toolName}</span>
                  {item.reason ? <span className="cxwb-inspector-row-sub">{clip(item.reason, 90)}</span> : null}
                </span>
                <span className="cxwb-inspector-row-tail">{approvalStatusLabel(t, item.status)}</span>
              </button>
            ))}
            <Button
              size="small"
              type="text"
              className="cxwb-inspector-jump"
              data-testid="workbench-inspector-approval-jump"
              onClick={onFocusTimeline}
            >
              {t('workbench.inspector.jumpTimeline')}
            </Button>
          </>
        ) : <p className="cxwb-section-empty cxwb-section-empty--inline">{t('workbench.inspector.noApprovals')}</p>}
      </div>

      <div className="cxwb-section">
        <div className="cxwb-section-head">
          <span className="cxwb-section-title">{artifactLabel}</span>
          <span className="cxwb-section-count">{artifacts.length}</span>
        </div>
        {artifacts.length > 0 ? (
          <div className="cxwb-artifact-list">
            {artifacts.map((artifact) => {
              const parsed = parseArtifactUrl(artifact);
              return (
                <div key={artifact.id} data-testid="workbench-artifact" className="cxwb-artifact">
                  <div className="cxwb-artifact-main">
                    <div className="cxwb-artifact-name" title={artifact.name}>{artifact.name}</div>
                    <div className="cxwb-artifact-meta">
                      {formatBytes(artifact.size)} · {formatTime(artifact.createdAt)}
                    </div>
                  </div>
                  {parsed ? (
                    <Button
                      size="small"
                      type="text"
                      icon={<EyeOutlined aria-hidden />}
                      aria-label={t('workbench.artifact.preview')}
                      title={t('workbench.artifact.preview')}
                      data-testid="workbench-artifact-preview"
                      onClick={() => onPreview(artifact)}
                    />
                  ) : null}
                  {parsed ? (
                    <Button
                      size="small"
                      type="text"
                      icon={<DownloadOutlined aria-hidden />}
                      aria-label={t('workbench.artifact.download')}
                      title={t('workbench.artifact.download')}
                      data-testid="workbench-artifact-download"
                      onClick={() => { void artifactsApi.downloadArtifact(parsed.execId, parsed.name); }}
                    />
                  ) : null}
                </div>
              );
            })}
            <Link className="cxwb-inspector-link" to="/artifacts">
              {t('console.wb.artifactOpen')}
              <span aria-hidden="true">→</span>
            </Link>
          </div>
        ) : <p className="cxwb-section-empty cxwb-section-empty--inline">{t('workbench.inspector.noArtifacts')}</p>}
      </div>

      <div className="cxwb-section">
        <div className="cxwb-section-head">
          <span className="cxwb-section-title">{t('workbench.v2.fileContext')}</span>
          <span className="cxwb-section-count">{artifacts.length}</span>
        </div>
        {artifacts.length > 0 ? (
          <div className="cxwb-fact-list">
            {artifacts.map((artifact) => (
              <div key={artifact.id} className="cxwb-fact">
                <span className="cxwb-fact-name">{artifact.name}</span>
                <span className="cxwb-fact-value">{formatBytes(artifact.size)}</span>
              </div>
            ))}
          </div>
        ) : <p className="cxwb-section-empty cxwb-section-empty--inline">{t('workbench.v2.noFileContext')}</p>}
      </div>
    </div>
  );
}
