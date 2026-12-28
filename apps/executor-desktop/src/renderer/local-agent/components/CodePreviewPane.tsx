/**
 * 右侧多功能 Side Pane · 带行号代码预览器原语。
 * 支持等宽路径头、语言胶囊、文件大小、软换行切换、一键复制（1.5s 反馈）、
 * 二进制占位与截断提示条，适配 Light/Dark 双语义表面。
 * R28：新增全屏查看（CodePreviewFullscreen），保留行号/软换行/复制/定位/截断/二进制提示。
 * R29：新增另存为（仅非二进制且未截断文本；走 window.electronAPI.exportTextFile，
 * 取消静默，成功/失败可见提示；全屏与 docked 共用同一入口）。
 * R31：新增「用系统默认应用打开」（走 api.openWorkspaceFileExternal，renderer 只传
 * sessionId + 相对路径；缺桥隐藏，缺 sessionId / 二进制禁用并说明，错误码映射 zh/en）。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FolderOpen,
  Info,
  Maximize2,
  Minimize2,
  WrapText,
  X,
} from 'lucide-react';
import { cn } from '../../ui';
import { lt } from '../texts';
import { tCodePreview } from '../code-preview-texts';
import * as api from '../api';
import { openExternalErrorText, tOpenExternal } from '../open-external-texts';
import { copyTextToClipboard } from './MarkdownProse';
import { formatFileSize } from './shared';
import { CodePreviewFullscreen } from './CodePreviewFullscreen';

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
  /** R31：当前工作区会话 id；缺省时按钮禁用并说明，绝不伪造会话。 */
  sessionId?: string;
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

/** 另存为的默认文件名只取 path 的 basename（主进程仍会做一次消毒）。 */
function suggestedSaveFilename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1).trim();
  return base.length > 0 ? base : 'export.txt';
}

type SaveNotice = { kind: 'success' | 'error'; text: string };

/** 另存为状态机：切文件丢弃旧请求结果；取消静默，成功/失败/超限/缺桥给可见反馈。 */
function useCodePreviewSaveAs({ path, content, binary, truncated }: {
  path: string; content: string; binary: boolean; truncated: boolean;
}): { saving: boolean; notice: SaveNotice | null; saveAs: () => Promise<void> } {
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  const requestRef = useRef(0);

  useEffect(() => {
    requestRef.current += 1;
    setSaving(false);
    setNotice(null);
  }, [path, content, binary, truncated]);

  async function saveAs(): Promise<void> {
    if (binary || truncated || saving) return;
    const exportTextFile = typeof window === 'undefined' ? undefined : window.electronAPI?.exportTextFile;
    if (typeof exportTextFile !== 'function') {
      setNotice({ kind: 'error', text: tCodePreview('codePreview.saveAsUnavailable') });
      return;
    }
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    setNotice(null);
    setSaving(true);
    const suggestedFilename = suggestedSaveFilename(path);
    try {
      const result = await exportTextFile({ content, suggestedFilename });
      if (requestId !== requestRef.current) return;
      if (result?.canceled) return;
      if (result?.ok) setNotice({ kind: 'success', text: tCodePreview('codePreview.saveAsSuccess', result.path || suggestedFilename) });
      else if (result?.tooLarge) setNotice({ kind: 'error', text: tCodePreview('codePreview.saveAsTooLarge') });
      else setNotice({ kind: 'error', text: tCodePreview('codePreview.saveAsFailed') });
    } catch {
      if (requestId === requestRef.current) setNotice({ kind: 'error', text: tCodePreview('codePreview.saveAsFailed') });
    } finally {
      if (requestId === requestRef.current) setSaving(false);
    }
  }

  return { saving, notice, saveAs };
}

function CodePreviewSaveAsButton({ saving, onSaveAs }: {
  saving: boolean; onSaveAs: () => Promise<void>;
}): React.JSX.Element {
  const label = tCodePreview('codePreview.saveAs');
  return (
    <button
      type="button"
      className="inline-flex h-6 min-h-[var(--control-h-xs)] items-center gap-1 rounded-md px-1.5 text-ui-xs text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary disabled:pointer-events-none disabled:opacity-45 cursor-pointer"
      title={label}
      aria-label={label}
      aria-busy={saving}
      data-testid="code-preview-save-as"
      disabled={saving}
      onClick={() => void onSaveAs()}
    >
      <Download className="size-3.5" aria-hidden="true" />
      <span>{tCodePreview('codePreview.saveAsLabel')}</span>
    </button>
  );
}

function CodePreviewSaveAsNotice({ notice }: { notice: SaveNotice }): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex shrink-0 items-center gap-1.5 border-t border-border-subtle px-2.5 py-1.5 text-ui-xs',
        notice.kind === 'success' ? 'bg-success-soft/50 text-success' : 'bg-danger-soft/40 text-danger',
      )}
      role={notice.kind === 'success' ? 'status' : 'alert'}
      data-testid="code-preview-save-as-notice"
    >
      <span className="min-w-0 truncate" title={notice.text}>{notice.text}</span>
    </div>
  );
}

type OpenExternalNotice = { kind: 'success' | 'error'; text: string };

/**
 * R31：外部打开状态机。切文件/切会话丢弃旧请求回执；busy 同步守卫防连点；
 * 成功/失败均给可见反馈，错误码只经文案表映射（主进程为安全权威闸）。
 */
function useCodePreviewOpenExternal({ path, sessionId, binary }: {
  path: string; sessionId?: string; binary: boolean;
}): { opening: boolean; notice: OpenExternalNotice | null; openExternal: () => Promise<void> } {
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState<OpenExternalNotice | null>(null);
  const requestRef = useRef(0);
  const openingRef = useRef(false);

  useEffect(() => {
    requestRef.current += 1;
    openingRef.current = false;
    setOpening(false);
    setNotice(null);
  }, [path, sessionId, binary]);

  async function openExternal(): Promise<void> {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (binary || openingRef.current || !sid || !path) return;
    openingRef.current = true;
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    setNotice(null);
    setOpening(true);
    try {
      const result = await api.openWorkspaceFileExternal({ sessionId: sid, relPath: path });
      if (requestId !== requestRef.current) return;
      if (result?.ok === true) {
        setNotice({ kind: 'success', text: tOpenExternal('openExternal.success') });
      } else {
        setNotice({ kind: 'error', text: openExternalErrorText(result?.error) });
      }
    } catch {
      if (requestId === requestRef.current) {
        setNotice({ kind: 'error', text: openExternalErrorText('open_failed') });
      }
    } finally {
      if (requestId === requestRef.current) {
        openingRef.current = false;
        setOpening(false);
      }
    }
  }

  return { opening, notice, openExternal };
}

function CodePreviewOpenExternalNotice({ notice }: { notice: OpenExternalNotice }): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex shrink-0 items-center gap-1.5 border-t border-border-subtle px-2.5 py-1.5 text-ui-xs',
        notice.kind === 'success' ? 'bg-success-soft/50 text-success' : 'bg-danger-soft/40 text-danger',
      )}
      role={notice.kind === 'success' ? 'status' : 'alert'}
      data-testid="wb-preview-open-external-notice"
    >
      <span className="min-w-0 truncate" title={notice.text}>{notice.text}</span>
    </div>
  );
}

/** 缺 sessionId / 二进制时给出禁用原因（zh/en 文案）；可用时返回 null。 */
function openExternalDisabledReason(binary: boolean, sessionId?: string): string | null {
  if (binary) return tOpenExternal('openExternal.binary');
  return typeof sessionId === 'string' && sessionId.trim().length > 0
    ? null
    : tOpenExternal('openExternal.missingSession');
}

function CodePreviewOpenExternalButton({ opening, disabledReason, onOpen }: {
  opening: boolean; disabledReason: string | null; onOpen: () => Promise<void>;
}): React.JSX.Element {
  const label = tOpenExternal('openExternal.action');
  return (
    <button
      type="button"
      className="inline-flex h-6 min-h-[var(--control-h-xs)] items-center gap-1 rounded-md px-1.5 text-ui-xs text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary disabled:pointer-events-none disabled:opacity-45 cursor-pointer"
      title={disabledReason ?? (opening ? tOpenExternal('openExternal.opening') : label)}
      aria-label={label}
      aria-busy={opening}
      data-testid="wb-preview-open-external"
      disabled={opening || disabledReason !== null}
      onClick={() => void onOpen()}
    >
      <ExternalLink className="size-3.5" aria-hidden="true" />
      <span>{opening ? tOpenExternal('openExternal.opening') : label}</span>
    </button>
  );
}

function CodePreviewPathMeta({ path, languageBadge, size }: {
  path: string; languageBadge: string; size: number;
}): React.JSX.Element {
  return (
    <>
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
    </>
  );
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
  sessionId,
}: CodePreviewPaneProps): React.JSX.Element {
  const { saving, notice: saveNotice, saveAs } = useCodePreviewSaveAs({ path, content, binary, truncated });
  const { opening: openingExternal, notice: openExternalNotice, openExternal } = useCodePreviewOpenExternal({ path, sessionId, binary });
  const [softWrap, setSoftWrap] = useState(false);
  const [copied, setCopied] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const fullscreenTriggerRef = useRef<HTMLButtonElement | null>(null);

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

  const wrapLabel = softWrap ? tCodePreview('codePreview.wrap.off') : tCodePreview('codePreview.wrap.on');
  const copyLabel = copied ? tCodePreview('codePreview.copied') : tCodePreview('codePreview.copy');
  const revealLabel = revealReady ? tCodePreview('codePreview.reveal') : tCodePreview('codePreview.revealDisabled');
  const fullscreenEnterLabel = tCodePreview('codePreview.fullscreen.enter');
  const fullscreenExitLabel = tCodePreview('codePreview.fullscreen.exit');
  const closeLabel = tCodePreview('codePreview.close');
  const openExternalReason = openExternalDisabledReason(binary, sessionId);

  const pathMeta = <CodePreviewPathMeta path={path} languageBadge={languageBadge} size={size} />;

  const wrapButton = binary ? null : (
    <button
      type="button"
      className={cn(
        'inline-flex h-6 min-h-[var(--control-h-xs)] min-w-[var(--control-h-xs)] items-center justify-center gap-1 rounded-md px-1.5 text-ui-xs transition-colors cursor-pointer',
        softWrap
          ? 'bg-card-selected text-fg-primary font-medium'
          : 'text-fg-muted hover:bg-menu-hover hover:text-fg-primary',
      )}
      aria-pressed={softWrap}
      aria-label={wrapLabel}
      title={wrapLabel}
      data-testid="code-preview-wrap-toggle"
      onClick={() => setSoftWrap((prev) => !prev)}
    >
      <WrapText className="size-3.5" aria-hidden="true" />
    </button>
  );

  const copyButton = binary ? null : (
    <button
      type="button"
      className={cn(
        'inline-flex h-6 min-h-[var(--control-h-xs)] shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-ui-xs transition-colors cursor-pointer',
        copied
          ? 'bg-success-soft text-success font-medium'
          : 'text-fg-muted hover:bg-menu-hover hover:text-fg-primary',
      )}
      aria-label={copyLabel}
      title={copyLabel}
      data-testid="code-preview-copy"
      onClick={() => void handleCopy()}
    >
      {copied ? (
        <>
          <Check className="size-3.5" aria-hidden="true" />
          <span>{tCodePreview('codePreview.copiedLabel')}</span>
        </>
      ) : (
        <>
          <Copy className="size-3.5" aria-hidden="true" />
          <span>{tCodePreview('codePreview.copyLabel')}</span>
        </>
      )}
    </button>
  );

  const saveAsButton = !binary && !truncated ? (
    <CodePreviewSaveAsButton saving={saving} onSaveAs={saveAs} />
  ) : null;

  const openExternalButton = api.hasOpenWorkspaceFileExternalBridge() ? (
    <CodePreviewOpenExternalButton opening={openingExternal} disabledReason={openExternalReason} onOpen={openExternal} />
  ) : null;

  const revealButton = onReveal ? (
    <button
      type="button"
      className="inline-flex h-6 min-h-[var(--control-h-xs)] min-w-[var(--control-h-xs)] items-center justify-center rounded-md px-1.5 text-ui-xs text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary disabled:pointer-events-none disabled:opacity-45 cursor-pointer"
      disabled={!revealReady}
      title={revealLabel}
      aria-label={revealLabel}
      data-testid="code-preview-reveal"
      onClick={onReveal}
    >
      <FolderOpen className="size-3.5" aria-hidden="true" />
    </button>
  ) : null;

  const fullscreenToggle = (
    <button
      ref={fullscreenTriggerRef}
      type="button"
      className="inline-flex h-6 min-h-[var(--control-h-xs)] min-w-[var(--control-h-xs)] items-center justify-center rounded-md px-1.5 text-ui-xs text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
      title={fullscreenEnterLabel}
      aria-label={fullscreenEnterLabel}
      aria-haspopup="dialog"
      aria-expanded={fullscreen}
      data-testid="code-preview-fullscreen-toggle"
      onClick={() => setFullscreen(true)}
    >
      <Maximize2 className="size-3.5" aria-hidden="true" />
    </button>
  );

  const fullscreenExitButton = (
    <button
      type="button"
      className="inline-flex h-7 min-h-[var(--control-h-sm)] items-center gap-1 rounded-md border border-border-subtle bg-card px-2 text-ui-xs font-medium text-fg-primary transition-colors hover:bg-menu-hover cursor-pointer"
      title={fullscreenExitLabel}
      aria-label={fullscreenExitLabel}
      data-testid="code-preview-fullscreen-exit"
      onClick={() => setFullscreen(false)}
    >
      <Minimize2 className="size-3.5" aria-hidden="true" />
      <span>{fullscreenExitLabel}</span>
    </button>
  );

  const closeButton = onClose ? (
    <button
      type="button"
      className="inline-flex h-6 min-h-[var(--control-h-xs)] min-w-[var(--control-h-xs)] items-center justify-center rounded-md px-1.5 text-ui-xs text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
      title={closeLabel}
      aria-label={closeLabel}
      data-testid="code-preview-close"
      onClick={onClose}
    >
      <X className="size-3.5" aria-hidden="true" />
    </button>
  ) : null;

  const binaryBody = binary ? (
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
          <span>{tCodePreview('codePreview.reveal')}</span>
        </button>
      ) : null}
    </div>
  ) : null;

  const textBody = binary ? null : (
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
  );

  const truncatedBar = !binary && truncated ? (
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
  ) : null;

  const saveNoticeBar = saveNotice && !binary && !truncated
    ? <CodePreviewSaveAsNotice notice={saveNotice} />
    : null;

  const openExternalNoticeBar = openExternalNotice
    ? <CodePreviewOpenExternalNotice notice={openExternalNotice} />
    : null;

  return (
    <>
      {fullscreen ? null : (
        <div
          className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-border-subtle bg-panel text-fg-primary"
          data-testid="code-preview-pane"
          data-path={path}
          data-binary={binary ? 'true' : undefined}
        >
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border-subtle bg-card px-2.5 py-1.5">
            <div className="flex min-w-0 items-center gap-2">{pathMeta}</div>
            <div className="ml-auto flex shrink-0 items-center gap-1">
              {wrapButton}
              {copyButton}
              {saveAsButton}
              {openExternalButton}
              {revealButton}
              {fullscreenToggle}
              {closeButton}
            </div>
          </div>

          {saveNoticeBar}
          {openExternalNoticeBar}
          {binaryBody}
          {textBody}
          {truncatedBar}
        </div>
      )}

      <CodePreviewFullscreen
        open={fullscreen}
        onClose={() => setFullscreen(false)}
        returnFocusRef={fullscreenTriggerRef}
      >
        {fullscreen ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-panel text-fg-primary">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-card px-3 py-2">
              <div className="flex min-w-0 items-center gap-2">{pathMeta}</div>
              <div className="flex shrink-0 items-center gap-1">
                {wrapButton}
                {copyButton}
                {saveAsButton}
                {openExternalButton}
                {revealButton}
                {fullscreenExitButton}
              </div>
            </div>
            {saveNoticeBar}
            {openExternalNoticeBar}
            {binaryBody}
            {textBody}
            {truncatedBar}
          </div>
        ) : null}
      </CodePreviewFullscreen>
    </>
  );
}

export default CodePreviewPane;
