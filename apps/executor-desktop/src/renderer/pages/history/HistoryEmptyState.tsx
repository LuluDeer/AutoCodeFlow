import React from 'react';
import Icon from '../../components/Icon';
import EmptyState from '../../components/EmptyState';

type Translate = (key: string, ...args: (string | number | boolean)[]) => string;

interface HistoryEmptyStateProps {
  error: string | null;
  hasRecords: boolean;
  executorRunning: boolean | null;
  workDir: string | null;
  /** 由页面传入，保证空态文案键在 HistoryPage 侧可被既有静态守卫识别。 */
  filteredBody: string;
  onClearFilters: () => void;
  onCheckStatus: () => void;
  onGoWorkbench: () => void;
  t: Translate;
}

/**
 * 历史页空/错态家族（CR10-07）：
 *  · 无记录 → 去状态页/工作台 + 工作目录线索；
 *  · 筛选零命中 → 清除筛选；
 *  · 加载失败 → 错误文案（顶部错误块另有重试）。
 */
export default function HistoryEmptyState({
  error,
  hasRecords,
  executorRunning,
  workDir,
  filteredBody,
  onClearFilters,
  onCheckStatus,
  onGoWorkbench,
  t,
}: HistoryEmptyStateProps) {
  return (
    <EmptyState icon="clock" title={error ? t('history.empty.errorTitle') : hasRecords ? t('history.empty.noMatchTitle') : t('history.empty.noneTitle')}>
      <span className="empty-state-text">{error
        ? t('history.empty.errorBody')
        : hasRecords
          ? filteredBody
          : t('history.empty.noneBody')}</span>
      {!error && !hasRecords && (
        <>
          <span className="empty-hint">{t('history.empty.hint')}</span>
          <div className="historyx-empty-actions" data-testid="history-empty-actions">
            <button
              type="button"
              className={`btn btn-sm${executorRunning === false ? ' btn-primary' : ''}`}
              onClick={onCheckStatus}
            >
              <Icon name="activity" className="icon-xs" /> {t('history.empty.checkStatus')}
            </button>
            <button
              type="button"
              className={`btn btn-sm${executorRunning === true ? ' btn-primary' : ''}`}
              onClick={onGoWorkbench}
            >
              <Icon name="bot" className="icon-xs" /> {t('history.empty.goWorkbench')}
            </button>
          </div>
          {workDir && (
            <span className="historyx-empty-workdir" data-testid="history-empty-workdir">
              {t('history.empty.workDir')}
              <code title={workDir}>{workDir}</code>
            </span>
          )}
        </>
      )}
      {hasRecords && !error && (
        <button className="btn btn-sm" onClick={onClearFilters}>{t('history.empty.clearFilters')}</button>
      )}
    </EmptyState>
  );
}
