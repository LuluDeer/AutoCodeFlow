import React, { useState } from 'react';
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
        'wb-composer rounded-2xl border border-border-default bg-elevated px-3 py-2.5 shadow-xs transition-[border-color,box-shadow] duration-150 has-[textarea:focus]:border-focus-ring has-[textarea:focus]:ring-2 has-[textarea:focus]:ring-focus-ring/15',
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
      {/* Electron 的原生内容尺寸跟随分栏、字号和窗口宽度重排，不只在文本改变时更新。 */}
      <textarea
        ref={inputRef}
        className={cn(
          'wb-composer-input block field-sizing-content w-full resize-none overflow-y-auto bg-transparent px-1.5 py-1 text-ui-base leading-relaxed text-fg-primary placeholder:text-fg-subtle focus:outline-none focus-visible:shadow-none disabled:opacity-50',
          variant === 'hero' ? 'min-h-[clamp(58px,10vh,84px)] max-h-[clamp(104px,24vh,200px)]' : 'min-h-[52px] max-h-[180px]',
        )}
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
      <div className="wb-composer-actions mt-1.5 flex min-w-0 items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 [&>button]:min-w-0">{footer}</div>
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
              className="size-[32px] rounded-full px-0 [&_svg]:size-4.5"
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
