/**
 * 回退（rewind）检查点、范围选择、步骤操作菜单与 RevertControl（从 shared.tsx 抽取；props、testid 不变）。
 */
import React, { useState } from 'react';
import { GitBranch, MoreHorizontal, RotateCcw, Undo2 } from 'lucide-react';
import { Button, cn } from '../../ui';
import { formatClock, formatDiff, hasChange } from '../view-model';
import {
  callRevertFile,
  hasRevertBridge,
  revertErrorText,
  rewindFailureText,
  tRevert,
} from '../texts-revert';
import type { LocalStep } from '../types';
import type { RewindRequest, RewindResult, RewindScope } from '../rewind-bridge';

type PortalFactory = (children: React.ReactNode, container: Element | DocumentFragment) => React.ReactElement;

let portalFactory: PortalFactory | null = null;
export function setWorkbenchPortal(factory: PortalFactory): void {
  portalFactory = factory;
}

let focusBeforeRewindPicker: HTMLElement | null = null;
let stepMenuCleanup: (() => void) | null = null;
export function RevertControl({
  sessionId,
  seq,
  compact = false,
}: {
  sessionId: string | undefined;
  seq: number;
  compact?: boolean;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const bridgeReady = hasRevertBridge() && typeof sessionId === 'string' && sessionId !== '';

  async function run(): Promise<void> {
    if (busy || !bridgeReady || !sessionId) return;
    setBusy(true);
    setFeedback(null);
    const result = await callRevertFile({ sessionId, seq });
    setBusy(false);
    setFeedback(result.ok
      ? { tone: 'ok', text: tRevert('revert.ok') }
      : { tone: 'error', text: `${tRevert('revert.fail.title')}${revertErrorText(result.reason)}` });
  }

  return (
    <span className={cn('localwb-revert inline-flex items-center gap-2', compact && 'is-compact')}>
      <Button
        type="button"
        variant="secondary"
        size="xs"
        className="localwb-revert-button"
        disabled={!bridgeReady || busy}
        title={bridgeReady ? undefined : tRevert('revert.disabled.title')}
        onClick={() => void run()}
      >
        <Undo2 className="size-3" />
        {busy ? tRevert('revert.busy') : tRevert('revert.button')}
      </Button>
      {feedback ? (
        <span
          className={cn(
            'localwb-revert-feedback text-xs',
            feedback.tone === 'error' ? 'text-danger' : 'text-success',
          )}
          role={feedback.tone === 'error' ? 'alert' : 'status'}
        >{feedback.text}</span>
      ) : null}
    </span>
  );
}
export interface RewindCheckpoint {
  stepId: string;
  seq: number;
  timestamp: string;
  path: string;
  summary: string;
  disabled: boolean;
  disabledReason: string;
}

export function rewindCheckpoints(steps: readonly LocalStep[]): RewindCheckpoint[] {
  const out: RewindCheckpoint[] = [];
  for (const step of Array.isArray(steps) ? steps : []) {
    if (!hasChange(step)) continue;
    const diff = formatDiff(step.toolPart?.change);
    if (diff.redacted || diff.truncated || !diff.path) continue;
    const id = typeof step.stepId === 'string' ? step.stepId.trim() : '';
    out.push({
      stepId: id,
      seq: step.seq,
      timestamp: step.timestamp,
      path: diff.path,
      summary: step.summary,
      disabled: id === '',
      disabledReason: id === '' ? tRevert('rewind.checkpoint.noId') : '',
    });
  }
  return out;
}

export function rewindRequestOf(
  sessionId: string | undefined,
  checkpoint: RewindCheckpoint | null | undefined,
  scope: RewindScope,
): RewindRequest | null {
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!id || !checkpoint || checkpoint.disabled || !checkpoint.stepId) return null;
  return { id, targetStepId: checkpoint.stepId, scope };
}
export function RewindCheckpointList({
  checkpoints,
  selectedStepId,
  bridgeReady,
  busy,
  onSelect,
  onRewind,
}: {
  checkpoints: RewindCheckpoint[];
  selectedStepId: string | null;
  bridgeReady: boolean;
  busy: boolean;
  onSelect: (stepId: string) => void;
  onRewind: (checkpoint: RewindCheckpoint) => void;
}): React.JSX.Element {
  return (
    <section className="space-y-2" aria-label={tRevert('rewind.title')}>
      <h3 className="text-xs font-semibold text-fg-primary">{tRevert('rewind.checkpoint.title')}</h3>
      {checkpoints.length === 0 ? (
        <p className="text-xs text-fg-muted">{tRevert('rewind.checkpoint.empty')}</p>
      ) : (
        <ol className="space-y-1.5">
          {checkpoints.map((cp) => {
            const blocked = cp.disabled || !bridgeReady || busy;
            return (
              <li
                key={cp.stepId || `legacy-${cp.seq}`}
                className={cn(
                  'flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-elevated px-2.5 py-2 text-xs',
                  cp.disabled && 'opacity-60',
                )}
                data-seq={cp.seq}
              >
                <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                  <input
                    type="checkbox"
                    className="rounded border-border-default accent-accent"
                    data-testid="rewind-checkpoint-checkbox"
                    checked={!cp.disabled && selectedStepId === cp.stepId}
                    disabled={blocked}
                    onChange={() => { if (!cp.disabled) onSelect(cp.stepId); }}
                  />
                  <span className="font-mono text-xs text-fg-muted">#{cp.seq}</span>
                  <time className="text-xs text-fg-subtle tabular-nums" dateTime={cp.timestamp}>{formatClock(cp.timestamp)}</time>
                  <code className="truncate font-mono text-xs text-fg-primary">{cp.path}</code>
                </label>
                {cp.disabled ? (
                  <small className="text-xs text-fg-muted" role="note">{cp.disabledReason}</small>
                ) : null}
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  data-testid="rewind-from-step"
                  data-step-id={cp.stepId}
                  disabled={blocked}
                  title={cp.disabled ? cp.disabledReason : (!bridgeReady ? tRevert('rewind.disabled.title') : undefined)}
                  onClick={() => { if (!cp.disabled) onRewind(cp); }}
                >
                  <RotateCcw className="size-3" />
                  {tRevert('rewind.button')}
                </Button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
export function RewindScopePicker({
  checkpoint,
  bridgeReady,
  busy,
  onConfirm,
  onCancel,
}: {
  checkpoint: RewindCheckpoint;
  bridgeReady: boolean;
  busy: boolean;
  onConfirm: (scope: RewindScope) => void;
  onCancel: () => void;
}): React.JSX.Element {
  const [scope, setScope] = useState<RewindScope>('both');
  const blocked = busy || !bridgeReady || checkpoint.disabled || !checkpoint.stepId;

  function handleOverlayRef(node: HTMLDivElement | null): void {
    if (!node) {
      if (focusBeforeRewindPicker?.isConnected) {
        focusBeforeRewindPicker.focus();
        focusBeforeRewindPicker = null;
      }
      return;
    }
    const active = document.activeElement;
    if (!node.contains(active)) {
      focusBeforeRewindPicker = active instanceof HTMLElement ? active : null;
      const confirm = node.querySelector<HTMLElement>('[data-testid="rewind-scope-confirm"]');
      (confirm ?? node).focus();
    }
  }

  function handleOverlayKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
      return;
    }
    if (event.key !== 'Tab') return;
    const node = event.currentTarget;
    const selector = 'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
    const items = Array.from(node.querySelectorAll<HTMLElement>(selector));
    if (items.length === 0) {
      event.preventDefault();
      node.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === node)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  const overlay = (
    <div
      ref={handleOverlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-label={tRevert('rewind.picker.title')}
      tabIndex={-1}
      onKeyDown={handleOverlayKeyDown}
    >
      <div className="w-full max-w-md rounded-2xl border border-border-default bg-elevated p-5 shadow-lg space-y-4">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-fg-primary">{tRevert('rewind.picker.title')}</h3>
          <p className="text-xs text-fg-muted">
            <code className="rounded bg-subtle px-1.5 py-0.5 font-mono text-xs text-fg-primary">{checkpoint.path}</code>
            {' · '}#{checkpoint.seq}
          </p>
        </div>
        <div className="flex flex-wrap gap-2" role="group">
          {(['workspace', 'both', 'conversation'] as RewindScope[]).map((item) => {
            const label = item === 'workspace'
              ? 'rewind.scope.workspace'
              : item === 'both' ? 'rewind.scope.both' : 'rewind.scope.conversation';
            return (
              <Button
                key={item}
                type="button"
                variant={scope === item ? 'primary' : 'secondary'}
                size="sm"
                data-testid={`rewind-scope-${item}`}
                data-scope={item}
                aria-pressed={scope === item}
                disabled={busy}
                onClick={() => setScope(item)}
              >
                {tRevert(label)}
              </Button>
            );
          })}
        </div>
        <div className="flex items-center justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="rewind-scope-cancel"
            disabled={busy}
            onClick={onCancel}
          >
            {tRevert('rewind.cancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            data-testid="rewind-scope-confirm"
            disabled={blocked}
            title={blocked && !bridgeReady ? tRevert('rewind.disabled.title') : undefined}
            onClick={() => { if (!blocked) onConfirm(scope); }}
          >
            {busy ? tRevert('rewind.busy') : tRevert('rewind.confirm')}
          </Button>
        </div>
      </div>
    </div>
  );
  const host = typeof document === 'undefined' ? null : document.body;
  return host && portalFactory ? portalFactory(overlay, host) : overlay;
}
function handleStepMenuRef(node: HTMLDetailsElement | null): void {
  stepMenuCleanup?.();
  stepMenuCleanup = null;
  if (!node || typeof document === 'undefined') return;
  const onPointerDown = (event: PointerEvent): void => {
    if (!node.open) return;
    const target = event.target;
    if (target instanceof Node && !node.contains(target)) node.open = false;
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !node.open) return;
    event.preventDefault();
    node.open = false;
    node.querySelector<HTMLElement>('summary')?.focus();
  };
  document.addEventListener('pointerdown', onPointerDown);
  document.addEventListener('keydown', onKeyDown);
  stepMenuCleanup = () => {
    document.removeEventListener('pointerdown', onPointerDown);
    document.removeEventListener('keydown', onKeyDown);
  };
}

function handleStepMenuToggle(event: React.SyntheticEvent<HTMLDetailsElement>): void {
  const node = event.currentTarget;
  if (!node.open) return;
  const rect = node.getBoundingClientRect();
  const flip = rect.right + 280 > window.innerWidth || rect.left < 0;
  node.dataset.flip = flip ? 'true' : 'false';
}
export function StepActionMenu({
  step,
  sessionId,
  forkReady,
  forkBusy,
  rewindReady,
  rewindBusy,
  onFork,
  onRewind,
}: {
  step: LocalStep;
  sessionId: string | undefined;
  forkReady: boolean;
  forkBusy: boolean;
  rewindReady: boolean;
  rewindBusy: boolean;
  onFork: (stepId: string) => void;
  onRewind: (checkpoint: RewindCheckpoint) => void;
}): React.JSX.Element {
  const checkpoint = rewindCheckpoints([step])[0] ?? null;
  const forkable = forkReady && !!step.stepId && (step.kind === 'user' || step.kind === 'assistant');
  const rewindable = rewindReady && !!checkpoint && !checkpoint.disabled;
  const revertable = rewindReady && !!sessionId && !!checkpoint && !checkpoint.disabled && hasRevertBridge();

  return (
    <details
      ref={handleStepMenuRef}
      className="relative inline-block shrink-0"
      data-testid="step-action-menu-root"
      onToggle={handleStepMenuToggle}
    >
      <summary
        className="inline-flex h-6 cursor-pointer list-none items-center gap-1 rounded-md px-1.5 text-xs font-medium text-fg-muted hover:bg-subtle hover:text-fg-primary select-none [&::-webkit-details-marker]:hidden"
        data-testid="step-action-menu"
      >
        <MoreHorizontal className="size-3.5" />
        <span className="sr-only">{tRevert('ia.action.menu')}</span>
      </summary>
      <div className="absolute right-0 top-full z-40 mt-1 w-64 rounded-xl border border-border-default bg-elevated p-1.5 shadow-md space-y-1">
        {forkable ? (
          <button
            type="button"
            className="flex w-full flex-col items-start gap-0.5 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-subtle disabled:opacity-45 cursor-pointer"
            data-testid="step-action-fork"
            disabled={forkBusy}
            onClick={() => { if (step.stepId) onFork(step.stepId); }}
          >
            <strong className="flex items-center gap-1.5 text-xs font-medium text-fg-primary">
              <GitBranch className="size-3 text-fg-muted" />
              {tRevert('ia.action.fork.label')}
            </strong>
            <small className="text-xs text-fg-muted">{tRevert('ia.action.fork.detail')}</small>
          </button>
        ) : (
          <p className="flex flex-col gap-0.5 rounded-lg px-2.5 py-1.5 opacity-45" data-testid="step-action-fork" aria-disabled="true">
            <strong className="text-xs font-medium text-fg-secondary">{tRevert('ia.action.fork.label')}</strong>
            <small className="text-xs text-fg-muted">{tRevert('ia.action.disabled')}</small>
          </p>
        )}
        {rewindable && checkpoint ? (
          <button
            type="button"
            className="flex w-full flex-col items-start gap-0.5 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-subtle disabled:opacity-45 cursor-pointer"
            data-testid="step-action-rewind"
            disabled={rewindBusy}
            onClick={() => onRewind(checkpoint)}
          >
            <strong className="flex items-center gap-1.5 text-xs font-medium text-fg-primary">
              <RotateCcw className="size-3 text-fg-muted" />
              {tRevert('ia.action.rewind.label')}
            </strong>
            <small className="text-xs text-fg-muted">{tRevert('ia.action.rewind.detail')}</small>
          </button>
        ) : (
          <p className="flex flex-col gap-0.5 rounded-lg px-2.5 py-1.5 opacity-45" data-testid="step-action-rewind" aria-disabled="true">
            <strong className="text-xs font-medium text-fg-secondary">{tRevert('ia.action.rewind.label')}</strong>
            <small className="text-xs text-fg-muted">{tRevert('ia.action.disabled')}</small>
          </p>
        )}
        {revertable ? (
          <div className="flex flex-col gap-1 rounded-lg px-2.5 py-1.5" data-testid="step-action-revert">
            <RevertControl sessionId={sessionId} seq={step.seq} compact />
            <small className="text-xs text-fg-muted">{tRevert('ia.action.revert.detail')}</small>
          </div>
        ) : (
          <p className="flex flex-col gap-0.5 rounded-lg px-2.5 py-1.5 opacity-45" data-testid="step-action-revert" aria-disabled="true">
            <strong className="text-xs font-medium text-fg-secondary">{tRevert('ia.action.revert.label')}</strong>
            <small className="text-xs text-fg-muted">{tRevert('ia.action.disabled')}</small>
          </p>
        )}
      </div>
    </details>
  );
}
export function RewindFeedback({ result }: { result: RewindResult | null }): React.JSX.Element | null {
  if (!result) return null;
  if (result.ok) {
    const text = result.scope === 'workspace'
      ? tRevert('rewind.ok.workspace', result.restored)
      : tRevert('rewind.ok.session');
    return (
      <div
        className="rounded-xl border border-success/30 bg-success-soft/40 px-3.5 py-2.5 text-xs text-success"
        role="status"
        data-testid="rewind-feedback"
      >
        {text}
      </div>
    );
  }
  const rows = result.failed.length > 0
    ? result.failed.map((item, index) => {
      const seq = typeof item.seq === 'number' ? item.seq : index + 1;
      const path = item.path || item.stepId || '—';
      const reason = rewindFailureText(item.reason ?? result.error ?? 'invalid_input');
      return (
        <li key={`${item.stepId ?? item.seq ?? index}-${index}`} data-reason={item.reason}>
          {tRevert('rewind.fail.item', seq, path, reason)}
        </li>
      );
    })
    : [<li key="error" data-reason={result.error}>{rewindFailureText(result.error ?? 'invalid_input')}</li>];
  return (
    <div
      className="rounded-xl border border-danger/30 bg-danger-soft/40 px-3.5 py-2.5 text-xs text-danger space-y-1"
      role="alert"
      data-testid="rewind-feedback"
    >
      <strong className="font-semibold">{tRevert('rewind.fail.title')}</strong>
      <ul className="list-disc pl-4 space-y-0.5">{rows}</ul>
    </div>
  );
}
