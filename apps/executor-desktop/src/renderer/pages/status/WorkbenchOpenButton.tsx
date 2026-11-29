/**
 * 状态页 hero 区工作台入口：本地工作台为主，中台工作台降为次级。
 *
 * 本地入口只派发渲染层事件（App.tsx 切到 workbench Tab），不读 adminApiUrl、
 * 不依赖 workbench:open；中台入口仍保留 openWorkbench IPC，但未配置平台地址时
 * 禁用并给出提示。桥方法缺失时先 typeof 守卫，避免整树被 TypeError 带崩。
 */
import React, { useEffect, useState } from 'react';
import Icon from '../../components/Icon';
import { ipcErrorMessage } from '../../ipc-error';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
import { requestLocalWorkbenchOpen } from '../../local-agent/events';

const t = createCfgTexts(resolveRendererLocale(() => navigator.language));

interface WorkbenchBridge {
  getConfig?: () => Promise<Record<string, unknown> | undefined>;
  openWorkbench?: () => Promise<{ ok?: boolean; error?: string } | undefined>;
}

function bridge(): WorkbenchBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { electronAPI?: WorkbenchBridge }).electronAPI ?? null;
}

export default function WorkbenchOpenButton(): React.JSX.Element {
  const [remoteReady, setRemoteReady] = useState(false);
  const [configError, setConfigError] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const api = bridge();
    if (typeof api?.getConfig !== 'function') {
      setConfigError(true);
      return;
    }
    let cancelled = false;
    void api.getConfig()
      .then((cfg) => {
        if (cancelled) return;
        const url = cfg?.adminApiUrl;
        setRemoteReady(typeof url === 'string' && url.trim() !== '');
      })
      .catch(() => {
        if (!cancelled) setConfigError(true);
      });
    return () => { cancelled = true; };
  }, []);

  async function openRemote(): Promise<void> {
    if (!remoteReady) return;
    setError(null);
    const api = bridge();
    if (typeof api?.openWorkbench !== 'function') {
      setError(t('status.workbenchOpenFailed'));
      return;
    }
    try {
      const result = await api.openWorkbench();
      if (!result?.ok) setError(ipcErrorMessage(result?.error ?? '') || t('status.workbenchOpenFailed'));
    } catch (err) {
      setError(ipcErrorMessage(err) || t('status.workbenchOpenFailed'));
    }
  }

  const remoteTitle = configError
    ? t('status.remoteWorkbenchConfigError')
    : remoteReady
      ? t('status.connectRemoteWorkbenchTitle')
      : t('status.remoteWorkbenchUnconfigured');

  return (
    <>
      <button
        type="button"
        className="btn btn-outline"
        onClick={requestLocalWorkbenchOpen}
        title={t('status.openLocalWorkbenchTitle')}
      >
        <Icon name="bot" className="icon-xs" /> {t('status.openLocalWorkbench')}
      </button>
      <button
        type="button"
        className="btn btn-outline"
        onClick={() => void openRemote()}
        disabled={!remoteReady}
        title={remoteTitle}
      >
        <Icon name="external" className="icon-xs" /> {t('status.connectRemoteWorkbench')}
      </button>
      {configError ? <span className="hint" title={remoteTitle}>{remoteTitle}</span> : null}
      {error && <div className="hero-error" role="alert">{error}</div>}
    </>
  );
}
