/**
 * 本地 Agent 工作台共享小组件与类型（门面）。
 * StepRow / 复制按钮抽至 shared-step-row.tsx；回退检查点 / 范围选择 / 步骤菜单抽至 shared-rewind.tsx；
 * props、testid 与行为保持不变。
 */
import React, { useState } from 'react';
import { Check } from 'lucide-react';
import { Badge, Button, Input, StatusDot, cn, type StatusTone } from '../../ui';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
import { formatClock, statusTone } from '../view-model';
import type { ApprovalScope, LocalApproval, LocalSessionStatus } from '../types';
import ApprovalScopeControl from './ApprovalScopeControl';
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

const a11yReactHooks = React as unknown as {
  useEffect?: typeof React.useEffect;
  useRef?: typeof React.useRef;
};
const useA11yEffect: typeof React.useEffect = a11yReactHooks.useEffect ?? (() => undefined);
const useA11yRef: typeof React.useRef = a11yReactHooks.useRef ?? ((value: unknown) => ({ current: value })) as typeof React.useRef;

export const DIALOG_FOCUSABLE_SELECTOR = 'button:not([disabled]),[href],input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function dialogFocusables(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR))
    .filter((node) => node.isConnected && !node.hasAttribute('hidden'));
}

export interface FocusTargetRef<T extends HTMLElement = HTMLElement> {
  current: T | null;
}

export interface UseDialogFocusOptions<T extends HTMLElement> {
  open: boolean;
  onClose: () => void;
  containerRef: FocusTargetRef<T>;
  returnFocusRef?: FocusTargetRef;
  initialFocusSelector?: string;
}

export interface DialogFocusHandlers {
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
}

export function useDialogFocus<T extends HTMLElement>({
  open,
  onClose,
  containerRef,
  returnFocusRef,
  initialFocusSelector,
}: UseDialogFocusOptions<T>): DialogFocusHandlers {
  const closeRef = useA11yRef(onClose);
  closeRef.current = onClose;

  useA11yEffect(() => {
    if (!open) return undefined;
    const node = containerRef.current;
    if (!node) return undefined;
    const preferred = initialFocusSelector ? node.querySelector<HTMLElement>(initialFocusSelector) : null;
    const target = preferred ?? dialogFocusables(node)[0] ?? node;
    target.focus();
    return () => {
      const back = returnFocusRef?.current;
      if (back?.isConnected) back.focus();
    };
  }, [open]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeRef.current();
      return;
    }
    if (event.key !== 'Tab') return;
    const node = containerRef.current ?? event.currentTarget;
    const items = dialogFocusables(node);
    if (items.length === 0) {
      event.preventDefault();
      node.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === node)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return { onKeyDown };
}

// ── 抽至兄弟模块并对外保持既有导入名 ──────────────────────────────────────────
export {
  ConclusionCopyButton,
  ToolOutputCopyButton,
  StepRow,
  StepGroupRow,
  looksBinaryText,
  clipPreviewText,
  formatFileSize,
} from './shared-step-row';
export type { RewindCheckpoint } from './shared-rewind';
export {
  RevertControl,
  rewindCheckpoints,
  rewindRequestOf,
  RewindCheckpointList,
  ShadowCheckpointList,
  RewindScopePicker,
  StepActionMenu,
  RewindFeedback,
  setWorkbenchPortal,
} from './shared-rewind';
function mapStatusBadgeTone(status: LocalSessionStatus | undefined): StatusTone {
  const tone = statusTone(status);
  if (tone === 'ok') return 'success';
  if (tone === 'warn') return 'warning';
  if (tone === 'fail') return 'danger';
  if (tone === 'live') return 'accent';
  return 'neutral';
}

export function StatusChip({ status, text }: { status: LocalSessionStatus | undefined; text: string }): React.JSX.Element {
  const badgeTone = mapStatusBadgeTone(status);
  const pulse = status === 'running' || status === 'queued';
  return (
    <Badge tone={badgeTone} size="sm" className={cn('localwb-status gap-1.5', `is-${statusTone(status)}`)}>
      <StatusDot tone={badgeTone} pulse={pulse} />
      <span>{text}</span>
    </Badge>
  );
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
  const acting = actingKey === item.key;
  const grantText = scope === 'session'
    ? lt('localWb4.approval.grantSession')
    : scope === 'workspace' ? lt('localWb4.approval.grantWorkspace') : lt('localWb2.approval.grantOnce');
  const hasOptions = Array.isArray(item.optionIds) && item.optionIds.length > 0;
  return (
    <article
      className={cn(
        'localwb-approval rounded-xl border p-3.5 text-xs',
        item.status === 'pending'
          ? 'border-warning/40 bg-warning-soft/30'
          : 'border-border-subtle bg-elevated',
        `is-${item.status}`,
      )}
    >
      <div className="flex items-center justify-between gap-2 mb-2">
        <strong className="text-sm font-semibold text-fg-primary">{item.title || t('localWb.approval.untitled')}</strong>
        <time className="text-xs text-fg-muted shrink-0" dateTime={item.createdAt}>{formatClock(item.createdAt)}</time>
      </div>
      <dl className="grid gap-1.5 text-xs text-fg-secondary mb-3">
        {item.detail ? (
          <div className="flex gap-2">
            <dt className="text-fg-muted shrink-0">{lt('localWb2.approval.detail')}</dt>
            <dd className="min-w-0 break-words">{item.detail}</dd>
          </div>
        ) : null}
        {item.tool ? (
          <div className="flex gap-2">
            <dt className="text-fg-muted shrink-0">{lt('localWb2.approval.tool')}</dt>
            <dd><code className="rounded bg-subtle px-1.5 py-0.5 font-mono text-xs">{item.tool}</code></dd>
          </div>
        ) : null}
        {item.scope ? (
          <div className="flex gap-2">
            <dt className="text-fg-muted shrink-0">{lt('localWb2.approval.currentScope')}</dt>
            <dd><code className="rounded bg-subtle px-1.5 py-0.5 font-mono text-xs">{item.scope}</code></dd>
          </div>
        ) : null}
        {item.reason ? (
          <div className="flex gap-2">
            <dt className="text-fg-muted shrink-0">{lt('localWb2.approval.currentReason')}</dt>
            <dd className="min-w-0 break-words">{item.reason}</dd>
          </div>
        ) : null}
      </dl>
      {item.status === 'pending' ? (
        hasOptions ? (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 text-fg-secondary">
              <span className="text-xs text-fg-muted">{lt('localWb2.approval.scope')}</span>
              <ApprovalScopeControl value={scope} disabled={acting} busy={acting} onChange={setScope} />
            </div>
            <Input
              inputSize="sm"
              className="flex-1 min-w-[140px]"
              value={reason}
              maxLength={500}
              disabled={acting}
              aria-busy={acting}
              placeholder={lt('localWb2.approval.reason')}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="danger-subtle"
              size="sm"
              disabled={acting}
              aria-busy={acting}
              onClick={() => onDecide(item.key, 'deny', { reason })}
            >
              {lt('localWb2.approval.deny2')}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={acting}
              aria-busy={acting}
              onClick={() => onDecide(item.key, 'grant', { scope })}
            >
              <Check className="size-3.5" />
              {acting ? t('localWb.approval.working') : grantText}
            </Button>
          </div>
        </div>
        ) : (
          <div className="text-xs text-fg-secondary" data-testid="wb-approval-no-options">
            {lt('localWb4.approval.noOptions')}
          </div>
        )
      ) : (
        <div className="flex items-center justify-end">
          <Badge tone={item.status === 'granted' ? 'success' : 'danger'}>
            {item.status === 'granted' ? t('localWb.approval.granted') : t('localWb.approval.denied')}
          </Badge>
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
    <div className="localwb-approvals flex flex-col gap-2.5">
      {items.map((item) => (
        <ApprovalCard key={item.key} item={item} actingKey={actingKey} onDecide={onDecide} />
      ))}
    </div>
  );
}
