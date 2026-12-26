import type { Ref } from 'react';
import { Badge, Button, Checkbox, Input, Select, Space, type InputRef } from 'antd';
import {
  CopyOutlined,
  DownloadOutlined,
  DownOutlined,
  SearchOutlined,
  UpOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import '../i18n';
import { message } from '../utils/toast';
import { copyText } from '../utils/clipboard';
import { LOG_LEVEL_VALUES } from '../utils/logLevel';

export const LOG_LEVEL_FILTER_ALL = 'ALL';
export type LogLevelFilter = typeof LOG_LEVEL_FILTER_ALL | 'ERROR' | 'WARN' | 'INFO' | 'DEBUG';

export function logPreWrapStyle(wrapLines: boolean): { whiteSpace: 'pre-wrap' | 'pre'; wordBreak: 'break-word' | 'normal' } {
  return wrapLines
    ? { whiteSpace: 'pre-wrap', wordBreak: 'break-word' }
    : { whiteSpace: 'pre', wordBreak: 'normal' };
}

export interface ExecutionLogToolbarProps {
  streaming: boolean;
  inputKeyword: string;
  onInputKeywordChange: (value: string) => void;
  levelFilter: LogLevelFilter;
  loadingFilteredLogs: boolean;
  onLevelFilterChange: (value: LogLevelFilter) => void;
  wrapLines: boolean;
  onWrapLinesChange: (wrap: boolean) => void;
  displayLogs: string;
  execId: string;
  /** UX-OPT-5：错误/告警行计数、当前游标（0-based，-1 为未定位）与跳行回调 */
  errorCount?: number;
  warnCount?: number;
  activeErrorIndex?: number;
  activeWarnIndex?: number;
  onJumpError?: (direction: 1 | -1) => void;
  onJumpWarn?: (direction: 1 | -1) => void;
  /** UX-OPT-5：生效关键词、命中行数、当前命中游标与跳行回调 */
  activeKeyword?: string;
  searchMatchCount?: number;
  activeSearchIndex?: number;
  onJumpSearch?: (direction: 1 | -1) => void;
  /** 日志搜索框 ref（供 `/` 快捷键聚焦并全选） */
  searchInputRef?: Ref<InputRef>;
}

export default function ExecutionLogToolbar({
  streaming,
  inputKeyword,
  onInputKeywordChange,
  levelFilter,
  loadingFilteredLogs,
  onLevelFilterChange,
  wrapLines,
  onWrapLinesChange,
  displayLogs,
  execId,
  errorCount = 0,
  warnCount = 0,
  activeErrorIndex = -1,
  activeWarnIndex = -1,
  onJumpError,
  onJumpWarn,
  activeKeyword = '',
  searchMatchCount = 0,
  activeSearchIndex = -1,
  onJumpSearch,
  searchInputRef,
}: ExecutionLogToolbarProps) {
  const { t } = useTranslation();
  const searchCurrentDisplay =
    searchMatchCount > 0 && activeSearchIndex >= 0 ? activeSearchIndex + 1 : 0;

  return (
    <Space wrap className="ui09-log-toolbar cdp-log-toolbar">
      {streaming && <Badge status="processing" text={t('execDetail.log.live')} />}
      {errorCount > 0 && onJumpError && (
        <span
          className="acf-log-jump-group acf-log-jump-group--error"
          data-testid="log-error-jump-group"
        >
          <button
            type="button"
            className="acf-log-jump-pill"
            data-testid="log-error-pill"
            title={t('execDetail.log.errorJumpAria', { count: errorCount })}
            aria-label={t('execDetail.log.errorJumpAria', { count: errorCount })}
            onClick={() => onJumpError(1)}
          >
            <span className="acf-log-jump-dot" aria-hidden="true" />
            <span>{`ERROR ${errorCount}`}</span>
            {activeErrorIndex >= 0 && (
              <span className="acf-log-jump-pos" data-testid="log-error-pos">
                {`${activeErrorIndex + 1}/${errorCount}`}
              </span>
            )}
            <kbd className="acf-log-kbd" aria-hidden="true">F8</kbd>
          </button>
          <button
            type="button"
            className="acf-log-jump-step"
            data-testid="log-error-prev"
            title={t('execDetail.log.errorPrev')}
            aria-label={t('execDetail.log.errorPrev')}
            onClick={() => onJumpError(-1)}
          >
            <UpOutlined />
          </button>
          <button
            type="button"
            className="acf-log-jump-step"
            data-testid="log-error-next"
            title={t('execDetail.log.errorNext')}
            aria-label={t('execDetail.log.errorNext')}
            onClick={() => onJumpError(1)}
          >
            <DownOutlined />
          </button>
        </span>
      )}
      {warnCount > 0 && onJumpWarn && (
        <span
          className="acf-log-jump-group acf-log-jump-group--warn"
          data-testid="log-warn-jump-group"
        >
          <button
            type="button"
            className="acf-log-jump-pill"
            data-testid="log-warn-pill"
            title={t('execDetail.log.warnJumpAria', { count: warnCount })}
            aria-label={t('execDetail.log.warnJumpAria', { count: warnCount })}
            onClick={() => onJumpWarn(1)}
          >
            <span className="acf-log-jump-dot" aria-hidden="true" />
            <span>{`WARN ${warnCount}`}</span>
            {activeWarnIndex >= 0 && (
              <span className="acf-log-jump-pos" data-testid="log-warn-pos">
                {`${activeWarnIndex + 1}/${warnCount}`}
              </span>
            )}
          </button>
          <button
            type="button"
            className="acf-log-jump-step"
            data-testid="log-warn-prev"
            title={t('execDetail.log.warnPrev')}
            aria-label={t('execDetail.log.warnPrev')}
            onClick={() => onJumpWarn(-1)}
          >
            <UpOutlined />
          </button>
          <button
            type="button"
            className="acf-log-jump-step"
            data-testid="log-warn-next"
            title={t('execDetail.log.warnNext')}
            aria-label={t('execDetail.log.warnNext')}
            onClick={() => onJumpWarn(1)}
          >
            <DownOutlined />
          </button>
        </span>
      )}
      <span className="acf-log-search-group">
        <Input
          ref={searchInputRef}
          size="small"
          allowClear
          prefix={<SearchOutlined />}
          suffix={
            !inputKeyword ? (
              <kbd
                className="acf-log-kbd"
                data-testid="log-search-kbd"
                aria-hidden="true"
                style={{ pointerEvents: 'none' }}
              >
                /
              </kbd>
            ) : undefined
          }
          placeholder={t('execDetail.log.searchPlaceholder')}
          aria-label={t('execDetail.log.searchAria')}
          data-testid="log-search-input"
          style={{ width: 196 }}
          value={inputKeyword}
          onChange={(e) => onInputKeywordChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
              e.currentTarget.blur();
              return;
            }
            if (
              e.key === 'Enter'
              && !e.nativeEvent.isComposing
              && inputKeyword.trim()
              && onJumpSearch
            ) {
              e.preventDefault();
              onJumpSearch(e.shiftKey ? -1 : 1);
            }
          }}
        />
        {activeKeyword && onJumpSearch && (
          <span className="acf-log-search-nav" data-testid="log-search-nav">
            <span
              className={`acf-log-search-counter${
                searchMatchCount === 0 ? ' acf-log-search-counter--empty' : ''
              }`}
              data-testid="log-search-counter"
              aria-live="polite"
              aria-label={t('execDetail.log.searchMatchCountAria', {
                current: searchCurrentDisplay,
                total: searchMatchCount,
              })}
            >
              {`${searchCurrentDisplay} / ${searchMatchCount}`}
            </span>
            <button
              type="button"
              className="acf-log-search-step"
              data-testid="log-search-prev"
              disabled={searchMatchCount === 0}
              title={t('execDetail.log.searchPrev')}
              aria-label={t('execDetail.log.searchPrev')}
              onClick={() => onJumpSearch(-1)}
            >
              <UpOutlined />
            </button>
            <button
              type="button"
              className="acf-log-search-step"
              data-testid="log-search-next"
              disabled={searchMatchCount === 0}
              title={t('execDetail.log.searchNext')}
              aria-label={t('execDetail.log.searchNext')}
              onClick={() => onJumpSearch(1)}
            >
              <DownOutlined />
            </button>
          </span>
        )}
      </span>
      <Select<LogLevelFilter>
        size="small"
        style={{ minWidth: 112 }}
        aria-label={t('execDetail.log.levelFilterAria')}
        value={levelFilter}
        loading={loadingFilteredLogs}
        disabled={loadingFilteredLogs}
        onChange={onLevelFilterChange}
        options={[
          { value: LOG_LEVEL_FILTER_ALL, label: t('execDetail.log.levelAll') },
          ...LOG_LEVEL_VALUES.map((lv) => ({ value: lv, label: lv })),
        ]}
      />
      <Checkbox
        checked={wrapLines}
        onChange={(e) => onWrapLinesChange(e.target.checked)}
        data-testid="log-wrap-toggle"
      >
        {t('execLog.wrapLines')}
      </Checkbox>
      <Button
        size="small"
        icon={<CopyOutlined />}
        disabled={!displayLogs}
        onClick={async () => {
          const ok = await copyText(displayLogs);
          if (ok) message.success(t('execDetail.log.copied'));
          else message.error(t('execDetail.log.copyFailed'));
        }}
      >
        {t('execDetail.log.copy')}
      </Button>
      <Button
        size="small"
        icon={<DownloadOutlined />}
        disabled={!displayLogs}
        onClick={() => {
          const blob = new Blob([displayLogs], { type: 'text/plain;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `exec-${execId}-${new Date().toISOString().slice(0, 10)}.log`;
          a.click();
          URL.revokeObjectURL(url);
        }}
      >
        {t('execDetail.log.download')}
      </Button>
    </Space>
  );
}
