/**
 * 右侧多功能 Side Pane · 带行号代码预览器原语。
 * 支持等宽路径头、语言胶囊、文件大小、软换行切换、一键复制（1.5s 反馈）、
 * 二进制占位与截断提示条，适配 Light/Dark 双语义表面。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FileCode2,
  FolderOpen,
  Info,
  WrapText,
  X,
} from 'lucide-react';
import { cn } from '../../ui';
import { lt } from '../texts';
import { copyTextToClipboard } from './MarkdownProse';
import { formatFileSize } from './shared';

export interface CodePreviewPaneProps {
  path: string;
  content: string;
  size: number;
  binary?: boolean;
  truncated?: boolean;
  totalChars?: number;
  onReveal?: () => void;
  revealReady?: boolean;
  onClose?: () => void;
}

const EXTENSION_LANGUAGE_MAP: Readonly<Record<string, string>> = {
  ts: 'TS',
  tsx: 'TSX',
  js: 'JS',
  jsx: 'JSX',
  mjs: 'MJS',
  cjs: 'CJS',
  json: 'JSON',
  md: 'MD',
  mdx: 'MDX',
  css: 'CSS',
  scss: 'SCSS',
  less: 'LESS',
  html: 'HTML',
  xml: 'XML',
  svg: 'SVG',
  yml: 'YAML',
  yaml: 'YAML',
  toml: 'TOML',
  py: 'PY',
  rb: 'RB',
  go: 'GO',
  rs: 'RS',
  java: 'JAVA',
  kt: 'KT',
  swift: 'SWIFT',
  c: 'C',
  h: 'H',
  cpp: 'CPP',
  hpp: 'HPP',
  sh: 'SH',
  bash: 'BASH',
  zsh: 'ZSH',
  sql: 'SQL',
  graphql: 'GQL',
  env: 'ENV',
  txt: 'TEXT',
};

function detectLanguageBadge(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  const lowerBase = base.toLowerCase();
  if (lowerBase === 'dockerfile') return 'DOCKER';
  if (lowerBase === 'makefile') return 'MAKE';
  const dotIndex = base.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === base.length - 1) return 'TEXT';
  const ext = base.slice(dotIndex + 1).toLowerCase();
  return EXTENSION_LANGUAGE_MAP[ext] ?? ext.slice(0, 6).toUpperCase();
}

export function CodePreviewPane({
  path,
  content,
  size,
  binary = false,
  truncated = false,
  totalChars,
  onReveal,
  revealReady = true,
  onClose,
}: CodePreviewPaneProps): React.JSX.Element {
  const [softWrap, setSoftWrap] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setCopied(false);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [path, content]);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const languageBadge = useMemo(() => detectLanguageBadge(path), [path]);
  const lines = useMemo(
    () => (binary ? [] : content === '' ? [''] : content.split(/\r?\n/)),
    [binary, content],
  );

  async function handleCopy(): Promise<void> {
    if (binary) return;
    const ok = await copyTextToClipboard(content);
    if (!ok) return;
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 1500);
  }

  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-border-subtle bg-panel text-fg-primary"
      data-testid="code-preview-pane"
      data-path={path}
      data-binary={binary ? 'true' : undefined}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-card px-2.5 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="min-w-0 truncate font-mono text-ui-sm font-medium text-fg-primary"
            title={path}
            data-testid="code-preview-path"
          >
            {path}
          </span>
          <span
            className="shrink-0 rounded-full border border-border-subtle bg-sidebar px-1.5 py-0.5 font-mono text-ui-xs font-medium uppercase tracking-wide text-fg-muted"
            data-testid="code-preview-lang"
          >
            {languageBadge}
          </span>
          <span
            className="shrink-0 text-ui-xs text-fg-subtle tabular-nums"
            data-testid="code-preview-size"
          >
            {formatFileSize(size)}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!binary ? (
            <>
              <button
                type="button"
                className={cn(
                  'inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-ui-xs transition-colors cursor-pointer',
                  softWrap
                    ? 'bg-card-selected text-fg-primary font-medium'
                    : 'text-fg-muted hover:bg-menu-hover hover:text-fg-primary',
                )}
                aria-pressed={softWrap}
                title={softWrap ? '关闭软换行' : '开启软换行'}
                data-testid="code-preview-wrap-toggle"
                onClick={() => setSoftWrap((prev) => !prev)}
              >
                <WrapText className="size-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                className={cn(
                  'inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-ui-xs transition-colors cursor-pointer',
                  copied
                    ? 'bg-success-soft text-success font-medium'
                    : 'text-fg-muted hover:bg-menu-hover hover:text-fg-primary',
                )}
                title={copied ? '已复制代码' : '复制代码'}
                data-testid="code-preview-copy"
                onClick={() => void handleCopy()}
              >
                {copied ? (
                  <>
                    <Check className="size-3.5" aria-hidden="true" />
                    <span>已复制</span>
                  </>
                ) : (
                  <>
                    <Copy className="size-3.5" aria-hidden="true" />
                    <span>复制</span>
                  </>
                )}
              </button>
            </>
          ) : null}

          {onReveal ? (
            <button
              type="button"
              className="inline-flex h-6 items-center justify-center rounded-md px-1.5 text-ui-xs text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary disabled:pointer-events-none disabled:opacity-45 cursor-pointer"
              disabled={!revealReady}
              title={revealReady ? '在文件夹中显示' : '当前环境不支持打开本地目录'}
              aria-label="在文件夹中显示"
              data-testid="code-preview-reveal"
              onClick={onReveal}
            >
              <FolderOpen className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}

          {onClose ? (
            <button
              type="button"
              className="inline-flex h-6 items-center justify-center rounded-md px-1.5 text-ui-xs text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
              title="关闭预览"
              aria-label="关闭预览"
              data-testid="code-preview-close"
              onClick={onClose}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {binary ? (
        <div
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 bg-panel px-6 py-10 text-center"
          role="note"
          data-testid="code-preview-binary"
        >
          <div className="flex size-10 items-center justify-center rounded-full border border-border-subtle bg-sidebar text-fg-muted">
            <FileCode2 className="size-5" aria-hidden="true" />
          </div>
          <p className="text-ui-sm font-medium text-fg-primary" data-testid="wb-file-preview-binary">
            {lt('localWb2.files.binary')}
          </p>
          <p className="max-w-full truncate font-mono text-ui-xs text-fg-muted" title={path} data-testid="wb-file-preview-size">
            {lt('localWb2.files.binarySize', formatFileSize(size))}
          </p>
          {onReveal && revealReady ? (
            <button
              type="button"
              className="mt-1 inline-flex items-center gap-1.5 rounded-md border border-border-default bg-card px-2.5 py-1 text-ui-xs font-medium text-fg-primary transition-colors hover:bg-menu-hover cursor-pointer"
              onClick={onReveal}
            >
              <FolderOpen className="size-3.5" aria-hidden="true" />
              <span>在文件夹中显示</span>
            </button>
          ) : null}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto bg-panel" data-testid="code-preview-body">
          <div className="flex min-w-full font-mono text-ui-sm leading-relaxed">
            <div
              className="w-11 shrink-0 select-none border-r border-border-subtle/70 bg-sidebar/60 px-2.5 py-2 text-right text-ui-xs leading-relaxed text-fg-subtle tabular-nums"
              aria-hidden="true"
            >
              {lines.map((_, idx) => (
                <div key={idx}>{idx + 1}</div>
              ))}
            </div>
            <pre
              className={cn(
                'm-0 min-w-0 flex-1 px-3 py-2 font-mono text-ui-sm leading-relaxed text-fg-primary',
                softWrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre',
              )}
            >
              {content}
            </pre>
          </div>
        </div>
      )}

      {!binary && truncated ? (
        <div
          className="flex shrink-0 items-center gap-2 border-t border-border-subtle bg-warning-soft/50 px-2.5 py-1.5 text-ui-xs text-fg-secondary"
          role="note"
          data-testid="wb-file-preview-truncated"
        >
          <Info className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
          <span className="truncate">
            {lt('localWb2.files.previewTruncated', (typeof totalChars === 'number' && Number.isFinite(totalChars) ? totalChars : content.length).toLocaleString('en-US'))}
          </span>
        </div>
      ) : null}
    </div>
  );
}

export default CodePreviewPane;
