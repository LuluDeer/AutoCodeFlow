import React from 'react';
import Icon from '../../components/Icon';
import { createHistoryTexts } from './history-copy';
import type { HistoryPagingView } from './use-history-paging';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';

const t = createHistoryTexts(createCfgTexts(resolveRendererLocale(() => navigator.language)));

/** R396 DL-08：台账底部的「向主进程加载更早执行」按钮与失败重试提示。 */
export default function HistoryPagingFooter({ paging }: { paging: HistoryPagingView }) {
  if (!paging.hasMore && !paging.error) return null;
  return (
    <>
      {paging.error && (
        <div className="history-error" role="alert" data-testid="history-load-earlier-error">
          <Icon name="warning" className="icon-xs" />
          <span className="historyx-error-text">{paging.error}</span>
          <button
            type="button"
            className="btn btn-sm historyx-error-retry"
            onClick={paging.loadOlder}
            disabled={paging.loading}
          >{t('ui.retry')}</button>
        </div>
      )}
      {paging.hasMore && (
        <button
          type="button"
          className="historyx-more historyx-more-server"
          data-testid="history-load-earlier-server"
          onClick={paging.loadOlder}
          disabled={paging.loading}
        >{paging.loading ? t('historyx.loadOlderLoading') : t('historyx.loadOlder')}</button>
      )}
    </>
  );
}
