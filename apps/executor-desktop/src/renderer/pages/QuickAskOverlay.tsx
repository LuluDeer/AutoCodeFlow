// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1436 > 900、QuickAskOverlay@L786 函数体 737 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 42 DESK-1 & UX-F8：Quick-Ask / Spotlight 悬浮启动器（渲染层）。
 *
 * 由 App.tsx 在 `#quick-ask` 路由下整窗挂载（见交付说明 wiring snippet）：
 *  · 目标选择：已授权数字员工（既有 employeeList IPC）或 本地 Agent；
 *  · 1-click「附加剪贴板」chip（acfConsole:quickAskClipboardRead，≤8KB）；
 *  · Cmd/Ctrl+V 粘贴剪贴板截图预览 chip（quickAsk:readClipboardImage，PNG ≤2MB）；
 *  · 拖放本机文本文件生成只读摘录 chip（quickAsk:readDroppedFileExcerpt，≤16KB，不泄露路径）；
 *  · 单输入框：Enter 提交、Esc 隐藏、Pin 置顶按钮；
 *  · 流式回答预览：数字员工复用 employee-stream-client，本地 Agent 复用事件+轮询；
 *  · 回答区「复制」与「在桌面打开」（Expand in Desk → 主窗聚焦 + 打开会话）。
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clipboard,
  Copy,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  MessageSquareText,
  Paperclip,
  Pin,
  PinOff,
  Sparkles,
  Square,
  Upload,
  X,
} from 'lucide-react';
import { Button, Kbd, NativeSelect, StatusDot, cn } from '../ui';
import {
  QUICK_ASK_CLIPBOARD_IMAGE_MAX_BYTES,
  QUICK_ASK_EMPLOYEE_MESSAGE_MAX_CHARS,
  QUICK_ASK_LOCAL_MESSAGE_MAX_CHARS,
  QUICK_ASK_MAX_DROPPED_FILES,
  QUICK_ASK_PROMPT_MAX_CHARS,
  composeQuickAskMessage,
  copyQuickAskText,
  describeQuickAskStatus,
  executeQuickAskTurn,
  expandQuickAskInDesk,
  formatQuickAskBytes,
  hideQuickAskWindow,
  isQuickAskBridgeAvailable,
  quickAskErrorMessage,
  readQuickAskClipboard,
  readQuickAskClipboardImage,
  readQuickAskDroppedFileExcerpt,
  readStoredQuickAskTarget,
  resetQuickAskTurn,
  storeQuickAskTarget,
  stopEmployeeWatch,
  stopLocalWatch,
  toggleQuickAskPin,
  type QuickAskClipboardImageAttachment,
  type QuickAskDroppedFileAttachment,
  type QuickAskExpandPayload,
  type QuickAskExpandTab,
  type QuickAskStatusTone,
  type QuickAskTargetSelection,
  type QuickAskTurnContext,
} from '../quick-ask-api';
import { cancelSession as cancelEmployeeSession, employeeErrorMessage, listMyEmployees } from '../employee/api';
import { cancel as cancelLocalSession } from '../local-agent/api';
import { MarkdownProse } from '../local-agent/components/MarkdownProse';
import type { EmployeeView } from '../employee/model';
import type { EmployeeStreamClientSubscription } from '../employee/employee-stream-client';
import type { EmployeeStreamState } from '../employee/employee-stream-merge';
import SmartErrorDetectorBanner from '../components/SmartErrorDetectorBanner';
import { NlIntentShortcutStrip } from '../components/shell/NlIntentShortcutStrip';
import { getRendererLocale } from '../i18n';
import type { DetectedErrorSnippet } from '../utils/smart-error-detector';
import { isFallbackToDigitalEmployee, type IntentMatch } from '../utils/nl-intent-router';
import './quick-ask.css';

interface QuickAskCopy {
  title: string;
  targetLabel: string;
  localAgent: string;
  loadingEmployees: string;
  employeesError: string;
  attachClipboard: string;
  clipboardAttached: string;
  clipboardTruncated: string;
  removeClipboard: string;
  clipboardEmpty: string;
  clipboardError: string;
  placeholder: string;
  ask: string;
  stop: string;
  stopped: string;
  pin: string;
  pinned: string;
  pinError: string;
  copy: string;
  copied: string;
  copyError: string;
  expand: string;
  expandError: string;
  previewEmpty: string;
  running: string;
  waitingApproval: string;
  done: string;
  failed: string;
  answerLabel: string;
  waiting: string;
  history: string;
  send: string;
  newline: string;
  clear: string;
  hide: string;
  bridgeUnavailable: string;
  screenshotLabel: string;
  screenshotAlt: string;
  removeScreenshot: string;
  screenshotEmpty: string;
  screenshotError: string;
  dropHint: string;
  dropSubHint: string;
  fileExcerptTruncated: string;
  fileExcerptChars: (count: number) => string;
  removeFile: string;
  fileDropLimit: string;
  fileDropError: string;
  imageDropTooLarge: string;
  imageDropError: string;
  clipboardTypeLabel: string;
  contextHint: string;
  attachments: string;
}

const COPY: Record<'zh' | 'en', QuickAskCopy> = {
  zh: {
    title: 'Quick Ask', targetLabel: '提问对象', localAgent: '本地 Agent',
    loadingEmployees: '加载数字员工…', employeesError: '数字员工不可用，仍可使用本地 Agent',
    attachClipboard: '附加剪贴板', clipboardAttached: '已附加剪贴板', clipboardTruncated: '已截断至 8 KB',
    removeClipboard: '移除剪贴板', clipboardEmpty: '剪贴板为空', clipboardError: '读取剪贴板失败',
    placeholder: '输入你的问题…', ask: '提问', stop: '停止', stopped: '已停止生成', pin: '置顶', pinned: '已置顶', pinError: '置顶切换失败',
    copy: '复制', copied: '已复制', copyError: '复制失败', expand: '在桌面打开', expandError: '打开桌面失败',
    previewEmpty: '回答将在这里显示', waiting: '正在等待回复…',
    running: '生成中…', waitingApproval: '等待在桌面审批', done: '已完成', failed: '失败',
    answerLabel: '回答预览', history: '历史', send: '发送', newline: '换行', clear: '清空', hide: '隐藏', bridgeUnavailable: 'Quick-Ask IPC 桥不可用',
    screenshotLabel: '剪贴板截图', screenshotAlt: '已粘贴的剪贴板截图预览',
    removeScreenshot: '移除截图', screenshotEmpty: '剪贴板中没有图片', screenshotError: '读取剪贴板截图失败',
    dropHint: `松开添加附件摘录 / 图片，最多 ${QUICK_ASK_MAX_DROPPED_FILES} 个`,
    dropSubHint: '纯文本 / 源码摘录 ≤ 16 KB（不泄露本机路径）· 图片 ≤ 2 MB',
    fileExcerptTruncated: '已截断',
    fileExcerptChars: (count: number) => `${count} 字`,
    removeFile: '移除文件摘录',
    fileDropLimit: `最多同时附加 ${QUICK_ASK_MAX_DROPPED_FILES} 个文件摘录`,
    fileDropError: '仅支持 ≤ 16 KB 的纯文本/源码文件或 ≤ 2 MB 的图片',
    imageDropTooLarge: '图片超过 2 MB 上限',
    imageDropError: '读取图片失败',
    clipboardTypeLabel: 'TEXT',
    contextHint: '可粘贴截图，或拖入文件和图片',
    attachments: '附件',
  },
  en: {
    title: 'Quick Ask', targetLabel: 'Ask target', localAgent: 'Local Agent',
    loadingEmployees: 'Loading digital employees…', employeesError: 'Digital employees unavailable — Local Agent still works',
    attachClipboard: 'Attach Clipboard', clipboardAttached: 'Clipboard attached', clipboardTruncated: 'truncated to 8 KB',
    removeClipboard: 'Remove clipboard', clipboardEmpty: 'Clipboard is empty', clipboardError: 'Failed to read clipboard',
    placeholder: 'Ask a question…', ask: 'Ask', stop: 'Stop', stopped: 'Stopped', pin: 'Pin', pinned: 'Pinned', pinError: 'Failed to toggle pin',
    copy: 'Copy', copied: 'Copied', copyError: 'Copy failed', expand: 'Expand in Desk', expandError: 'Failed to expand in Desk',
    previewEmpty: 'Answers will appear here', waiting: 'Waiting for a response…',
    running: 'Working…', waitingApproval: 'Waiting for approval in Desk', done: 'Done', failed: 'Failed',
    answerLabel: 'Answer preview', history: 'History', send: 'Send', newline: 'New line', clear: 'Clear', hide: 'Hide', bridgeUnavailable: 'Quick-Ask IPC bridge unavailable',
    screenshotLabel: 'Screenshot', screenshotAlt: 'Attached image preview',
    removeScreenshot: 'Remove screenshot', screenshotEmpty: 'No image in clipboard', screenshotError: 'Failed to read clipboard image',
    dropHint: `Drop to attach file excerpts / image (up to ${QUICK_ASK_MAX_DROPPED_FILES} files)`,
    dropSubHint: 'UTF-8 text / code ≤ 16 KB (no local paths) · Image ≤ 2 MB',
    fileExcerptTruncated: 'truncated',
    fileExcerptChars: (count: number) => `${count} chars`,
    removeFile: 'Remove file excerpt',
    fileDropLimit: `Up to ${QUICK_ASK_MAX_DROPPED_FILES} file excerpts can be attached`,
    fileDropError: 'Only UTF-8 text/source files (≤ 16 KB) or images (≤ 2 MB) are supported',
    imageDropTooLarge: 'Image exceeds 2 MB limit',
    imageDropError: 'Failed to read dropped image',
    clipboardTypeLabel: 'TEXT',
    contextHint: 'Paste a screenshot or drop files and images',
    attachments: 'Attachments',
  },
};

type ClipboardAttachment = { text: string; truncated: boolean };

interface DroppedFileMeta {
  bytes: number;
  typeLabel: string;
}

interface AttachedImageMeta {
  name: string;
  typeLabel: string;
}

const MAX_PROMPT_HISTORY = 20;
const CHIP_EXIT_DURATION_MS = 135;

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function utf8ByteLength(text: string): number {
  try {
    return new TextEncoder().encode(text).length;
  } catch {
    return text.length;
  }
}

function describeFileType(name: string, mime?: string): string {
  const extMatch = /\.([A-Za-z0-9]{1,8})$/.exec(name.trim());
  if (extMatch && extMatch[1]) {
    return extMatch[1].toUpperCase();
  }
  if (mime && mime.includes('/')) {
    const sub = mime.split('/')[1]?.split('+')[0]?.trim();
    if (sub) return sub.slice(0, 8).toUpperCase();
  }
  return 'TEXT';
}

function hasDraggedFiles(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) return false;
  const types = Array.from(dataTransfer.types ?? []);
  if (types.includes('Files')) return true;
  const items = Array.from(dataTransfer.items ?? []);
  return items.some((item) => item.kind === 'file');
}

function readDroppedImageFile(
  file: File,
  copy: QuickAskCopy,
): Promise<{ ok: true; image: QuickAskClipboardImageAttachment; meta: AttachedImageMeta } | { ok: false; error: string }> {
  if (file.size > QUICK_ASK_CLIPBOARD_IMAGE_MAX_BYTES) {
    return Promise.resolve({ ok: false, error: copy.imageDropTooLarge });
  }
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onerror = () => resolve({ ok: false, error: copy.imageDropError });
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl.startsWith('data:image/')) {
        resolve({ ok: false, error: copy.imageDropError });
        return;
      }
      const meta: AttachedImageMeta = {
        name: file.name || copy.screenshotLabel,
        typeLabel: describeFileType(file.name || '', file.type || 'image/png'),
      };
      const img = new Image();
      img.onload = () => {
        resolve({
          ok: true,
          image: {
            dataUrl,
            bytes: file.size,
            width: img.naturalWidth || 0,
            height: img.naturalHeight || 0,
          },
          meta,
        });
      };
      img.onerror = () => {
        resolve({
          ok: true,
          image: { dataUrl, bytes: file.size, width: 0, height: 0 },
          meta,
        });
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

function QuickAskHeader({
  pinned,
  copy,
  shortcutLabel,
  onTogglePin,
}: {
  pinned: boolean;
  copy: QuickAskCopy;
  shortcutLabel: string;
  onTogglePin: () => void;
}): React.ReactElement {
  return (
    <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-3 [-webkit-app-region:drag]">
      <div className="flex min-w-0 items-center gap-2">
        <Sparkles className="size-4 text-accent" aria-hidden="true" />
        <span className="text-ui-base font-semibold tracking-tight">{copy.title}</span>
        <Kbd className="shrink-0">{shortcutLabel}</Kbd>
      </div>
      <div className="flex items-center gap-1 [-webkit-app-region:no-drag]">
        <Button
          type="button"
          variant={pinned ? 'subtle' : 'ghost'}
          size="xs"
          aria-pressed={pinned}
          aria-label={pinned ? copy.pinned : copy.pin}
          data-testid="quick-ask-pin"
          onClick={onTogglePin}
        >
          {pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
          <span>{pinned ? copy.pinned : copy.pin}</span>
        </Button>
      </div>
    </header>
  );
}

function QuickAskControls({
  target,
  employees,
  employeesLoading,
  employeesError,
  clipboard,
  clipboardBusy,
  clipboardExiting,
  copy,
  onTargetChange,
  onAttachClipboard,
  onRemoveClipboard,
}: {
  target: QuickAskTargetSelection;
  employees: EmployeeView[];
  employeesLoading: boolean;
  employeesError: string | null;
  clipboard: ClipboardAttachment | null;
  clipboardBusy: boolean;
  clipboardExiting: boolean;
  copy: QuickAskCopy;
  onTargetChange: (event: React.ChangeEvent<HTMLSelectElement>) => void;
  onAttachClipboard: () => void;
  onRemoveClipboard: () => void;
}): React.ReactElement {
  const selectedValue = target.kind === 'employee' ? `employee:${target.employeeId}` : 'local';
  const clipboardBytes = clipboard ? utf8ByteLength(clipboard.text) : 0;
  return (
    <>
      <div className="qa-controls flex items-center gap-2">
        <label htmlFor="quick-ask-target" className="shrink-0 text-ui-sm font-medium text-fg-muted">
          {copy.targetLabel}
        </label>
        <NativeSelect
          id="quick-ask-target"
          selectSize="sm"
          aria-label={copy.targetLabel}
          data-testid="quick-ask-target"
          className="min-w-0 flex-1"
          value={selectedValue}
          title={target.kind === 'employee' ? employees.find(item => item.employeeId === target.employeeId)?.name : copy.localAgent}
          onChange={onTargetChange}
        >
          <option value="local">{copy.localAgent}</option>
          {employees.map((employee) => (
            <option key={employee.employeeId} value={`employee:${employee.employeeId}`}>
              {employee.title ? `${employee.name} · ${employee.title}` : employee.name}
            </option>
          ))}
        </NativeSelect>
        {clipboard ? (
          <span
            title={`${copy.clipboardAttached} · ${copy.clipboardTypeLabel} · ${formatQuickAskBytes(clipboardBytes)} (${copy.fileExcerptChars(clipboard.text.length)})${clipboard.truncated ? ` · ${copy.clipboardTruncated}` : ''}`}
            className={cn(
              'qa-chip group flex min-w-0 max-w-[54%] items-center gap-1 rounded-pill border border-border-subtle bg-subtle px-2 py-0.5 text-ui-sm text-fg-secondary',
              clipboardExiting ? 'qa-chip-exit' : 'qa-chip-enter',
            )}
          >
            <Clipboard className="size-3 shrink-0 text-accent" aria-hidden="true" />
            <span className="truncate font-medium text-fg-primary">
              {copy.clipboardAttached}
            </span>
            <span className="qa-chip-meta shrink-0 rounded bg-elevated/80 px-1 py-px font-mono text-ui-xs text-fg-muted tabular-nums group-hover:bg-subtle group-hover:text-fg-primary">
              {copy.clipboardTypeLabel} · {formatQuickAskBytes(clipboardBytes)}
            </span>
            <button
              type="button"
              aria-label={copy.removeClipboard}
              data-testid="quick-ask-clipboard-remove"
              className="qa-chip-remove ml-0.5 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-fg-muted hover:bg-muted hover:text-fg-primary"
              onClick={onRemoveClipboard}
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </span>
        ) : (
          <Button
            type="button"
            variant="subtle"
            size="sm"
            data-testid="quick-ask-attach-clipboard"
            loading={clipboardBusy}
            onClick={onAttachClipboard}
          >
            <Clipboard aria-hidden="true" />
            <span>{copy.attachClipboard}</span>
          </Button>
        )}
      </div>
      {(employeesError || employeesLoading) && (
        <p className="text-ui-sm text-fg-muted" data-testid="quick-ask-employees-hint">
          {employeesLoading ? copy.loadingEmployees : copy.employeesError}
        </p>
      )}
    </>
  );
}

function QuickAskAttachmentChips({
  clipboardImage,
  imageMeta,
  droppedFiles,
  fileMetaByName,
  exitingChips,
  copy,
  onRemoveImage,
  onRemoveFile,
}: {
  clipboardImage: QuickAskClipboardImageAttachment | null;
  imageMeta: AttachedImageMeta | null;
  droppedFiles: readonly QuickAskDroppedFileAttachment[];
  fileMetaByName: Readonly<Record<string, DroppedFileMeta>>;
  exitingChips: Readonly<Record<string, boolean>>;
  copy: QuickAskCopy;
  onRemoveImage: () => void;
  onRemoveFile: (name: string) => void;
}): React.ReactElement | null {
  if (!clipboardImage && droppedFiles.length === 0) return null;
  const imageLabel = imageMeta?.name || copy.screenshotLabel;
  const imageType = imageMeta?.typeLabel || 'PNG';
  const imageDims = clipboardImage && clipboardImage.width > 0 && clipboardImage.height > 0
    ? `${clipboardImage.width}×${clipboardImage.height}`
    : '';
  const imageSize = clipboardImage ? formatQuickAskBytes(clipboardImage.bytes) : '';
  const count = droppedFiles.length + Number(Boolean(clipboardImage));
  const chips = (
    <div className="qa-attachments flex min-w-0 flex-wrap items-center gap-1.5">
      {clipboardImage && (
        <span
          data-testid="quick-ask-image-chip"
          title={[imageLabel, imageType, imageDims, imageSize].filter(Boolean).join(' · ')}
          className={cn(
            'qa-chip group inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border-subtle bg-subtle px-1.5 py-1 text-ui-sm text-fg-secondary',
            exitingChips.image ? 'qa-chip-exit' : 'qa-chip-enter',
          )}
        >
          <img
            src={clipboardImage.dataUrl}
            alt={copy.screenshotAlt}
            className="h-7 w-10 shrink-0 rounded border border-border-subtle object-cover"
          />
          <ImageIcon className="size-3 shrink-0 text-accent" aria-hidden="true" />
          <span className="max-w-[140px] truncate font-medium text-fg-primary">
            {imageLabel}
          </span>
          <span className="qa-chip-meta shrink-0 rounded bg-elevated/80 px-1 py-px font-mono text-ui-xs text-fg-muted tabular-nums group-hover:bg-subtle group-hover:text-fg-primary">
            {imageType}
            {imageDims ? ` · ${imageDims}` : ''}
            {` · ${imageSize}`}
          </span>
          <button
            type="button"
            aria-label={copy.removeScreenshot}
            data-testid="quick-ask-image-remove"
            className="qa-chip-remove ml-0.5 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-fg-muted hover:bg-muted hover:text-fg-primary"
            onClick={onRemoveImage}
          >
            <X className="size-3" aria-hidden="true" />
          </button>
        </span>
      )}
      {droppedFiles.map((file) => {
        const meta = fileMetaByName[file.name];
        const typeLabel = meta?.typeLabel ?? describeFileType(file.name);
        const bytes = meta?.bytes ?? utf8ByteLength(file.text);
        const sizeLabel = formatQuickAskBytes(bytes);
        const charsLabel = copy.fileExcerptChars(Array.from(file.text).length);
        const tooltipHeader = `${file.name} · ${typeLabel} · ${sizeLabel} (${charsLabel})${file.truncated ? ` · ${copy.fileExcerptTruncated}` : ''}`;
        const previewText = file.text.slice(0, 220);
        const exitKey = `file:${file.name}`;
        return (
          <span
            key={file.name}
            data-testid="quick-ask-file-chip"
            title={`${tooltipHeader}\n${previewText}`}
            className={cn(
              'qa-chip group inline-flex min-w-0 max-w-full items-center gap-1 rounded-pill border border-border-subtle bg-subtle px-2 py-0.5 text-ui-sm text-fg-secondary',
              exitingChips[exitKey] ? 'qa-chip-exit' : 'qa-chip-enter',
            )}
          >
            <FileText className="size-3 shrink-0 text-accent" aria-hidden="true" />
            <span className="max-w-[150px] truncate font-medium text-fg-primary">{file.name}</span>
            <span className="qa-chip-meta shrink-0 rounded bg-elevated/80 px-1 py-px font-mono text-ui-xs text-fg-muted tabular-nums group-hover:bg-subtle group-hover:text-fg-primary">
              {typeLabel} · {sizeLabel}
              {file.truncated ? ` · ${copy.fileExcerptTruncated}` : ''}
            </span>
            <button
              type="button"
              aria-label={`${copy.removeFile} ${file.name}`}
              data-testid="quick-ask-file-remove"
              className="qa-chip-remove ml-0.5 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-fg-muted hover:bg-muted hover:text-fg-primary"
              onClick={() => onRemoveFile(file.name)}
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </span>
        );
      })}
    </div>
  );
  return (
    <div className="flex items-start gap-1.5" data-testid="quick-ask-attachments">
      {count > 1 && (
        <span
          className="inline-flex shrink-0 items-center gap-1 text-ui-sm font-medium text-fg-secondary"
          title={[...(clipboardImage ? [imageLabel] : []), ...droppedFiles.map(file => file.name)].join('\n')}
        >
          <Paperclip className="size-3" aria-hidden="true" />
          <span className="sr-only">{copy.attachments}</span>{count}
        </span>
      )}
      {chips}
    </div>
  );
}

function QuickAskPromptRow({
  inputRef,
  prompt,
  running,
  canSubmit,
  recalled,
  copy,
  onPromptChange,
  onKeyDown,
  onSubmit,
}: {
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  prompt: string;
  running: boolean;
  canSubmit: boolean;
  recalled: boolean;
  copy: QuickAskCopy;
  onPromptChange: (value: string) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onSubmit: () => void;
}): React.ReactElement {
  return (
    <div className="qa-prompt flex items-end gap-2">
      <textarea
        ref={inputRef}
        id="quick-ask-input"
        aria-label={copy.placeholder}
        aria-describedby="quick-ask-keys"
        data-testid="quick-ask-input"
        rows={1}
        className={cn(
          'w-full min-w-0 flex-1 rounded-control border border-border-default bg-input px-3 py-1.5 text-ui-base leading-snug text-fg-primary',
          'placeholder:text-fg-muted transition-[border-color,box-shadow,background-color] duration-fast ease-standard',
          'hover:border-border-strong focus:outline-none focus:border-focus-ring focus:bg-input-focused focus:ring-2 focus:ring-focus-ring/20',
          'min-h-[36px] max-h-[120px] resize-none overflow-y-auto',
          recalled && 'qa-input-recalled',
        )}
        autoFocus
        spellCheck={false}
        value={prompt}
        placeholder={copy.placeholder}
        onChange={(event) => onPromptChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <Button
        type="button"
        variant="primary"
        size="md"
        data-testid="quick-ask-submit"
        aria-busy={running || undefined}
        loading={running}
        disabled={!canSubmit}
        className={cn(
          'qa-submit-btn h-9 shrink-0 px-3.5',
          'disabled:opacity-100 disabled:border disabled:border-border-subtle disabled:bg-subtle disabled:text-fg-muted disabled:shadow-none',
          running && 'qa-submit-btn-running',
        )}
        onClick={onSubmit}
      >
        <span>{running ? copy.running : copy.ask}</span>
      </Button>
    </div>
  );
}

function QuickAskPreview({
  answer,
  running,
  statusLabel,
  statusTone,
  statusPulse,
  copied,
  expanding,
  copy,
  onStop,
  onCopy,
  onExpand,
}: {
  answer: string;
  running: boolean;
  statusLabel: string;
  statusTone: QuickAskStatusTone;
  statusPulse: boolean;
  copied: boolean;
  expanding: boolean;
  copy: QuickAskCopy;
  onStop: () => void;
  onCopy: () => void;
  onExpand: () => void;
}): React.ReactElement {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  useEffect(() => {
    if (running && answer === '') {
      stickToBottomRef.current = true;
    }
  }, [running, answer]);

  useEffect(() => {
    if (!stickToBottomRef.current) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [answer]);

  const handleAnswerScroll = useCallback((): void => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distanceFromBottom <= 28;
  }, []);

  return (
    <section
      aria-label={copy.answerLabel}
      data-testid="quick-ask-preview"
      className="qa-preview flex flex-1 flex-col overflow-hidden rounded-lg border border-border-subtle bg-elevated"
    >
      <div className="qa-preview-bar flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-subtle/50 px-2.5">
        <span role="status" title={statusLabel} className="flex min-w-0 items-center gap-1.5 text-ui-sm text-fg-secondary">
          {statusLabel ? (
            <>
              <StatusDot tone={statusTone} pulse={statusPulse} />
              <span className="truncate">{statusLabel}</span>
            </>
          ) : (
            <span className="truncate font-medium">{copy.answerLabel}</span>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {running && (
            <Button
              type="button"
              variant="danger-subtle"
              size="xs"
              data-testid="quick-ask-stop"
              aria-label={copy.stop}
              onClick={onStop}
            >
              <Square className="size-3 fill-current" aria-hidden="true" />
              <span>{copy.stop}</span>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-testid="quick-ask-copy"
            aria-label={copied ? copy.copied : copy.copy}
            title={copied ? copy.copied : copy.copy}
            disabled={!answer.trim()}
            onClick={onCopy}
          >
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            <span>{copied ? copy.copied : copy.copy}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-testid="quick-ask-expand"
            aria-label={copy.expand}
            title={copy.expand}
            loading={expanding}
            onClick={onExpand}
          >
            <ExternalLink aria-hidden="true" />
            <span>{copy.expand}</span>
          </Button>
        </span>
      </div>
      <div
        ref={scrollContainerRef}
        onScroll={handleAnswerScroll}
        className="qa-answer min-h-0 flex-1 overflow-y-auto px-3 py-2"
        data-testid="quick-ask-answer"
      >
        {answer ? (
          <MarkdownProse text={answer} className="text-ui-base leading-relaxed" />
        ) : (
          <div className="qa-empty flex min-h-full flex-col items-center justify-center gap-1 text-center text-ui-sm text-fg-muted">
            <MessageSquareText className="mb-1 size-6" aria-hidden="true" />
            <p className="font-medium text-fg-secondary">{running ? copy.waiting : copy.previewEmpty}</p>
            {!running && <p>{copy.contextHint}</p>}
          </div>
        )}
      </div>
    </section>
  );
}

function useEmployeeDirectory(
  targetInitializedRef: { current: boolean },
  setTarget: React.Dispatch<React.SetStateAction<QuickAskTargetSelection>>,
): { employees: EmployeeView[]; employeesLoading: boolean; employeesError: string | null } {
  const [employees, setEmployees] = useState<EmployeeView[]>([]);
  const [employeesLoading, setEmployeesLoading] = useState(true);
  const [employeesError, setEmployeesError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void listMyEmployees()
      .then((page) => {
        if (!alive) return;
        const items = Array.isArray(page?.items) ? page.items : [];
        setEmployees(items);
        setEmployeesError(null);
        setEmployeesLoading(false);
        if (targetInitializedRef.current) return;
        targetInitializedRef.current = true;
        const stored = readStoredQuickAskTarget();
        if (stored?.kind === 'employee' && items.some((item) => item.employeeId === stored.employeeId)) {
          setTarget(stored);
        } else if (stored?.kind === 'local') {
          setTarget({ kind: 'local' });
        }
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setEmployees([]);
        setEmployeesLoading(false);
        setEmployeesError(employeeErrorMessage(err));
        targetInitializedRef.current = true;
      });
    return () => { alive = false; };
  }, [targetInitializedRef, setTarget]);
  return { employees, employeesLoading, employeesError };
}

function firstIntentStringParam(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (Array.isArray(value)) {
    const first = value.find(
      (item): item is string => typeof item === 'string' && item.trim().length > 0,
    );
    return first?.trim();
  }
  return undefined;
}

function buildQuickAskIntentExpandPayload(
  match: IntentMatch,
  rawPrompt: string,
): QuickAskExpandPayload {
  const trimmedPrompt = rawPrompt.trim().slice(0, QUICK_ASK_PROMPT_MAX_CHARS).trim();
  if (isFallbackToDigitalEmployee(match)) {
    const fallbackPrompt = (
      firstIntentStringParam(match.extractedParams.query) ?? trimmedPrompt
    )
      .slice(0, QUICK_ASK_PROMPT_MAX_CHARS)
      .trim();
    return {
      target: 'employee',
      tab: 'employee',
      ...(fallbackPrompt ? { prompt: fallbackPrompt } : {}),
    };
  }

  const tab: QuickAskExpandTab = match.targetTab;
  const target: 'employee' | 'local' = tab === 'employee' ? 'employee' : 'local';
  let playbookId: string | undefined;
  if (match.intentId === 'run_workstation_playbook') {
    playbookId = firstIntentStringParam(match.extractedParams.playbookId) ?? 'morning-oncall';
  } else if (match.intentId === 'generate_shift_handover') {
    playbookId = 'eod-handover';
  } else if (match.intentId === 'emergency_kill_switch') {
    playbookId = 'incident-warroom';
  }

  const attachPrompt =
    !playbookId && (tab === 'employee' || tab === 'workbench') && trimmedPrompt.length > 0;
  return {
    target,
    tab,
    ...(playbookId ? { playbookId } : {}),
    ...(attachPrompt ? { prompt: trimmedPrompt } : {}),
  };
}

export default function QuickAskOverlay(): React.ReactElement {
  const quickAskLocale = getRendererLocale();
  const copy = COPY[quickAskLocale];
  const [prompt, setPrompt] = useState('');
  const [target, setTarget] = useState<QuickAskTargetSelection>({ kind: 'local' });
  const [clipboard, setClipboard] = useState<ClipboardAttachment | null>(null);
  const [clipboardBusy, setClipboardBusy] = useState(false);
  const [clipboardImage, setClipboardImage] = useState<QuickAskClipboardImageAttachment | null>(null);
  const [imageMeta, setImageMeta] = useState<AttachedImageMeta | null>(null);
  const [droppedFiles, setDroppedFiles] = useState<QuickAskDroppedFileAttachment[]>([]);
  const [fileMetaByName, setFileMetaByName] = useState<Record<string, DroppedFileMeta>>({});
  const [exitingChips, setExitingChips] = useState<Record<string, boolean>>({});
  const [draggingFile, setDraggingFile] = useState(false);
  const [recalled, setRecalled] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState('idle');
  const [answer, setAnswer] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [expanding, setExpanding] = useState(false);
  const [employeeSessionId, setEmployeeSessionId] = useState<string | null>(null);
  const [localSessionId, setLocalSessionId] = useState<string | null>(null);

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const mountedRef = useRef(true);
  const runningRef = useRef(false);
  const targetInitializedRef = useRef(false);
  const statusRef = useRef('idle');
  const employeeSessionRef = useRef<string | null>(null);
  const employeeBaselineRef = useRef(-1);
  const employeeStateRef = useRef<EmployeeStreamState | null>(null);
  const employeeSubRef = useRef<EmployeeStreamClientSubscription | null>(null);
  const employeePollRef = useRef<number | null>(null);
  const localSessionRef = useRef<string | null>(null);
  const localBaselineRef = useRef(-1);
  const localUnsubRef = useRef<(() => void) | null>(null);
  const localPollRef = useRef<number | null>(null);
  const lastPromptRef = useRef('');
  const promptHistoryRef = useRef<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const composingRef = useRef(false);
  const promptRef = useRef('');
  const droppedFilesRef = useRef<QuickAskDroppedFileAttachment[]>([]);
  const draggingFileRef = useRef(false);
  const dragCounterRef = useRef(0);
  const exitTimersRef = useRef<Map<string, number>>(new Map());
  const recallTimerRef = useRef<number | null>(null);
  const submitRef = useRef<() => Promise<void>>(() => Promise.resolve());

  promptRef.current = prompt;
  droppedFilesRef.current = droppedFiles;
  draggingFileRef.current = draggingFile;

  const setRunningSynced = useCallback((next: boolean): void => {
    runningRef.current = next;
    setRunning(next);
  }, []);

  const bridgeAvailable = useMemo(() => isQuickAskBridgeAvailable(), []);
  const ctx = useMemo<QuickAskTurnContext>(
    () => ({
      setAnswer, setStatus, setRunning: setRunningSynced, mountedRef, statusRef,
      employeeSessionRef, employeeBaselineRef, employeeStateRef, employeeSubRef, employeePollRef,
      localSessionRef, localBaselineRef, localUnsubRef, localPollRef,
    }),
    [setRunningSynced],
  );

  // 让 Chromium 按实际可用宽度重排；旧版回退按内容量测，避免把边框算进可滚动区。
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    if (!CSS.supports('field-sizing', 'content')) {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
    }
    if (historyIndex >= 0) {
      el.setSelectionRange(prompt.length, prompt.length);
      el.scrollTop = el.scrollHeight;
    }
  }, [prompt, historyIndex]);

  useEffect(() => {
    mountedRef.current = true;
    const timers = exitTimersRef.current;
    return () => {
      mountedRef.current = false;
      stopEmployeeWatch(ctx);
      stopLocalWatch(ctx);
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
      if (recallTimerRef.current !== null) {
        window.clearTimeout(recallTimerRef.current);
        recallTimerRef.current = null;
      }
    };
  }, [ctx]);

  // 窗口显示 / 聚焦时把焦点交还输入框；失焦或拖动终止时复位拖拽计数避免蒙层残留。
  useEffect(() => {
    const focusInput = (): void => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.select();
    };
    const clearDragState = (): void => {
      if (dragCounterRef.current !== 0 || draggingFileRef.current) {
        dragCounterRef.current = 0;
        setDraggingFile(false);
      }
    };
    const onBlur = (): void => {
      composingRef.current = false;
      clearDragState();
    };
    focusInput();
    window.addEventListener('focus', focusInput);
    window.addEventListener('blur', onBlur);
    window.addEventListener('dragend', clearDragState);
    return () => {
      window.removeEventListener('focus', focusInput);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('dragend', clearDragState);
    };
  }, []);

  // 全局极速键盘流：Esc 优先关闭拖拽蒙层 → 清空输入 → 隐藏浮层；Cmd/Ctrl+Enter 随时发送。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || composingRef.current || event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (event.repeat) return;
        if (draggingFileRef.current || dragCounterRef.current > 0) {
          dragCounterRef.current = 0;
          setDraggingFile(false);
          return;
        }
        if (promptRef.current.length > 0) {
          setHistoryIndex(-1);
          setPrompt('');
          inputRef.current?.focus();
          return;
        }
        void hideQuickAskWindow();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key === 'Enter') {
        event.preventDefault();
        if (!event.repeat) void submitRef.current();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  const { employees, employeesLoading, employeesError } = useEmployeeDirectory(
    targetInitializedRef,
    setTarget,
  );

  const resetConversation = useCallback((): void => {
    runningRef.current = false;
    resetQuickAskTurn(ctx);
    lastPromptRef.current = '';
    setEmployeeSessionId(null);
    setLocalSessionId(null);
    setNotice(null);
    setCopied(false);
  }, [ctx]);

  const handleStop = useCallback((): void => {
    stopEmployeeWatch(ctx);
    stopLocalWatch(ctx);
    setRunningSynced(false);
    statusRef.current = 'idle';
    setStatus('idle');
    setNotice(copy.stopped);
    if (target.kind === 'employee' && employeeSessionRef.current) {
      void cancelEmployeeSession(employeeSessionRef.current).catch(() => {});
    } else if (target.kind === 'local' && localSessionRef.current) {
      void cancelLocalSession(localSessionRef.current).catch(() => {});
    }
    inputRef.current?.focus();
  }, [copy.stopped, ctx, setRunningSynced, target.kind]);

  const removeChipWithExit = useCallback((key: string, commit: () => void): void => {
    if (exitTimersRef.current.has(key)) return;
    const finish = (): void => {
      exitTimersRef.current.delete(key);
      if (!mountedRef.current) return;
      commit();
      setExitingChips((prev) => {
        if (!prev[key]) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
      inputRef.current?.focus();
    };
    if (prefersReducedMotion()) {
      finish();
      return;
    }
    setExitingChips((prev) => ({ ...prev, [key]: true }));
    const timerId = window.setTimeout(finish, CHIP_EXIT_DURATION_MS);
    exitTimersRef.current.set(key, timerId);
  }, []);

  const composedMessage = useMemo(
    () =>
      composeQuickAskMessage({
        prompt,
        clipboard,
        droppedFiles,
        clipboardImage,
        maxChars:
          target.kind === 'employee'
            ? QUICK_ASK_EMPLOYEE_MESSAGE_MAX_CHARS
            : QUICK_ASK_LOCAL_MESSAGE_MAX_CHARS,
      }),
    [clipboard, clipboardImage, droppedFiles, prompt, target.kind],
  );

  const handleSubmit = useCallback(async (): Promise<void> => {
    if (runningRef.current || running) return;
    const typed = prompt.trim();
    const message = composedMessage.trim();
    if (!message) return;
    runningRef.current = true;
    lastPromptRef.current = typed;
    if (typed) {
      const hist = promptHistoryRef.current;
      if (hist[hist.length - 1] !== typed) {
        hist.push(typed);
        if (hist.length > MAX_PROMPT_HISTORY) hist.shift();
      }
    }
    setHistoryIndex(-1);
    setNotice(null);
    setCopied(false);
    setRunningSynced(true);
    setAnswer('');
    statusRef.current = 'running';
    setStatus('running');
    try {
      await executeQuickAskTurn(ctx, target, message);
      if (!mountedRef.current) {
        runningRef.current = false;
        return;
      }
      if (employeeSessionRef.current) setEmployeeSessionId(employeeSessionRef.current);
      if (localSessionRef.current) setLocalSessionId(localSessionRef.current);
      setPrompt('');
      setClipboard(null);
      setClipboardImage(null);
      setImageMeta(null);
      droppedFilesRef.current = [];
      setDroppedFiles([]);
      setFileMetaByName({});
    } catch (err: unknown) {
      runningRef.current = false;
      if (!mountedRef.current) return;
      setRunning(false);
      if (employeeSessionRef.current) setEmployeeSessionId(employeeSessionRef.current);
      if (localSessionRef.current) setLocalSessionId(localSessionRef.current);
      setNotice(quickAskErrorMessage(err));
    }
  }, [composedMessage, ctx, prompt, running, setRunningSynced, target]);

  submitRef.current = handleSubmit;

  const handlePaste = useCallback(
    async (event: React.ClipboardEvent<HTMLDivElement>): Promise<void> => {
      const data = event.clipboardData;
      const items = data ? Array.from(data.items ?? []) : [];
      const files = data ? Array.from(data.files ?? []) : [];
      const hasImageItem =
        items.some((item) => item.kind === 'file' && item.type.startsWith('image/')) ||
        files.some((file) => file.type.startsWith('image/'));
      const plainText = data?.getData('text/plain') ?? '';
      // 普通文本粘贴让输入框原生处理；仅当剪贴板含图片或无纯文本时读取主进程 PNG 截图。
      if (!hasImageItem && plainText.length > 0) return;
      if (hasImageItem) event.preventDefault();
      setNotice(null);
      const result = await readQuickAskClipboardImage();
      if (!mountedRef.current) return;
      if (!result.ok) {
        if (hasImageItem) setNotice(result.error ?? copy.screenshotError);
        return;
      }
      if (!result.image) {
        if (hasImageItem) setNotice(copy.screenshotEmpty);
        return;
      }
      setClipboardImage(result.image);
      setImageMeta({ name: copy.screenshotLabel, typeLabel: 'PNG' });
      inputRef.current?.focus();
    },
    [copy.screenshotEmpty, copy.screenshotError, copy.screenshotLabel],
  );

  const handleDragEnter = useCallback((event: React.DragEvent<HTMLDivElement>): void => {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragCounterRef.current += 1;
    if (dragCounterRef.current === 1) {
      setDraggingFile(true);
    }
  }, []);

  const handleDragOver = useCallback((event: React.DragEvent<HTMLDivElement>): void => {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
  }, []);

  const handleDragLeave = useCallback((event: React.DragEvent<HTMLDivElement>): void => {
    if (!draggingFileRef.current && dragCounterRef.current === 0) return;
    event.preventDefault();
    event.stopPropagation();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setDraggingFile(false);
    }
  }, []);

  const handleDrop = useCallback(
    async (event: React.DragEvent<HTMLDivElement>): Promise<void> => {
      event.preventDefault();
      event.stopPropagation();
      dragCounterRef.current = 0;
      setDraggingFile(false);
      const dropped = Array.from(event.dataTransfer?.files ?? []);
      if (dropped.length === 0) return;
      setNotice(null);

      const imageFiles = dropped.filter((file) => file.type.startsWith('image/'));
      const nonImageFiles = dropped.filter((file) => !file.type.startsWith('image/'));

      const added: QuickAskDroppedFileAttachment[] = [];
      const addedMeta: Record<string, DroppedFileMeta> = {};
      let attachedImage = false;
      let firstError: string | null = null;

      if (imageFiles.length > 0) {
        const imgResult = await readDroppedImageFile(imageFiles[0], copy);
        if (!mountedRef.current) return;
        if (imgResult.ok) {
          setClipboardImage(imgResult.image);
          setImageMeta(imgResult.meta);
          attachedImage = true;
        } else {
          firstError = imgResult.error;
        }
      }

      for (const file of nonImageFiles.slice(0, QUICK_ASK_MAX_DROPPED_FILES)) {
        const result = await readQuickAskDroppedFileExcerpt(file);
        if (!mountedRef.current) return;
        if (result.ok && result.file) {
          added.push(result.file);
          addedMeta[result.file.name] = {
            bytes: file.size > 0 ? file.size : utf8ByteLength(result.file.text),
            typeLabel: describeFileType(file.name || result.file.name, file.type),
          };
        } else if (!firstError) {
          firstError = result.error ?? copy.fileDropError;
        }
      }

      if (added.length > 0) {
        const byName = new Map(droppedFilesRef.current.map((item) => [item.name, item]));
        const acceptedMeta: Record<string, DroppedFileMeta> = {};
        let exceeded = false;
        for (const item of added) {
          if (!byName.has(item.name) && byName.size >= QUICK_ASK_MAX_DROPPED_FILES) {
            exceeded = true;
            continue;
          }
          byName.set(item.name, item);
          if (addedMeta[item.name]) {
            acceptedMeta[item.name] = addedMeta[item.name];
          }
        }
        const nextFiles = Array.from(byName.values());
        droppedFilesRef.current = nextFiles;
        setDroppedFiles(nextFiles);
        if (Object.keys(acceptedMeta).length > 0) {
          setFileMetaByName((prev) => ({ ...prev, ...acceptedMeta }));
        }
        if (exceeded || nonImageFiles.length > QUICK_ASK_MAX_DROPPED_FILES) {
          setNotice(copy.fileDropLimit);
        } else if (firstError) {
          setNotice(firstError);
        }
        inputRef.current?.focus();
      } else if (attachedImage) {
        if (firstError) setNotice(firstError);
        inputRef.current?.focus();
      } else if (firstError) {
        setNotice(firstError);
      }
    },
    [copy],
  );

  const handleAttachClipboard = useCallback(async (): Promise<void> => {
    if (clipboardBusy) return;
    setClipboardBusy(true);
    setNotice(null);
    const result = await readQuickAskClipboard();
    if (!mountedRef.current) return;
    setClipboardBusy(false);
    if (!result.ok) {
      setNotice(result.error ?? copy.clipboardError);
      return;
    }
    if (!result.text.trim()) {
      setNotice(copy.clipboardEmpty);
      return;
    }
    setClipboard({ text: result.text, truncated: result.truncated });
    inputRef.current?.focus();
  }, [clipboardBusy, copy.clipboardEmpty, copy.clipboardError]);

  const handleTogglePin = useCallback(async (): Promise<void> => {
    setNotice(null);
    const result = await toggleQuickAskPin();
    if (!mountedRef.current) return;
    if (!result.ok) {
      setNotice(result.error ?? copy.pinError);
      return;
    }
    setPinned(result.pinned);
  }, [copy.pinError]);

  const handleCopy = useCallback(async (): Promise<void> => {
    if (!answer.trim()) return;
    const result = await copyQuickAskText(answer);
    if (!mountedRef.current) return;
    if (!result.ok) {
      setNotice(result.error ?? copy.copyError);
      return;
    }
    setNotice(null);
    setCopied(true);
    window.setTimeout(() => { if (mountedRef.current) setCopied(false); }, 1500);
  }, [answer, copy.copyError]);

  const handleExpand = useCallback(async (): Promise<void> => {
    if (expanding) return;
    setExpanding(true);
    setNotice(null);
    const isEmployeeTarget = target.kind === 'employee' && Boolean(target.employeeId);
    const activeSessionId = isEmployeeTarget ? employeeSessionId : localSessionId;
    const unsentPrompt = prompt.trim();
    // Only attach prompt when the user has an unsent draft OR no session exists yet;
    // never re-attach the already-executed lastPromptRef alongside an active sessionId.
    const promptText = unsentPrompt || (activeSessionId ? '' : lastPromptRef.current.trim());
    const payload = isEmployeeTarget && target.employeeId
      ? {
          target: 'employee' as const,
          employeeId: target.employeeId,
          ...(employeeSessionId ? { sessionId: employeeSessionId } : {}),
          ...(promptText ? { prompt: promptText } : {}),
        }
      : {
          target: 'local' as const,
          ...(localSessionId ? { sessionId: localSessionId } : {}),
          ...(promptText ? { prompt: promptText } : {}),
        };
    const result = await expandQuickAskInDesk(payload);
    if (!mountedRef.current) return;
    setExpanding(false);
    if (!result.ok) setNotice(result.error ?? copy.expandError);
  }, [copy.expandError, employeeSessionId, expanding, localSessionId, prompt, target]);

  const handleTargetChange = useCallback(
    (event: React.ChangeEvent<HTMLSelectElement>): void => {
      const value = event.target.value;
      let next: QuickAskTargetSelection = { kind: 'local' };
      if (value.startsWith('employee:')) {
        const employeeId = value.slice('employee:'.length);
        if (employeeId) next = { kind: 'employee', employeeId };
      }
      setTarget(next);
      storeQuickAskTarget(next);
      resetConversation();
      // 保留原生选择器焦点，让键盘用户可以连续切换选项。
    },
    [resetConversation],
  );

  const triggerRecallFlash = useCallback((): void => {
    if (prefersReducedMotion()) return;
    if (recallTimerRef.current !== null) {
      window.clearTimeout(recallTimerRef.current);
    }
    setRecalled(true);
    recallTimerRef.current = window.setTimeout(() => {
      recallTimerRef.current = null;
      if (mountedRef.current) setRecalled(false);
    }, 360);
  }, []);

  const handlePromptChange = useCallback((value: string): void => {
    setHistoryIndex(-1);
    setPrompt(value);
  }, []);

  const handleInputKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
      if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return;

      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) void handleSubmit();
        return;
      }

      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
      const el = event.currentTarget;
      const history = promptHistoryRef.current;
      const up = event.key === 'ArrowUp';
      if (!history.length || el.selectionStart !== el.selectionEnd) return;
      if (historyIndex < 0 && (!up || prompt)) return;

      // 单行可直接连续回填；多行（含软换行）仅在全文首尾切换，保留原生光标移动。
      const style = getComputedStyle(el);
      const textHeight = el.scrollHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      const multiline = prompt.includes('\n') || textHeight >= 1.5 * parseFloat(style.lineHeight);
      if (multiline && el.selectionStart !== (up ? 0 : prompt.length)) return;
      event.preventDefault();
      const current = historyIndex < 0 ? history.length : historyIndex;
      const next = Math.max(0, current + (up ? -1 : 1));
      setHistoryIndex(next < history.length ? next : -1);
      setPrompt(history[next] ?? '');
      if (next < history.length) triggerRecallFlash();
    },
    [handleSubmit, historyIndex, prompt, triggerRecallFlash],
  );

  const handleDiagnoseClipboardError = useCallback(
    (diagnosticPrompt: string, _detection: DetectedErrorSnippet): void => {
      if (target.kind === 'local' && employees.length > 0 && employees[0]?.employeeId) {
        const next: QuickAskTargetSelection = { kind: 'employee', employeeId: employees[0].employeeId };
        setTarget(next);
        storeQuickAskTarget(next);
      }
      setHistoryIndex(-1);
      setPrompt(diagnosticPrompt);
      setClipboard(null);
      inputRef.current?.focus();
    },
    [employees, target.kind],
  );

  const handleQuickAskIntentExecute = useCallback(
    (match: IntentMatch): void => {
      const payload = buildQuickAskIntentExpandPayload(match, prompt);
      void expandQuickAskInDesk(payload).then((result) => {
        if (!mountedRef.current) return;
        if (!result.ok) setNotice(result.error ?? copy.expandError);
      });
    },
    [copy.expandError, prompt],
  );

  const statusView = describeQuickAskStatus(status, running, copy);
  const shortcutLabel = useMemo(() => {
    try {
      return /mac/i.test(navigator.platform) ? '⌘⇧Space' : 'Ctrl+Shift+Space';
    } catch {
      return 'Ctrl+Shift+Space';
    }
  }, []);

  return (
    <div
      data-testid="quick-ask-overlay"
      onCompositionStart={() => { composingRef.current = true; }}
      onCompositionEnd={() => { composingRef.current = false; }}
      onBlur={() => { composingRef.current = false; }}
      onPaste={(event) => void handlePaste(event)}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(event) => void handleDrop(event)}
      className="qa-overlay-shell relative flex h-screen w-screen flex-col overflow-hidden rounded-xl border border-border-default bg-surface text-fg-primary shadow-2xl"
    >
      {draggingFile && (
        <div
          data-testid="quick-ask-drop-overlay"
          aria-live="polite"
          className="qa-drop-overlay pointer-events-none absolute inset-0 z-30 flex items-center justify-center p-3"
        >
          <div className="qa-drop-frame flex h-full w-full flex-col items-center justify-center gap-2.5 rounded-xl px-5 text-center">
            <div className="qa-drop-icon-badge flex size-11 items-center justify-center rounded-xl shadow-xs">
              <Upload className="size-5" aria-hidden="true" />
            </div>
            <p className="text-ui-base font-semibold tracking-tight text-fg-primary">
              {copy.dropHint}
            </p>
            <p className="max-w-sm text-ui-sm leading-relaxed text-fg-secondary">
              {copy.dropSubHint}
            </p>
          </div>
        </div>
      )}
      <QuickAskHeader
        pinned={pinned}
        copy={copy}
        shortcutLabel={shortcutLabel}
        onTogglePin={() => void handleTogglePin()}
      />
      <div className="qa-body flex min-h-0 flex-1 flex-col gap-2 p-3">
        <QuickAskControls
          target={target}
          employees={employees}
          employeesLoading={employeesLoading}
          employeesError={employeesError}
          clipboard={clipboard}
          clipboardBusy={clipboardBusy}
          clipboardExiting={exitingChips.clipboard === true}
          copy={copy}
          onTargetChange={handleTargetChange}
          onAttachClipboard={() => void handleAttachClipboard()}
          onRemoveClipboard={() => {
            removeChipWithExit('clipboard', () => setClipboard(null));
          }}
        />
        <QuickAskAttachmentChips
          clipboardImage={clipboardImage}
          imageMeta={imageMeta}
          droppedFiles={droppedFiles}
          fileMetaByName={fileMetaByName}
          exitingChips={exitingChips}
          copy={copy}
          onRemoveImage={() => {
            removeChipWithExit('image', () => {
              setClipboardImage(null);
              setImageMeta(null);
            });
          }}
          onRemoveFile={(name) => {
            removeChipWithExit(`file:${name}`, () => {
              const nextFiles = droppedFilesRef.current.filter((item) => item.name !== name);
              droppedFilesRef.current = nextFiles;
              setDroppedFiles(nextFiles);
              setFileMetaByName((prev) => {
                if (!(name in prev)) return prev;
                const next = { ...prev };
                delete next[name];
                return next;
              });
            });
          }}
        />
        {!bridgeAvailable && (
          <p
            role="status"
            className="rounded-control border border-warning/30 bg-warning-soft px-2.5 py-1.5 text-ui-sm leading-snug text-warning"
            data-testid="quick-ask-bridge-hint"
          >
            {copy.bridgeUnavailable}
          </p>
        )}
        {clipboard?.text ? (
          <SmartErrorDetectorBanner
            clipboardText={clipboard.text}
            onDiagnose={handleDiagnoseClipboardError}
            onDismiss={() => removeChipWithExit('clipboard', () => setClipboard(null))}
            locale={quickAskLocale}
          />
        ) : null}
        <QuickAskPromptRow
          inputRef={inputRef}
          prompt={prompt}
          running={running}
          canSubmit={composedMessage.trim() !== '' && !running}
          recalled={recalled}
          copy={copy}
          onPromptChange={handlePromptChange}
          onKeyDown={handleInputKeyDown}
          onSubmit={() => void handleSubmit()}
        />
        <NlIntentShortcutStrip
          query={prompt}
          locale={quickAskLocale}
          compact
          testId="quick-ask-nl-intent-strip"
          onExecute={handleQuickAskIntentExecute}
        />
        {notice && (
          <p role="status" className="acf-fade-up truncate text-ui-sm text-fg-secondary" data-testid="quick-ask-notice">
            {notice}
          </p>
        )}
        <QuickAskPreview
          answer={answer}
          running={running}
          statusLabel={statusView.label}
          statusTone={statusView.tone}
          statusPulse={statusView.pulse}
          copied={copied}
          expanding={expanding}
          copy={copy}
          onStop={handleStop}
          onCopy={() => void handleCopy()}
          onExpand={() => void handleExpand()}
        />
        <div id="quick-ask-keys" className="qa-keys flex shrink-0 items-center text-ui-xs text-fg-muted">
          <span><Kbd>Enter</Kbd>{copy.send}</span>
          <span><Kbd>⇧↵</Kbd>{copy.newline}</span>
          <span role="status" className={historyIndex >= 0 ? 'text-fg-primary' : undefined}>
            <Kbd>{historyIndex >= 0 ? '↑↓' : '↑'}</Kbd>{copy.history}
            {historyIndex >= 0 && ` ${historyIndex + 1}/${promptHistoryRef.current.length}`}
          </span>
          <span><Kbd>Esc</Kbd>{prompt ? copy.clear : copy.hide}</span>
        </div>
      </div>
    </div>
  );
}
