/**
 * 页头区：标题/刷新/窄屏抽屉开关 + 桥缺失与动作错误条。
 * 从 LocalWorkbench.tsx 原样拆出，DOM/CSS/i18n 行为不变。
 */
import React from 'react';
import Icon from '../../components/Icon';
import { t, type Drawer } from './shared';

export interface WorkbenchHeaderProps {
  bridgeOk: boolean;
  actionError: string | null;
  busy: boolean;
  drawer: Drawer;
  onRefresh: () => void;
  onToggleRail: () => void;
  onToggleInspector: () => void;
  onDismissError: () => void;
}

export default function WorkbenchHeader({
  bridgeOk,
  actionError,
  busy,
  drawer,
  onRefresh,
  onToggleRail,
  onToggleInspector,
  onDismissError,
}: WorkbenchHeaderProps): React.JSX.Element {
  return (
    <>
      <header className="localwb-head">
        <div>
          <h1 className="localwb-title">{t('localWb.title')}</h1>
          <p className="localwb-subtitle">{t('localWb.subtitle')}</p>
        </div>
        <div className="localwb-head-actions">
          <button type="button" className="btn btn-sm btn-outline" onClick={onRefresh} disabled={busy}>
            <Icon name="refresh" className="icon-xs" /> {t('localWb.action.refresh')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-outline localwb-only-narrow"
            aria-expanded={drawer === 'rail'}
            onClick={onToggleRail}
          >
            {t('localWb.action.sessions')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-outline localwb-only-narrow"
            aria-expanded={drawer === 'inspector'}
            onClick={onToggleInspector}
          >
            {t('localWb.action.inspector')}
          </button>
        </div>
      </header>

      {!bridgeOk ? (
        <div className="localwb-alert is-error" role="alert">{t('localWb.error.bridgeMissing')}</div>
      ) : null}
      {actionError ? (
        <div className="localwb-alert is-error" role="alert">
          <span>{actionError}</span>
          <button type="button" className="btn btn-sm btn-outline" onClick={onDismissError}>
            {t('localWb.action.dismiss')}
          </button>
        </div>
      ) : null}
    </>
  );
}
