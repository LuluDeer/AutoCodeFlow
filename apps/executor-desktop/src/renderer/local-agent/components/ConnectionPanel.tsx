import React, { useCallback, useEffect, useState } from 'react';
import {
  connectionApi,
  listLocalPrograms,
  probeConnection,
  type ConnectionApi,
  type ConnectionStatus,
  type LocalProgram,
} from '../connection-api';
import { tConn, type ConnTextKey } from '../texts-connect';

export interface ConnectionPanelProps {
  /** 测试替身；生产不传，走 window.electronAPI 新通道。 */
  api?: ConnectionApi;
  initialStatus?: ConnectionStatus;
  initialPrograms?: LocalProgram[];
  autoLoad?: boolean;
}

const EMPTY_STATUS: ConnectionStatus = {
  state: 'connecting',
  reason: 'not_probed',
  message: '',
  checkedAt: '',
  baseUrlMasked: '',
  version: '',
};

function errText(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  return raw.trim() || fallback;
}

export default function ConnectionPanel({
  api,
  initialStatus,
  initialPrograms,
  autoLoad = true,
}: ConnectionPanelProps): React.JSX.Element {
  const [status, setStatus] = useState<ConnectionStatus>(() => initialStatus ?? EMPTY_STATUS);
  const [programs, setPrograms] = useState<LocalProgram[]>(() => initialPrograms ?? []);
  const [busy, setBusy] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const resolveApi = useCallback((): ConnectionApi | null => {
    if (api) return api;
    try {
      return connectionApi();
    } catch (err) {
      setInlineError(errText(err, tConn('connection.bridgeMissing')));
      return null;
    }
  }, [api]);

  const refreshPrograms = useCallback(async (target?: ConnectionApi): Promise<void> => {
    const bridge = target ?? resolveApi();
    if (!bridge) return;
    setListLoading(true);
    setInlineError(null);
    try {
      setPrograms(await listLocalPrograms(bridge));
    } catch (err) {
      setInlineError(errText(err, tConn('connection.programs.refresh')));
    } finally {
      setListLoading(false);
    }
  }, [resolveApi]);

  const reloadStatus = useCallback(async (): Promise<void> => {
    const bridge = resolveApi();
    if (!bridge) return;
    setBusy(true);
    setInlineError(null);
    try {
      const next = await probeConnection(bridge);
      setStatus(next);
      if (next.state === 'connected') await refreshPrograms(bridge);
      else setPrograms([]);
    } catch (err) {
      setInlineError(errText(err, tConn('connection.reconnect')));
      setStatus((prev) => ({
        ...prev,
        state: 'unreachable',
        reason: 'network',
        message: errText(err, tConn('connection.reason.network')),
      }));
    } finally {
      setBusy(false);
    }
  }, [refreshPrograms, resolveApi]);

  useEffect(() => {
    if (!autoLoad || initialStatus) return;
    const bridge = resolveApi();
    if (!bridge) return;
    setBusy(true);
    void bridge.getConnectionStatus()
      .then(setStatus)
      .catch((err: unknown) => {
        setInlineError(errText(err, tConn('connection.bridgeMissing')));
      })
      .finally(() => setBusy(false));
  }, [autoLoad, initialStatus, resolveApi]);

  const stateLabel = tConn(`connection.state.${status.state}` as ConnTextKey);
  const reasonLabel = status.reason === 'ok' && status.state === 'connected'
    ? tConn('connection.reason.ok')
    : tConn(`connection.reason.${status.reason}` as ConnTextKey);
  const connected = status.state === 'connected';

  return (
    <section className="localwb-connection" data-state={status.state} aria-label={tConn('connection.title')}>
      <h2>{tConn('connection.title')}</h2>
      <p className="localwb-connection-state" data-testid="connection-state">
        {stateLabel} · {reasonLabel}
      </p>
      {status.message ? (
        <p className="localwb-connection-detail" data-testid="connection-reason">{status.message}</p>
      ) : null}
      {status.checkedAt ? (
        <p className="localwb-connection-hint">{tConn('connection.checkedAt', status.checkedAt)}</p>
      ) : null}
      {inlineError ? (
        <p className="localwb-alert is-error" role="alert" data-testid="connection-inline-error">{inlineError}</p>
      ) : null}
      <button
        type="button"
        className="btn btn-sm btn-outline"
        data-testid="connection-reconnect"
        disabled={busy}
        onClick={() => void reloadStatus()}
      >
        {busy ? tConn('connection.reconnecting') : tConn('connection.reconnect')}
      </button>
      <p className="localwb-connection-hint" data-testid="connection-relay-hint">{tConn('connection.relayHint')}</p>

      <h3>{tConn('connection.programs.title')}</h3>
      <button
        type="button"
        className="btn btn-sm btn-outline"
        data-testid="connection-refresh-programs"
        disabled={!connected || listLoading}
        onClick={() => void refreshPrograms()}
      >
        {listLoading ? tConn('connection.programs.refreshing') : tConn('connection.programs.refresh')}
      </button>
      {!connected ? (
        <p className="localwb-empty">{tConn('connection.reason.not_probed')}</p>
      ) : programs.length === 0 ? (
        <p className="localwb-empty" data-testid="connection-programs-empty">{tConn('connection.programs.empty')}</p>
      ) : (
        <ul className="localwb-program-list" data-testid="connection-programs">
          {programs.map((program) => (
            <li key={program.id || program.address} className="localwb-program-item">
              <strong>{program.name}</strong>
              <span>{program.status}</span>
              <span>{program.address}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
