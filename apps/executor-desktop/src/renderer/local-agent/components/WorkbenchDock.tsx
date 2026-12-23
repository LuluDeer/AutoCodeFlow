import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  ShieldAlert,
} from 'lucide-react';
import { Badge, Button, IconButton, Input, Kbd, NativeSelect, cn, type StatusTone } from '../../ui';
import type { ApprovalScope, LocalApproval } from '../types';
import { lt } from '../texts';
import { messageRenderT } from '../message-render-texts';
import { t } from './shared';
import type { Decision, DecisionExtras } from './shared';
import WorkbenchComposer from './WorkbenchComposer';
import type { WorkbenchComposerProps } from './WorkbenchComposer';

export type { WorkbenchComposerProps } from './WorkbenchComposer';

export interface WorkbenchDockProps {
  approvals: LocalApproval[];
  actingKey: string | null;
  onDecide(key: string, decision: Decision, extras?: DecisionExtras): void;
  cursor?: number;
  onCursorChange?(next: number): void;
  composer: WorkbenchComposerProps;
}

const DOCK_SELECTOR = '[data-testid="timeline-approvals"]';
const CURRENT_GRANT_SELECTOR = '.wb-approval-card[data-approval-current="true"] .wb-approval-grant-btn';

export function focusApprovalDock(): boolean {
  try {
    if (typeof document === 'undefined') return false;
    const dock = document.querySelector(DOCK_SELECTOR);
    const button = dock?.querySelector<HTMLButtonElement>(CURRENT_GRANT_SELECTOR);
    if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') return false;
    button.focus({ preventScroll: true });
    return true;
  } catch {
    return false;
  }
}

const COMMAND_CLAMP_LINES = 3;
const COMMAND_CLAMP_CHARS = 240;
const COPIED_RESET_MS = 1600;

type ApprovalEffect = 'network' | 'write' | 'destructive';

const APPROVAL_EFFECT_PATTERNS: Record<ApprovalEffect, RegExp> = {
  destructive: /\b(rm|del|delete|remove|drop|kill|killall|rmdir|truncate|unlink|format|erase|overwrite|purge|reset|factory|force)\b/i,
  network: /\b(curl|wget|ssh|scp|sftp|ftp|rsync|git|clone|push|pull|fetch|http|https|npm|pnpm|yarn|pip|docker|kubectl|remote|deploy|api|url|download|upload|request|web)\b/i,
  write: /\b(write|edit|create|mkdir|touch|save|append|install|patch|modify|update)\b/i,
};

const EFFECT_BADGE_TONE: Record<ApprovalEffect, StatusTone> = {
  destructive: 'danger',
  network: 'warning',
  write: 'info',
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

function grantLabel(scope: ApprovalScope): string {
  if (scope === 'session') return lt('localWb4.approval.grantSession');
  if (scope === 'workspace') return lt('localWb4.approval.grantWorkspace');
  return lt('localWb2.approval.grantOnce');
}

function scopeOptions(): Array<{ value: ApprovalScope; label: string }> {
  return [
    { value: 'once', label: lt('localWb2.approval.once') },
    { value: 'session', label: lt('localWb2.approval.session') },
    { value: 'workspace', label: lt('localWb2.approval.workspace') },
  ];
}

function isEditableTarget(target: HTMLElement | null): boolean {
  if (!target) return false;
  const tag = typeof target.tagName === 'string' ? target.tagName : '';
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return true;
  if (target.isContentEditable) return true;
  return typeof target.closest === 'function' && target.closest('.wb-approval-scope') !== null;
}

function isNativeActivator(target: HTMLElement | null): boolean {
  const tag = target && typeof target.tagName === 'string' ? target.tagName : '';
  return tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY';
}

function ApprovalShortcutHint(): React.JSX.Element {
  const segments = lt('localWb4.approval.shortcuts')
    .split('·')
    .map((segment) => segment.trim())
    .filter(Boolean);
  return (
    <span className="wb-approval-shortcuts mr-auto inline-flex flex-wrap items-center gap-2 text-xs text-fg-muted" aria-hidden="true">
      {segments.map((segment) => {
        const gap = segment.indexOf(' ');
        const keyName = gap > 0 ? segment.slice(0, gap) : segment;
        const label = gap > 0 ? segment.slice(gap + 1) : '';
        return (
          <span key={segment} className="inline-flex items-center gap-1">
            <Kbd>{keyName}</Kbd>
            {label ? <span>{label}</span> : null}
          </span>
        );
      })}
    </span>
  );
}

export interface ApprovalDockCardProps {
  item: LocalApproval;
  actingKey: string | null;
  onDecide(key: string, decision: Decision, extras?: DecisionExtras): void;
  current?: boolean;
}

export function ApprovalDockCard({ item, actingKey, onDecide, current = true }: ApprovalDockCardProps): React.JSX.Element {
  const [scope, setScope] = useState<ApprovalScope>('once');
  const [reason, setReason] = useState('');
  const [decision, setDecision] = useState<'grant' | 'deny' | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const denyRef = useRef<HTMLButtonElement | null>(null);
  const acting = actingKey === item.key;
  const pending = item.status === 'pending';
  const effects = pending ? deriveApprovalEffects(item) : [];
  const command = item.detail ?? '';
  const commandOverflows = command.split('\n').length > COMMAND_CLAMP_LINES || command.length > COMMAND_CLAMP_CHARS;
  const hasTechnical = Boolean(item.tool || item.scope || item.reason);

  function cancelDeny(): void {
    setDecision(null);
    denyRef.current?.focus();
  }
  function grant(): void {
    setDecision('grant');
    onDecide(item.key, 'grant', { scope });
  }
  function confirmDeny(): void {
    if (decision !== 'deny') {
      setDecision('deny');
      return;
    }
    onDecide(item.key, 'deny', { reason });
  }
  function copyCommand(): void {
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    if (!clipboard || !command) return;
    clipboard.writeText(command).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), COPIED_RESET_MS);
      },
      () => setCopied(false),
    );
  }
  function handleCardKeyDown(event: React.KeyboardEvent<HTMLElement>): void {
    if (event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return;
    const target = event.target as HTMLElement | null;
    if (isEditableTarget(target)) return;
    if (event.key === 'Escape') {
      if (decision !== 'deny') return;
      event.preventDefault();
      event.stopPropagation();
      cancelDeny();
      return;
    }
    if (!pending || acting) return;
    if (event.key === 'Enter' && isNativeActivator(target)) return;
    if (event.key === 'Enter' || event.key === 'y' || event.key === 'Y') {
      event.preventDefault();
      grant();
    } else if (event.key === 'n' || event.key === 'N') {
      event.preventDefault();
      if (decision !== 'deny') setDecision('deny');
    }
  }

  return (
    <article
      className={cn(
        'wb-approval-card space-y-2.5 text-ui-xs',
        pending && 'is-pending',
      )}
      data-approval-key={item.key}
      data-approval-current={current ? 'true' : 'false'}
      onKeyDown={handleCardKeyDown}
    >
      <p className="text-ui-sm font-medium text-fg-primary leading-snug">
        {item.title || t('localWb.approval.untitled')}
      </p>

      {command ? (
        <div
          className="relative rounded-lg border border-border-subtle/80 bg-subtle/50 px-3 py-2"
          data-clamped={commandOverflows && !expanded ? 'true' : 'false'}
        >
          <pre
            className={cn(
              'font-mono text-ui-xs leading-relaxed text-fg-primary whitespace-pre-wrap break-all',
              !expanded && commandOverflows && 'line-clamp-3',
            )}
          >
            {command}
          </pre>
          <div className="mt-1 flex items-center justify-end gap-1">
            {commandOverflows ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-expanded={expanded}
                onClick={() => setExpanded((value) => !value)}
              >
                {expanded ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
                {expanded ? messageRenderT('messageRender.collapse') : messageRenderT('messageRender.expandAll')}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" size="xs" onClick={copyCommand}>
              <Copy className="size-3" />
              {copied ? messageRenderT('messageRender.copied') : messageRenderT('messageRender.copy')}
            </Button>
          </div>
        </div>
      ) : null}

      {effects.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5" data-wb-approval-row="effects">
          {effects.map((effect) => (
            <Badge
              key={effect}
              tone={EFFECT_BADGE_TONE[effect]}
              size="sm"
              className={cn(effect === 'destructive' && 'is-destructive')}
            >
              {approvalEffectLabel(effect)}
            </Badge>
          ))}
        </div>
      ) : null}

      {pending ? (
        <>
          <div className="flex flex-wrap items-center gap-2.5" data-wb-approval-row="decision">
            <label className="flex items-center gap-1.5">
              <span className="text-xs text-fg-muted">{lt('localWb2.approval.scope')}</span>
              <NativeSelect
                selectSize="sm"
                className="wb-approval-scope w-auto"
                value={scope}
                disabled={acting}
                aria-label={lt('localWb2.approval.scope')}
                onChange={(event) => setScope(event.target.value as ApprovalScope)}
              >
                {scopeOptions().map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </NativeSelect>
            </label>
            {decision === 'deny' ? (
              <label className="flex flex-1 items-center gap-1.5 min-w-[180px]">
                <span className="text-xs text-fg-muted shrink-0">{lt('localWb2.approval.reason')}</span>
                <Input
                  inputSize="sm"
                  className="wb-approval-reason flex-1"
                  value={reason}
                  maxLength={500}
                  disabled={acting}
                  aria-busy={acting}
                  placeholder={lt('localWb2.approval.reason')}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
            <ApprovalShortcutHint />
            {decision === 'deny' ? (
              <Button type="button" variant="ghost" size="xs" onClick={cancelDeny}>
                {t('localWb.action.cancel')}
              </Button>
            ) : null}
            <Button
              ref={denyRef}
              type="button"
              variant="danger-subtle"
              size="xs"
              className="wb-approval-deny-btn"
              disabled={acting}
              aria-busy={acting}
              onClick={confirmDeny}
            >
              {decision === 'deny' ? t('localWb.approval.denyConfirm') : lt('localWb2.approval.deny2')}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="xs"
              className="wb-approval-grant-btn"
              disabled={acting}
              aria-busy={acting}
              onClick={grant}
            >
              <Check className="size-3" />
              {acting ? t('localWb.approval.working') : grantLabel(scope)}
            </Button>
          </div>

          {hasTechnical ? (
            <details className="pt-1 text-xs">
              <summary className="cursor-pointer text-fg-muted hover:text-fg-primary select-none">
                {lt('localWb4.approval.technical')}
              </summary>
              <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg border border-border-subtle bg-surface p-2">
                {item.tool ? (
                  <>
                    <dt className="text-fg-muted">{lt('localWb2.approval.tool')}</dt>
                    <dd><code className="font-mono text-fg-primary">{item.tool}</code></dd>
                  </>
                ) : null}
                {item.scope ? (
                  <>
                    <dt className="text-fg-muted">{lt('localWb2.approval.currentScope')}</dt>
                    <dd><code className="font-mono text-fg-primary">{item.scope}</code></dd>
                  </>
                ) : null}
                {item.reason ? (
                  <>
                    <dt className="text-fg-muted">{lt('localWb2.approval.currentReason')}</dt>
                    <dd className="text-fg-secondary break-words">{item.reason}</dd>
                  </>
                ) : null}
              </dl>
            </details>
          ) : null}
        </>
      ) : (
        <Badge tone={item.status === 'granted' ? 'success' : 'danger'}>
          {item.status === 'granted' ? t('localWb.approval.granted') : t('localWb.approval.denied')}
        </Badge>
      )}
    </article>
  );
}

interface DockFrameState {
  height: number | null;
  animating: boolean;
}

export default function WorkbenchDock(props: WorkbenchDockProps): React.JSX.Element {
  const { approvals, actingKey, onDecide, cursor, onCursorChange, composer } = props;
  const [innerCursor, setInnerCursor] = useState(0);
  const [frame, setFrame] = useState<DockFrameState>({ height: null, animating: false });
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const keySignature = approvals.map((item) => item.key).join('\u0000');
  const controlled = cursor !== undefined;
  useEffect(() => {
    if (!controlled) setInnerCursor(0);
  }, [keySignature, controlled]);

  useLayoutEffect(() => {
    const node = bodyRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const sync = () => {
      const next = node.offsetHeight;
      setFrame((prev) => (prev.height === next ? prev : { height: next, animating: prev.height !== null }));
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const total = approvals.length;
  const rawIndex = cursor ?? innerCursor;
  const index = total > 0 ? Math.min(Math.max(rawIndex, 0), total - 1) : 0;
  const current = total > 0 ? approvals[index] : null;
  const moveTo = (next: number) => {
    if (controlled) onCursorChange?.(next);
    else setInnerCursor(next);
  };
  const title = lt('localWb4.approval.title');

  return (
    <div
      className="wb-dock mx-auto w-full max-w-3xl px-6 pb-4"
      data-testid="timeline-approvals"
      data-dock-view={current ? 'approval' : 'composer'}
      role="region"
      aria-label={title}
      tabIndex={-1}
      aria-busy={composer.running}
    >
      <div
        className="wb-dock-frame transition-[height] duration-150"
        data-animating={frame.animating ? 'true' : 'false'}
        style={frame.height === null ? undefined : { height: frame.height }}
        onTransitionEnd={(event) => {
          if (event.target !== event.currentTarget || event.propertyName !== 'height') return;
          setFrame((prev) => (prev.animating ? { ...prev, animating: false } : prev));
        }}
      >
        <div className="wb-dock-body" ref={bodyRef}>
          {current ? (
            <section className="rounded-xl border border-border-default bg-card p-3.5 shadow-xs space-y-2.5">
              <header className="flex items-center justify-between gap-2 border-b border-border-subtle/70 pb-2">
                <span className="inline-flex items-center gap-1.5 text-ui-xs font-medium text-fg-primary">
                  <ShieldAlert className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
                  <span>{title}</span>
                </span>
                {total > 1 ? (
                  <div className="inline-flex items-center gap-1">
                    <IconButton
                      type="button"
                      variant="ghost"
                      size="sm"
                      label={messageRenderT('messageRender.prevApproval')}
                      title={messageRenderT('messageRender.prevApproval')}
                      disabled={index === 0}
                      onClick={() => moveTo(index - 1)}
                    >
                      <ChevronLeft className="size-3.5" />
                    </IconButton>
                    <span className="px-1 text-xs font-medium text-fg-muted tabular-nums" aria-live="polite">
                      {`${index + 1} / ${total}`}
                    </span>
                    <IconButton
                      type="button"
                      variant="ghost"
                      size="sm"
                      label={messageRenderT('messageRender.nextApproval')}
                      title={messageRenderT('messageRender.nextApproval')}
                      disabled={index >= total - 1}
                      onClick={() => moveTo(index + 1)}
                    >
                      <ChevronRight className="size-3.5" />
                    </IconButton>
                  </div>
                ) : null}
              </header>
              <ApprovalDockCard key={current.key} item={current} actingKey={actingKey} onDecide={onDecide} />
            </section>
          ) : (
            <WorkbenchComposer {...composer} />
          )}
        </div>
      </div>
    </div>
  );
}
