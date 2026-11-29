/**
 * 本地 Agent 工作台的共享小组件与类型。
 * Round2 C-UI：ApprovalList 加 scope 三态 + 拒绝理由；StepRow 按 toolPart 结构化渲染。
 */
import React, { useState } from 'react';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
import {
  formatClock,
  formatDiff,
  formatStepArgs,
  hasChange,
  isConclusionStep,
  isToolPart,
  sanitizeToolText,
  statusTone,
  stepKindLabelKey,
} from '../view-model';
import type { ApprovalScope, LocalApproval, LocalSessionStatus, LocalStep } from '../types';
import { lt } from '../texts';

export type CfgText = (key: string, ...args: (string | number | boolean)[]) => string;
export type Decision = 'grant' | 'deny';
export interface DecisionExtras {
  scope?: ApprovalScope;
  reason?: string;
}
export type Drawer = 'none' | 'rail' | 'inspector';

/** 与原页面同源的文本函数（i18n 解析口径完全一致）。 */
export const t: CfgText = createCfgTexts(resolveRendererLocale(() => navigator.language));

export function StatusChip({ status, text }: { status: LocalSessionStatus | undefined; text: string }): React.JSX.Element {
  return <span className={`localwb-status is-${statusTone(status)}`}>{text}</span>;
}

function ApprovalCard({
  item,
  actingKey,
  onDecide,
}: {
  item: LocalApproval;
  actingKey: string | null;
  onDecide: (key: string, decision: Decision, extras?: DecisionExtras) => void;
}): React.JSX.Element {
  const [scope, setScope] = useState<ApprovalScope>('once');
  const [reason, setReason] = useState('');
  const disabled = actingKey !== null;
  return (
    <article className={`localwb-approval is-${item.status}`}>
      <div className="localwb-approval-head">
        <strong>{item.title || t('localWb.approval.untitled')}</strong>
        <time>{formatClock(item.createdAt)}</time>
      </div>
      {item.detail ? <p className="localwb-approval-detail">{item.detail}</p> : null}
      {item.tool ? <p className="localwb-approval-tool"><code>{item.tool}</code></p> : null}
      {item.scope ? <p className="localwb-approval-scope-current">{item.scope}</p> : null}
      {item.reason ? <p className="localwb-approval-reason-current">{item.reason}</p> : null}
      {item.status === 'pending' ? (
        <>
          <label className="localwb-approval-field">
            <span>{lt('localWb2.approval.scope')}</span>
            <select value={scope} disabled={disabled} onChange={(e) => setScope(e.target.value as ApprovalScope)}>
              <option value="once">{lt('localWb2.approval.once')}</option>
              <option value="session">{lt('localWb2.approval.session')}</option>
              <option value="workspace">{lt('localWb2.approval.workspace')}</option>
            </select>
          </label>
          <label className="localwb-approval-field">
            <input
              className="localwb-approval-reason"
              value={reason}
              maxLength={500}
              disabled={disabled}
              placeholder={lt('localWb2.approval.reason')}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <div className="localwb-approval-actions">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={disabled}
              onClick={() => onDecide(item.key, 'grant', { scope })}
            >
              {actingKey === item.key
                ? t('localWb.approval.working')
                : lt('localWb2.approval.grant2')}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-outline"
              disabled={disabled}
              onClick={() => onDecide(item.key, 'deny', { reason })}
            >
              {lt('localWb2.approval.deny2')}
            </button>
          </div>
        </>
      ) : (
        <div className="localwb-approval-actions">
          <span className={`localwb-approval-state is-${item.status}`}>
            {item.status === 'granted' ? t('localWb.approval.granted') : t('localWb.approval.denied')}
          </span>
        </div>
      )}
    </article>
  );
}

export function ApprovalList({
  items,
  actingKey,
  onDecide,
}: {
  items: LocalApproval[];
  actingKey: string | null;
  onDecide: (key: string, decision: Decision, extras?: DecisionExtras) => void;
}): React.JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <div className="localwb-approvals">
      {items.map((item) => (
        <ApprovalCard key={item.key} item={item} actingKey={actingKey} onDecide={onDecide} />
      ))}
    </div>
  );
}

export function StepRow({ step, texts }: { step: LocalStep; texts: CfgText }): React.JSX.Element {
  const args = formatStepArgs(step.toolArgs);
  const isTool = step.kind === 'tool';
  const isConclusion = isConclusionStep(step);
  const hasDetail = typeof step.detail === 'string' && step.detail.trim() !== '';
  const part = isToolPart(step.toolPart) ? step.toolPart : null;
  const diff = hasChange(step) ? formatDiff(step.toolPart?.change) : null;
  return (
    <article className={`localwb-step kind-${step.kind}${isConclusion ? ' is-conclusion' : ''}`}>
      <div className="localwb-step-head">
        <span className="localwb-step-seq">#{step.seq}</span>
        <span className="localwb-step-kind">
          {isConclusion ? lt('localWb.step.assistant') : texts(stepKindLabelKey(step.kind))}
        </span>
        <strong className={`localwb-step-summary${isConclusion ? ' is-conclusion-summary' : ''}`}>{step.summary}</strong>
        {step.toolName ? <code className="localwb-step-tool">{step.toolName}</code> : null}
        {part ? (
          <span className={`localwb-tool-badge is-${part.status}`}>{lt(`localWb2.tool.${part.status}`)}</span>
        ) : null}
        <time className="localwb-step-time">{formatClock(step.timestamp)}</time>
      </div>
      {isConclusion && hasDetail ? (
        // 结论默认展开、不折叠：用户一眼看到 agent 到底交付了什么。
        <div className="localwb-step-detail is-conclusion-detail">
          <div className="localwb-step-detail-row">
            <span>{lt('localWb2.conclusion.details')}</span>
            <pre>{step.detail}</pre>
          </div>
        </div>
      ) : part ? (
        <details className="localwb-step-detail">
          <summary>{texts('localWb.timeline.details')}</summary>
          <div className="localwb-step-detail-row">
            <span>{lt('localWb2.tool.input')}</span>
            <pre>{sanitizeToolText(part.input, 1000) || texts('localWb.timeline.noArgs')}</pre>
          </div>
          <div className="localwb-step-detail-row">
            <span>{lt('localWb2.tool.output')}</span>
            <pre>{sanitizeToolText(part.output, 2000) || lt('localWb2.tool.noOutput')}</pre>
          </div>
        </details>
      ) : ((isTool || hasDetail || args !== '') ? (
        <details className="localwb-step-detail">
          <summary>{texts('localWb.timeline.details')}</summary>
          {step.toolName ? (
            <div className="localwb-step-detail-row">
              <span>{texts('localWb.timeline.toolName')}</span>
              <code>{step.toolName}</code>
            </div>
          ) : null}
          <div className="localwb-step-detail-row">
            <span>{texts('localWb.timeline.args')}</span>
            <pre>{args || texts('localWb.timeline.noArgs')}</pre>
          </div>
          {hasDetail ? (
            <div className="localwb-step-detail-row">
              <span>{texts('localWb.timeline.detail')}</span>
              <pre>{step.detail}</pre>
            </div>
          ) : null}
        </details>
      ) : null)}
      {diff ? (
        <details className="localwb-diff">
          <summary>{lt('localWb2.diff.view')}</summary>
          <p className="localwb-diff-caption">{lt('localWb2.diff.content')}</p>
          <div className="localwb-diff-path"><code>{diff.path}</code></div>
          <div className="localwb-step-detail-row">
            <span>{lt('localWb2.diff.before')}</span>
            <pre
              className="localwb-diff-before"
              style={{ color: '#fca5a5', backgroundColor: 'rgba(127, 29, 29, 0.25)' }}
            >{diff.before}</pre>
          </div>
          <div className="localwb-step-detail-row">
            <span>{lt('localWb2.diff.after')}</span>
            <pre
              className="localwb-diff-after"
              style={{ color: '#86efac', backgroundColor: 'rgba(20, 83, 45, 0.25)' }}
            >{diff.after}</pre>
          </div>
          {diff.redacted ? <p className="localwb-diff-hint" role="note">{lt('localWb2.diff.redacted')}</p> : null}
          {diff.truncated ? <p className="localwb-diff-hint">{lt('localWb2.diff.truncated')}</p> : null}
        </details>
      ) : null}
    </article>
  );
}
