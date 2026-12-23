/**
 * Git 写操作确认弹窗（stage / unstage / commit / push / switchBranch）。
 *
 * 受控组件：busy / error 由 GitStatusPane 的写流程传入，弹窗只维护 commit 消息 / push 确认输入与校验。
 * 焦点进出复用 shared.useDialogFocus（Esc 取消、Tab 环绕、关闭后归还触发按钮）。
 */
import React, { useRef, useState } from 'react';
import { AlertTriangle, ArrowUp, GitBranch, GitCommitHorizontal, Loader2, Undo2 } from 'lucide-react';
import { Button, Input, NativeSelect, Textarea, cn } from '../../ui';
import { tGitWrite } from '../git-write-texts';
import { useDialogFocus } from './shared';

export type GitWriteAction = 'stage' | 'unstage' | 'commit' | 'push' | 'switchBranch';

export interface GitWriteInput {
  sessionId: string;
  action: GitWriteAction;
  paths?: string[];
  message?: string;
  /** push 显式目标：remote 与 branch 必须同时提供或都不提供；缺省时走 upstream。 */
  remote?: string;
  /** switchBranch 目标本地分支，或 push 显式目标分支；主进程按 sessionId 解析仓库并校验存在。 */
  branch?: string;
}

export const GIT_WRITE_MESSAGE_MAX_LENGTH = 200;

/** push 必须逐字输入小写确认词；大小写与多余空白都不放行。 */
export const GIT_WRITE_PUSH_CONFIRM = 'push';

export type GitWriteMessageValidation =
  | { ok: true; message: string }
  | { ok: false; reason: 'empty' | 'too_long' };

/** commit 消息统一 trim 后校验：非空且 ≤200 字。 */
export function validateGitWriteMessage(raw: string): GitWriteMessageValidation {
  const message = typeof raw === 'string' ? raw.trim() : '';
  if (!message) return { ok: false, reason: 'empty' };
  if (message.length > GIT_WRITE_MESSAGE_MAX_LENGTH) return { ok: false, reason: 'too_long' };
  return { ok: true, message };
}

export interface GitWriteDialogProps {
  sessionId: string;
  action: GitWriteAction;
  /** stage/unstage 的精确路径；commit 时为已暂存路径（仅用于计数摘要）；push 为空数组。 */
  paths: readonly string[];
  /** push 目标（来自 status.upstream）或 switchBranch 目标（来自 status.branches）；与 upstream 二选一即可。 */
  target?: string;
  /** 兼容上游字段命名；target 优先。 */
  upstream?: string;
  /** push 显式目标候选：只消费 status.remotes / status.branches 的真实值。 */
  remotes?: readonly string[];
  branches?: readonly string[];
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: (input: GitWriteInput) => void | Promise<void>;
  /** 触发按钮；取消 / 成功后由 useDialogFocus cleanup 归还焦点。 */
  returnFocusRef?: { current: HTMLElement | null };
}

function actionTitle(action: GitWriteAction): string {
  if (action === 'stage') return tGitWrite('stageTitle');
  if (action === 'unstage') return tGitWrite('unstageTitle');
  if (action === 'push') return tGitWrite('pushTitle');
  if (action === 'switchBranch') return tGitWrite('switchBranchTitle');
  return tGitWrite('commitTitle');
}

function actionConfirmLabel(action: GitWriteAction): string {
  if (action === 'stage') return tGitWrite('confirmStage');
  if (action === 'unstage') return tGitWrite('confirmUnstage');
  if (action === 'push') return tGitWrite('confirmPush');
  if (action === 'switchBranch') return tGitWrite('confirmSwitchBranch');
  return tGitWrite('confirmCommit');
}

function actionSummary(action: GitWriteAction, count: number, target = ''): string {
  if (action === 'stage') return tGitWrite('stageSummary', count);
  if (action === 'unstage') return tGitWrite('unstageSummary', count);
  if (action === 'push') return tGitWrite('pushSummary', target || tGitWrite('pushTargetMissing'));
  if (action === 'switchBranch') return tGitWrite('switchBranchSummary', target || '');
  return tGitWrite('commitSummary', count);
}

/** 弹窗展示的 push 目标：target 优先，兼容 upstream 字段命名；不做任何默认值伪造。 */
export function resolvePushTarget(target?: string, upstream?: string): string {
  const raw = typeof target === 'string' ? target : (typeof upstream === 'string' ? upstream : '');
  return raw.trim();
}

interface PushTargetPanelProps {
  upstream: string;
  showExplicit: boolean;
  canChangeTarget: boolean;
  busy: boolean;
  remotes: readonly string[];
  branches: readonly string[];
  remote: string;
  branch: string;
  message: string;
  pushConfirmed: boolean;
  confirmTouched: boolean;
  onRemoteChange: (remote: string) => void;
  onBranchChange: (branch: string) => void;
  onChangeTarget: () => void;
  onMessageChange: (message: string) => void;
  onMessageBlur: () => void;
}

/** push 目标区：默认 upstream + 确认词；无 upstream 或主动改目标时切到显式 remote/branch 选择。 */
function PushTargetPanel({
  upstream,
  showExplicit,
  canChangeTarget,
  busy,
  remotes,
  branches,
  remote,
  branch,
  message,
  pushConfirmed,
  confirmTouched,
  onRemoteChange,
  onBranchChange,
  onChangeTarget,
  onMessageChange,
  onMessageBlur,
}: PushTargetPanelProps): React.JSX.Element {
  const targetLabel = upstream || tGitWrite('pushTargetMissing');
  return (
    <div className="space-y-1.5">
      <div className="text-ui-xs font-medium text-fg-secondary">{tGitWrite('pushDefaultTargetLabel')}</div>
      <div
        className="truncate rounded-lg border border-border-subtle bg-sidebar/70 px-2.5 py-1.5 font-mono text-ui-xs text-fg-primary"
        data-testid="git-write-dialog-push-target"
        title={targetLabel}
      >
        {targetLabel}
      </div>
      {canChangeTarget && !showExplicit ? (
        <Button
          type="button"
          variant="secondary"
          size="xs"
          data-testid="git-push-target-change"
          disabled={busy}
          onClick={onChangeTarget}
        >
          {tGitWrite('pushChangeTarget')}
        </Button>
      ) : null}
      {showExplicit ? (
        <div className="space-y-1.5">
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label htmlFor="git-push-remote" className="block text-ui-xs font-medium text-fg-secondary">
                {tGitWrite('pushRemoteLabel')}
              </label>
              <NativeSelect
                id="git-push-remote"
                data-testid="git-push-remote"
                value={remote}
                disabled={busy || remotes.length === 0}
                aria-label={tGitWrite('pushRemoteLabel')}
                onChange={(event) => onRemoteChange(event.target.value)}
              >
                <option value="">
                  {remotes.length > 0 ? tGitWrite('pushRemotePlaceholder') : tGitWrite('pushRemoteMissing')}
                </option>
                {remotes.map((item) => (
                  <option key={item} value={item} data-remote={item}>{item}</option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1">
              <label htmlFor="git-push-branch" className="block text-ui-xs font-medium text-fg-secondary">
                {tGitWrite('pushBranchLabel')}
              </label>
              <NativeSelect
                id="git-push-branch"
                data-testid="git-push-branch"
                value={branch}
                disabled={busy || branches.length === 0}
                aria-label={tGitWrite('pushBranchLabel')}
                onChange={(event) => onBranchChange(event.target.value)}
              >
                <option value="">
                  {branches.length > 0 ? tGitWrite('pushBranchPlaceholder') : tGitWrite('pushBranchMissing')}
                </option>
                {branches.map((item) => (
                  <option key={item} value={item} data-branch={item}>{item}</option>
                ))}
              </NativeSelect>
            </div>
          </div>
          <p
            data-testid="git-push-explicit-hint"
            className={cn('text-[11px] text-fg-muted', (remotes.length === 0 || branches.length === 0) && 'text-danger')}
            role={remotes.length === 0 || branches.length === 0 ? 'alert' : undefined}
          >
            {remotes.length === 0 || branches.length === 0
              ? tGitWrite('pushNoOptions')
              : tGitWrite('pushExplicitHint')}
          </p>
        </div>
      ) : (
        <div className="space-y-1.5">
          <label
            htmlFor="git-write-push-confirm-input"
            className="block text-ui-xs font-medium text-fg-secondary"
          >
            {tGitWrite('pushConfirmLabel')}
          </label>
          <Input
            id="git-write-push-confirm-input"
            data-testid="git-write-push-confirm-input"
            value={message}
            aria-label={tGitWrite('pushConfirmAria', targetLabel)}
            aria-invalid={confirmTouched && !pushConfirmed ? true : undefined}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => onMessageChange(event.target.value)}
            onBlur={onMessageBlur}
          />
          <p
            data-testid="git-write-push-confirm-hint"
            className={cn('text-[11px] text-fg-muted', confirmTouched && !pushConfirmed && 'text-danger')}
            role={confirmTouched && !pushConfirmed ? 'alert' : undefined}
          >
            {tGitWrite('pushConfirmHint')}
          </p>
        </div>
      )}
    </div>
  );
}

export function GitWriteDialog({
  sessionId,
  action,
  paths,
  target = '',
  upstream = '',
  remotes = [],
  branches = [],
  busy = false,
  error = null,
  onCancel,
  onConfirm,
  returnFocusRef,
}: GitWriteDialogProps): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [message, setMessage] = useState('');
  const [touched, setTouched] = useState(false);
  const [explicitPush, setExplicitPush] = useState(false);
  const [remote, setRemote] = useState('');
  const [branch, setBranch] = useState('');

  const validation = validateGitWriteMessage(message);
  const upstreamTarget = resolvePushTarget(target, upstream);
  const branchTarget = typeof target === 'string' ? target.trim() : '';
  const pushConfirmed = message === GIT_WRITE_PUSH_CONFIRM;
  const showExplicitPush = action === 'push' && (!upstreamTarget || explicitPush);
  const pushDisplayTarget = showExplicitPush && remote && branch
    ? `${remote}/${branch}`
    : upstreamTarget;
  const messageInvalid = action === 'commit' && !validation.ok;
  const pushInvalid = action === 'push'
    && (showExplicitPush ? (!remote || !branch) : (!upstreamTarget || !pushConfirmed));
  const branchInvalid = action === 'switchBranch' && !branchTarget;
  const canConfirm = !busy && !messageInvalid && !pushInvalid && !branchInvalid;

  const handleCancel = (): void => {
    if (!busy) onCancel();
  };

  const dialogFocus = useDialogFocus<HTMLDivElement>({
    open: true,
    onClose: handleCancel,
    containerRef: dialogRef,
    returnFocusRef,
    initialFocusSelector: action === 'commit'
      ? '[data-testid="git-write-message"]'
      : action === 'push'
        ? showExplicitPush
          ? '[data-testid="git-push-remote"]'
          : '[data-testid="git-write-push-confirm-input"]'
        : '[data-testid="git-write-confirm"]',
  });

  function handleConfirm(): void {
    if (!canConfirm) return;
    if (action === 'commit') {
      if (!validation.ok) return;
      void onConfirm({ sessionId, action, message: validation.message });
      return;
    }
    if (action === 'push') {
      if (showExplicitPush) {
        if (!remote || !branch) return;
        // 显式目标：remote 与 branch 成对发送；paths / message 一律不上传。
        void onConfirm({ sessionId, action, remote, branch });
        return;
      }
      if (!upstreamTarget || !pushConfirmed) return;
      // 默认 upstream 路径只发 sessionId + action；remote / branch / paths / message 一律不上传。
      void onConfirm({ sessionId, action });
      return;
    }
    if (action === 'switchBranch') {
      if (!branchTarget) return;
      // 只发 sessionId + action + branch；不自动 stash、不 force、不夹带路径或消息。
      void onConfirm({ sessionId, action, branch: branchTarget });
      return;
    }
    void onConfirm({ sessionId, action, paths: [...paths] });
  }

  const title = actionTitle(action);
  const trimmedLength = message.trim().length;
  const tooLong = trimmedLength > GIT_WRITE_MESSAGE_MAX_LENGTH;
  const showValidation = action === 'commit' && touched && !validation.ok;
  const messageHint = showValidation
    ? validation.reason === 'too_long'
      ? tGitWrite('messageTooLong')
      : tGitWrite('messageRequired')
    : tGitWrite('messageHint');

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      aria-busy={busy ? 'true' : undefined}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-fg-primary/25 p-4 backdrop-blur-[2px]"
      data-testid="git-write-dialog"
      data-action={action}
      onKeyDown={dialogFocus.onKeyDown}
    >
      <div className="w-full max-w-md space-y-4 rounded-2xl border border-border-default bg-elevated p-5 shadow-lg">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-fg-primary">
              {action === 'commit' ? (
                <GitCommitHorizontal className="size-4 shrink-0 text-accent" aria-hidden="true" />
              ) : action === 'push' ? (
                <ArrowUp className="size-4 shrink-0 text-accent" aria-hidden="true" />
              ) : action === 'switchBranch' ? (
                <GitBranch className="size-4 shrink-0 text-accent" aria-hidden="true" />
              ) : (
                <Undo2 className="size-4 shrink-0 text-accent" aria-hidden="true" />
              )}
              <span>{title}</span>
            </h3>
            <p className="text-ui-xs text-fg-muted" data-testid="git-write-summary">
              {actionSummary(action, paths.length, action === 'switchBranch' ? branchTarget : pushDisplayTarget)}
            </p>
          </div>
          {action === 'push' || action === 'switchBranch' ? null : (
            <span className="shrink-0 rounded-full bg-subtle px-2 py-0.5 text-[11px] text-fg-secondary tabular-nums">
              {tGitWrite('fileCount', paths.length)}
            </span>
          )}
        </div>

        {action === 'push' ? (
          <PushTargetPanel
            upstream={upstreamTarget}
            showExplicit={showExplicitPush}
            canChangeTarget={Boolean(upstreamTarget)}
            busy={busy}
            remotes={remotes}
            branches={branches}
            remote={remote}
            branch={branch}
            message={message}
            pushConfirmed={pushConfirmed}
            confirmTouched={touched}
            onRemoteChange={setRemote}
            onBranchChange={setBranch}
            onChangeTarget={() => setExplicitPush(true)}
            onMessageChange={(value) => {
              setMessage(value);
              if (!touched) setTouched(true);
            }}
            onMessageBlur={() => setTouched(true)}
          />
        ) : action === 'switchBranch' ? (
          <div className="space-y-1.5">
            <div className="text-ui-xs font-medium text-fg-secondary">{tGitWrite('branchTargetLabel')}</div>
            <div
              className="truncate rounded-lg border border-border-subtle bg-sidebar/70 px-2.5 py-1.5 font-mono text-ui-xs text-fg-primary"
              data-testid="git-write-branch-target"
              title={branchTarget}
            >
              {branchTarget || tGitWrite('branchTargetLabel')}
            </div>
            <p className="text-[11px] text-fg-muted" data-testid="git-write-branch-hint">
              {tGitWrite('switchBranchHint')}
            </p>
          </div>
        ) : action === 'commit' ? (
          <div className="space-y-1.5">
            <label
              htmlFor="git-write-message-input"
              className="block text-ui-xs font-medium text-fg-secondary"
            >
              {tGitWrite('messageLabel')}
            </label>
            <Textarea
              id="git-write-message-input"
              data-testid="git-write-message"
              value={message}
              rows={3}
              aria-label={tGitWrite('messageLabel')}
              aria-invalid={showValidation || undefined}
              placeholder={tGitWrite('messagePlaceholder')}
              onChange={(event) => {
                setMessage(event.target.value);
                if (!touched) setTouched(true);
              }}
              onBlur={() => setTouched(true)}
            />
            <div className="flex items-center justify-between gap-2 text-[11px] text-fg-muted">
              <span
                data-testid="git-write-message-hint"
                className={cn(showValidation && 'text-danger')}
                role={showValidation ? 'alert' : undefined}
              >
                {messageHint}
              </span>
              <span
                className={cn('shrink-0 tabular-nums', tooLong && 'text-danger')}
                data-testid="git-write-message-count"
              >
                {tGitWrite('messageCount', trimmedLength)}
              </span>
            </div>
          </div>
        ) : (
          <div className="space-y-1.5">
            <div className="text-ui-xs font-medium text-fg-secondary">{tGitWrite('pathsLabel')}</div>
            <ul
              className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-border-subtle bg-sidebar/70 p-2"
              data-testid="git-write-paths"
            >
              {paths.map((path) => (
                <li
                  key={path}
                  className="break-all font-mono text-ui-xs text-fg-primary"
                  data-path={path}
                >
                  {path}
                </li>
              ))}
            </ul>
          </div>
        )}

        {error ? (
          <p
            className="flex items-start gap-1.5 rounded-lg bg-danger-soft/40 px-2.5 py-1.5 text-ui-xs text-danger"
            role="alert"
            data-testid="git-write-error"
          >
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>{tGitWrite('writeErrorPrefix', error)}</span>
          </p>
        ) : null}

        {busy ? (
          <p
            className="flex items-center gap-1.5 text-ui-xs text-fg-muted"
            role="status"
            data-testid="git-write-busy"
          >
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            {tGitWrite('busy')}
          </p>
        ) : null}

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="git-write-cancel"
            disabled={busy}
            onClick={handleCancel}
          >
            {tGitWrite('cancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            data-testid="git-write-confirm"
            disabled={!canConfirm}
            onClick={handleConfirm}
          >
            {busy ? tGitWrite('busy') : actionConfirmLabel(action)}
          </Button>
        </div>
      </div>
    </div>
  );
}

export default GitWriteDialog;
