/**
 * 文件树行的只读上下文菜单（预览 / 复制路径 / 在文件夹中显示）。
 * 复用 ui/overlays 的 DropdownMenu；不新增 IPC，不执行任何 git 写操作。
 */
import React from 'react';
import { Copy, Eye, FolderOpen } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui';
import { ft } from './file-tree-texts';

export interface FileTreeContextRequest {
  path: string;
  kind: 'file' | 'dir';
  x: number;
  y: number;
}

export interface FileTreeClipboardEnv {
  electronAPI?: { writeClipboardText?: (text: string) => unknown } | null;
  navigator?: { clipboard?: { writeText?: (text: string) => unknown } | null } | null;
}

export type FileTreeCopyOutcome = 'electron' | 'navigator' | 'unavailable';

function clipboardFailed(result: unknown): boolean {
  if (result === false) return true;
  return typeof result === 'object' && result !== null && (result as { ok?: unknown }).ok === false;
}

/**
 * 复制文件路径：优先 window.electronAPI.writeClipboardText(path)，缺桥或桥失败时
 * 降级 navigator.clipboard.writeText(path)。env 可注入，node selftest 不需要 DOM。
 */
export async function copyFileTreePath(
  text: string,
  env?: FileTreeClipboardEnv,
): Promise<FileTreeCopyOutcome> {
  if (typeof text !== 'string' || text.length === 0) return 'unavailable';
  const target = env ?? fileTreeClipboardEnv();
  const bridge = target.electronAPI?.writeClipboardText;
  if (typeof bridge === 'function') {
    try {
      const result = await bridge(text);
      if (!clipboardFailed(result)) return 'electron';
    } catch {
      // 桥抛错 → 继续走浏览器剪贴板降级
    }
  }
  const clipboard = target.navigator?.clipboard;
  const writeText = clipboard?.writeText;
  if (typeof writeText === 'function') {
    try {
      await writeText.call(clipboard, text);
      return 'navigator';
    } catch {
      return 'unavailable';
    }
  }
  return 'unavailable';
}

/** 读取当前 window / navigator 的剪贴板能力（仅在渲染层调用）。 */
export function fileTreeClipboardEnv(): FileTreeClipboardEnv {
  return {
    electronAPI: typeof window === 'undefined' ? undefined : window.electronAPI,
    navigator: typeof navigator === 'undefined' ? undefined : navigator,
  };
}

export interface FileTreeContextMenuProps {
  request: FileTreeContextRequest | null;
  onClose: () => void;
  onPreview: (path: string) => void;
  onReveal?: (path: string) => void;
  revealReady?: boolean;
}

export function FileTreeContextMenu({
  request,
  onClose,
  onPreview,
  onReveal,
  revealReady = true,
}: FileTreeContextMenuProps): React.JSX.Element | null {
  if (!request) return null;
  const activeRequest = request;

  function runAndClose(action: () => void): void {
    action();
    onClose();
  }

  function copyPath(): void {
    void copyFileTreePath(activeRequest.path, fileTreeClipboardEnv());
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
        data-testid="file-tree-context"
        role="menu"
        aria-label={ft('fileTree.context.menuLabel')}
        align="start"
        sideOffset={2}
        onCloseAutoFocus={(event: Event) => event.preventDefault()}
        onEscapeKeyDown={() => onClose()}
      >
        {activeRequest.kind === 'file' ? (
          <DropdownMenuItem
            role="menuitem"
            data-testid="file-tree-context-preview"
            onSelect={() => runAndClose(() => onPreview(activeRequest.path))}
          >
            <Eye className="size-3" aria-hidden="true" />
            {ft('fileTree.context.preview')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          role="menuitem"
          data-testid="file-tree-context-copy-path"
          onSelect={copyPath}
        >
          <Copy className="size-3" aria-hidden="true" />
          {ft('fileTree.context.copyPath')}
        </DropdownMenuItem>
        {onReveal ? (
          <DropdownMenuItem
            role="menuitem"
            data-testid="file-tree-context-reveal"
            disabled={!revealReady}
            title={revealReady ? undefined : ft('fileTree.revealUnavailable')}
            onSelect={() => runAndClose(() => onReveal?.(activeRequest.path))}
          >
            <FolderOpen className="size-3" aria-hidden="true" />
            {ft('fileTree.context.reveal')}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
