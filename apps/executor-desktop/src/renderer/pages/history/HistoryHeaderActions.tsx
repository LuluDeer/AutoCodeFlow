import React from 'react';
import Icon from '../../components/Icon';

type Translate = (key: string, ...args: (string | number | boolean)[]) => string;

interface HistoryHeaderActionsProps {
  loading: boolean;
  hasRecords: boolean;
  confirmingClear: boolean;
  onRefresh: () => void;
  onOpenLogFolder: () => void;
  onClearAll: () => void;
  t: Translate;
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
      <details className="historyx-menu">
        <summary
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
