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

/**
 * R16 ST-11：同一全视口里 hero 与「连接信息」卡各出现一次同名双按钮（×2），
 * 降为「hero = 主入口按钮 / 连接信息 = 次级文字链接」。两条通路都保留可达，
 * 只是次级链接换用 title 键做文案且去掉 .btn 外观，不再与 hero 按钮重名。
 */
export default function WorkbenchOpenButton({
  secondary = false,
}: { secondary?: boolean } = {}): React.JSX.Element {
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
  // 次级链接复用既有 title 键作可见文案（比主按钮短名更长、语义更具体），
  // 不新增 i18n 键，也不动 workbench-texts.ts（C3 边界外）。
  const localLabel = secondary ? t('status.openLocalWorkbenchTitle') : t('status.openLocalWorkbench');
  const remoteLabel = secondary ? t('status.connectRemoteWorkbenchTitle') : t('status.connectRemoteWorkbench');
  const controlClass = secondary ? 'workbench-secondary-link' : 'btn btn-outline';

  return (
    <>
      <button
        type="button"
        className={controlClass}
        onClick={requestLocalWorkbenchOpen}
        title={t('status.openLocalWorkbenchTitle')}
      >
        <Icon name="bot" className="icon-xs" /> {localLabel}
      </button>
      <button
        type="button"
        className={controlClass}
        onClick={() => void openRemote()}
        disabled={!remoteReady}
        title={remoteTitle}
      >
        <Icon name="external" className="icon-xs" /> {remoteLabel}
      </button>
      {configError ? <span className="hint" title={remoteTitle}>{remoteTitle}</span> : null}
      {error && <div className="hero-error" role="alert">{error}</div>}
    </>
  );
}
