/**
 * C4 待发送面板：展示当前会话的离线发送队列（只读列表 + 手动重试 / 删除）。
 *
 *  - 队列为空 → 返回 null（不占位）；
 *  - 每条：正文截断摘要（完整正文在 title）、入队时间、「待发送」徽标、「重试」「删除」；
 *  - 顶部：「待发送 N」计数 + 「全部重试」+ hook 的 notice（role=status）；
 *  - 纯展示：不 import api / electron，所有动作由调用方（useEmployeeOutbox）注入。
 */
import React from 'react';
import { formatLocaleDateTime } from '../i18n';
import { Badge, Button } from '../ui';
import { OUTBOX_TTL_MS, outboxSummary, type OutboxItem } from './employee-outbox';

export interface OutboxPanelProps {
  items: readonly OutboxItem[];
  /** hook 的 sending：发送中禁用重试类按钮。 */
  sending?: boolean;
  /** hook 的 notice（中文提示）。 */
  notice?: string | null;
  onRetryItem: (id: string) => void;
  onRemoveItem: (id: string) => void;
  onRetryAll: () => void;
}

const OUTBOX_TTL_HOURS = Math.round(OUTBOX_TTL_MS / 3_600_000);

function outboxTimeText(createdAt: number): string {
  if (!Number.isFinite(createdAt)) return '';
  return formatLocaleDateTime(createdAt, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function outboxIsoTime(createdAt: number): string | undefined {
  const date = new Date(createdAt);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

export function OutboxPanel({
  items,
  sending = false,
  notice = null,
  onRetryItem,
  onRemoveItem,
  onRetryAll,
}: OutboxPanelProps): React.JSX.Element | null {
  if (items.length === 0) return null;

  return (
    <section
      data-testid="employee-outbox-panel"
      aria-label="待发送消息"
      className="rounded-lg border border-warning/30 bg-warning-soft/30 px-3 py-2"
    >
      <div className="flex items-center gap-2">
        <Badge tone="warning" data-testid="employee-outbox-count">
          待发送 {items.length}
        </Badge>
        <span className="min-w-0 flex-1 text-ui-xs text-fg-secondary">
          断网或发送失败的消息会保存在本机，恢复在线后按入队顺序自动补发；超过 {OUTBOX_TTL_HOURS} 小时未发送的条目会自动清理。
        </span>
        <Button
          type="button"
          variant="secondary"
          size="xs"
          disabled={sending}
          onClick={onRetryAll}
          data-testid="employee-outbox-retry-all"
        >
          {sending ? '发送中…' : '全部重试'}
        </Button>
      </div>
      {notice ? (
        <p role="status" data-testid="employee-outbox-notice" className="mt-1.5 text-ui-xs text-fg-primary">
          {notice}
        </p>
      ) : null}
      <ul data-testid="employee-outbox-list" className="mt-2 space-y-1.5">
        {items.map((item) => (
          <li
            key={item.id}
            data-testid="employee-outbox-item"
            data-outbox-id={item.id}
            className="flex items-start gap-2 rounded-md border border-border-subtle bg-surface px-2 py-1.5"
          >
            <div className="min-w-0 flex-1">
              <p
                data-testid="employee-outbox-text"
                title={item.text}
                className="truncate text-ui-xs text-fg-primary"
              >
                {outboxSummary(item.text)}
              </p>
              <div className="mt-0.5 flex items-center gap-1.5 text-ui-xs text-fg-subtle">
                <Badge tone="warning" data-testid="employee-outbox-badge">
                  待发送
                </Badge>
                <time data-testid="employee-outbox-time" dateTime={outboxIsoTime(item.createdAt)}>
                  {outboxTimeText(item.createdAt)}
                </time>
              </div>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={sending}
              onClick={() => onRetryItem(item.id)}
              aria-label="重试这条待发送消息"
              data-testid="employee-outbox-retry"
            >
              重试
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={sending}
              onClick={() => onRemoveItem(item.id)}
              aria-label="删除这条待发送消息"
              data-testid="employee-outbox-remove"
            >
              删除
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
