/**
 * ConversationStep 的消息/审批展示子组件（从 ConversationStep.tsx 抽出）：
 * - ConversationNotice / EmployeeStateLine / ConversationReceiptCard / ConversationAskCard
 * - ConversationApprovalCard 的头部、命令条、选项列表、技术详情与已决页脚
 * 所有 props / data-testid / aria / 文案与快捷键契约保持原样。
 */
import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  FileText,
  ShieldAlert,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import { Badge, Button, cn } from '../../ui';
import type { ApprovalScope, AskMessagePayload, LocalApproval, MessageViewMeta } from '../types';
import { decisionDeepLink, formatClock } from '../view-model';
import { t } from './shared';
import { lt } from '../texts';
import { messageRenderT } from '../message-render-texts';
import { MarkdownProse, copyTextToClipboard } from './MarkdownProse';

// R25：助手结论卡（receipt）与纯文本消息共用同一份本地反馈模块；动态 import 避免旧 selftest 依赖表红灯。
type ReceiptFeedbackModule = typeof import('../conversation/message-feedback');
type ReceiptFeedbackTextsModule = typeof import('../conversation/message-feedback-texts');
let receiptFeedbackRuntime: ReceiptFeedbackModule | null = null;
let receiptFeedbackTextsRuntime: ReceiptFeedbackTextsModule | null = null;
const receiptFeedbackListeners = new Set<() => void>();
void Promise.all([
  import('../conversation/message-feedback'),
  import('../conversation/message-feedback-texts'),
]).then(([feedback, texts]) => {
  receiptFeedbackRuntime = feedback;
  receiptFeedbackTextsRuntime = texts;
  for (const listener of receiptFeedbackListeners) listener();
}).catch(() => undefined);

export type ApprovalEffect = 'network' | 'write' | 'destructive';

const APPROVAL_EFFECT_PATTERNS: Record<ApprovalEffect, RegExp> = {
  destructive: /\b(rm|del|delete|remove|drop|kill|killall|rmdir|truncate|unlink|format|erase|overwrite|purge|reset|factory|force)\b/i,
  network: /\b(curl|wget|ssh|scp|sftp|ftp|rsync|git|clone|push|pull|fetch|http|https|npm|pnpm|yarn|pip|docker|kubectl|remote|deploy|api|url|download|upload|request|web)\b/i,
  write: /\b(write|edit|create|mkdir|touch|save|append|install|patch|modify|update)\b/i,
};

export function deriveApprovalEffects(item: LocalApproval): ApprovalEffect[] {
  const haystack = `${item.tool ?? ''} ${item.title ?? ''} ${item.detail ?? ''}`;
  const effects: ApprovalEffect[] = [];
  if (APPROVAL_EFFECT_PATTERNS.destructive.test(haystack)) effects.push('destructive');
  if (APPROVAL_EFFECT_PATTERNS.network.test(haystack)) effects.push('network');
  if (APPROVAL_EFFECT_PATTERNS.write.test(haystack)) effects.push('write');
  return effects;
}

function approvalEffectLabel(effect: ApprovalEffect): string {
  if (effect === 'destructive') return lt('localWb4.approval.effect.destructive');
  if (effect === 'network') return lt('localWb4.approval.effect.network');
  return lt('localWb4.approval.effect.write');
}

function approvalScopeLabel(scope: string | undefined): string {
  if (scope === 'session') return lt('localWb2.approval.session');
  if (scope === 'workspace') return lt('localWb2.approval.workspace');
  return lt('localWb2.approval.once');
}

export function ApprovalCardHeader({
  item,
  reasonText,
  effects,
}: {
  item: LocalApproval;
  reasonText: string;
  effects: ApprovalEffect[];
}): React.JSX.Element {
  return (
    <div className="wb-approval-head [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1" data-wb-approval-row="action">
        {item.status === 'pending' ? (
          <span className="inline-flex items-center gap-1 text-ui-sm font-medium text-warning">
            <ShieldAlert className="size-4" aria-hidden="true" />
            {lt('localWb4.rail.pending')}
          </span>
        ) : null}
        <p className="wb-approval-title text-ui-base font-semibold text-fg-primary">
          {item.title || t('localWb.approval.untitled')}
        </p>
        {item.tool ? (
          <code className="font-mono text-ui-xs text-fg-muted" data-wb-approval-row="risk">
            {item.tool}
          </code>
        ) : null}
        {effects.length > 0 ? (
          <div className="wb-approval-action-title ml-auto flex flex-wrap gap-x-2 gap-y-1 text-ui-sm font-medium" data-wb-approval-row="effects">
            {effects.map((effect) => (
              <span key={effect} className={effect === 'destructive' ? 'is-destructive text-danger' : 'text-warning'}>
                {approvalEffectLabel(effect)}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      {reasonText && reasonText !== item.title ? (
        <p className="mt-1 text-ui-caption text-fg-secondary">{reasonText}</p>
      ) : null}
    </div>
  );
}

export function ApprovalCommandStrip({
  command,
  cwd,
  isCommand = true,
  cmdCopied,
  onCopy,
}: {
  command: string;
  cwd: string | null;
  isCommand?: boolean;
  cmdCopied: boolean;
  onCopy: () => void;
}): React.JSX.Element | null {
  if (!command && !cwd) return null;
  return (
    <div
      className="mt-2 flex items-start gap-2 rounded-lg bg-sidebar/70 px-2.5 py-2"
      data-wb-approval-row="meta"
    >
      <dl className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2.5 gap-y-1 text-ui-sm text-fg-muted [overflow-wrap:anywhere]">
        {command ? (
          <>
            <dt>{isCommand ? lt('historyx.detail.command') : lt('localWb4.approval.impact')}</dt>
            <dd><pre className="m-0 select-text whitespace-pre-wrap font-mono text-ui-caption text-fg-primary">{command}</pre></dd>
          </>
        ) : null}
        {cwd ? (
          <>
            <dt>{lt('historyx.detail.workDir')}</dt>
            <dd className="select-text whitespace-pre-wrap font-mono text-fg-secondary">{cwd}</dd>
          </>
        ) : null}
      </dl>
      <button
        type="button"
        className={cn(
          'inline-flex size-7 min-h-[28px] min-w-[28px] shrink-0 items-center justify-center rounded-md transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-focus-ring',
          cmdCopied ? 'text-success' : 'text-fg-muted hover:bg-menu-hover hover:text-fg-primary',
        )}
        onClick={onCopy}
        title={cmdCopied ? messageRenderT('messageRender.copied') : isCommand ? messageRenderT('messageRender.copyCommand') : messageRenderT('messageRender.copy')}
        aria-label={cmdCopied ? messageRenderT('messageRender.copied') : isCommand ? messageRenderT('messageRender.copyCommand') : messageRenderT('messageRender.copy')}
      >
        {cmdCopied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </button>
    </div>
  );
}

export function ApprovalScopeOptionList({
  scopeItems,
  selectedIndex,
  acting,
  onSelect,
  onGrant,
}: {
  scopeItems: Array<{ value: ApprovalScope; label: string }>;
  selectedIndex: number;
  acting: boolean;
  onSelect: (scope: ApprovalScope) => void;
  onGrant: (scope: ApprovalScope) => void;
}): React.JSX.Element {
  return (
    <div role="group" aria-label={lt('localWb2.approval.scope')} className="flex flex-wrap items-center gap-1">
      <span className="mr-1 text-ui-sm text-fg-muted">{lt('localWb2.approval.scope')}</span>
      {scopeItems.map((opt, idx) => {
        const isSelected = selectedIndex === idx;
        return (
          <button
            key={opt.value}
            type="button"
            data-approval-scope={opt.value}
            aria-keyshortcuts={String(idx + 1)}
            disabled={acting}
            aria-pressed={isSelected}
            onClick={() => onSelect(opt.value)}
            onDoubleClick={() => {
              if (!acting) onGrant(opt.value);
            }}
            className={cn(
              'inline-flex min-h-[28px] items-center gap-1.5 rounded-md border px-2 text-ui-sm transition-colors cursor-pointer select-none disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-focus-ring',
              isSelected
                ? 'border-border-strong bg-card-selected text-fg-primary font-medium'
                : 'border-transparent text-fg-secondary hover:bg-menu-hover hover:text-fg-primary',
            )}
          >
            <kbd className="font-mono text-ui-xs tabular-nums text-fg-muted">{idx + 1}</kbd>
            <span>{opt.label}</span>
            <Check className={cn('size-3.5', !isSelected && 'invisible')} aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

export function ApprovalTechnicalDetails({
  item,
  techOpen,
  hasTechnical,
}: {
  item: LocalApproval;
  techOpen: boolean;
  hasTechnical: boolean;
}): React.JSX.Element | null {
  if (!techOpen || !hasTechnical) return null;
  return (
    <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-xl border border-border-subtle bg-sidebar/60 px-3 py-2 text-ui-xs">
      {item.tool ? (
        <>
          <dt className="text-fg-muted">{lt('localWb2.approval.tool')}</dt>
          <dd><code className="font-mono text-fg-primary">{item.tool}</code></dd>
        </>
      ) : null}
      {item.scope ? (
        <>
          <dt className="text-fg-muted">{lt('localWb2.approval.currentScope')}</dt>
          <dd className="text-fg-primary">{approvalScopeLabel(item.scope)}</dd>
        </>
      ) : null}
      {item.reason ? (
        <>
          <dt className="text-fg-muted">{lt('localWb2.approval.currentReason')}</dt>
          <dd className="text-fg-secondary break-words">{item.reason}</dd>
        </>
      ) : null}
      {item.createdAt ? (
        <>
          <dt className="text-fg-muted">{messageRenderT('messageRender.time')}</dt>
          <dd className="tabular-nums text-fg-secondary">{formatClock(item.createdAt)}</dd>
        </>
      ) : null}
      {item.policyFingerprint ? (
        <>
          <dt className="text-fg-muted">{lt('localWb4.approval.policyFingerprint')}</dt>
          <dd><code className="font-mono text-fg-primary">{item.policyFingerprint}</code></dd>
        </>
      ) : null}
      {item.argsDigest ? (
        <>
          <dt className="text-fg-muted">{lt('localWb4.approval.argsDigest')}</dt>
          <dd><code className="font-mono text-fg-primary">{item.argsDigest}</code></dd>
        </>
      ) : null}
      {item.decidedBy ? (
        <>
          <dt className="text-fg-muted">{lt('localWb4.approval.decidedBy')}</dt>
          <dd className="text-fg-primary">{item.decidedBy}</dd>
        </>
      ) : null}
      {item.decidedAt ? (
        <>
          <dt className="text-fg-muted">{lt('localWb4.approval.decidedAt')}</dt>
          <dd className="tabular-nums text-fg-secondary">{formatClock(item.decidedAt)}</dd>
        </>
      ) : null}
    </dl>
  );
}

/** R16：宿主给出的受影响路径——整条展示不截断；无路径则不出此块。 */
export function ApprovalAffectedPaths({ paths }: { paths?: string[] }): React.JSX.Element | null {
  const list = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string' && p.length > 0) : [];
  if (list.length === 0) return null;
  return (
    <div
      className="mt-2 rounded-lg border border-border-subtle bg-sidebar/60 px-2.5 py-2"
      data-testid="wb-approval-affected-paths"
    >
      <div className="text-ui-xs text-fg-muted">{lt('localWb4.approval.affectedPaths')}</div>
      <ul className="mt-1 space-y-0.5">
        {list.map((p) => (
          <li key={p} className="select-text break-all font-mono text-ui-caption text-fg-primary">{p}</li>
        ))}
      </ul>
    </div>
  );
}

export function ApprovalResolvedFooter({ item }: { item: LocalApproval }): React.JSX.Element {
  return (
    <div className="mt-2.5 flex items-center justify-between border-t border-border-subtle pt-2">
      <div className="flex items-center gap-2">
        <Badge tone={item.status === 'granted' ? 'success' : 'danger'}>
          {item.status === 'granted' ? t('localWb.approval.granted') : t('localWb.approval.denied')}
        </Badge>
        {item.decidedBy ? (
          <span className="text-ui-xs text-fg-muted" data-testid="wb-approval-decided-by">{item.decidedBy}</span>
        ) : null}
      </div>
      {item.createdAt ? (
        <time className="text-ui-xs text-fg-subtle tabular-nums" dateTime={item.createdAt}>
          {formatClock(item.createdAt)}
        </time>
      ) : null}
    </div>
  );
}

export type NoticeTone = 'error' | 'warn' | 'muted';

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
  const toneClasses = tone === 'error'
    ? 'border-danger/35 bg-danger-soft/35 border-l-[3px] border-l-danger text-fg-primary'
    : tone === 'warn'
      ? 'border-warning/35 bg-warning-soft/35 text-fg-primary'
      : 'border-border-subtle bg-subtle/60 text-fg-secondary';
  const iconColor = tone === 'error' ? 'text-danger' : tone === 'warn' ? 'text-warning' : 'text-fg-muted';

  return (
    <article
      className={cn('flex flex-wrap items-start justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs', toneClasses)}
      data-testid={testId}
      role={tone === 'muted' ? 'status' : 'alert'}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        {tone === 'error'
          ? <AlertTriangle className={cn('size-4 shrink-0 mt-0.5', iconColor)} />
          : <Clock className={cn('size-4 shrink-0 mt-0.5', iconColor)} />}
        <div className="min-w-0 flex-1 space-y-1">
          <strong className="block font-semibold text-fg-primary leading-snug">{title}</strong>
          {description ? <p className="text-fg-secondary leading-relaxed break-words">{description}</p> : null}
          {technical ? (
            <details className="pt-1 text-xs">
              <summary className="cursor-pointer text-fg-muted hover:text-fg-primary select-none">
                {lt('localWb4.approval.technical')}
              </summary>
              <pre className="mt-1.5 max-h-48 overflow-auto rounded-lg border border-border-subtle bg-app p-2 font-mono text-xs text-fg-secondary whitespace-pre-wrap break-words">
                {technical}
              </pre>
            </details>
          ) : null}
        </div>
      </div>
      {actions && actions.length > 0 ? (
        <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
          {actions.map((action) => (
            <Button
              key={action.label}
              type="button"
              variant="secondary"
              size="xs"
              data-testid={action.testId}
              onClick={action.onClick}
            >
              {action.label}
            </Button>
          ))}
        </div>
      ) : ctaLabel && onCta ? (
        <Button type="button" variant="secondary" size="xs" onClick={onCta}>{ctaLabel}</Button>
      ) : null}
    </article>
  );
}

export function EmployeeStateLine({ stateText }: { stateText: string | null }): React.JSX.Element | null {
  if (!stateText) return null;
  return (
    <span className="hidden sm:inline-flex items-center text-xs text-fg-muted truncate" role="status">
      {stateText}
    </span>
  );
}

export function ConversationReceiptCard({
  summary,
  artifacts,
  detail,
  time,
  onDetails,
  sessionId,
  stepId,
}: {
  summary: string;
  artifacts?: string[];
  detail?: string;
  time?: string;
  onDetails?: () => void;
  sessionId?: string;
  stepId?: string;
}): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const [, setFeedbackVersion] = useState(0);
  const [feedbackState, setFeedbackState] = useState<{
    value: 'up' | 'down' | null | undefined;
    notice: string;
  }>({ value: undefined, notice: '' });
  React.useEffect(() => {
    const bump = (): void => setFeedbackVersion((value) => value + 1);
    receiptFeedbackListeners.add(bump);
    if (receiptFeedbackRuntime) bump();
    return () => { receiptFeedbackListeners.delete(bump); };
  }, []);
  const files = Array.isArray(artifacts) ? artifacts.filter((v) => typeof v === 'string' && v.trim() !== '') : [];
  const hasDetail = Boolean(detail && detail.trim());
  const showDetailsAction = Boolean(onDetails && (files.length > 0 || hasDetail));
  const feedbackKey = receiptFeedbackRuntime && sessionId && stepId
    ? receiptFeedbackRuntime.messageFeedbackKey(sessionId, stepId)
    : '';
  const storedFeedback = feedbackKey && sessionId && stepId
    ? receiptFeedbackRuntime!.getMessageFeedback(
      sessionId, stepId, receiptFeedbackRuntime!.getMessageFeedbackStorage(),
    )
    : null;
  const currentFeedback = feedbackState.value === undefined ? storedFeedback : feedbackState.value;
  const rfT = (key: string): string => (receiptFeedbackTextsRuntime
    ? (receiptFeedbackTextsRuntime.messageFeedbackT as (k: string) => string)(key)
    : key);

  function handleReceiptFeedback(value: 'up' | 'down'): void {
    const runtime = receiptFeedbackRuntime;
    if (!runtime || !sessionId || !stepId || !feedbackKey) return;
    const next = value === currentFeedback ? null : value;
    if (next === null && currentFeedback === null) return;
    const saved = runtime.setMessageFeedback(sessionId, stepId, value, runtime.getMessageFeedbackStorage());
    setFeedbackState({
      value: saved,
      notice: saved ? rfT('messageFeedback.saved') : rfT('messageFeedback.cleared'),
    });
  }

  function handleCopySummary(): void {
    const content = hasDetail ? `${summary}\n\n${detail}` : summary;
    void copyTextToClipboard(content).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (typeof setTimeout === 'function') {
        setTimeout(() => setCopied(false), 1500);
      }
    });
  }

  // 与普通消息一样，操作跟在正文后面，不悬浮到上一行审批或工具操作上。
  const chromePinned = copied || currentFeedback !== null;
  return (
    <div className="wb-msg is-assistant group/msg min-w-0" data-testid="wb-msg-receipt">
      <span className="sr-only">{lt('localWb4.conversation.agent')}</span>
      {receiptBody()}
      <div
        data-testid="wb-msg-actions"
        className={cn(
          'mt-1 flex flex-wrap items-center gap-0.5 transition-opacity focus-within:transition-none',
          chromePinned
            ? 'opacity-100'
            : 'pointer-events-none opacity-0 group-hover/msg:pointer-events-auto group-hover/msg:opacity-100 group-focus-within/msg:pointer-events-auto group-focus-within/msg:opacity-100',
        )}
      >
        {time ? (
          <time className="px-1 text-ui-xs text-fg-subtle tabular-nums" dateTime={time}>
            {formatClock(time)}
          </time>
        ) : null}
        <button
          type="button"
          className={cn(
            'inline-flex min-h-[var(--control-h-sm)] shrink-0 items-center gap-1 rounded-md px-1.5 text-ui-xs font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
            copied ? 'text-success' : 'text-fg-muted hover:bg-subtle hover:text-fg-primary',
          )}
          onClick={handleCopySummary}
          title={copied ? messageRenderT('messageRender.copied') : messageRenderT('messageRender.copyMessage')}
        >
          {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
          <span>{copied ? messageRenderT('messageRender.copied') : messageRenderT('messageRender.copy')}</span>
        </button>
        {feedbackKey ? (
          <div className="flex items-center gap-0.5" data-testid="wb-msg-feedback">
            <button
              type="button"
              data-testid="wb-msg-feedback-up"
              aria-label={rfT('messageFeedback.upAria')}
              title={rfT('messageFeedback.upAria')}
              aria-pressed={currentFeedback === 'up'}
              onClick={() => handleReceiptFeedback('up')}
              className={cn(
                'inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
                currentFeedback === 'up' ? 'bg-accent-soft text-accent' : 'text-fg-muted hover:bg-subtle',
              )}
            >
              <ThumbsUp className="size-3" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="wb-msg-feedback-down"
              aria-label={rfT('messageFeedback.downAria')}
              title={rfT('messageFeedback.downAria')}
              aria-pressed={currentFeedback === 'down'}
              onClick={() => handleReceiptFeedback('down')}
              className={cn(
                'inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
                currentFeedback === 'down' ? 'bg-accent-soft text-accent' : 'text-fg-muted hover:bg-subtle',
              )}
            >
              <ThumbsDown className="size-3" aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </div>
      {feedbackKey ? (
        <span data-testid="wb-msg-feedback-notice" aria-live="polite" className="sr-only">
          {feedbackState.notice}
        </span>
      ) : null}
    </div>
  );

  function receiptBody(): React.JSX.Element {
    return (
      <div className="min-w-0">
        <div className="space-y-2.5 [overflow-wrap:anywhere]">
          <div className="[&_p]:text-[calc(var(--ui-font-size)_+_1px)] [&_p]:leading-[1.75] [&_li]:text-[calc(var(--ui-font-size)_+_1px)] [&_li]:leading-[1.75]">
            <MarkdownProse text={summary} testId="wb-receipt-summary" />
          </div>
          {(files.length > 0 || showDetailsAction) ? (
            <div className="flex flex-wrap items-center gap-2 text-ui-sm">
              {files.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  <span className="text-fg-muted">{t('localWb.msg.receiptArtifacts')}</span>
                  <ul className="flex min-w-0 flex-wrap gap-1.5">
                    {files.map((file) => (
                      <li
                        key={file}
                        data-url={file}
                        className="inline-flex min-w-0 items-center gap-1 rounded-md bg-subtle px-2 py-1 font-mono text-ui-sm text-fg-secondary"
                      >
                        <FileText className="size-3 text-fg-muted shrink-0" />
                        <span className="break-all">{file}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {showDetailsAction && onDetails ? (
                <button
                  type="button"
                  className="inline-flex min-h-[var(--control-h-sm)] cursor-pointer items-center gap-1 rounded-md px-1.5 font-medium text-fg-secondary transition-colors hover:bg-subtle hover:text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                  data-testid="wb-receipt-details"
                  onClick={onDetails}
                >
                  {t('localWb.msg.receiptDetails')}
                </button>
              ) : null}
            </div>
          ) : null}
          {hasDetail ? (
            <details className="group pt-0.5">
              <summary className="inline-flex min-h-[var(--control-h-sm)] cursor-pointer list-none items-center gap-1 rounded-md text-ui-sm font-medium text-fg-secondary hover:text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring select-none [&::-webkit-details-marker]:hidden">
                <ChevronRight className="size-3 transition-transform group-open:rotate-90" />
                <span>{lt('localWb2.conclusion.details')}</span>
              </summary>
              <pre className="mt-1.5 max-h-60 overflow-auto rounded-lg border border-border-subtle bg-subtle/40 p-2.5 font-mono text-ui-sm leading-relaxed text-fg-secondary whitespace-pre-wrap break-words">
                {detail}
              </pre>
            </details>
          ) : null}
        </div>
      </div>
    );
  }
}

function askStatusText(status: string | undefined): string {
  if (!status) return '';
  const key = `localWb.msg.askStatus.${status}`;
  const resolved = t(key);
  return resolved === key ? status : resolved;
}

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
    <div
      className="wb-msg is-assistant flex items-start gap-2.5"
      data-testid="wb-msg-ask"
      data-decision-id={decisionId}
    >
      <span
        className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-border-subtle bg-subtle text-warning"
        aria-hidden="true"
      >
        <ShieldAlert className="size-3" />
      </span>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex items-center gap-2 text-ui-xs">
          <strong className="font-medium text-fg-primary">{t('localWb.msg.askTitle')}</strong>
          <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" />
          {time ? (
            <>
              <span className="text-border-strong" aria-hidden="true">·</span>
              <time className="text-ui-xs text-fg-subtle tabular-nums" dateTime={time}>
                {formatClock(time)}
              </time>
            </>
          ) : null}
        </div>
        <div className="rounded-xl border border-border-subtle bg-card/70 px-4 py-3 space-y-2.5 text-ui-sm">
          <p className="text-ui-base font-medium text-fg-primary leading-relaxed" data-testid="wb-ask-question">
            {text || t('localWb.msg.askQuestion')}
          </p>
          {options.length > 0 ? (
            <ul className="space-y-1.5" data-testid="wb-ask-options">
              {options.map((option, index) => (
                <li
                  key={`${option?.key ?? ''}-${index}`}
                  className="flex items-start gap-2 rounded-lg border border-border-subtle bg-subtle/40 px-2.5 py-1.5 text-ui-sm"
                >
                  <span className="font-mono font-semibold text-accent">{option?.key ?? String.fromCharCode(65 + index)}.</span>
                  <span className="text-fg-primary">{option?.label ?? ''}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle/70 pt-2">
            <Badge tone="warning" size="sm" data-testid="wb-ask-status">
              {t('localWb.msg.askStatus')}{askStatusText(ask?.status)}
            </Badge>
            {decisionId && linkPath ? (
              <Button
                type="button"
                variant="secondary"
                size="xs"
                data-testid="wb-ask-open-decision"
                data-url={linkPath}
                title={linkPath}
                onClick={() => onOpenDecision?.(decisionId, linkPath)}
              >
                <ExternalLink className="size-3" />
                {t('localWb.msg.askOpenDecision')}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
