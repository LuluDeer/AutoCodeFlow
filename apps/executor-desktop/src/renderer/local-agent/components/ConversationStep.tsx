/**
 * 对话流原子组件（产品级重构）：用户消息卡、助手结论卡、审批卡、可行动提示卡。
 * 只承载业务语义；工具调用、步骤编号、diff、回退全部留在「执行过程」高级折叠区。
 */
import React, { useState } from 'react';
import Icon from '../../components/Icon';
import type { LocalApproval, LocalSession, LocalStep } from '../types';
import { formatClock } from '../view-model';
import { t } from './shared';
import type { Decision, DecisionExtras } from './shared';
import { lt } from '../texts';
import type { ApprovalScope } from '../types';
// P1 S3：追加式导入，既有 CV-11/12/13 改动不动。
import type { AskMessagePayload, MessageViewMeta } from '../types';
import { decisionDeepLink } from '../view-model';

/**
 * 会话对话轮次：只保留 user/assistant 步骤。
 * CV-12：0 步 idle 会话不再拿标题冒充用户消息（由空态卡接手）；
 * failed/running 等非 idle 或已有历史步骤时维持原 fallback。
 */
export function conversationTurns(session: LocalSession): Array<{ role: 'user' | 'assistant'; step: LocalStep }> {
  const turns: Array<{ role: 'user' | 'assistant'; step: LocalStep }> = [];
  const ordered = Array.isArray(session.steps) ? [...session.steps].sort((a, b) => a.seq - b.seq) : [];
  for (const step of ordered) {
    if (step.kind === 'user' || step.kind === 'assistant') turns.push({ role: step.kind, step });
  }
  const idleWithoutSteps = session.status === 'idle' && ordered.length === 0;
  if (turns.length === 0 && session.goal && !idleWithoutSteps) {
    turns.push({
      role: 'user',
      step: { seq: 0, kind: 'user', summary: session.goal, timestamp: session.createdAt },
    });
  }
  return turns;
}

/** CV-11：轻量分段结果的纯数据形状（渲染层只做元素映射，不做 HTML 拼接）。 */
export type MessageSegment =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string; lang: string }
  | { type: 'inlineCode'; text: string }
  | { type: 'url'; text: string; href: string };

const FENCE_OPEN = /^\s*```([A-Za-z0-9_+.#-]*)\s*$/;
const FENCE_CLOSE = /^\s*```\s*$/;
const URL_PATTERN = /https?:\/\/[^\s<>"'`\u4e00-\u9fff，。；：！？（）【】《》]+/g;
const URL_TRAILING_PUNCT = /[.,;:!?，。；：！？]+$/u;

function pushText(out: MessageSegment[], text: string): void {
  if (text !== '') out.push({ type: 'text', text });
}

/** 行内 `code` 与 http(s) URL：两者按出现位置取更早者，互不嵌套。 */
function tokenizeInline(text: string, out: MessageSegment[]): void {
  let index = 0;
  while (index < text.length) {
    const remaining = text.slice(index);
    URL_PATTERN.lastIndex = 0;
    const urlMatch = URL_PATTERN.exec(remaining);
    const urlIndex = urlMatch ? urlMatch.index : -1;
    const codeIndex = remaining.indexOf('`');
    if (urlIndex === -1 && codeIndex === -1) {
      pushText(out, remaining);
      return;
    }
    if (codeIndex !== -1 && (urlIndex === -1 || codeIndex < urlIndex)) {
      pushText(out, remaining.slice(0, codeIndex));
      const close = remaining.indexOf('`', codeIndex + 1);
      if (close === -1) {
        pushText(out, remaining.slice(codeIndex));
        return;
      }
      const content = remaining.slice(codeIndex + 1, close);
      if (content !== '') out.push({ type: 'inlineCode', text: content });
      else pushText(out, remaining.slice(codeIndex, close + 1));
      index += close + 1;
      continue;
    }
    pushText(out, remaining.slice(0, urlIndex));
    const raw = urlMatch ? urlMatch[0] : '';
    const urlText = raw.replace(URL_TRAILING_PUNCT, '');
    if (urlText !== '') out.push({ type: 'url', text: urlText, href: urlText });
    index += urlIndex + raw.length;
  }
}

/**
 * CV-11：把纯文本切成 text / fenced code / inline code / URL 四类段。
 * 不解析 markdown 其余语法，不生成 HTML；所有用户可控文本原样保留，交给 React 转义。
 */
export function segmentMessageText(raw: string): MessageSegment[] {
  const text = typeof raw === 'string' ? raw : '';
  if (text === '') return [];
  const segments: MessageSegment[] = [];
  const lines = text.split('\n');
  let buffer: string[] = [];
  const flush = (): void => {
    if (buffer.length === 0) return;
    tokenizeInline(buffer.join('\n'), segments);
    buffer = [];
  };
  for (let line = 0; line < lines.length; line += 1) {
    const fence = FENCE_OPEN.exec(lines[line]);
    if (!fence) {
      buffer.push(lines[line]);
      continue;
    }
    flush();
    const code: string[] = [];
    let cursor = line + 1;
    let closed = false;
    while (cursor < lines.length) {
      if (FENCE_CLOSE.test(lines[cursor])) {
        closed = true;
        break;
      }
      code.push(lines[cursor]);
      cursor += 1;
    }
    segments.push({ type: 'code', text: code.join('\n'), lang: fence[1] ?? '' });
    line = closed ? cursor : lines.length;
  }
  flush();
  return segments;
}

/** CV-11：结构化消息文本。文本节点由 React 转义，绝不使用 innerHTML。 */
export function MessageText({ text, className, testId }: { text: string; className?: string; testId?: string }): React.JSX.Element {
  const segments = segmentMessageText(text);
  return (
    <div className={`wb-msg-text${className ? ` ${className}` : ''}`} data-testid={testId}>
      {segments.map((segment, index) => {
        const key = `${segment.type}-${index}`;
        if (segment.type === 'code') {
          return (
            <pre className="wb-msg-code" key={key}>
              <code data-lang={segment.lang || undefined}>{segment.text}</code>
            </pre>
          );
        }
        if (segment.type === 'inlineCode') {
          return <code className="wb-msg-inline-code" key={key}>{segment.text}</code>;
        }
        if (segment.type === 'url') {
          // R102-A1/D：渲染层禁止 href/<a>/target=_blank，URL 用 title + 可选中复制文本呈现。
          return <span className="wb-msg-url" key={key} title={segment.href} data-url={segment.href}>{segment.text}</span>;
        }
        return <React.Fragment key={key}>{segment.text}</React.Fragment>;
      })}
    </div>
  );
}

/** CV-12：0 步 idle 会话的空态卡；按钮把焦点送回 composer，不自动抢焦点。 */
export function EmptySessionCard(): React.JSX.Element {
  return (
    <div className="wb-state-card wb-empty-session" data-testid="wb-empty-session" role="status">
      <Icon name="spark" className="wb-empty-icon" />
      <strong>{lt('localWb4.conversation.emptyTitle')}</strong>
      <p>{lt('localWb4.rail.emptyBody')}</p>
      <button
        type="button"
        className="btn btn-xs btn-outline"
        data-testid="wb-empty-session-focus"
        onClick={() => document.querySelector<HTMLTextAreaElement>('.wb-composer-input')?.focus()}
      >{lt('localWb4.rail.emptyCta')}</button>
    </div>
  );
}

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
        <MessageText text={text} />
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
  const denyRef = React.useRef<HTMLButtonElement | null>(null);
  const acting = actingKey === item.key;
  const pending = item.status === 'pending';
  /** CV-13：拒绝二次确认可按 Esc 取消，焦点回到「拒绝」；只拦截确认态，不吞普通 Esc。 */
  function cancelDeny(): void {
    setDecision(null);
    denyRef.current?.focus();
  }
  function handleCardKeyDown(event: React.KeyboardEvent<HTMLElement>): void {
    if (event.key !== 'Escape' || decision !== 'deny') return;
    event.preventDefault();
    event.stopPropagation();
    cancelDeny();
  }
  return (
    <article className={`wb-approval-card${pending ? ' is-pending' : ''}`} onKeyDown={handleCardKeyDown} data-wb-approval-card="pilot">
      <div className="wb-approval-icon" aria-hidden="true"><Icon name="shield" className="wb-approval-icon-svg" /></div>
      <div className="wb-approval-body">
        <div className="wb-approval-head">
          <strong className="wb-approval-chip">{lt('localWb4.approval.title')}</strong>
          {item.createdAt ? <time dateTime={item.createdAt}>{formatClock(item.createdAt)}</time> : null}
        </div>
        <p className="wb-approval-lead">{lt('localWb4.approval.desc')}</p>
        <div className="wb-approval-summary-grid">
          <div className="wb-approval-summary-row" data-wb-approval-row="action">
            <span className="wb-approval-summary-label">{lt('localWb2.approval.detail')}</span>
            <p className="wb-approval-action-title">{item.title || t('localWb.approval.untitled')}</p>
          </div>
          {item.detail ? (
            <div className="wb-approval-summary-row" data-wb-approval-row="impact">
              <p className="wb-approval-impact">
                <span>{lt('localWb4.approval.impact')}</span> {item.detail}
              </p>
            </div>
          ) : null}
          <div className="wb-approval-summary-row is-meta" data-wb-approval-row="scope">
            {pending || item.scope ? (
              <span className="wb-approval-meta-item">
                <span className="wb-approval-summary-label">{lt('localWb2.approval.scope')}</span>
                <span className="wb-approval-scope-summary">
                  {lt(`localWb2.approval.${pending ? scope : item.scope ?? 'once'}`)}
                </span>
              </span>
            ) : null}
            {item.tool ? (
              <span className="wb-approval-meta-item wb-approval-risk" data-wb-approval-row="risk">
                <span className="wb-approval-summary-label">{lt('localWb2.approval.tool')}</span>
                <code>{item.tool}</code>
              </span>
            ) : null}
          </div>
        </div>

        {pending ? (
          <>
            <div className="wb-approval-fields" data-wb-approval-row="decision">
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
                ref={denyRef}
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
              {decision === 'deny' ? (
                <button type="button" className="btn btn-sm btn-ghost" onClick={cancelDeny}>
                  {t('localWb.action.cancel')}
                </button>
              ) : null}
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

/* ── P1 S3：工作回执 / 请示卡（追加，不改上面的 CV-11/12/13 实现） ────── */

/** 员工状态行：只消费调用方传入的真实状态文案；无数据传 null 时不渲染（不伪造）。 */
export function EmployeeStateLine({ stateText }: { stateText: string | null }): React.JSX.Element | null {
  if (!stateText) return null;
  return <span className="wb-msg-employee-state" role="status">{stateText}</span>;
}

/**
 * 工作回执卡：一句话结论 + 产物入口 + 详情。
 * 默认不展示 step/tool；详情由调用方决定是否展开 Inspector（本卡只提供入口）。
 */
export function ConversationReceiptCard({
  summary,
  artifacts,
  detail,
  time,
  onDetails,
}: {
  summary: string;
  artifacts?: string[];
  detail?: string;
  time?: string;
  onDetails?: () => void;
}): React.JSX.Element {
  const files = Array.isArray(artifacts) ? artifacts.filter((v) => typeof v === 'string' && v.trim() !== '') : [];
  return (
    <article className="wb-msg is-assistant wb-msg-kind-receipt" data-testid="wb-msg-receipt">
      <div className="wb-msg-avatar" aria-hidden="true"><Icon name="bot" className="wb-msg-avatar-icon" /></div>
      <div className="wb-msg-body wb-receipt-card">
        <div className="wb-msg-meta">
          <strong>{t('localWb.msg.receiptTitle')}</strong>
          {time ? <time dateTime={time}>{formatClock(time)}</time> : null}
        </div>
        <MessageText text={summary} className="wb-receipt-summary" testId="wb-receipt-summary" />
        <div className="wb-receipt-artifacts">
          <span>{t('localWb.msg.receiptArtifacts')}</span>
          {files.length > 0 ? (
            <ul>{files.map((file) => <li key={file} data-url={file}>{file}</li>)}</ul>
          ) : (
            <span>{t('localWb.msg.receiptNoArtifacts')}</span>
          )}
          {onDetails ? (
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              data-testid="wb-receipt-details"
              onClick={onDetails}
            >{t('localWb.msg.receiptDetails')}</button>
          ) : null}
        </div>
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

/** 状态字面量 → i18n 键；未知状态不伪造具体文案，直接透传状态值（仅展示 payload 真实值）。 */
function askStatusText(status: string | undefined): string {
  if (!status) return '';
  const key = `localWb.msg.askStatus.${status}`;
  const resolved = t(key);
  return resolved === key ? status : resolved;
}

/**
 * 请示卡：question + A/B/C 选项 + 当前状态 + 去工作台裁决深链。
 * 机器标记 `[[ask|...]]` 由调用方通过 meta 派生后剔除，本组件绝不渲染原文。
 */
export function ConversationAskCard({
  meta,
  question,
  time,
  deepLinkPath,
  onOpenDecision,
}: {
  meta: MessageViewMeta;
  question?: string;
  time?: string;
  deepLinkPath?: string;
  onOpenDecision?: (decisionId: string, href: string) => void;
}): React.JSX.Element {
  const ask: AskMessagePayload | undefined = meta.ask;
  const decisionId = meta.decisionId ?? ask?.decisionId ?? '';
  const text = question ?? ask?.question ?? '';
  const options = Array.isArray(ask?.options) ? ask?.options ?? [] : [];
  const linkPath = deepLinkPath ?? (decisionId ? decisionDeepLink(decisionId) : '');
  return (
    <article className="wb-msg is-assistant wb-msg-kind-ask" data-testid="wb-msg-ask" data-decision-id={decisionId}>
      <div className="wb-msg-avatar" aria-hidden="true"><Icon name="shield" className="wb-msg-avatar-icon" /></div>
      <div className="wb-msg-body wb-ask-card">
        <div className="wb-msg-meta">
          <strong>{t('localWb.msg.askTitle')}</strong>
          {time ? <time dateTime={time}>{formatClock(time)}</time> : null}
        </div>
        <p className="wb-ask-question" data-testid="wb-ask-question">{text || t('localWb.msg.askQuestion')}</p>
        {options.length > 0 ? (
          <ul className="wb-ask-options" data-testid="wb-ask-options">
            {options.map((option, index) => (
              <li key={`${option?.key ?? ''}-${index}`}>
                <span className="wb-ask-option-key">{option?.key ?? String.fromCharCode(65 + index)}.</span>
                <span>{option?.label ?? ''}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <span className="wb-ask-status" data-testid="wb-ask-status">
          {t('localWb.msg.askStatus')}{askStatusText(ask?.status)}
        </span>
        {decisionId && linkPath ? (
          <div className="wb-ask-actions">
            <button
              type="button"
              className="btn btn-xs btn-outline"
              data-testid="wb-ask-open-decision"
              data-url={linkPath}
              title={linkPath}
              onClick={() => onOpenDecision?.(decisionId, linkPath)}
            >{t('localWb.msg.askOpenDecision')}</button>
          </div>
        ) : null}
      </div>
    </article>
  );
}
