import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUp, Square } from 'lucide-react';
import { Button, cn } from '../../ui';
import type { LocalProviderView } from '../types';
import { messageRenderT } from '../message-render-texts';
import {
  appendWorkspaceFileMentions,
  hasWorkspaceFileMime,
  readWorkspaceFileDragPayload,
  WORKSPACE_FILE_DND_MIME,
} from '../file-tree-dnd';
import { ftDnd } from '../file-tree-dnd-texts';

export interface WorkbenchComposerProps {
  variant: 'hero' | 'inline';
  value: string;
  onChange(value: string): void;
  /** 普通 Enter 提交；Shift+Enter 换行 */
  onSubmit(): void;
  /** inline 运行中右侧只显示「停止」，对应 Pane 的 onCancel */
  onStop?(): void;
  running: boolean;
  canSubmit: boolean;
  canStop?: boolean;
  disabled?: boolean;
  placeholder: string;
  ariaLabel: string;
  models: readonly LocalProviderView[];
  model: string;
  relayReady: boolean;
  onModelChange(value: string): void;
  selectedPaths?: string[];
  onRemoveFile?(path: string): void;
  usageTotal?: number | null;
  submitLabel?: string;
  submitTestId?: string;
  inputTestId?: string;
  inputRef?: React.Ref<HTMLTextAreaElement>;
  footer?: React.ReactNode;
}

export default function WorkbenchComposer(props: WorkbenchComposerProps): React.JSX.Element {
  const {
    variant,
    value,
    onChange,
    onSubmit,
    onStop,
    running,
    canSubmit,
    canStop,
    disabled,
    placeholder,
    ariaLabel,
    submitLabel,
    submitTestId,
    inputTestId,
    inputRef,
    footer,
    selectedPaths,
  } = props;
  const [dropActive, setDropActive] = useState(false);
  const localTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const setTextareaRef = useCallback((node: HTMLTextAreaElement | null): void => {
    localTextareaRef.current = node;
    if (typeof inputRef === 'function') {
      inputRef(node);
    } else if (inputRef && 'current' in inputRef) {
      (inputRef as React.MutableRefObject<HTMLTextAreaElement | null>).current = node;
    }
  }, [inputRef]);

  useEffect(() => {
    const el = localTextareaRef.current;
    if (!el) return;
    const minHeight = variant === 'hero' ? 76 : 52;
    const maxHeight = variant === 'hero' ? 200 : 180;
    el.style.height = 'auto';
    const nextHeight = Math.min(maxHeight, Math.max(minHeight, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden';
  }, [value, variant]);

  const showStop = variant === 'inline' && running;
  const sendTestId = submitTestId ?? 'wb-send';
  const submitBlocked = !canSubmit || Boolean(disabled);
  const isWorkspaceFileDrag = (event: React.DragEvent<HTMLDivElement>): boolean => (
    hasWorkspaceFileMime(event.dataTransfer.types)
  );
  const handleDragOver = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!isWorkspaceFileDrag(event) || disabled) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropActive(true);
  };
  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!isWorkspaceFileDrag(event)) return;
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setDropActive(false);
  };
  const handleDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!isWorkspaceFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    setDropActive(false);
    if (disabled) return;
    const payload = readWorkspaceFileDragPayload(event.dataTransfer.getData(WORKSPACE_FILE_DND_MIME));
    if (payload === null) return;
    const next = appendWorkspaceFileMentions(value, [payload.path], selectedPaths);
    if (next.changed) onChange(next.text);
  };
  return (
    <div
      className={cn(
        'wb-composer rounded-2xl border border-border-subtle bg-elevated p-3 shadow-sm transition-[border-color,box-shadow] duration-150 focus-within:border-border-strong focus-within:shadow-md',
        `is-${variant}`,
        dropActive && 'border-accent ring-2 ring-accent/20',
      )}
      data-testid="wb-composer-drop"
      data-dnd-active={dropActive ? 'true' : undefined}
      title={ftDnd('fileTree.dnd.dropTitle')}
      onDragEnter={handleDragOver}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <textarea
        ref={setTextareaRef}
        className="wb-composer-input w-full resize-none bg-transparent px-1 py-0.5 text-ui-base leading-relaxed text-fg-primary placeholder:text-fg-subtle focus:outline-none disabled:opacity-50"
        rows={variant === 'hero' ? 3 : 2}
        data-testid={inputTestId}
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return;
          if (event.key !== 'Enter' || event.shiftKey) return;
          event.preventDefault();
          if (!submitBlocked) onSubmit();
        }}
      />
      <div className="wb-composer-actions mt-2 flex min-w-0 items-center gap-2 border-t border-border-subtle/70 pt-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">{footer}</div>
        <div className="flex shrink-0 items-center gap-1.5">
          {showStop ? (
            <Button type="button" variant="danger-subtle" size="sm" data-testid={sendTestId} disabled={!canStop} onClick={() => onStop?.()}>
              <Square className="size-3" />
              <span>{messageRenderT('messageRender.stop')}</span>
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              size="sm"
              data-testid={sendTestId}
              aria-label={submitLabel ?? messageRenderT('messageRender.send')}
              title={submitLabel ?? messageRenderT('messageRender.send')}
              disabled={submitBlocked}
              onClick={onSubmit}
              className="h-8 w-8 rounded-full px-0"
            >
              <ArrowUp className="size-4" />
              <span className="sr-only">{submitLabel ?? messageRenderT('messageRender.send')}</span>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
