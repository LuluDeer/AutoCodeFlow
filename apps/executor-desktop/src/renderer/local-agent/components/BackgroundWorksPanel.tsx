/** D21 后台工作面板：折叠态、真实计数、打开/取消入口；无工作返回空态，由调用方决定是否挂载。 */
import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button } from '../../ui';
import type { LocalSessionStatus } from '../types';
import type { BackgroundWorksView } from '../conversation/background-works';
import {
  backgroundWorksT,
  type BackgroundWorksTextKey,
} from '../conversation/background-works-texts';

export interface BackgroundWorksPanelProps {
  works: BackgroundWorksView | null | undefined;
  busy?: boolean;
  bridgeReady?: boolean;
  onOpen: (id: string) => void;
  onCancel: (id: string) => void;
}

const STATUS_KEY: Partial<Record<LocalSessionStatus, BackgroundWorksTextKey>> = {
  idle: 'backgroundWorks.status.idle',
  queued: 'backgroundWorks.status.queued',
  running: 'backgroundWorks.status.running',
  waiting_approval: 'backgroundWorks.status.waitingApproval',
  succeeded: 'backgroundWorks.status.succeeded',
  failed: 'backgroundWorks.status.failed',
  cancelled: 'backgroundWorks.status.cancelled',
};

export function BackgroundWorksPanel({
  works,
  busy = false,
  bridgeReady = true,
  onOpen,
  onCancel,
}: BackgroundWorksPanelProps): React.JSX.Element {
  const [open, setOpen] = useState(true);
  const items = Array.isArray(works?.items) ? works.items : [];
  if (items.length === 0) {
    return (
      <div
        className="shrink-0 border-b border-border-subtle bg-subtle/25 px-5 py-1.5 text-ui-xs text-fg-muted"
        data-testid="wb-background-works-empty"
        role="status"
      >
        {backgroundWorksT('backgroundWorks.empty')}
      </div>
    );
  }
  const count = typeof works?.count === 'number' && Number.isFinite(works.count)
    ? works.count
    : items.length;
  const cancelDisabled = busy || !bridgeReady;
  const cancelReason = busy
    ? backgroundWorksT('backgroundWorks.cancelBusy')
    : !bridgeReady
      ? backgroundWorksT('backgroundWorks.cancelNoBridge')
      : null;
  return (
    <section
      className="wb-background-works shrink-0 border-b border-border-subtle bg-subtle/25 px-5 py-1.5"
      data-testid="wb-background-works"
      role="region"
      aria-label={backgroundWorksT('backgroundWorks.aria')}
    >
      <button
        type="button"
        className="flex w-full items-center gap-2 text-left text-ui-xs text-fg-secondary outline-none focus-visible:rounded focus-visible:ring-1 focus-visible:ring-focus-ring"
        data-testid="wb-background-works-toggle"
        aria-expanded={open}
        aria-controls="wb-background-works-list"
        aria-label={open
          ? backgroundWorksT('backgroundWorks.collapse')
          : backgroundWorksT('backgroundWorks.expand')}
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronDown className={open ? 'size-3.5' : 'size-3.5 -rotate-90'} aria-hidden="true" />
        <span className="font-medium">{backgroundWorksT('backgroundWorks.title')}</span>
        <span
          className="tabular-nums text-fg-muted"
          data-testid="wb-background-work-count"
          role="status"
          aria-live="polite"
        >
          {backgroundWorksT('backgroundWorks.count', count)}
        </span>
      </button>
      <ul
        id="wb-background-works-list"
        data-testid="wb-background-works-list"
        className="mt-1 space-y-1"
        role="list"
        aria-label={backgroundWorksT('backgroundWorks.listAria')}
        hidden={!open}
      >
        {items.map((item) => (
          <li
            key={item.id}
            className="flex items-center gap-2 rounded-md border border-border-subtle bg-elevated/60 px-2 py-1"
            data-testid="wb-background-work-item"
            data-subsession={item.isSubsession ? 'true' : 'false'}
            role="listitem"
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-fg-primary" title={item.title}>{item.title}</span>
              <span className="block truncate text-fg-muted">
                {backgroundWorksT(STATUS_KEY[item.status] ?? 'backgroundWorks.status.unknown')}
                {' · '}
                {backgroundWorksT('backgroundWorks.workspace', item.workspaceName)}
              </span>
            </span>
            {item.isSubsession ? (
              <span
                className="shrink-0 rounded border border-border-subtle px-1 text-ui-xs text-fg-secondary"
                data-testid="wb-subagent-badge"
              >
                {backgroundWorksT('backgroundWorks.badge.subagent')}
              </span>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid="wb-background-work-open"
              aria-label={backgroundWorksT('backgroundWorks.openAria', item.title)}
              onClick={() => onOpen(item.id)}
            >
              {backgroundWorksT('backgroundWorks.open')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid="wb-background-work-cancel"
              aria-label={backgroundWorksT('backgroundWorks.cancelAria', item.title)}
              title={cancelReason ?? backgroundWorksT('backgroundWorks.cancel')}
              disabled={cancelDisabled}
              onClick={() => onCancel(item.id)}
            >
              {backgroundWorksT('backgroundWorks.cancel')}
            </Button>
          </li>
        ))}
      </ul>
      {cancelReason ? <p className="mt-1 text-fg-muted">{cancelReason}</p> : null}
    </section>
  );
}

export default BackgroundWorksPanel;
