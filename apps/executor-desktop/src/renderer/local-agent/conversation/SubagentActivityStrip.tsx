/**
 * M1 对话内子代理活动条：只投影当前会话的真实直接子会话。
 * 不新增 IPC、不读系统时钟、不展示 progress / ETA / 预算等没有真实字段的指标。
 */
import React from 'react';
import { Button } from '../../ui';
import type { SubagentSessionRef } from './subagents';
import {
  SUBAGENT_DIRECTORY_MAX,
  countActiveSubagents,
  isActiveSubagentStatus,
  subagentElapsedMs,
} from './subagents';
import { subagentsDurationText, subagentsStatusText, subagentsT } from './subagents-texts';

export interface SubagentActivityStripProps {
  /** 已由 projectSubagentSessions 严格过滤的真实直接子会话；缺省/空数组不渲染。 */
  subsessions?: readonly SubagentSessionRef[] | null;
  busy?: boolean;
  bridgeReady?: boolean;
  onOpen?: (id: string) => void;
  onCancel?: (id: string) => void;
}

export function SubagentActivityStrip({
  subsessions,
  busy = false,
  bridgeReady = true,
  onOpen,
  onCancel,
}: SubagentActivityStripProps): React.JSX.Element | null {
  const items = Array.isArray(subsessions)
    ? subsessions
      .filter((item) => item && typeof item.id === 'string' && Boolean(item.id))
      .slice(0, SUBAGENT_DIRECTORY_MAX)
    : [];
  if (items.length === 0) return null;

  const activeCount = countActiveSubagents(items);
  const cancelDisabled = busy || !bridgeReady;
  const cancelReason = busy
    ? subagentsT('subagent.directory.cancelBusy')
    : !bridgeReady
      ? subagentsT('subagent.directory.cancelNoBridge')
      : null;

  return (
    <section
      className="wb-subagent-activity shrink-0 border-b border-border-subtle bg-subtle/25 px-5 py-1.5"
      data-testid="wb-subagent-activity"
      role="region"
      aria-label={subagentsT('subagent.activity.aria')}
    >
      <div
        className="flex items-center gap-2 text-ui-xs text-fg-secondary"
        data-testid="wb-subagent-activity-count"
        role="status"
        aria-live="polite"
      >
        {subagentsT('subagent.activity.count', items.length, activeCount)}
      </div>
      <ul
        className="mt-1 space-y-1"
        data-testid="wb-subagent-activity-list"
        role="list"
        aria-label={subagentsT('subagent.activity.aria')}
      >
        {items.map((item) => {
          const title = item.title || item.goal || subagentsT('subagent.directory.untitled');
          const active = isActiveSubagentStatus(item.status);
          const disabled = !active || cancelDisabled || !onCancel;
          const reason = !active
            ? subagentsT('subagent.directory.cancelTerminal')
            : cancelReason;
          return (
            <li
              key={item.id}
              className="flex items-center gap-2 rounded-md border border-border-subtle bg-elevated/60 px-2 py-1"
              data-testid="wb-subagent-activity-item"
              data-subagent-id={item.id}
              role="listitem"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-fg-primary" title={title}>{title}</span>
                <span className="block truncate text-ui-xs text-fg-muted" data-testid="wb-subagent-activity-meta">
                  {subagentsStatusText(item.status)}
                  {' · '}
                  {subagentsDurationText(subagentElapsedMs(item))}
                </span>
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-testid="wb-subagent-activity-open"
                aria-label={subagentsT('subagent.directory.openAria', title)}
                disabled={!onOpen}
                onClick={() => onOpen?.(item.id)}
              >
                {subagentsT('subagent.directory.open')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-testid="wb-subagent-activity-cancel"
                aria-label={subagentsT('subagent.directory.cancelAria', title)}
                title={reason ?? undefined}
                disabled={disabled}
                onClick={() => { if (!disabled) onCancel?.(item.id); }}
              >
                {subagentsT('subagent.directory.cancel')}
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default SubagentActivityStrip;
