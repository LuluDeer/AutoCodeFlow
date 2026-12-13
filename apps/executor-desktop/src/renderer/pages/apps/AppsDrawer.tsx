import React from 'react';
import Icon from '../../components/Icon';
import AppCopyIdButton from './AppCopyIdButton';

type Translate = (key: string, ...args: (string | number | boolean)[]) => string;

export interface AppsDrawerGroup {
  appId: string;
  name: string | null;
  entriesCount: number;
  currentVersion: string | null;
  hasCurrent: boolean;
  newestAtText: string;
  versionCount: number;
  runModePrefix: string;
}

interface AppsDrawerProps {
  group: AppsDrawerGroup;
  status: 'running' | 'scheduled' | 'stopped';
  statusLabel: string;
  avatarClass: string;
  avatarInitialText: string;
  busy: string | null;
  hasPendingConfirm: boolean;
  closeRef: React.RefObject<HTMLButtonElement | null>;
  /** DK-03：<1400 覆盖式详情层为模态；≥1400 并排面板保持非模态。 */
  modal?: boolean;
  /** DK-03：焦点圈闭容器 ref 与键盘处理器（由 AppsPage 的 useDialogFocus 注入）。 */
  drawerRef?: React.Ref<HTMLDivElement>;
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  confirmBar: React.ReactNode;
  releases: React.ReactNode;
  onClose: () => void;
  onRequestUninstall: () => void;
  t: Translate;
}

/**
 * 应用详情抽屉（右侧非模态详情层；<1400px 带点击关闭遮罩，<900px 整宽展示）。
 * 根节点使用 <div role="dialog"> 而非 <aside role="dialog">，满足 ARIA role 约束。
 */
export default function AppsDrawer({
  group,
  status,
  statusLabel,
  avatarClass,
  avatarInitialText,
  busy,
  hasPendingConfirm,
  closeRef,
  modal,
  drawerRef,
  onKeyDown,
  confirmBar,
  releases,
  onClose,
  onRequestUninstall,
  t,
}: AppsDrawerProps) {
  return (
    <>
      <div className="appx-drawer-backdrop" aria-hidden="true" onClick={onClose} />
      <div
        ref={drawerRef}
        className="appx-drawer"
        role="dialog"
        aria-modal={modal === true ? 'true' : 'false'}
        aria-labelledby="appx-detail-title"
        onKeyDown={onKeyDown}
      >
        <header className="appx-drawer-head">
          <h2 id="appx-detail-title" className="appx-drawer-title">{t('appx.detail.title')}</h2>
          <button
            ref={closeRef}
            type="button"
            className="btn btn-sm appx-drawer-close"
            onClick={onClose}
            aria-label={t('ui.close')}
            title={t('ui.close')}
          ><Icon name="close" /></button>
        </header>
        <div className="appx-drawer-body">
          {/* 卸载确认（没有具体触发行）：确认条仍在抽屉 body 顶部。删除版本确认
              已下沉到被删版本行下方（LG-08，由 ReleaseList 插入），不经过这里。 */}
          {confirmBar}
          <section className="appx-detail-hero">
            <span className={avatarClass} aria-hidden="true">{avatarInitialText}</span>
            <span className="appx-detail-hero-text">
              <strong
                className={group.name ? 'appx-detail-name' : 'appx-detail-name appx-detail-name-unknown'}
                title={group.name
                  ? t('apps.nameTitle', group.name, group.appId)
                  : t('apps.nameUnknownTitle', group.appId)}
              >
                {group.name ?? t('apps.unknownName')}
              </strong>
              {/* LG-10：8 位 ID 不再在副标题里重复——完整应用 ID 就在正下方的 ID 行；
                  副标题只留部署模式（无模式时不渲染，避免出现孤零零的分隔符）。 */}
              {group.runModePrefix && (
                <span className="appx-detail-sub">{group.runModePrefix.replace(/ · $/, '')}</span>
              )}
            </span>
          </section>

          {!group.name && <p className="appx-detail-hint">{t('appx.unknownHint')}</p>}

          <section className="appx-detail-section">
            <div className="appx-detail-id-row">
              <code className="appx-detail-id" title={group.appId}>{group.appId}</code>
              <AppCopyIdButton key={group.appId} appId={group.appId} t={t} />
            </div>
            <h3 className="appx-detail-heading">{t('appx.detail.overview')}</h3>
            <div className="appx-detail-grid">
              <div className="appx-detail-row">
                <span className="appx-detail-label">{t('appx.col.status')}</span>
                <span className={`appx-status appx-status-${status}`}>
                  <span className={`appx-dot appx-dot-${status}`} aria-hidden="true" />
                  {statusLabel}
                </span>
              </div>
              <div className="appx-detail-row">
                <span className="appx-detail-label">{t('appx.col.current')}</span>
                <span className="appx-detail-value">
                  {group.hasCurrent ? (
                    <span className="app-badge app-badge-current">
                      {group.currentVersion ? `v${group.currentVersion}` : t('apps.noCurrent')}
                    </span>
                  ) : t('apps.noCurrent')}
                </span>
              </div>
              <div className="appx-detail-row">
                <span className="appx-detail-label">{t('appx.col.deployedAt')}</span>
                <span className="appx-detail-value appx-num">{group.newestAtText}</span>
              </div>
              <div className="appx-detail-row">
                <span className="appx-detail-label">{t('appx.col.versions')}</span>
                <span className="appx-detail-value appx-num">{group.versionCount}</span>
              </div>
            </div>
          </section>

          <section className="appx-detail-section">
            {releases}
          </section>

          <section className="appx-detail-section appx-danger-zone">
            <h3 className="appx-detail-heading">{t('appx.detail.danger')}</h3>
            {/* LG-09：说清影响范围——只动本机（停进程 + 删目录），中台记录不变
                （依据 main/app-uninstall.ts：只回环调用执行器本地路由或本地删目录）。 */}
            <p className="appx-danger-hint">{t('appx.detail.uninstallHint')}</p>
            <p className="appx-danger-hint">{t('appx.detail.uninstallPlatformNote')}</p>
            <button
              type="button"
              className="btn btn-sm btn-outline-danger"
              onClick={onRequestUninstall}
              disabled={Boolean(busy) || hasPendingConfirm}
              title={t('apps.uninstallTitle')}
            >
              {busy === group.appId ? t('apps.busy') : t('apps.uninstall')}
            </button>
          </section>
        </div>
      </div>
    </>
  );
}
