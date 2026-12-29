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
  /** R16：未连接时锁定发送入口（不渲染假发送按钮）；缺省 true 保持旧行为。 */
  connected?: boolean;
  /** R16：已送达服务端、等待会话回执确认的队列项（仅显示态，仍保留在队列）。 */
  awaitingConfirmIds?: readonly string[];
  /** 返回 false 或抛错视为保存失败：保留编辑态，用户可重试或 Esc 取消。 */
  onEdit: (itemId: string, text: string) => void | boolean;
  /** 删除最后一项或清空后把键盘焦点交回对话。 */
  onEmpty?: () => void;
}

const actionButtonClass = 'inline-flex min-h-[28px] min-w-[28px] shrink-0 cursor-pointer items-center justify-center rounded-md px-2 text-ui-sm font-medium text-fg-secondary transition-colors hover:bg-menu-hover hover:text-fg-primary disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring';
const destructiveClass = `${actionButtonClass} enabled:hover:bg-danger-soft enabled:hover:text-danger`;

function r16QueueText(zh: string, en: string): string {
  return typeof navigator !== 'undefined' && /^en/i.test(navigator.language || '') ? en : zh;
}

interface QueueItemRowProps {
  item: QueuedMessage;
  index: number;
  total: number;
  editing: boolean;
  editText: string;
  isSending: boolean;
  reorderLocked: boolean;
  confirmClear: boolean;
  /** R16：未连接锁定发送。 */
  connected: boolean;
  /** R16：已送达待确认（仅显示态）。 */
  awaitingConfirm: boolean;
  onEditTextChange: (value: string) => void;
  onStartEdit: (item: QueuedMessage) => void;
  onSaveEdit: (item: QueuedMessage) => void;
  onCancelEdit: (itemId: string) => void;
  onSend: (itemId: string) => void;
  onMove: ((itemId: string, delta: -1 | 1) => void) | undefined;
  onRemoveItem: (itemId: string, index: number) => void;
  setEditButtonRef: (itemId: string, node: HTMLButtonElement | null) => void;
}

function renderQueueItemRow({
  item,
  index,
  total,
  editing,
  editText,
  isSending,
  reorderLocked,
  confirmClear,
  connected,
  awaitingConfirm,
  onEditTextChange,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  onSend,
  onMove,
  onRemoveItem,
  setEditButtonRef,
}: QueueItemRowProps): React.JSX.Element {
  const isHead = index === 0;
  const sendDisabled = reorderLocked || confirmClear || !isHead || !connected || awaitingConfirm;
  const sendLabel = isHead
    ? messageQueueT('messageQueue.sendAria', item.text)
    : messageQueueT('messageQueue.sendBlockedOrder');
  return (
    <li
      key={item.id}
      className="wb-queue-item min-w-0 px-2 py-1"
      data-testid="wb-queue-item"
      data-item-id={item.id}
    >
      {editing ? (
        <div className="space-y-1.5" onFocus={(event) => {
          // 编辑态高于原单行，末项用 textarea 自带聚焦只会露出上半行。
          event.currentTarget.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        }}>
          <textarea
            className="block w-full resize-none rounded-md border border-border-default bg-surface px-2 py-1 text-ui-sm leading-normal text-fg-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            data-testid="wb-queue-edit-input"
            aria-label={messageQueueT('messageQueue.editInputAria')}
            rows={2}
            autoFocus
            value={editText}
            onChange={(event) => onEditTextChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return;
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                onCancelEdit(item.id);
                return;
              }
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                event.stopPropagation();
                onSaveEdit(item);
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
              onClick={() => onSaveEdit(item)}
            >
              {messageQueueT('messageQueue.editSave')}
            </button>
            <button
              type="button"
              className={actionButtonClass}
              data-testid="wb-queue-edit-cancel"
              aria-label={messageQueueT('messageQueue.editCancel')}
              onClick={() => onCancelEdit(item.id)}
            >
              {messageQueueT('messageQueue.editCancel')}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-start gap-x-1 gap-y-0.5">
          <details className="group/preview min-w-0 flex-1 basis-[150px] open:basis-full">
            <summary
              className="flex min-h-[28px] cursor-pointer items-center gap-1.5 rounded-sm px-1 text-ui-sm hover:bg-menu-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              data-testid="wb-queue-preview"
              title={item.text}
            >
              {total > 1 ? <span className="shrink-0 tabular-nums text-fg-subtle">{index + 1}.</span> : null}
              <span className="min-w-0 flex-1 truncate text-fg-primary group-open/preview:hidden">{item.text}</span>
              <span className="shrink-0 text-ui-xs text-fg-muted group-open/preview:hidden">{messageQueueT('messageQueue.expand')}</span>
              <span className="hidden text-fg-muted group-open/preview:inline">{messageQueueT('messageQueue.collapse')}</span>
            </summary>
            <p
              className="mt-1 max-h-[min(6lh,14vh)] overflow-y-auto whitespace-pre-wrap text-ui-sm text-fg-primary [overflow-wrap:anywhere]"
              data-testid="wb-queue-full-text"
              tabIndex={0}
            >{item.text}</p>
          </details>
          {item.injectedMessages && item.injectedMessages.length > 0 ? (
            <span
              className="mt-1.5 shrink-0 rounded-md bg-subtle px-1.5 py-0.5 text-ui-xs text-fg-muted"
              data-testid="wb-queue-injected"
              title={messageQueueT('messageQueue.injected', item.injectedMessages.length)}
            >
              {messageQueueT('messageQueue.files', item.injectedMessages.length)}
            </span>
          ) : null}
          {isSending ? (
            <span className="shrink-0 text-ui-xs text-info" role="status" data-testid="wb-queue-sending">
              {messageQueueT('messageQueue.sending')}
            </span>
          ) : null}
          {awaitingConfirm ? (
            <span
              className="shrink-0 text-ui-xs text-success"
              role="status"
              data-testid="wb-queue-delivered"
            >
              {r16QueueText('已送达 · 待确认', 'Delivered · awaiting confirmation')}
            </span>
          ) : null}
          <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1">
            {total > 1 ? (
              <>
                <button
                  type="button"
                  className={actionButtonClass}
                  data-testid="wb-queue-up"
                  aria-label={messageQueueT('messageQueue.upAria', index + 1, item.text)}
                  title={messageQueueT(reorderLocked ? 'messageQueue.reorderBlocked' : 'messageQueue.up')}
                  disabled={reorderLocked || index === 0}
                  onClick={() => onMove?.(item.id, -1)}
                >
                  <span aria-hidden="true">↑</span>
                </button>
                <button
                  type="button"
                  className={actionButtonClass}
                  data-testid="wb-queue-down"
                  aria-label={messageQueueT('messageQueue.downAria', index + 1, item.text)}
                  title={messageQueueT(reorderLocked ? 'messageQueue.reorderBlocked' : 'messageQueue.down')}
                  disabled={reorderLocked || index === total - 1}
                  onClick={() => onMove?.(item.id, 1)}
                >
                  <span aria-hidden="true">↓</span>
                </button>
              </>
            ) : null}
            {connected ? (
              <button
                type="button"
                className={`${actionButtonClass} enabled:bg-accent-soft enabled:text-accent`}
                data-testid="wb-queue-send"
                aria-label={sendLabel}
                title={isHead ? undefined : messageQueueT('messageQueue.sendBlockedOrder')}
                disabled={sendDisabled}
                onClick={() => onSend(item.id)}
              >
                {messageQueueT('messageQueue.sendNow')}
              </button>
            ) : (
              <span
                className="inline-flex min-h-[24px] shrink-0 items-center rounded-md border border-border-subtle px-2 text-ui-xs text-fg-muted"
                data-testid="wb-queue-locked"
                title={r16QueueText('未连接中台/本地执行桥，发送已锁定', 'Not connected: sending is locked')}
              >
                {r16QueueText('未连接 · 已锁定', 'Offline · locked')}
              </span>
            )}
            <button
              ref={(node) => setEditButtonRef(item.id, node)}
              type="button"
              className={actionButtonClass}
              data-testid="wb-queue-edit"
              disabled={reorderLocked}
              aria-label={messageQueueT('messageQueue.editAria', item.text)}
              onClick={() => onStartEdit(item)}
            >
              {messageQueueT('messageQueue.edit')}
            </button>
            <button
              type="button"
              className={destructiveClass}
              data-testid="wb-queue-remove"
              disabled={reorderLocked || confirmClear}
              aria-label={messageQueueT('messageQueue.removeAria', item.text)}
              onClick={() => onRemoveItem(item.id, index)}
            >
              {messageQueueT('messageQueue.remove')}
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

export function MessageQueuePanel({
  items,
  active = false,
  busy = false,
  sendingId = null,
  error = null,
  notice = null,
  paused = false,
  connected = true,
  awaitingConfirmIds,
  onEdit,
  onRemove,
  onClear,
  onSend,
  onMove,
  onTogglePause,
  onEmpty,
}: MessageQueuePanelProps): React.JSX.Element | null {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const clearRef = useRef<HTMLButtonElement>(null);
  const editButtonRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const list = Array.isArray(items) ? items : [];
  const offline = connected === false;
  const awaitingSet = new Set(Array.isArray(awaitingConfirmIds) ? awaitingConfirmIds : []);

  if (list.length === 0) return null;

  const editingQueue = list.some((item) => item.id === editingId);
  const reorderLocked = busy || sendingId !== null || editingQueue;
  const modeHint = editingQueue ? messageQueueT('messageQueue.editPaused')
    : paused ? messageQueueT('messageQueue.pausedModeHint')
      : active ? messageQueueT('messageQueue.autoHint') : messageQueueT('messageQueue.manualHint');
  const cancelClear = (): void => {
    setConfirmClear(false);
    requestAnimationFrame(() => clearRef.current?.focus());
  };

  /** R30：退出编辑后等重渲染挂回「编辑」按钮，再延迟把焦点还回去（Esc / 保存都走这里）。 */
  const focusEditButtonLater = (itemId: string): void => {
    const run = (): void => { editButtonRefs.current.get(itemId)?.focus(); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 0);
  };

  const startEdit = (item: QueuedMessage): void => {
    // 当前轮可能在编辑中完成。进入编辑时同步暂停，保存或取消后也不擅自恢复发送。
    if (reorderLocked) return;
    if (!paused) onTogglePause?.();
    setConfirmClear(false);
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
      className="wb-message-queue flex max-h-[clamp(122px,29vh,266px)] w-full flex-col rounded-xl border border-border-subtle bg-subtle/50 px-2 py-1 text-ui-xs"
      data-testid="wb-message-queue"
      role="region"
      aria-label={messageQueueT('messageQueue.aria')}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && confirmClear) {
          event.preventDefault();
          event.stopPropagation();
          cancelClear();
        }
      }}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-1">
        <button
          type="button"
          className={`${actionButtonClass} gap-1.5 font-semibold`}
          data-testid="wb-queue-toggle"
          aria-label={messageQueueT(collapsed ? 'messageQueue.expandQueue' : 'messageQueue.collapseQueue')}
          aria-expanded={!collapsed}
          disabled={editingQueue}
          onClick={() => { setConfirmClear(false); setCollapsed(!collapsed); }}
        >
          <span aria-hidden="true" className={`size-2 border-e-[1.5px] border-b-[1.5px] border-current ${collapsed ? '-rotate-45' : 'rotate-45 -translate-y-px'}`} />
          <span className="tabular-nums text-fg-primary" data-testid="wb-queue-count">{messageQueueT('messageQueue.count', list.length)}</span>
        </button>
        <span className="min-w-0 flex-1 truncate px-1 text-fg-muted" role="status" title={paused ? messageQueueT('messageQueue.pausedHint') : modeHint}
          data-testid={paused ? 'wb-queue-paused-hint' : undefined}>
          <span data-testid="wb-queue-mode-hint">{modeHint}</span>
        </span>
        {offline ? (
          <span
            className="shrink-0 text-ui-xs text-warning"
            role="status"
            data-testid="wb-queue-offline"
            title={r16QueueText('未连接中台/本地执行桥，发送入口已锁定', 'Not connected: sending is locked')}
          >
            {r16QueueText('未连接 · 发送已锁定', 'Offline · sending locked')}
          </span>
        ) : null}
        <button
          type="button"
          className={`${actionButtonClass} aria-pressed:bg-accent-soft aria-pressed:text-accent`}
          data-testid="wb-queue-pause-toggle"
          aria-pressed={paused}
          aria-label={paused ? messageQueueT('messageQueue.resume') : messageQueueT('messageQueue.pause')}
          disabled={sendingId !== null || editingQueue || confirmClear}
          onClick={() => onTogglePause?.()}
        >
          {paused ? messageQueueT('messageQueue.resume') : messageQueueT('messageQueue.pause')}
        </button>
        {confirmClear ? (
          <div className="flex items-center gap-1">
            <button type="button" className={actionButtonClass} data-testid="wb-queue-clear-cancel" autoFocus onClick={cancelClear}>
              {messageQueueT('messageQueue.editCancel')}
            </button>
            <button type="button" className={`${destructiveClass} bg-danger-soft text-danger`} disabled={reorderLocked}
              data-testid="wb-queue-clear-confirm" onClick={() => { onClear(); onEmpty?.(); }}>
              {messageQueueT('messageQueue.clearConfirm', list.length)}
            </button>
          </div>
        ) : (
          <button type="button" className={destructiveClass} ref={clearRef} data-testid="wb-queue-clear"
            disabled={reorderLocked} onClick={() => setConfirmClear(true)}>
            {messageQueueT('messageQueue.clear')}
          </button>
        )}
      </div>

      <div className="min-h-0 overflow-y-auto overscroll-contain [scroll-padding-block:4px]">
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
            className="mb-1.5 flex items-center gap-2 rounded-md border border-danger/30 bg-danger-soft/40 px-2 py-1 text-ui-xs text-danger"
            role="alert"
            data-testid="wb-queue-error"
          >
            <span
              className="min-w-0 flex-1 truncate"
              title={messageQueueT('messageQueue.error', error)}
              data-testid="wb-queue-error-reason"
            >{messageQueueT('messageQueue.error', error)}</span>
            {offline ? (
              <span
                className="inline-flex min-h-[24px] shrink-0 items-center text-ui-xs text-fg-muted"
                data-testid="wb-queue-retry-locked"
              >
                {r16QueueText('未连接，暂不能重试', 'Offline, cannot retry')}
              </span>
            ) : (
              <button
                type="button"
                className={`${actionButtonClass} min-h-[24px] min-w-[24px]`}
                data-testid="wb-queue-retry"
                aria-label={messageQueueT('messageQueue.retry')}
                disabled={reorderLocked || confirmClear}
                onClick={() => onSend(list[0].id)}
              >
                {messageQueueT('messageQueue.retry')}
              </button>
            )}
          </div>
        ) : null}

        <ol className="divide-y divide-border-subtle rounded-lg bg-panel" hidden={collapsed}>
          {list.map((item, index) => renderQueueItemRow({
            item,
            index,
            total: list.length,
            editing: editingId === item.id,
            editText,
            isSending: sendingId === item.id,
            reorderLocked,
            confirmClear,
            connected: !offline,
            awaitingConfirm: awaitingSet.has(item.id),
            onEditTextChange: setEditText,
            onStartEdit: startEdit,
            onSaveEdit: saveEdit,
            onCancelEdit: cancelEdit,
            onSend,
            onMove,
            onRemoveItem: (itemId, itemIndex) => {
              onRemove(itemId);
              const next = list[itemIndex + 1] ?? list[itemIndex - 1];
              if (next) focusEditButtonLater(next.id);
              else onEmpty?.();
            },
            setEditButtonRef: (itemId, node) => {
              if (node) editButtonRefs.current.set(itemId, node);
              else editButtonRefs.current.delete(itemId);
            },
          }))}
        </ol>
      </div>
    </section>
  );
}

export default MessageQueuePanel;
