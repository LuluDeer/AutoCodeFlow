/**
 * 对话流原子组件（产品级重构）：用户消息卡、助手结论卡、审批卡、可行动提示卡。
 * 只承载业务语义；工具调用、步骤编号、diff、回退全部留在「执行过程」高级折叠区。
 */
import React, { useState } from 'react';
import Icon from '../../components/Icon';
import type { LocalApproval } from '../types';
import { formatClock } from '../view-model';
import { t } from './shared';
import type { Decision, DecisionExtras } from './shared';
import { lt } from '../texts';
import type { ApprovalScope } from '../types';

export function ConversationMessage({
  role,
  text,
  detail,
  time,
}: {
  role: 'user' | 'assistant';
  text: string;
  detail?: string;
  time?: string;
}): React.JSX.Element {
  const isUser = role === 'user';
  return (
    <article className={`wb-msg is-${isUser ? 'user' : 'assistant'}`}>
      <div className="wb-msg-avatar" aria-hidden="true">
        <Icon name={isUser ? 'user' : 'bot'} className="wb-msg-avatar-icon" />
      </div>
      <div className="wb-msg-body">
        <div className="wb-msg-meta">
          <strong>{isUser ? lt('localWb4.conversation.you') : lt('localWb4.conversation.agent')}</strong>
          {time ? <time dateTime={time}>{formatClock(time)}</time> : null}
        </div>
        <p className="wb-msg-text">{text}</p>
        {detail && detail.trim() ? (
          <details className="wb-msg-detail">
            <summary>{lt('localWb2.conclusion.details')}</summary>
            <pre>{detail}</pre>
          </details>
        ) : null}
      </div>
    </article>
  );
}

function grantLabel(scope: ApprovalScope): string {
  if (scope === 'session') return lt('localWb4.approval.grantSession');
  if (scope === 'workspace') return lt('localWb4.approval.grantWorkspace');
  return lt('localWb2.approval.grantOnce');
}

export function ConversationApprovalCard({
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
  // WB-10：理由输入框只在用户选择「拒绝」后出现；允许仍是一次性提交的正向主操作。
  const [decision, setDecision] = useState<'grant' | 'deny' | null>(null);
  const acting = actingKey === item.key;
  const pending = item.status === 'pending';
  return (
    <article className={`wb-approval-card${pending ? ' is-pending' : ''}`}>
      <div className="wb-approval-icon" aria-hidden="true"><Icon name="shield" className="wb-approval-icon-svg" /></div>
      <div className="wb-approval-body">
        <div className="wb-approval-head">
          <strong>{lt('localWb4.approval.title')}</strong>
          {item.createdAt ? <time dateTime={item.createdAt}>{formatClock(item.createdAt)}</time> : null}
        </div>
        <p className="wb-approval-lead">{lt('localWb4.approval.desc')}</p>
        <p className="wb-approval-action-title">{item.title || t('localWb.approval.untitled')}</p>
        {item.detail ? (
          <p className="wb-approval-impact">
            <span>{lt('localWb4.approval.impact')}</span> {item.detail}
          </p>
        ) : null}

        {pending ? (
          <>
            <div className="wb-approval-fields">
              <label className="wb-field">
                <span>{lt('localWb2.approval.scope')}</span>
                <select value={scope} disabled={acting} aria-busy={acting} onChange={(e) => setScope(e.target.value as ApprovalScope)}>
                  <option value="once">{lt('localWb2.approval.once')}</option>
                  <option value="session">{lt('localWb2.approval.session')}</option>
                  <option value="workspace">{lt('localWb2.approval.workspace')}</option>
                </select>
              </label>
              {decision === 'deny' ? (
                <label className="wb-field">
                  <span>{lt('localWb2.approval.reason')}</span>
                  <input
                    value={reason}
                    maxLength={500}
                    disabled={acting}
                    aria-busy={acting}
                    placeholder={lt('localWb2.approval.reason')}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </label>
              ) : null}
            </div>
            <div className="wb-approval-actions">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={acting}
                aria-busy={acting}
                onClick={() => { setDecision('grant'); onDecide(item.key, 'grant', { scope }); }}
              >
                <Icon name="check" className="icon-xs" />
                {acting ? t('localWb.approval.working') : grantLabel(scope)}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger-subtle"
                disabled={acting}
                aria-busy={acting}
                onClick={() => {
                  if (decision !== 'deny') { setDecision('deny'); return; }
                  onDecide(item.key, 'deny', { reason });
                }}
              >
                {decision === 'deny' ? t('localWb.approval.denyConfirm') : lt('localWb2.approval.deny2')}
              </button>
            </div>
            <details className="wb-approval-technical">
              <summary>{lt('localWb4.approval.technical')}</summary>
              <dl className="wb-kv">
                {item.tool ? <div><dt>{lt('localWb2.approval.tool')}</dt><dd><code>{item.tool}</code></dd></div> : null}
                {item.scope ? <div><dt>{lt('localWb2.approval.currentScope')}</dt><dd><code>{item.scope}</code></dd></div> : null}
                {item.reason ? <div><dt>{lt('localWb2.approval.currentReason')}</dt><dd><span>{item.reason}</span></dd></div> : null}
              </dl>
            </details>
          </>
        ) : (
          <span className={`wb-approval-state is-${item.status}`}>
            {item.status === 'granted' ? t('localWb.approval.granted') : t('localWb.approval.denied')}
          </span>
        )}
      </div>
    </article>
  );
}

export type NoticeTone = 'error' | 'warn' | 'muted';

/** GAP-04：一条提示可带多个动作（最多两个计划动作 + Dismiss），旧单 CTA props 保持兼容。 */
export interface ConversationNoticeAction {
  label: string;
  onClick: () => void;
  testId?: string;
}

export function ConversationNotice({
  tone,
  title,
  description,
  ctaLabel,
  onCta,
  actions,
  technical,
  testId,
}: {
  tone: NoticeTone;
  title: string;
  description?: string;
  ctaLabel?: string;
  onCta?: () => void;
  actions?: ConversationNoticeAction[];
  technical?: string;
  testId?: string;
}): React.JSX.Element {
  return (
    <article className={`wb-notice is-${tone}`} data-testid={testId} role={tone === 'muted' ? 'status' : 'alert'}>
      <Icon name={tone === 'error' ? 'warning' : 'clock'} className="wb-notice-icon" />
      <div className="wb-notice-body">
        <strong>{title}</strong>
        {description ? <p>{description}</p> : null}
        {technical ? (
          <details className="wb-notice-technical">
            <summary>{lt('localWb4.approval.technical')}</summary>
            <pre>{technical}</pre>
          </details>
        ) : null}
      </div>
      {actions && actions.length > 0 ? (
        <div
          className="wb-notice-actions"
          style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', justifyContent: 'flex-end' }}
        >
          {actions.map((action) => (
            <button
              key={action.label}
              type="button"
              className="btn btn-sm btn-outline"
              data-testid={action.testId}
              onClick={action.onClick}
            >{action.label}</button>
          ))}
        </div>
      ) : ctaLabel && onCta ? (
        <button type="button" className="btn btn-sm btn-outline" onClick={onCta}>{ctaLabel}</button>
      ) : null}
    </article>
  );
}
