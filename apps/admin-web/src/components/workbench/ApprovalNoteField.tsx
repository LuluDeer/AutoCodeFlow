/**
 * R34 · 审批卡的可选附言输入（受控）。
 *
 * 只由 ApprovalCard 在「pending 且 canDecide 或 canWithdraw」时渲染。
 * maxLength=500 + 字数计数是第一道防线；提交前 trim / 超长拒发在卡片与
 * useAutoGrant 里再做一次（粘贴/程序化赋值可以绕过原生 maxLength）。
 * 文案全部走 i18n（workbench.approval.note*），不在组件里写死中文。
 *
 * 这里用原生 textarea（等价 antd TextArea 的 maxLength/showCount 语义）而不是
 * antd Input.TextArea：后者无条件挂 ResizeObserver，会让既有的 WorkbenchTimeline
 * 用例（没有 ResizeObserver 桩）在渲染附言时直接抛 ReferenceError。
 */
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { APPROVAL_NOTE_MAX_LENGTH } from './approvalNote';

export interface ApprovalNoteFieldProps {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}

export default function ApprovalNoteField({ value, onChange, disabled = false }: ApprovalNoteFieldProps) {
  const { t } = useTranslation();
  const hintId = useId();
  const countId = useId();
  const label = t('workbench.approval.noteLabel');
  return (
    <div className="cxwb-approval-note cxwb-approval-note--inline">
      <input
        type="text"
        className="cxwb-approval-note-input"
        aria-label={label}
        aria-describedby={`${hintId} ${countId}`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        maxLength={APPROVAL_NOTE_MAX_LENGTH}
        disabled={disabled}
        placeholder={t('workbench.approval.notePlaceholder')}
        data-testid="workbench-approval-note"
      />
      <span
        id={hintId}
        className="cxwb-sr-only"
        data-testid="workbench-approval-note-hint"
      >
        {t('workbench.approval.noteHint')}
      </span>
      <span
        id={countId}
        className={`cxwb-approval-note-count ant-input-data-count${value.length === 0 ? ' cxwb-sr-only' : ''}`}
        data-testid="workbench-approval-note-count"
      >
        {`${value.length} / ${APPROVAL_NOTE_MAX_LENGTH}`}
      </span>
    </div>
  );
}
