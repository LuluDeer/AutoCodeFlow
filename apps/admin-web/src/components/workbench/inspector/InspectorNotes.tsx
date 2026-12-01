/**
 * 检查面板「说明」页签 —— 从 `WorkbenchInspector` 外提。
 *
 * 为什么单独成文件：`WorkbenchInspector` 主函数体已越过 300 行函数体上限
 * （探测器按**最长函数体**计）。本页签是纯展示：引导、校验详情、历史三步，
 * 只读 `detail` / `verification` 两个 props，无自身状态。
 *
 * 纯搬移：`data-testid`（workbench-inspector-notes / -intro）、
 * `historySteps` 的「倒序取前 5 条」口径、`clip(..., 120)` 截断、
 * `workbench.v2.readOnlyNote` 的显示条件（`notesHasBody`）逐字保留。
 */
import { useTranslation } from 'react-i18next';
import type { WorkbenchSessionDetail } from '../../../pages/workbench/types-public';
import { clip, formatTime } from '../../../pages/workbench/format';

export interface InspectorNotesProps {
  detail: WorkbenchSessionDetail | null;
  verification: { cardHash?: string; policyGeneration?: string } | null | undefined;
  historySteps: WorkbenchSessionDetail['steps'];
  hasVerification: boolean;
  notesHasBody: boolean;
}

export default function InspectorNotes({
  detail,
  verification,
  historySteps,
  hasVerification,
  notesHasBody,
}: InspectorNotesProps) {
  const { t } = useTranslation();

  return (
    <div className="cxwb-inspector-scroll" data-testid="workbench-inspector-notes">
      {detail ? null : (
        <div className="cxwb-section" data-testid="workbench-inspector-intro">
          <div className="cxwb-section-head">
            <span className="cxwb-section-title">{t('workbench.layout.inspector')}</span>
          </div>
          <p className="cxwb-section-empty cxwb-section-empty--inline">{t('workbench.v2.topValue')}</p>
          <ul className="cxwb-intro-list">
            <li>{t('workbench.v2.conversation')}</li>
            <li>{t('workbench.v2.planSummary')}</li>
            <li>{t('workbench.v2.pendingApprovals')}</li>
            <li>{t('workbench.v2.fileContext')}</li>
            <li>{t('workbench.v2.history')}</li>
          </ul>
        </div>
      )}

      {hasVerification ? (
        <div className="cxwb-section">
          <div className="cxwb-section-head">
            <span className="cxwb-section-title">{t('workbench.inspector.verification')}</span>
          </div>
          {verification?.cardHash ? (
            <div className="cxwb-fact cxwb-fact--stack">
              <span className="cxwb-fact-value cxwb-fact-value--block">
                {t('workbench.history.cardHash', { hash: verification.cardHash })}
              </span>
            </div>
          ) : null}
          {verification?.policyGeneration ? (
            <div className="cxwb-fact cxwb-fact--stack">
              <span className="cxwb-fact-value cxwb-fact-value--block">
                {t('workbench.history.generation', { generation: verification.policyGeneration })}
              </span>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="cxwb-section">
        <div className="cxwb-section-head">
          <span className="cxwb-section-title">{t('workbench.v2.history')}</span>
          <span className="cxwb-section-count">{historySteps.length}</span>
        </div>
        {historySteps.length > 0 ? (
          <div className="cxwb-fact-list">
            {historySteps.map((step) => (
              <div key={step.seq} className="cxwb-history-row">
                <span className="cxwb-artifact-meta">#{step.seq} · {formatTime(step.createdAt)}</span>
                <span>{clip(step.content || step.contentPreview || '', 120)}</span>
              </div>
            ))}
          </div>
        ) : <p className="cxwb-section-empty cxwb-section-empty--inline">{t('workbench.v2.noHistory')}</p>}
      </div>

      {notesHasBody ? <p className="cxwb-readonly">{t('workbench.v2.readOnlyNote')}</p> : null}
    </div>
  );
}
