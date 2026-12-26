/**
 * D13 对话消息队列面板：仅当当前会话队列非空时由 ConversationPane 渲染。
 * 编辑 / 删除 / 清空是纯本地操作；「立即发送」只允许队首（保持顺序），
 * 由 controller 调既有 api.sendMessage，成功后由 controller 出队。
 */
import React, { useRef, useState } from 'react';
import type { ConversationMessageQueue, QueuedMessage } from '../conversation/message-queue';
import { messageQueueT } from '../message-queue-texts';

export interface MessageQueuePanelProps extends Omit<ConversationMessageQueue, 'onEdit'> {
  /** 当前会话是否处于活跃态（只影响提示文案）。 */
  active?: boolean;
  /** 控制器 busy（其它操作在途）时禁用发送。 */
  busy?: boolean;
  /** 返回 false 或抛错视为保存失败：保留编辑态，用户可重试或 Esc 取消。 */
  onEdit: (itemId: string, text: string) => void | boolean;
}

const actionButtonClass = 'inline-flex h-6 shrink-0 cursor-pointer items-center rounded-md border border-border-subtle bg-menu px-2 text-ui-xs font-medium text-fg-secondary transition-colors hover:bg-menu-hover hover:text-fg-primary disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring';

export function MessageQueuePanel({
  items,
  active = false,
  busy = false,
  sendingId = null,
  error = null,
  notice = null,
  paused = false,
  onEdit,
  onRemove,
  onClear,
  onSend,
  onMove,
  onTogglePause,
}: MessageQueuePanelProps): React.JSX.Element | null {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const editButtonRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const list = Array.isArray(items) ? items : [];

  if (list.length === 0) return null;

  const reorderLocked = busy || sendingId !== null;

  /** R30：退出编辑后等重渲染挂回「编辑」按钮，再延迟把焦点还回去（Esc / 保存都走这里）。 */
  const focusEditButtonLater = (itemId: string): void => {
    const run = (): void => { editButtonRefs.current.get(itemId)?.focus(); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 0);
  };

  const startEdit = (item: QueuedMessage): void => {
    setEditingId(item.id);
    setEditText(item.text);
  };
  const cancelEdit = (itemId: string): void => {
    setEditingId(null);
    setEditText('');
    focusEditButtonLater(itemId);
  };
  const saveEdit = (item: QueuedMessage): void => {
    const text = editText.trim();
    if (!text) return;
    let outcome: void | boolean;
    try {
      outcome = onEdit(item.id, text);
    } catch {
      return;
    }
    if (outcome === false) return;
    setEditingId(null);
    setEditText('');
    focusEditButtonLater(item.id);
  };

  return (
    <section
      className="wb-message-queue w-full rounded-xl border border-border-subtle bg-elevated px-3 py-2 text-ui-xs shadow-2xs"
      data-testid="wb-message-queue"
      role="region"
      aria-label={messageQueueT('messageQueue.aria')}
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        <strong className="font-semibold text-fg-primary">{messageQueueT('messageQueue.title')}</strong>
        <span
          className="rounded-full bg-accent-soft px-2 py-0.5 font-medium tabular-nums text-accent"
          data-testid="wb-queue-count"
        >
          {messageQueueT('messageQueue.count', list.length)}
        </span>
        <span className="min-w-0 flex-1 truncate text-fg-muted" data-testid="wb-queue-mode-hint">
          {paused
            ? messageQueueT('messageQueue.pausedModeHint')
            : active ? messageQueueT('messageQueue.autoHint') : messageQueueT('messageQueue.manualHint')}
        </span>
        <button
          type="button"
          className={actionButtonClass}
          data-testid="wb-queue-pause-toggle"
          aria-pressed={paused}
          aria-label={paused ? messageQueueT('messageQueue.resume') : messageQueueT('messageQueue.pause')}
          disabled={sendingId !== null}
          onClick={() => onTogglePause?.()}
        >
          {paused ? messageQueueT('messageQueue.resume') : messageQueueT('messageQueue.pause')}
        </button>
        <button
          type="button"
          className={actionButtonClass}
          data-testid="wb-queue-clear"
          aria-label={messageQueueT('messageQueue.clear')}
          onClick={onClear}
        >
          {messageQueueT('messageQueue.clear')}
        </button>
      </div>

      {paused ? (
        <p
          className="mb-1.5 rounded-md border border-border-subtle bg-subtle px-2 py-1 text-ui-xs text-fg-secondary"
          role="status"
          data-testid="wb-queue-paused-hint"
        >
          {messageQueueT('messageQueue.pausedHint')}
        </p>
      ) : null}

      {notice ? (
        <p
          className="mb-1.5 rounded-md border border-warning/30 bg-warning-soft/40 px-2 py-1 text-ui-xs text-warning"
          role="status"
          data-testid="wb-queue-notice"
        >
          {notice}
        </p>
      ) : null}

      {error ? (
        <div
          className="mb-1.5 flex flex-wrap items-center gap-2 rounded-md border border-danger/30 bg-danger-soft/40 px-2 py-1 text-ui-xs text-danger"
          role="alert"
          data-testid="wb-queue-error"
        >
          <span className="min-w-0 flex-1 break-words">{messageQueueT('messageQueue.error', error)}</span>
          <button
            type="button"
            className={actionButtonClass}
            data-testid="wb-queue-retry"
            aria-label={messageQueueT('messageQueue.retry')}
            onClick={() => onSend(list[0].id)}
          >
            {messageQueueT('messageQueue.retry')}
          </button>
        </div>
      ) : null}

      <ol className="space-y-1.5">
        {list.map((item, index) => {
          const editing = editingId === item.id;
          const isHead = index === 0;
          const isSending = sendingId === item.id;
          const sendDisabled = busy || sendingId !== null || !isHead;
          const sendLabel = isHead
            ? messageQueueT('messageQueue.sendAria', item.text)
            : messageQueueT('messageQueue.sendBlockedOrder');
          return (
            <li
              key={item.id}
              className="wb-queue-item rounded-lg border border-border-subtle bg-surface px-2.5 py-1.5"
              data-testid="wb-queue-item"
              data-item-id={item.id}
            >
              {editing ? (
                <div className="space-y-1.5">
                  <textarea
                    className="w-full resize-none rounded-md border border-border-default bg-surface px-2 py-1 text-ui-xs leading-relaxed text-fg-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                    data-testid="wb-queue-edit-input"
                    aria-label={messageQueueT('messageQueue.editInputAria')}
                    rows={2}
                    autoFocus
                    value={editText}
                    onChange={(event) => setEditText(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        event.stopPropagation();
                        cancelEdit(item.id);
                        return;
                      }
                      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                        event.preventDefault();
                        event.stopPropagation();
                        saveEdit(item);
                      }
                    }}
                  />
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    <span className="mr-auto text-fg-muted">{messageQueueT('messageQueue.editHint')}</span>
                    <button
                      type="button"
                      className={actionButtonClass}
                      data-testid="wb-queue-edit-save"
                      aria-label={messageQueueT('messageQueue.editSave')}
                      disabled={!editText.trim()}
                      onClick={() => saveEdit(item)}
                    >
                      {messageQueueT('messageQueue.editSave')}
                    </button>
                    <button
                      type="button"
                      className={actionButtonClass}
                      data-testid="wb-queue-edit-cancel"
                      aria-label={messageQueueT('messageQueue.editCancel')}
                      onClick={() => cancelEdit(item.id)}
                    >
                      {messageQueueT('messageQueue.editCancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-start gap-2">
                  <details className="group/preview min-w-32 flex-1">
                    <summary
                      className="flex h-6 cursor-pointer items-center gap-1.5 rounded-sm text-ui-sm hover:bg-menu-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                      data-testid="wb-queue-preview"
                      title={item.text}
                    >
                      {list.length > 1 ? <span className="shrink-0 tabular-nums text-fg-subtle">{index + 1}.</span> : null}
                      <span className="min-w-0 flex-1 truncate text-fg-primary group-open/preview:hidden">{item.text}</span>
                      <span className="shrink-0 text-fg-muted group-open/preview:hidden">{messageQueueT('messageQueue.expand')}</span>
                      <span className="hidden text-fg-muted group-open/preview:inline">{messageQueueT('messageQueue.collapse')}</span>
                    </summary>
                    <p
                      className="mt-1 max-h-[6lh] overflow-y-auto whitespace-pre-wrap break-words text-ui-sm text-fg-primary"
                      data-testid="wb-queue-full-text"
                      tabIndex={0}
                    >{item.text}</p>
                  </details>
                  {item.injectedMessages && item.injectedMessages.length > 0 ? (
                    <span
                      className="shrink-0 rounded-md bg-subtle px-1.5 py-0.5 text-ui-xs text-fg-muted"
                      data-testid="wb-queue-injected"
                    >
                      {messageQueueT('messageQueue.injected', item.injectedMessages.length)}
                    </span>
                  ) : null}
                  {isSending ? (
                    <span className="shrink-0 text-ui-xs text-info" role="status" data-testid="wb-queue-sending">
                      {messageQueueT('messageQueue.sending')}
                    </span>
                  ) : null}
                  <div className="ml-auto flex shrink-0 items-center gap-1">
                    {list.length > 1 ? (
                      <>
                        <button
                          type="button"
                          className={actionButtonClass}
                          data-testid="wb-queue-up"
                          aria-label={messageQueueT('messageQueue.upAria', index + 1, item.text)}
                          title={reorderLocked ? messageQueueT('messageQueue.reorderBlocked') : undefined}
                          disabled={reorderLocked || index === 0}
                          onClick={() => onMove?.(item.id, -1)}
                        >
                          {messageQueueT('messageQueue.up')}
                        </button>
                        <button
                          type="button"
                          className={actionButtonClass}
                          data-testid="wb-queue-down"
                          aria-label={messageQueueT('messageQueue.downAria', index + 1, item.text)}
                          title={reorderLocked ? messageQueueT('messageQueue.reorderBlocked') : undefined}
                          disabled={reorderLocked || index === list.length - 1}
                          onClick={() => onMove?.(item.id, 1)}
                        >
                          {messageQueueT('messageQueue.down')}
                        </button>
                      </>
                    ) : null}
                    <button
                      type="button"
                      className={actionButtonClass}
                      data-testid="wb-queue-send"
                      aria-label={sendLabel}
                      title={isHead ? undefined : messageQueueT('messageQueue.sendBlockedOrder')}
                      disabled={sendDisabled}
                      onClick={() => onSend(item.id)}
                    >
                      {messageQueueT('messageQueue.sendNow')}
                    </button>
                    <button
                      ref={(node) => {
                        if (node) editButtonRefs.current.set(item.id, node);
                        else editButtonRefs.current.delete(item.id);
                      }}
                      type="button"
                      className={actionButtonClass}
                      data-testid="wb-queue-edit"
                      aria-label={messageQueueT('messageQueue.editAria', item.text)}
                      onClick={() => startEdit(item)}
                    >
                      {messageQueueT('messageQueue.edit')}
                    </button>
                    <button
                      type="button"
                      className={actionButtonClass}
                      data-testid="wb-queue-remove"
                      aria-label={messageQueueT('messageQueue.removeAria', item.text)}
                      onClick={() => onRemove(item.id)}
                    >
                      {messageQueueT('messageQueue.remove')}
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export default MessageQueuePanel;
