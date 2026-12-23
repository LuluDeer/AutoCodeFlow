/**
 * R17 Inspector「子会话」目录：只展示真实子会话，打开 / 取消复用 Inspector props 回调。
 * 不造进度、百分比、ETA、agent 数；时长只由 createdAt / updatedAt 派生。
 */
import React from 'react';
import { Button } from '../../ui';
import type { LocalStep } from '../types';
import {
  isActiveSubagentStatus,
  subagentElapsedMs,
  subagentOriginStepLabel,
  type SubagentSessionRef,
} from '../conversation/subagents';
import {
  subagentsDurationText,
  subagentsStatusText,
  subagentsT,
} from '../conversation/subagents-texts';

export interface InspectorSubagentsContentProps {
  subsessions: readonly SubagentSessionRef[] | null | undefined;
  /** 父会话真实步骤；用于把 originStepId 解析成「来自第 N 步」，缺字段时不渲染标签。 */
  steps?: readonly LocalStep[];
  busy?: boolean;
  bridgeReady?: boolean;
  onOpen: (id: string) => void;
  onCancel: (id: string) => void;
}

export function InspectorSubagentsContent({
  subsessions,
  steps,
  busy = false,
  bridgeReady = true,
  onOpen,
  onCancel,
}: InspectorSubagentsContentProps): React.JSX.Element {
  const items = Array.isArray(subsessions) ? subsessions : [];
  const cancelDisabled = busy || !bridgeReady;
  const cancelReason = busy
    ? subagentsT('subagent.directory.cancelBusy')
    : !bridgeReady
      ? subagentsT('subagent.directory.cancelNoBridge')
      : null;
  return (
    <section
      className="wb-inspector-subagents space-y-2"
      data-testid="wb-inspector-subagents"
      role="region"
      aria-label={subagentsT('subagent.directory.aria')}
    >
      {items.length === 0 ? (
        <p
          className="rounded-lg border border-border-subtle bg-card px-3 py-6 text-center text-ui-xs text-fg-muted"
          data-testid="wb-inspector-subagents-empty"
          role="status"
        >
          {subagentsT('subagent.directory.empty')}
        </p>
      ) : (
        <ul className="space-y-1.5" role="list">
          {items.map((item) => {
            const title = item.title || item.goal || subagentsT('subagent.directory.untitled');
            const terminalReason = isActiveSubagentStatus(item.status)
              ? null
              : subagentsT('subagent.directory.cancelTerminal');
            const hasOriginStep = typeof item.originStepId === 'string' && Boolean(item.originStepId.trim());
            return (
              <li
                key={item.id}
                className="flex items-center gap-2 rounded-md border border-border-subtle bg-card/60 px-2 py-1.5"
                data-testid="wb-inspector-subagent-row"
                data-subagent-id={item.id}
                role="listitem"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-fg-primary" title={title}>{title}</span>
                  <span className="block truncate text-ui-xs text-fg-muted">
                    {subagentsStatusText(item.status)}
                    {' · '}
                    {subagentsDurationText(subagentElapsedMs(item))}
                  </span>
                  {hasOriginStep ? (
                    <span
                      className="block truncate text-ui-xs text-fg-muted"
                      data-testid="wb-subagent-origin-label"
                      title={item.title || item.goal || undefined}
                    >
                      {subagentOriginStepLabel(item.originStepId, steps, subagentsT)}
                    </span>
                  ) : null}
                  {item.title && item.goal ? (
                    <span className="block truncate text-ui-xs text-fg-muted" title={item.goal}>{item.goal}</span>
                  ) : null}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-testid="wb-inspector-subagent-open"
                  aria-label={subagentsT('subagent.directory.openAria', title)}
                  onClick={() => onOpen(item.id)}
                >
                  {subagentsT('subagent.directory.open')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-testid="wb-inspector-subagent-cancel"
                  aria-label={subagentsT('subagent.directory.cancelAria', title)}
                  title={cancelReason ?? terminalReason ?? subagentsT('subagent.directory.cancel')}
                  disabled={cancelDisabled || terminalReason !== null}
                  onClick={() => onCancel(item.id)}
                >
                  {subagentsT('subagent.directory.cancel')}
                </Button>
              </li>
            );
          })}
          {cancelReason ? <li className="text-ui-xs text-fg-muted" role="note">{cancelReason}</li> : null}
        </ul>
      )}
    </section>
  );
}

export default InspectorSubagentsContent;
