/**
 * Git 状态文件行的只读上下文菜单：复制相对路径 / 在文件管理器中显示。
 * 复用 ui/overlays 的 DropdownMenu（Radix 提供 role=menu/menuitem、方向键、
 * Enter 激活、Esc 与点外关闭）；不新增 IPC，不触发预览切换，也不执行 git 写操作。
 */
import React, { useRef, useState } from 'react';
import { Copy, FolderOpen } from 'lucide-react';
import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../ui';

export interface GitReviewContextRequest {
  path: string;
  status: string;
  staged: boolean;
  x: number;
  y: number;
}

export interface GitReviewClipboardEnv {
  electronAPI?: { writeClipboardText?: (text: string) => unknown } | null;
}

export type GitReviewCopyOutcome = 'copied' | 'bridge_unavailable' | 'failed';

export type GitReviewRevealBlocked = 'deleted' | 'no_session' | 'no_path';

export interface GitReviewContextEntry {
  path: string;
  status: string;
  staged?: boolean;
}

export interface GitReviewContextFeedback {
  tone: 'ok' | 'error';
  text: string;
}

export interface GitReviewContextTexts {
  menuLabel: string;
  copyLabel: string;
  revealLabel: string;
  copySuccess: (path: string) => string;
  copyFailed: string;
  copyBridgeMissing: string;
  revealSuccess: (path: string) => string;
  revealFailed: string;
  revealFailedDetail: (detail: string) => string;
  revealDeleted: string;
  revealNoSession: string;
  revealNoPath: string;
}

export interface GitReviewContextMenuOptions {
  sessionId?: string;
  reveal: (input: { sessionId: string; relPath: string }) => Promise<{ ok: boolean; error?: string }>;
  texts: GitReviewContextTexts;
}

export interface GitReviewContextMenuController {
  request: GitReviewContextRequest | null;
  feedback: GitReviewContextFeedback | null;
  open: (event: React.MouseEvent<HTMLElement>, entry: GitReviewContextEntry) => void;
  close: () => void;
  feedbackNode: React.JSX.Element | null;
  menu: React.JSX.Element | null;
}

function clipboardFailed(result: unknown): boolean {
  if (result === false) return true;
  return typeof result === 'object' && result !== null && (result as { ok?: unknown }).ok === false;
}

/**
 * 复制相对路径：只走 writeClipboardText 桥（不走 navigator 降级）。
 * 缺桥 / 抛错 / 返回 false 或 { ok: false } 都显式失败，供上层给出可见反馈。
 */
export async function copyGitReviewPath(
  text: string,
  env?: GitReviewClipboardEnv,
): Promise<GitReviewCopyOutcome> {
  if (typeof text !== 'string' || text.length === 0) return 'failed';
  const target = env ?? gitReviewClipboardEnv();
  const bridge = target.electronAPI?.writeClipboardText;
  if (typeof bridge !== 'function') return 'bridge_unavailable';
  try {
    const result = await bridge(text);
    return clipboardFailed(result) ? 'failed' : 'copied';
  } catch {
    return 'failed';
  }
}

/** 读取当前 window.electronAPI（只在渲染层调用）。 */
export function gitReviewClipboardEnv(): GitReviewClipboardEnv {
  return {
    electronAPI: typeof window === 'undefined' ? undefined : window.electronAPI,
  };
}

/** 删除项（status 以 D 开头，忽略大小写与首尾空白）不能 reveal。 */
export function isDeletedGitReviewEntry(status: unknown): boolean {
  return typeof status === 'string' && status.trim().charAt(0).toUpperCase() === 'D';
}

/** 在文件管理器中显示的前置条件：缺路径 / 缺会话 / 已删除都禁用并说明原因。 */
export function gitReviewRevealBlockedReason(input: {
  path?: unknown;
  status?: unknown;
  sessionId?: unknown;
}): GitReviewRevealBlocked | null {
  if (isDeletedGitReviewEntry(input.status)) return 'deleted';
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  if (!path) return 'no_path';
  const sid = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
  if (!sid) return 'no_session';
  return null;
}

export interface GitReviewContextMenuProps {
  request: GitReviewContextRequest | null;
  onClose: () => void;
  onCopyPath: (path: string) => void;
  onReveal: (path: string) => void;
  menuLabel: string;
  copyLabel: string;
  revealLabel: string;
  revealDisabledReason?: string | null;
}

export function GitReviewContextMenu({
  request,
  onClose,
  onCopyPath,
  onReveal,
  menuLabel,
  copyLabel,
  revealLabel,
  revealDisabledReason = null,
}: GitReviewContextMenuProps): React.JSX.Element | null {
  if (!request) return null;
  const activeRequest = request;
  const revealBlocked = typeof revealDisabledReason === 'string' && revealDisabledReason.length > 0;

  function runAndClose(action: () => void): void {
    action();
    onClose();
  }

  return (
    <DropdownMenu open onOpenChange={(open: boolean) => { if (!open) onClose(); }}>
      <DropdownMenuTrigger asChild>
        <span
          aria-hidden="true"
          className="pointer-events-none fixed size-px"
          style={{ left: activeRequest.x, top: activeRequest.y }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        data-testid="git-review-context"
        role="menu"
        aria-label={menuLabel}
        align="start"
        sideOffset={2}
        loop
        onCloseAutoFocus={(event: Event) => event.preventDefault()}
        onEscapeKeyDown={() => onClose()}
      >
        <DropdownMenuItem
          role="menuitem"
          data-testid="git-review-context-copy-path"
          onSelect={() => runAndClose(() => onCopyPath(activeRequest.path))}
        >
          <Copy className="size-3" aria-hidden="true" />
          {copyLabel}
        </DropdownMenuItem>
        <DropdownMenuItem
          role="menuitem"
          data-testid="git-review-context-reveal"
          disabled={revealBlocked}
          title={revealBlocked ? (revealDisabledReason ?? undefined) : undefined}
          onSelect={() => {
            if (revealBlocked) return;
            runAndClose(() => onReveal(activeRequest.path));
          }}
        >
          <FolderOpen className="size-3" aria-hidden="true" />
          {revealLabel}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * 右键菜单的状态与动作（复制 / 显示 / 回焦 / 可见反馈）集中在独立 hook，
 * 让 GitStatusPane 主函数保持体量上限内；不改变 DOM / testid / 行为。
 */
export function useGitReviewContextMenu({
  sessionId,
  reveal,
  texts,
}: GitReviewContextMenuOptions): GitReviewContextMenuController {
  const [request, setRequest] = useState<GitReviewContextRequest | null>(null);
  const [feedback, setFeedback] = useState<GitReviewContextFeedback | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  function open(event: React.MouseEvent<HTMLElement>, entry: GitReviewContextEntry): void {
    event.preventDefault();
    event.stopPropagation();
    const current = event.currentTarget as HTMLElement;
    let rowTrigger: HTMLElement = current;
    if (current && typeof current.querySelector === 'function') {
      const preview = current.querySelector('[data-testid="git-status-entry"]');
      if (preview && typeof (preview as HTMLElement).focus === 'function') {
        rowTrigger = preview as HTMLElement;
      }
    }
    triggerRef.current = rowTrigger;
    setRequest({
      path: entry.path,
      status: entry.status,
      staged: entry.staged === true,
      x: Math.round(Number.isFinite(event.clientX) ? event.clientX : 0),
      y: Math.round(Number.isFinite(event.clientY) ? event.clientY : 0),
    });
  }

  function close(): void {
    setRequest(null);
    const trigger = triggerRef.current;
    triggerRef.current = null;
    if (!trigger || typeof trigger.focus !== 'function') return;
    const focusTrigger = (): void => {
      if (trigger.isConnected === false) return;
      try {
        trigger.focus({ preventScroll: true });
      } catch {
        try {
          trigger.focus();
        } catch {
          // Focus restoration is best-effort; the menu still closes.
        }
      }
    };
    focusTrigger();
    // 点外关闭的默认行为会在 pointerdown 之后把焦点交给被点击元素；下一拍再回焦行。
    if (typeof setTimeout === 'function') setTimeout(focusTrigger, 0);
  }

  async function copyPath(path: string): Promise<void> {
    const outcome = await copyGitReviewPath(path, gitReviewClipboardEnv());
    if (outcome === 'copied') {
      setFeedback({ tone: 'ok', text: texts.copySuccess(path) });
    } else if (outcome === 'bridge_unavailable') {
      setFeedback({ tone: 'error', text: texts.copyBridgeMissing });
    } else {
      setFeedback({ tone: 'error', text: texts.copyFailed });
    }
  }

  async function revealPath(path: string): Promise<void> {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!sid || !path) return;
    try {
      const result = await reveal({ sessionId: sid, relPath: path });
      if (result && result.ok) {
        setFeedback({ tone: 'ok', text: texts.revealSuccess(path) });
        return;
      }
      const detail = result && typeof result.error === 'string' ? result.error.trim() : '';
      setFeedback({
        tone: 'error',
        text: detail ? texts.revealFailedDetail(detail) : texts.revealFailed,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message.trim() : '';
      setFeedback({
        tone: 'error',
        text: detail ? texts.revealFailedDetail(detail) : texts.revealFailed,
      });
    }
  }

  const blocked = request
    ? gitReviewRevealBlockedReason({ path: request.path, status: request.status, sessionId })
    : null;
  const revealDisabledReason = blocked === 'deleted'
    ? texts.revealDeleted
    : blocked === 'no_session'
      ? texts.revealNoSession
      : blocked === 'no_path'
        ? texts.revealNoPath
        : null;

  const feedbackNode = feedback ? (
    <div
      role={feedback.tone === 'error' ? 'alert' : 'status'}
      data-testid="git-review-context-feedback"
      data-tone={feedback.tone}
      className={cn(
        'border-b border-border-subtle px-2.5 py-1.5 text-ui-xs',
        feedback.tone === 'error'
          ? 'bg-danger-soft/40 text-danger'
          : 'bg-success-soft/40 text-success',
      )}
    >
      {feedback.text}
    </div>
  ) : null;

  const menu = (
    <GitReviewContextMenu
      request={request}
      onClose={close}
      onCopyPath={(path) => { void copyPath(path); }}
      onReveal={(path) => { void revealPath(path); }}
      menuLabel={texts.menuLabel}
      copyLabel={texts.copyLabel}
      revealLabel={texts.revealLabel}
      revealDisabledReason={revealDisabledReason}
    />
  );

  return { request, feedback, open, close, feedbackNode, menu };
}

export default GitReviewContextMenu;
