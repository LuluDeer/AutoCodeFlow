/* ALLOW: Wave 42 DESK-2 回退检查点面板：范围选择/步骤菜单/ShadowCheckpointList 集中在本组件，非注释行 1081、函数 310；拆分属独立重构任务。 */
/**
 * 回退（rewind）检查点、范围选择、步骤操作菜单与 RevertControl（从 shared.tsx 抽取；props、testid 不变）。
 */
import React, { useState } from 'react';
import { AlertTriangle, FileDiff, GitBranch, MoreHorizontal, RefreshCw, RotateCcw, Undo2 } from 'lucide-react';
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
import type { GitCheckpointDiffFile, GitCheckpointEntry } from '../git-checkpoint-api';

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
  sessionId,
}: {
  checkpoints: RewindCheckpoint[];
  selectedStepId: string | null;
  bridgeReady: boolean;
  busy: boolean;
  onSelect: (stepId: string) => void;
  onRewind: (checkpoint: RewindCheckpoint) => void;
  /** W42 DESK-2：提供时不改旧列表语义，仅在其下方并列展示影子 git 检查点。 */
  sessionId?: string;
}): React.JSX.Element {
  const list = (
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
  if (!sessionId) return list;
  return (
    <div className="space-y-3">
      {list}
      <ShadowCheckpointList sessionId={sessionId} />
    </div>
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
      className="group relative inline-block shrink-0"
      data-testid="step-action-menu-root"
      onToggle={handleStepMenuToggle}
    >
      <summary
        className="inline-flex h-6 min-h-[var(--control-h-xs)] cursor-pointer list-none items-center gap-1 rounded-md px-1.5 text-xs font-medium text-fg-muted hover:bg-subtle hover:text-fg-primary select-none [&::-webkit-details-marker]:hidden"
        data-testid="step-action-menu"
      >
        <MoreHorizontal className="size-3.5" />
        <span className="sr-only">{tRevert('ia.action.menu')}</span>
      </summary>
      <div className="hidden group-open:block absolute right-0 top-full z-40 mt-1 w-64 rounded-xl border border-border-default bg-popover p-1.5 shadow-lg space-y-1">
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

/* ──────────────────────────────────────────────────────────────────────────
 * W42 DESK-2：影子 git 工作区检查点列表（ShadowCheckpointList）。
 * 与既有文本片段回退（RewindCheckpointList）并列展示：
 *  - 每条检查点带「预览 Diff」按钮：先展示 unified diff（恢复将撤销的改动）再确认；
 *  - 「恢复到此快照」遇手工改动冲突时列出 conflicts[]，需显式点「仍然强制恢复」；
 *  - 本组件刻意只 import type（不新增 runtime import），避免破坏既有 selftest
 *    的依赖注入表；运行期桥访问内联在下方小工具里（typeof 守卫 + 统一信封归一）。
 * ────────────────────────────────────────────────────────────────────── */

type ShadowTextKey =
  | 'title' | 'subtitle' | 'loading' | 'empty' | 'refresh' | 'bridgeUnavailable'
  | 'listError' | 'previewDiff' | 'hideDiff' | 'diffLoading' | 'diffEmpty' | 'diffError'
  | 'restore' | 'restoring' | 'forceRestore' | 'forceBusy' | 'cancel'
  | 'restoreSuccess' | 'restoreError' | 'conflictTitle' | 'conflictHint' | 'safetyNote'
  | 'files' | 'binary' | 'truncated'
  | 'status.added' | 'status.modified' | 'status.deleted' | 'status.renamed'
  | 'status.copied' | 'status.typechanged' | 'status.unknown';

const SHADOW_ZH: Record<ShadowTextKey, string> = {
  title: '影子 Git 快照',
  subtitle: '回合结束时自动快照，包含 shell 修改与生成文件',
  loading: '加载快照中…',
  empty: '当前会话还没有影子快照（回合结束后自动生成）',
  refresh: '刷新',
  bridgeUnavailable: '影子快照通道不可用（请更新执行器）',
  listError: '读取快照失败：',
  previewDiff: '预览 Diff',
  hideDiff: '收起 Diff',
  diffLoading: '正在计算 Diff…',
  diffEmpty: '当前工作区与该快照一致，恢复不会改动文件',
  diffError: '读取 Diff 失败：',
  restore: '恢复到此快照',
  restoring: '恢复中…',
  forceRestore: '仍然强制恢复',
  forceBusy: '强制恢复中…',
  cancel: '取消',
  restoreSuccess: '已恢复 {0} 个文件（删除 {1} 个多余文件）',
  restoreError: '恢复失败：',
  conflictTitle: '检测到未提交的手工改动',
  conflictHint: '以下文件在最近一次快照后被手工修改。强制恢复会覆盖这些改动（系统会先自动留存 pre-restore 安全快照，可从列表找回）。',
  safetyNote: '恢复前会自动记录安全快照',
  files: '{0} 个文件',
  binary: '二进制',
  truncated: '已截断',
  'status.added': '新增',
  'status.modified': '修改',
  'status.deleted': '删除',
  'status.renamed': '重命名',
  'status.copied': '复制',
  'status.typechanged': '类型变更',
  'status.unknown': '变更',
};

const SHADOW_EN: Record<ShadowTextKey, string> = {
  title: 'Shadow-Git checkpoints',
  subtitle: 'Auto-snapshotted at turn end, including shell edits and generated files',
  loading: 'Loading checkpoints…',
  empty: 'No shadow checkpoints yet (created automatically after a turn)',
  refresh: 'Refresh',
  bridgeUnavailable: 'Shadow checkpoint bridge unavailable (update executor)',
  listError: 'Failed to load checkpoints: ',
  previewDiff: 'Preview Diff',
  hideDiff: 'Hide Diff',
  diffLoading: 'Computing diff…',
  diffEmpty: 'Workspace matches this checkpoint; restore changes nothing',
  diffError: 'Failed to preview diff: ',
  restore: 'Restore to this checkpoint',
  restoring: 'Restoring…',
  forceRestore: 'Force Restore Anyway',
  forceBusy: 'Force restoring…',
  cancel: 'Cancel',
  restoreSuccess: 'Restored {0} files ({1} removed)',
  restoreError: 'Restore failed: ',
  conflictTitle: 'Uncommitted manual modifications detected',
  conflictHint: 'These files were modified manually since the latest snapshot. Forcing restore overwrites them (a pre-restore safety snapshot is saved first and stays in the list).',
  safetyNote: 'A safety snapshot is recorded before restoring',
  files: '{0} files',
  binary: 'binary',
  truncated: 'truncated',
  'status.added': 'added',
  'status.modified': 'modified',
  'status.deleted': 'deleted',
  'status.renamed': 'renamed',
  'status.copied': 'copied',
  'status.typechanged': 'typechanged',
  'status.unknown': 'changed',
};

const SHADOW_ERROR_ZH: Record<string, string> = {
  bridge_unavailable: '桥不可用，请更新执行器',
  invalid_input: '参数不合法',
  checkpoint_not_found: '快照不存在或已被清理',
  git_unavailable: '本机未找到 git，无法使用影子快照',
  restore_failed: '写回工作区失败（已保留安全快照）',
  diff_failed: '计算 Diff 失败',
  checkpoint_failed: '操作失败',
  git_error: 'git 执行失败',
};

const SHADOW_ERROR_EN: Record<string, string> = {
  bridge_unavailable: 'bridge unavailable, please update executor',
  invalid_input: 'invalid input',
  checkpoint_not_found: 'checkpoint not found or cleaned up',
  git_unavailable: 'git not found on this machine',
  restore_failed: 'failed to write workspace (safety snapshot kept)',
  diff_failed: 'failed to compute diff',
  checkpoint_failed: 'operation failed',
  git_error: 'git command failed',
};

function shadowLocale(): 'zh' | 'en' {
  try {
    if (typeof document !== 'undefined') {
      const lang = typeof document.documentElement?.lang === 'string' ? document.documentElement.lang.toLowerCase() : '';
      if (lang.startsWith('en')) return 'en';
      if (lang.startsWith('zh')) return 'zh';
    }
    if (typeof navigator !== 'undefined' && typeof navigator.language === 'string'
      && navigator.language.toLowerCase().startsWith('en')) return 'en';
  } catch {
    /* SSR/裸环境回落中文 */
  }
  return 'zh';
}

function shadowT(key: ShadowTextKey, ...args: Array<string | number>): string {
  const table = shadowLocale() === 'en' ? SHADOW_EN : SHADOW_ZH;
  return table[key].replace(/\{(\d+)\}/g, (_, idx: string) => String(args[Number(idx)] ?? ''));
}

function shadowErrorText(code: string | undefined): string {
  const table = shadowLocale() === 'en' ? SHADOW_ERROR_EN : SHADOW_ERROR_ZH;
  const key = typeof code === 'string' ? code.trim() : '';
  return (key && table[key]) || table.invalid_input;
}

function shadowStatusLabel(status: string): string {
  const known: ShadowTextKey[] = [
    'status.added', 'status.modified', 'status.deleted', 'status.renamed',
    'status.copied', 'status.typechanged',
  ];
  const key = `status.${status}` as ShadowTextKey;
  return shadowT(known.includes(key) ? key : 'status.unknown');
}

function shadowStatusClass(status: string): string {
  if (status === 'added') return 'bg-success-soft text-success';
  if (status === 'deleted') return 'bg-danger-soft text-danger';
  return 'bg-subtle text-fg-secondary';
}

/* ── 本地桥访问（零 import；与 rewind-bridge.ts 同口径）────────────────── */

const SHADOW_REF_PATTERN = /^[0-9a-fA-F]{7,64}$/;
const SHADOW_DIFF_MAX_FILES = 200;
const SHADOW_DIFF_MAX_CHARS = 60_000;

function shadowIsRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function shadowFirstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function shadowFirstNumber(...values: unknown[]): number {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.floor(value);
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
      return Math.floor(Number(value));
    }
  }
  return 0;
}

function shadowBridgeMethod(names: string[]): ((input: Record<string, unknown>) => Promise<unknown>) | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { electronAPI?: unknown }).electronAPI;
  if (!api || typeof api !== 'object') return null;
  const record = api as Record<string, unknown>;
  for (const name of names) {
    const fn = record[name];
    if (typeof fn === 'function') return (fn as (input: Record<string, unknown>) => Promise<unknown>).bind(api);
  }
  return null;
}

function shadowUiReady(): boolean {
  return shadowBridgeMethod(['listGitCheckpoints', 'listCheckpoints']) !== null;
}

function shadowUiErrorText(obj: Record<string, unknown>): string {
  const nested = shadowIsRecord(obj.error) ? obj.error : null;
  return shadowFirstString(
    typeof obj.error === 'string' ? obj.error : undefined,
    obj.message,
    obj.code,
    nested?.message,
    nested?.code,
  ) ?? 'invalid_input';
}

async function shadowUiList(sessionId: string): Promise<{ ok: boolean; checkpoints: GitCheckpointEntry[]; error?: string }> {
  const method = shadowBridgeMethod(['listGitCheckpoints', 'listCheckpoints']);
  if (!method) return { ok: false, checkpoints: [], error: 'bridge_unavailable' };
  try {
    const raw = await method({ sessionId });
    const obj = shadowIsRecord(raw) ? raw : {};
    const unwrapped = obj.ok === true && 'data' in obj ? obj.data : obj;
    const listRaw = Array.isArray(unwrapped)
      ? unwrapped
      : (shadowIsRecord(unwrapped) && Array.isArray(unwrapped.checkpoints)
        ? unwrapped.checkpoints
        : (Array.isArray(obj.checkpoints) ? obj.checkpoints : null));
    if (obj.ok === false || listRaw === null) {
      return { ok: false, checkpoints: [], error: shadowUiErrorText(obj) };
    }
    const checkpoints: GitCheckpointEntry[] = [];
    for (const item of listRaw) {
      if (!shadowIsRecord(item)) continue;
      const ref = shadowFirstString(item.ref, item.commit, item.sha);
      if (!ref || !SHADOW_REF_PATTERN.test(ref)) continue;
      checkpoints.push({
        ref,
        stepId: shadowFirstString(item.stepId, item.step) ?? '',
        label: typeof item.label === 'string' ? item.label : '',
        createdAt: shadowFirstString(item.createdAt, item.created) ?? '',
        fileCount: shadowFirstNumber(item.fileCount, item.changedFiles, item.files),
      });
    }
    return { ok: true, checkpoints };
  } catch (err) {
    return { ok: false, checkpoints: [], error: err instanceof Error && err.message ? err.message : 'bridge_unavailable' };
  }
}

async function shadowUiDiff(
  sessionId: string,
  ref: string,
): Promise<{ files: GitCheckpointDiffFile[]; truncated?: boolean; error?: string }> {
  const method = shadowBridgeMethod(['diffGitCheckpoint', 'diffCheckpoint']);
  if (!method) return { files: [], error: 'bridge_unavailable' };
  try {
    const raw = await method({ sessionId, ref });
    const obj = shadowIsRecord(raw) ? raw : {};
    if (obj.ok === false) return { files: [], error: shadowUiErrorText(obj) };
    const unwrapped = obj.ok === true && 'data' in obj ? obj.data : obj;
    const data = shadowIsRecord(unwrapped) ? unwrapped : {};
    const filesRaw = Array.isArray(data.files) ? data.files : (Array.isArray(obj.files) ? obj.files : null);
    if (!filesRaw) return { files: [], error: shadowUiErrorText(obj) };
    if (data.error !== undefined) return { files: [], error: shadowUiErrorText(data) };
    const files: GitCheckpointDiffFile[] = [];
    for (const item of filesRaw.slice(0, SHADOW_DIFF_MAX_FILES)) {
      if (!shadowIsRecord(item)) continue;
      const rel = shadowFirstString(item.path, item.file);
      if (!rel) continue;
      const rawDiff = typeof item.unifiedDiff === 'string' ? item.unifiedDiff : '';
      const file: GitCheckpointDiffFile = {
        path: rel,
        status: shadowFirstString(item.status, item.kind) ?? 'unknown',
        additions: shadowFirstNumber(item.additions, item.added),
        deletions: shadowFirstNumber(item.deletions, item.deleted),
        unifiedDiff: rawDiff.length > SHADOW_DIFF_MAX_CHARS ? rawDiff.slice(0, SHADOW_DIFF_MAX_CHARS) : rawDiff,
      };
      if (item.binary === true) file.binary = true;
      if (item.truncated === true || rawDiff.length > SHADOW_DIFF_MAX_CHARS) file.truncated = true;
      files.push(file);
    }
    const truncated = data.truncated === true || filesRaw.length > SHADOW_DIFF_MAX_FILES;
    return truncated ? { files, truncated: true } : { files }; // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
  } catch (err) {
    return { files: [], error: err instanceof Error && err.message ? err.message : 'bridge_unavailable' };
  }
}

type ShadowUiRestoreReply =
  | { ok: true; ref: string; restoredFiles: number; deletedFiles: number; safetyRef: string }
  | { ok: false; conflicts: string[]; error?: string };

async function shadowUiRestore(sessionId: string, ref: string, force: boolean): Promise<ShadowUiRestoreReply> {
  const method = shadowBridgeMethod(['restoreGitCheckpoint', 'restoreCheckpoint']);
  if (!method) return { ok: false, conflicts: [], error: 'bridge_unavailable' };
  try {
    const raw = await method({ sessionId, ref, force });
    let obj = shadowIsRecord(raw) ? raw : {};
    if (obj.ok === true && shadowIsRecord(obj.data)) {
      obj = 'ok' in obj.data ? obj.data : { ...obj, ...obj.data };
    }
    const conflicts = Array.from(new Set(
      (Array.isArray(obj.conflicts) ? obj.conflicts : [])
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean),
    ));
    if (obj.ok === true) {
      return {
        ok: true,
        ref: shadowFirstString(obj.ref, ref) ?? ref,
        restoredFiles: shadowFirstNumber(obj.restoredFiles, obj.restored, obj.restoredCount),
        deletedFiles: shadowFirstNumber(obj.deletedFiles, obj.deleted),
        safetyRef: shadowFirstString(obj.safetyRef, obj.safety) ?? '',
      };
    }
    if (conflicts.length > 0) return { ok: false, conflicts };
    return { ok: false, conflicts: [], error: shadowUiErrorText(obj) };
  } catch (err) {
    return {
      ok: false,
      conflicts: [],
      error: err instanceof Error && err.message ? err.message : 'bridge_unavailable',
    };
  }
}

/* ── 组件 ─────────────────────────────────────────────────────────────── */

export interface ShadowCheckpointListProps {
  sessionId: string | undefined;
  /** 外部触发刷新（如轮次结束/文件变化时递增）。 */
  refreshKey?: string | number;
  /** 可选受控初始列表（SSR / selftest / 父组件已取数时）。 */
  initialCheckpoints?: GitCheckpointEntry[];
  /** 恢复成功回调（父组件可据此刷新文件树 / 对话）。 */
  onRestored?: (result: { ref: string; restoredFiles: number; deletedFiles: number; safetyRef: string }) => void;
  className?: string;
}

interface ShadowDiffState {
  ref: string;
  loading: boolean;
  files: GitCheckpointDiffFile[];
  error?: string;
  truncated?: boolean;
}

interface ShadowConflictState {
  ref: string;
  files: string[];
  busy: boolean;
}

export function ShadowCheckpointList({
  sessionId,
  refreshKey,
  initialCheckpoints,
  onRestored,
  className,
}: ShadowCheckpointListProps): React.JSX.Element {
  const [checkpoints, setCheckpoints] = React.useState<GitCheckpointEntry[] | null>(initialCheckpoints ?? null);
  const [listError, setListError] = React.useState<string | null>(null);
  const [listBusy, setListBusy] = React.useState(false);
  const [tick, setTick] = React.useState(0);
  const [expandedDiffRef, setExpandedDiffRef] = React.useState<string | null>(null);
  const [diffState, setDiffState] = React.useState<ShadowDiffState | null>(null);
  const [restoreBusyRef, setRestoreBusyRef] = React.useState<string | null>(null);
  const [conflict, setConflict] = React.useState<ShadowConflictState | null>(null);
  const [feedback, setFeedback] = React.useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  const bridgeReady = shadowUiReady();

  React.useEffect(() => {
    let cancelled = false;
    const run = async (): Promise<void> => {
      if (!id) {
        if (!cancelled) { setCheckpoints([]); setListError(null); }
        return;
      }
      if (!shadowUiReady()) {
        if (!cancelled) { setCheckpoints([]); setListError('bridge_unavailable'); }
        return;
      }
      setListBusy(true);
      const reply = await shadowUiList(id);
      if (cancelled) return;
      setListBusy(false);
      if (reply.ok) {
        setCheckpoints(reply.checkpoints);
        setListError(null);
      } else {
        setCheckpoints([]);
        setListError(reply.error ?? 'invalid_input');
      }
    };
    void run();
    return () => { cancelled = true; };
  }, [id, refreshKey, tick]);

  async function toggleDiff(ref: string): Promise<void> {
    if (!id) return;
    if (expandedDiffRef === ref) {
      setExpandedDiffRef(null);
      setDiffState(null);
      return;
    }
    setExpandedDiffRef(ref);
    setDiffState({ ref, loading: true, files: [] });
    const reply = await shadowUiDiff(id, ref);
    setDiffState((prev) => {
      if (!prev || prev.ref !== ref) return prev;
      return reply.error
        ? { ref, loading: false, files: [], error: reply.error }
        : { ref, loading: false, files: reply.files, ...(reply.truncated ? { truncated: true } : {}) }; // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
    });
  }

  async function runRestore(ref: string, force: boolean): Promise<void> {
    if (!id) return;
    if (!shadowUiReady()) {
      setFeedback({ tone: 'error', text: `${shadowT('restoreError')}${shadowErrorText('bridge_unavailable')}` });
      return;
    }
    setFeedback(null);
    if (force) {
      setConflict((prev) => (prev && prev.ref === ref ? { ...prev, busy: true } : prev));
    } else {
      setRestoreBusyRef(ref);
    }
    const reply = await shadowUiRestore(id, ref, force);
    setRestoreBusyRef(null);
    if (reply.ok) {
      setConflict(null);
      setExpandedDiffRef(null);
      setDiffState(null);
      setFeedback({ tone: 'ok', text: shadowT('restoreSuccess', reply.restoredFiles, reply.deletedFiles) });
      onRestored?.({
        ref: reply.ref,
        restoredFiles: reply.restoredFiles,
        deletedFiles: reply.deletedFiles,
        safetyRef: reply.safetyRef,
      });
      setTick((value) => value + 1);
      return;
    }
    if (reply.conflicts.length > 0) {
      setConflict({ ref, files: reply.conflicts, busy: false });
      return;
    }
    setConflict((prev) => (prev && prev.ref === ref ? { ...prev, busy: false } : prev));
    setFeedback({ tone: 'error', text: `${shadowT('restoreError')}${shadowErrorText(reply.error)}` });
  }

  let body: React.ReactNode;
  if (!bridgeReady || listError === 'bridge_unavailable') {
    body = (
      <p className="text-xs text-fg-muted" data-testid="shadow-checkpoint-bridge-missing">
        {shadowT('bridgeUnavailable')}
      </p>
    );
  } else if (listError) {
    body = (
      <p className="text-xs text-danger" role="alert" data-testid="shadow-checkpoint-error">
        {shadowT('listError')}{shadowErrorText(listError)}
      </p>
    );
  } else if (checkpoints === null) {
    body = <p className="text-xs text-fg-muted" data-testid="shadow-checkpoint-loading">{shadowT('loading')}</p>;
  } else if (checkpoints.length === 0) {
    body = <p className="text-xs text-fg-muted" data-testid="shadow-checkpoint-empty">{shadowT('empty')}</p>;
  } else {
    body = (
      <ol className="space-y-1.5">
        {checkpoints.map((cp) => {
          const restoring = restoreBusyRef === cp.ref;
          const itemConflict = conflict && conflict.ref === cp.ref ? conflict : null;
          const diffOpen = expandedDiffRef === cp.ref && diffState && diffState.ref === cp.ref;
          return (
            <li
              key={cp.ref}
              className="space-y-2 rounded-lg border border-border-subtle bg-elevated px-2.5 py-2 text-xs"
              data-testid="shadow-checkpoint-item"
              data-ref={cp.ref}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="break-all font-medium text-fg-primary">
                      {cp.label || `Checkpoint ${cp.ref.slice(0, 8)}`}
                    </span>
                    <code className="rounded bg-subtle px-1 py-0.5 font-mono text-ui-xs text-fg-muted">
                      {cp.ref.slice(0, 8)}
                    </code>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-fg-subtle">
                    <time className="tabular-nums" dateTime={cp.createdAt}>{formatClock(cp.createdAt)}</time>
                    <span>{shadowT('files', cp.fileCount)}</span>
                    {cp.stepId ? <span className="truncate font-mono">step {cp.stepId.slice(0, 8)}</span> : null}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    data-testid="shadow-checkpoint-preview"
                    data-ref={cp.ref}
                    disabled={!bridgeReady || restoring || Boolean(itemConflict?.busy)}
                    aria-expanded={diffOpen ? true : undefined}
                    onClick={() => void toggleDiff(cp.ref)}
                  >
                    <FileDiff className="size-3" />
                    {diffOpen ? shadowT('hideDiff') : shadowT('previewDiff')}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    data-testid="shadow-checkpoint-restore"
                    data-ref={cp.ref}
                    disabled={!bridgeReady || restoring || Boolean(itemConflict?.busy)}
                    title={shadowT('safetyNote')}
                    onClick={() => void runRestore(cp.ref, false)}
                  >
                    <RotateCcw className="size-3" />
                    {restoring ? shadowT('restoring') : shadowT('restore')}
                  </Button>
                </div>
              </div>

              {diffOpen && diffState ? (
                <div
                  className="space-y-2 rounded-lg border border-border-default bg-subtle/40 p-2"
                  data-testid="shadow-checkpoint-diff"
                  data-ref={cp.ref}
                >
                  {diffState.loading ? (
                    <p className="text-xs text-fg-muted" data-testid="shadow-checkpoint-diff-loading">
                      {shadowT('diffLoading')}
                    </p>
                  ) : null}
                  {diffState.error ? (
                    <p className="text-xs text-danger" role="alert">
                      {shadowT('diffError')}{shadowErrorText(diffState.error)}
                    </p>
                  ) : null}
                  {!diffState.loading && !diffState.error ? (
                    diffState.files.length === 0 ? (
                      <p className="text-xs text-fg-muted" data-testid="shadow-checkpoint-diff-empty">
                        {shadowT('diffEmpty')}
                      </p>
                    ) : (
                      <ul className="space-y-2">
                        {diffState.files.map((file) => (
                          <li key={file.path} className="space-y-1" data-testid="shadow-checkpoint-diff-file" data-path={file.path}>
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className={cn('rounded px-1.5 py-0.5 text-ui-xs font-medium', shadowStatusClass(file.status))}>
                                {shadowStatusLabel(file.status)}
                              </span>
                              <code className="break-all font-mono text-xs text-fg-primary">{file.path}</code>
                              <span className="font-mono text-[11px] text-success">+{file.additions}</span>
                              <span className="font-mono text-[11px] text-danger">-{file.deletions}</span>
                              {file.binary ? <span className="text-[11px] text-fg-muted">{shadowT('binary')}</span> : null}
                              {file.truncated ? <span className="text-[11px] text-fg-muted">{shadowT('truncated')}</span> : null}
                            </div>
                            {file.unifiedDiff ? (
                              <pre className="max-h-64 overflow-auto whitespace-pre rounded-md border border-border-subtle bg-subtle p-2 font-mono text-[11px] leading-relaxed text-fg-primary">
                                {file.unifiedDiff}
                              </pre>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    )
                  ) : null}
                  {diffState.truncated ? (
                    <p className="text-[11px] text-fg-muted">{shadowT('truncated')}</p>
                  ) : null}
                </div>
              ) : null}

              {itemConflict ? (
                <div
                  className="space-y-2 rounded-xl border border-danger/30 bg-danger-soft/40 px-3 py-2.5 text-xs text-danger"
                  role="alert"
                  data-testid="shadow-checkpoint-conflicts"
                  data-ref={itemConflict.ref}
                >
                  <strong className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="size-3.5" />
                    {shadowT('conflictTitle')}
                  </strong>
                  <p className="text-fg-primary">{shadowT('conflictHint')}</p>
                  <ul className="list-disc space-y-0.5 pl-4">
                    {itemConflict.files.map((file) => (
                      <li key={file} data-testid="shadow-checkpoint-conflict-file">
                        <code className="break-all font-mono">{file}</code>
                      </li>
                    ))}
                  </ul>
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="xs"
                      data-testid="shadow-checkpoint-conflict-cancel"
                      disabled={itemConflict.busy}
                      onClick={() => setConflict(null)}
                    >
                      {shadowT('cancel')}
                    </Button>
                    <Button
                      type="button"
                      variant="danger"
                      size="xs"
                      data-testid="shadow-checkpoint-force-restore"
                      data-ref={itemConflict.ref}
                      disabled={itemConflict.busy}
                      onClick={() => void runRestore(itemConflict.ref, true)}
                    >
                      <AlertTriangle className="size-3" />
                      {itemConflict.busy ? shadowT('forceBusy') : shadowT('forceRestore')}
                    </Button>
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    );
  }

  return (
    <section className={cn('space-y-2', className)} aria-label={shadowT('title')} data-testid="shadow-checkpoint-list">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-fg-primary">{shadowT('title')}</h3>
        <Button
          type="button"
          variant="secondary"
          size="xs"
          data-testid="shadow-checkpoint-refresh"
          disabled={!id || listBusy || !bridgeReady}
          onClick={() => setTick((value) => value + 1)}
        >
          <RefreshCw className="size-3" />
          {shadowT('refresh')}
        </Button>
      </div>
      <p className="text-xs text-fg-muted">{shadowT('subtitle')}</p>
      {body}
      {feedback ? (
        <div
          className={cn(
            'rounded-xl border px-3 py-2 text-xs',
            feedback.tone === 'ok'
              ? 'border-success/30 bg-success-soft/40 text-success'
              : 'border-danger/30 bg-danger-soft/40 text-danger',
          )}
          role={feedback.tone === 'ok' ? 'status' : 'alert'}
          data-testid="shadow-checkpoint-feedback"
        >
          {feedback.text}
        </div>
      ) : null}
    </section>
  );
}
