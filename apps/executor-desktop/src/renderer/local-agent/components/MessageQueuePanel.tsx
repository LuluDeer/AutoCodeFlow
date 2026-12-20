/**
 * D13 对话消息队列面板：仅当当前会话队列非空时由 ConversationPane 渲染。
 * 编辑 / 删除 / 清空是纯本地操作；「立即发送」只允许队首（保持顺序），
 * 由 controller 调既有 api.sendMessage，成功后由 controller 出队。
 */
import React, { useState } from 'react';
import type { ConversationMessageQueue, QueuedMessage } from '../conversation/message-queue';
import { messageQueueT } from '../message-queue-texts';

export interface MessageQueuePanelProps extends ConversationMessageQueue {
  /** 当前会话是否处于活跃态（只影响提示文案）。 */
  active?: boolean;
  /** 控制器 busy（其它操作在途）时禁用发送。 */
  busy?: boolean;
}

const actionButtonClass = 'inline-flex h-6 shrink-0 cursor-pointer items-center rounded-md border border-border-subtle bg-menu px-2 text-ui-xs font-medium text-fg-secondary transition-colors hover:bg-menu-hover hover:text-fg-primary disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring';

export function MessageQueuePanel({
  items,
  active = false,
  busy = false,
  sendingId = null,
  error = null,
  notice = null,
  onEdit,
  onRemove,
  onClear,
  onSend,
}: MessageQueuePanelProps): React.JSX.Element | null {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const list = Array.isArray(items) ? items : [];

  if (list.length === 0) return null;

  const startEdit = (item: QueuedMessage): void => {
    setEditingId(item.id);
    setEditText(item.text);
  };
  const cancelEdit = (): void => {
    setEditingId(null);
    setEditText('');
  };
  const saveEdit = (item: QueuedMessage): void => {
    const text = editText.trim();
    if (!text) return;
    onEdit(item.id, text);
    cancelEdit();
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
          {active ? messageQueueT('messageQueue.autoHint') : messageQueueT('messageQueue.manualHint')}
        </span>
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
                        cancelEdit();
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
                      onClick={cancelEdit}
                    >
                      {messageQueueT('messageQueue.editCancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-start gap-2">
                  <div className="flex min-w-0 flex-1 items-start gap-1.5">
                    <span className="shrink-0 pt-0.5 tabular-nums text-fg-subtle">{index + 1}.</span>
                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-fg-primary">{item.text}</span>
                  </div>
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
                  <div className="flex shrink-0 items-center gap-1">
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
