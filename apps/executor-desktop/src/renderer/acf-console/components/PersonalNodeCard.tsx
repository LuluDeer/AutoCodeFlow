/**
 * C1（R361）：本机节点状态卡片。
 *
 * 放在「我的设备」之前：我的设备是「账号关联的执行器」，本机节点是「这台
 * 电脑作为员工工位」的身份，两者不是一回事，混在一起会让用户以为注册执行器
 * 就等于绑定了员工工位。
 *
 * 数据面：`personalNode:getStatus` 一次拉取 + `personalNode:changed` 订阅；
 * 页面非 active / 未登录时不发任何请求。错误原位显示并可重试。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getRendererLocale } from '../../i18n';
import { ipcErrorMessage } from '../../ipc-error';
import * as api from '../api';
import type { PersonalNodeStatusView } from '../types';
import { SectionCard, StatusBadge } from './shared';
import {
  createPersonalNodeTexts,
  formatHeartbeatAgo,
  personalNodeBadgeToken,
  personalNodeHintKey,
  shouldShowNodeValues,
} from '../personal-node-texts';

const moduleTexts = createPersonalNodeTexts(getRendererLocale());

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

  // 登录态 / 页面激活变化时拉一次；激活期间订阅主进程广播。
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

  const state = status?.state ?? 'unauthenticated';
  const heartbeat = formatHeartbeatAgo(status?.lastHeartbeatAt, Date.now(), tx);
  const showValues = shouldShowNodeValues(status);

  return (
    <div className="acfc-node-block" data-testid="personal-node-card">
      <SectionCard
        title={tx('node.title')}
        desc={tx('node.desc')}
        loading={loading && !status}
        error={error}
        onRefresh={() => { void refresh(); }}
        refreshHidden={!authenticated}
      >
        {/* FR-07：正文包一层带内边距的容器——.acfc-card 本身只是带边框的外壳，
            内边距由各内容子元素自带（同页 .acfc-empty/.acfc-row 都是 16px 横向）。
            本卡此前只有 .acfc-node-hint（无 padding），文字会贴着卡片左边框。 */}
        <div className="acfc-node-body" data-testid="personal-node-body">
          <ul className="acfc-node-explain">
            <li>{tx('node.explain.auto')}</li>
            <li>{tx('node.explain.distinct')}</li>
            {!authenticated ? <li>{tx('node.explain.sent')}</li> : null}
          </ul>
          {!authenticated ? (
            <p className="acfc-node-hint">{tx('node.hint.unauthenticated')}</p>
          ) : (
            <>
              <div className="acfc-node-state">
                <StatusBadge token={personalNodeBadgeToken(state)} label={tx(`node.state.${state}`)} />
                <span className="acfc-node-hint">{tx(personalNodeHintKey(state))}</span>
              </div>
              {status?.lastError && (state === 'error' || state === 'conflict') ? (
                <p className="acfc-node-error" role="status">{status.lastError}</p>
              ) : null}
              {showValues ? (
                <dl className="acfc-node-grid">
                  <div>
                    <dt>{tx('node.label.nodeId')}</dt>
                    <dd>{status.nodeId}</dd>
                  </div>
                  <div>
                    <dt>{tx('node.label.fingerprint')}</dt>
                    <dd>{status.fingerprintTail ? `…${status.fingerprintTail}` : tx('node.unknown')}</dd>
                  </div>
                  <div>
                    <dt>{tx('node.label.lastHeartbeat')}</dt>
                    <dd>{heartbeat ?? tx('node.never')}</dd>
                  </div>
                  <div>
                    <dt>{tx('node.label.clientVersion')}</dt>
                    <dd>{status.clientVersion || tx('node.unknown')}</dd>
                  </div>
                </dl>
              ) : null}
              <div className="acfc-node-actions">
                <button
                  type="button"
                  className="acfc-btn"
                  disabled={busy || loading}
                  onClick={() => { void reconnect(); }}
                >
                  {tx('node.action.reconnect')}
                </button>
              </div>
            </>
          )}
        </div>
      </SectionCard>
    </div>
  );
}
