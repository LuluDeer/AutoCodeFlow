import React from 'react';
import Icon from '../../components/Icon';

type Translate = (key: string, ...args: (string | number | boolean)[]) => string;

/**
 * DK-02：「⋯」触发钮 ref。历史页是单实例页面，暴露模块级 ref 让 HistoryPage 的
 * ConfirmBar 在 Esc/取消/确认卸载时能把焦点还给真正仍挂载的触发钮。
 */
export const historyClearTriggerRef = React.createRef<HTMLElement>();

interface HistoryHeaderActionsProps {
  loading: boolean;
  hasRecords: boolean;
  confirmingClear: boolean;
  onRefresh: () => void;
  onOpenLogFolder: () => void;
  onClearAll: () => void;
  t: Translate;
}

/**
 * 页头 ⋯ 菜单的 Esc 闭环：原生 <details> 不认 Escape，键盘用户 Enter 展开后
 * 按 Esc 浮层仍开着且焦点不归还 trigger。这里补齐「Esc → 关浮层 → 还焦点」，
 * 与行菜单（HistoryPage handleRowMenuKeyDown）、应用页 appx-menu 同一口径。
 */
function handleHeaderMenuKeyDown(event: React.KeyboardEvent<HTMLDetailsElement>): void {
  if (event.key !== 'Escape' || !event.currentTarget.open) return;
  event.preventDefault();
  event.stopPropagation();
  const menu = event.currentTarget;
  menu.removeAttribute('open');
  menu.querySelector<HTMLElement>('.historyx-menu-trigger')?.focus();
}

/** 历史页头操作：刷新 / 打开日志目录 / ⋯（清除全部）。 */
export default function HistoryHeaderActions({
  loading,
  hasRecords,
  confirmingClear,
  onRefresh,
  onOpenLogFolder,
  onClearAll,
  t,
}: HistoryHeaderActionsProps) {
  return (
    <>
      <button className="btn btn-sm" onClick={onRefresh} disabled={loading}><Icon name="refresh" /> {t('ui.refresh')}</button>
      <button
        className="btn btn-sm"
        onClick={onOpenLogFolder}
        title={t('history.logFolderTitle')}
      ><Icon name="folder" /> {t('history.logFolder')}</button>
      <details className="historyx-menu" onKeyDown={handleHeaderMenuKeyDown}>
        <summary
          ref={historyClearTriggerRef}
          className="btn btn-sm historyx-menu-trigger"
          aria-label={t('historyx.more')}
          title={t('historyx.more')}
        >⋯</summary>
        <div className="historyx-menu-pop">
          <button
            type="button"
            className="btn btn-sm btn-danger-ghost historyx-menu-danger"
            onClick={(e) => {
              e.currentTarget.closest('details')?.removeAttribute('open');
              onClearAll();
            }}
            disabled={!hasRecords || confirmingClear}
          ><Icon name="trash" /> {t('history.clearAll')}</button>
        </div>
      </details>
    </>
  );
}
