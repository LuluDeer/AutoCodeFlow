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
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkbenchSessionDetail } from '../../../pages/workbench/types-public';
import { clip, formatTime } from '../../../pages/workbench/format';

export interface InspectorNotesProps {
  detail: WorkbenchSessionDetail | null;
  verification: { cardHash?: string; policyGeneration?: string } | null | undefined;
  historySteps: WorkbenchSessionDetail['steps'];
  hasVerification: boolean;
  notesHasBody: boolean;
  /** 历史步骤跳转：由 Inspector 经 InspectorNavigation 转交给时间线步骤锚点。 */
  onJumpToStep: (seq: number) => void;
}

// 历史行由 div 改为原生 button（可点、可键盘聚焦）：只复位 UA 按钮盒的
// 底色/字体/对齐/边框，保留 .cxwb-history-row 自带的下分隔线与内距
// （本切片写域不含 workbench-v5.css，故以局部内联复位）。
const HISTORY_JUMP_STYLE: CSSProperties = {
  width: '100%',
  appearance: 'none',
  borderTop: 0,
  borderRight: 0,
  borderLeft: 0,
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
};

export default function InspectorNotes({
  detail,
  verification,
  historySteps,
  hasVerification,
  notesHasBody,
  onJumpToStep,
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
              <button
                key={step.seq}
                type="button"
                className="cxwb-history-row"
                style={HISTORY_JUMP_STYLE}
                data-testid="workbench-history-jump"
                data-step-seq={step.seq}
                aria-label={t('workbench.v2.jumpToStep', { seq: step.seq })}
                title={t('workbench.v2.jumpToStep', { seq: step.seq })}
                onClick={() => onJumpToStep(step.seq)}
              >
                <span className="cxwb-artifact-meta">#{step.seq} · {formatTime(step.createdAt)}</span>
                <span>{clip(step.content || step.contentPreview || '', 120)}</span>
              </button>
            ))}
          </div>
        ) : <p className="cxwb-section-empty cxwb-section-empty--inline">{t('workbench.v2.noHistory')}</p>}
      </div>

      {notesHasBody ? <p className="cxwb-readonly">{t('workbench.v2.readOnlyNote')}</p> : null}
    </div>
  );
}
