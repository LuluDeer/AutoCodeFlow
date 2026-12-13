import React, { type RefObject } from 'react';
import Icon from '../../components/Icon';
import type { CfgText } from './io-result';

/**
 * 配置页底部保存栏（从 ConfigPage 外提的纯展示组件，守 size-caps 的函数体上限）。
 *
 * 这里只搬 JSX 与样式类名，不搬任何状态或判定：`isDirty` / `showDiff` /
 * `saving` / `checkingSaveImpact` / `saveImpact` / `saveError` / `saved` 全部由
 * 页面传入，回调也仍接页面既有的 requestSave / discardChanges / setShowDiff。
 *
 * CF-11：保存按钮与「查看更改」按钮的 ref 由页面持有并在这里挂上——ConfirmBar
 * 关闭时用它们把焦点还给可聚焦控件（保存按钮在确认条打开期间是 disabled，
 * 直接 focus 会 no-op）。
 */
export interface ConfigFooterProps {
  t: CfgText;
  isDirty: boolean;
  changedCount: number;
  showDiff: boolean;
  saving: boolean;
  checkingSaveImpact: boolean;
  saveImpact: 'running' | 'unknown' | null;
  saveError: string | null;
  saved: boolean;
  onToggleDiff: () => void;
  onDiscard: () => void;
  onRequestSave: () => void;
  saveButtonRef?: RefObject<HTMLButtonElement | null>;
  viewChangesRef?: RefObject<HTMLButtonElement | null>;
}

export default function ConfigFooter({
  t,
  isDirty,
  changedCount,
  showDiff,
  saving,
  checkingSaveImpact,
  saveImpact,
  saveError,
  saved,
  onToggleDiff,
  onDiscard,
  onRequestSave,
  saveButtonRef,
  viewChangesRef,
}: ConfigFooterProps) {
  return (
    <div className="cfg-footer">
      <div className="cfg-footer-inner">
        {saveError && (
          <div className="cfg-save-error" role="alert"><Icon name="warning" className="icon-xs" /> {saveError}</div>
        )}
        {saved && !isDirty && <div className="saved-toast"><Icon name="check" className="icon-xs" /> {t('cfg.footer.savedToast')}</div>}
        {isDirty && (
          <>
            <div className="cfgx-footer-dirty">
              <span className="cfg-unsaved" role="status"><span aria-hidden="true" />{t('cfgx.dirty.count', changedCount)}</span>
            </div>
            <button
              ref={viewChangesRef}
              type="button"
              className="btn btn-sm"
              onClick={onToggleDiff}
              aria-expanded={showDiff}
            >
              <Icon name={showDiff ? 'chevron-down' : 'chevron-right'} className="icon-xs" />
              {t('cfg.footer.viewChanges', changedCount)}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={onDiscard}
              disabled={saving || checkingSaveImpact}
            >
              {t('cfg.footer.discard')}
            </button>
          </>
        )}
        <button
          ref={saveButtonRef}
          className="btn btn-primary btn-lg"
          onClick={onRequestSave}
          disabled={saving || checkingSaveImpact || !isDirty || saveImpact !== null}
        >
          {saving ? <><Icon name="refresh" className="icon-spin" /> {t('cfg.footer.saving')}</> : checkingSaveImpact ? t('cfg.footer.checkingStatus') : t('cfg.footer.save')}
        </button>
      </div>
    </div>
  );
}
