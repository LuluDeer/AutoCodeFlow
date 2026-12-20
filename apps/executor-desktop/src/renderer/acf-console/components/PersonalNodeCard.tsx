/**
 * C1（R361）：本机节点状态条（紧凑单行 Stripe / Linear 风格）。
 *
 * 数据面：`personalNode:getStatus` 一次拉取 + `personalNode:changed` 订阅；
 * 页面非 active / 未登录时不发任何请求。错误原位显示并可重试。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { formatLocaleDateTime, getRendererLocale } from '../../i18n';
import { ipcErrorMessage } from '../../ipc-error';
import { Button, StatusDot, cn, type StatusTone } from '../../ui';
import * as api from '../api';
import type { AcfStatusToken, PersonalNodeStatusView } from '../types';
import { ErrorBar } from './shared';
import {
  createPersonalNodeTexts,
  formatHeartbeatAgo,
  personalNodeBadgeToken,
  personalNodeHintKey,
  shouldShowNodeValues,
} from '../personal-node-texts';

const moduleTexts = createPersonalNodeTexts(getRendererLocale());

const TONE_MAP: Record<AcfStatusToken, StatusTone> = {
  online: 'success',
  pending: 'warning',
  draft: 'warning',
  granted: 'success',
  published: 'success',
  offline: 'danger',
  denied: 'danger',
  deprecated: 'danger',
  expired: 'neutral',
  unknown: 'neutral',
};

export interface PersonalNodeCardProps {
  active: boolean;
  authenticated: boolean;
}

export default function PersonalNodeCard({
  active,
  authenticated,
}: PersonalNodeCardProps): React.JSX.Element {
  const tx = moduleTexts;
  const [status, setStatus] = useState<PersonalNodeStatusView | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    if (!authenticated) return;
    setLoading(true);
    setError(null);
    try {
      const next = await api.getPersonalNodeStatus();
      if (aliveRef.current) setStatus(next);
    } catch (err: unknown) {
      if (aliveRef.current) setError(ipcErrorMessage(err) || tx('node.error.load'));
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, [authenticated, tx]);

  useEffect(() => {
    if (!active || !authenticated) return undefined;
    void refresh();
    const off = api.onPersonalNodeChanged((next) => {
      if (aliveRef.current) {
        setStatus(next);
        setError(null);
      }
    });
    return () => {
      off();
    };
  }, [active, authenticated, refresh]);

  const reconnect = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await api.reconnectPersonalNode();
      if (aliveRef.current) setStatus(next);
    } catch (err: unknown) {
      if (aliveRef.current) setError(ipcErrorMessage(err) || tx('node.error.reconnect'));
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  };

  if (!authenticated) {
    return (
      <div
        data-testid="personal-node-card"
        className="text-center text-ui-xs text-fg-subtle px-2"
      >
        <span data-testid="personal-node-body">{tx('node.hint.unauthenticated')}</span>
      </div>
    );
  }

  const state = status?.state ?? 'unauthenticated';
  const token = personalNodeBadgeToken(state);
  const tone = TONE_MAP[token] ?? 'neutral';
  const heartbeat = formatHeartbeatAgo(status?.lastHeartbeatAt, Date.now(), tx);
  const showValues = shouldShowNodeValues(status);

  return (
    <div data-testid="personal-node-card" className="space-y-2">
      <div
        data-testid="personal-node-body"
        aria-busy={loading && !status}
        className="rounded-card border border-border-subtle bg-card/70 px-4 py-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {/* 主行只留「状态 + 节点名 + 最近心跳」三件事；其它取值收进可折叠详情。 */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0 text-ui-caption">
            <div
              className="inline-flex items-center gap-2 shrink-0"
              title={tx(personalNodeHintKey(state))}
            >
              <StatusDot tone={tone} pulse={token === 'online'} />
              <span className="font-medium text-fg-primary">{tx('node.title')}</span>
              <span
                className={cn(
                  'text-ui-caption font-medium',
                  tone === 'success' && 'text-success',
                  tone === 'warning' && 'text-warning',
                  tone === 'danger' && 'text-danger',
                  tone === 'neutral' && 'text-fg-muted',
                )}
              >
                {tx(`node.state.${state}`)}
              </span>
            </div>

            {showValues && status ? (
              <>
                <span className="hidden sm:inline h-3 w-px bg-border-subtle" aria-hidden="true" />
                <span className="inline-flex items-center gap-1.5 text-ui-caption text-fg-muted min-w-0 tabular-nums">
                  <span className="text-fg-subtle">{tx('node.label.nodeId')}</span>
                  <code className="font-mono text-ui-caption tabular-nums text-fg-secondary truncate max-w-[160px]" title={status.nodeId}>
                    {status.nodeId}
                  </code>
                </span>
                <span className="text-fg-subtle" aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 text-ui-caption text-fg-muted tabular-nums">
                  <span className="text-fg-subtle">{tx('node.label.lastHeartbeat')}</span>
                  <span
                    className="text-fg-secondary"
                    title={status.lastHeartbeatAt ? formatLocaleDateTime(new Date(status.lastHeartbeatAt)) : undefined}
                  >
                    {heartbeat ?? tx('node.never')}
                  </span>
                </span>
              </>
            ) : (
              <span className="text-ui-caption text-fg-muted">{tx(personalNodeHintKey(state))}</span>
            )}
          </div>

          {/* Right: Compact Reconnect action */}
          <div className="flex items-center gap-1.5 shrink-0 ml-auto">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-7 rounded-lg px-2.5 text-ui-xs hover:bg-menu-hover"
              disabled={busy || loading}
              loading={busy}
              onClick={() => { void reconnect(); }}
            >
              {!busy && <RefreshCw className="size-3" />}
              <span>{tx('node.action.reconnect')}</span>
            </Button>
          </div>
        </div>

        {showValues && status ? (
          <details className="mt-2 border-t border-border-subtle pt-2 text-ui-xs text-fg-muted">
            <summary className="w-fit cursor-pointer select-none rounded-sm text-ui-xs text-fg-subtle hover:text-fg-primary">
              {tx('node.details')}
            </summary>
            <dl className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
              <div className="inline-flex min-w-0 items-center gap-1.5">
                <dt className="text-fg-subtle">{tx('node.label.fingerprint')}</dt>
                <dd className="font-mono text-ui-xs text-fg-secondary tabular-nums">
                  {status.fingerprintTail ? `…${status.fingerprintTail}` : tx('node.unknown')}
                </dd>
              </div>
              <div className="inline-flex items-center gap-1.5">
                <dt className="text-fg-subtle">{tx('node.label.clientVersion')}</dt>
                <dd className="text-fg-secondary tabular-nums">{status.clientVersion || tx('node.unknown')}</dd>
              </div>
            </dl>
          </details>
        ) : null}
      </div>

      <ErrorBar message={error} onRetry={() => { void refresh(); }} />

      {status?.lastError && (state === 'error' || state === 'conflict') ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-card border border-danger/25 bg-danger-soft/40 px-3.5 py-2 text-ui-xs text-danger"
        >
          <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{status.lastError}</span>
        </div>
      ) : null}
    </div>
  );
}
