import React from 'react';
import Icon from '../../components/Icon';
import { formatLocaleDateTime } from '../../i18n';

type Translate = (key: string, ...args: (string | number | boolean)[]) => string;

export interface HistoryDetailRecord {
  executionId: string;
  taskId: string;
  taskName: string;
  startTime: number;
  endTime?: number;
  status?: 'running' | 'success' | 'failed';
  exitCode?: number;
  errorMessage?: string;
}

interface HistoryDetailPanelProps {
  selected: HistoryDetailRecord | null;
  isNarrow: boolean;
  detailRef: React.RefObject<HTMLElement | null>;
  closeBtnRef: React.RefObject<HTMLButtonElement | null>;
  exportingId: string | null;
  recentSameTask: HistoryDetailRecord[];
  /** LG-02：该任务从最近一次算起连续失败的次数（0 = 没有连败）。 */
  consecutiveFailures: number;
  /** LG-02：recentSameTask 里被追加的「更早的成功记录」；没有则为 null。 */
  lastSuccess: HistoryDetailRecord | null;
  /** LG-02：上次成功距当前选中项的间隔文案（如「3 天前」）；空串则不显示。 */
  lastSuccessGap: string;
  /** LG-25：按错误信息分类出的配置分区链接；null = 整块不渲染。 */
  relatedSetting: { label: string; onClick: () => void } | null;
  copyIdButton: React.ReactNode;
  statusBadge: (status?: string) => React.ReactNode;
  statusTone: (status?: string) => string;
  statusText: (status?: string) => string;
  taskLabelOf: (r: HistoryDetailRecord) => string;
  formatTime: (ts?: number) => string;
  runDurationText: (run: HistoryDetailRecord) => string;
  onClose: () => void;
  onViewLog: (run: HistoryDetailRecord) => void;
  onRevealLog: (executionId: string) => void;
  onExportLog: (executionId: string) => void;
  onSelectRunId: (executionId: string) => void;
  t: Translate;
}

/** LG-02：「同任务最近」标题旁的结论性提示（没有可陈述的规律时返回空串）。 */
function recentSummaryText(
  consecutiveFailures: number,
  rows: HistoryDetailRecord[],
  t: Translate,
): string {
  if (consecutiveFailures >= 2) return t('historyx.detail.recentStreak', consecutiveFailures);
  // 没有连败，但展示的近邻全是失败（例如选中项本身是成功、此前连续失败）。
  if (rows.length >= 2 && rows.every((run) => run.status === 'failed')) {
    return t('historyx.detail.recentAllFailed', rows.length);
  }
  return '';
}

/**
 * 历史台账右侧详情面板（>=1400px 常驻并排；<1400px 带遮罩抽屉；<900px 整宽详情层）。
 */
export default function HistoryDetailPanel({
  selected,
  isNarrow,
  detailRef,
  closeBtnRef,
  exportingId,
  recentSameTask,
  consecutiveFailures,
  lastSuccess,
  lastSuccessGap,
  relatedSetting,
  copyIdButton,
  statusBadge,
  statusTone,
  statusText,
  taskLabelOf,
  formatTime,
  runDurationText,
  onClose,
  onViewLog,
  onRevealLog,
  onExportLog,
  onSelectRunId,
  t,
}: HistoryDetailPanelProps) {
  const titleText = selected ? taskLabelOf(selected) : t('historyx.detail.title');

  return (
    <>
      {selected && isNarrow && (
        <div className="historyx-drawer-backdrop" aria-hidden="true" onClick={onClose} />
      )}
      {/* A11Y-R22：<1400px 的带遮罩抽屉是模态对话框；宽屏并排面板是页面内
          区域，不能冒充 dialog（否则读屏会以为整页被模态遮住）。 */}
      <aside
        id={selected ? `history-runs-${selected.executionId}` : undefined}
        ref={detailRef}
        className={`historyx-detail${selected ? ' has-selection' : ' is-empty'}${isNarrow ? ' is-drawer' : ''}`}
        aria-label={t('historyx.detail.title')}
        role={selected && isNarrow ? 'dialog' : undefined}
        aria-modal={selected && isNarrow ? true : undefined}
        tabIndex={selected && isNarrow ? -1 : undefined}
      >
        <div className="historyx-detail-head">
          <h2 className="historyx-detail-title" title={selected ? titleText : undefined}>
            {titleText}
          </h2>
          <button
            ref={closeBtnRef}
            type="button"
            className="btn btn-sm historyx-detail-close"
            onClick={onClose}
            aria-label={t('historyx.detail.close')}
            title={t('historyx.detail.close')}
          ><Icon name="close" /></button>
        </div>

        {!selected ? (
          <p className="historyx-detail-guide">{t('historyx.detail.empty')}</p>
        ) : (
          <div className="historyx-detail-body">
            <div className="historyx-detail-status">
              {statusBadge(selected.status)}
              <span className="historyx-detail-duration">{runDurationText(selected)}</span>
            </div>

            <dl className="historyx-facts">
              <div className="historyx-fact">
                <dt>{t('historyx.detail.start')}</dt>
                <dd title={selected.startTime ? formatLocaleDateTime(selected.startTime) : undefined}>{formatTime(selected.startTime)}</dd>
              </div>
              <div className="historyx-fact">
                <dt>{t('historyx.detail.end')}</dt>
                <dd title={selected.endTime ? formatLocaleDateTime(selected.endTime) : undefined}>
                  {selected.endTime !== undefined
                    ? formatTime(selected.endTime)
                    : selected.status === 'running'
                      ? t('historyx.detail.running')
                      : '—'}
                </dd>
              </div>
              <div className="historyx-fact">
                <dt>{t('historyx.detail.duration')}</dt>
                <dd>{runDurationText(selected)}</dd>
              </div>
              <div className="historyx-fact">
                <dt>{t('historyx.detail.exitCode')}</dt>
                <dd>{selected.exitCode !== undefined ? String(selected.exitCode) : '—'}</dd>
              </div>
            </dl>

            <section className="historyx-section">
              <h3 className="historyx-section-title">{t('historyx.detail.execId')}</h3>
              <div className="historyx-id-row">
                <code className="historyx-detail-id" title={selected.executionId}>{selected.executionId}</code>
                {copyIdButton}
              </div>
            </section>

            <section className="historyx-section">
              <h3 className="historyx-section-title">{t('historyx.detail.error')}</h3>
              {selected.errorMessage ? (
                <p className="historyx-detail-error">{selected.errorMessage}</p>
              ) : selected.status === 'failed' ? (
                <p className="historyx-detail-error">
                  {selected.exitCode !== undefined ? t('history.run.exitCode', selected.exitCode) : t('historyx.detail.noError')}
                </p>
              ) : (
                <p className="historyx-detail-noerror">{t('historyx.detail.noError')}</p>
              )}
            </section>

            <div className="historyx-detail-actions">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => onViewLog(selected)}
              ><Icon name="terminal" /> {t('historyx.detail.viewLog')}</button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onRevealLog(selected.executionId)}
              ><Icon name="external" /> {t('historyx.detail.reveal')}</button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onExportLog(selected.executionId)}
                disabled={exportingId === selected.executionId}
              ><Icon name="download" /> {t('history.exportLog')}</button>
            </div>

            {/* LG-25：看完失败后的下一步。至多一个链接；分类不出时整块不渲染。 */}
            {relatedSetting && (
              <section className="historyx-section" data-testid="history-related-setting">
                <h3 className="historyx-section-title">{t('historyx.detail.related')}</h3>
                <div className="historyx-related">
                  <span className="historyx-related-text">{t('historyx.detail.relatedHint')}</span>
                  <button
                    type="button"
                    className="btn btn-sm historyx-related-link"
                    onClick={relatedSetting.onClick}
                  ><Icon name="gear" /> {relatedSetting.label}</button>
                </div>
              </section>
            )}

            {recentSameTask.length > 0 && (
              <section className="historyx-section" data-testid="history-recent">
                <div className="historyx-recent-head">
                  <h3 className="historyx-section-title">{t('historyx.detail.recentTitle')}</h3>
                  {(() => {
                    const summary = recentSummaryText(consecutiveFailures, recentSameTask, t);
                    return summary ? (
                      <span
                        className={`historyx-recent-summary${consecutiveFailures >= 2 ? ' is-streak' : ''}`}
                        data-testid="history-recent-summary"
                      >{summary}</span>
                    ) : null;
                  })()}
                </div>
                <div className="historyx-recent">
                  {recentSameTask.map((run) => {
                    const active = run.executionId === selected.executionId;
                    // 被追加的「更早的成功记录」是连续失败的起点锚点。
                    const isAnchor = lastSuccess !== null && run.executionId === lastSuccess.executionId;
                    return (
                      <button
                        key={run.executionId}
                        type="button"
                        className={`historyx-recent-row${active ? ' is-active' : ''}${isAnchor ? ' historyx-recent-anchor' : ''}`}
                        onClick={() => onSelectRunId(run.executionId)}
                        aria-current={active ? 'true' : undefined}
                        data-anchor={isAnchor ? 'last-success' : undefined}
                      >
                        <span className={`historyx-status-dot ${statusTone(run.status)}`} aria-hidden="true" />
                        <span className="historyx-recent-time">{formatTime(run.startTime)}</span>
                        {isAnchor ? (
                          <span className="historyx-recent-gap">
                            {lastSuccessGap
                              ? t('historyx.detail.lastSuccessAgo', lastSuccessGap)
                              : t('historyx.detail.lastSuccess')}
                          </span>
                        ) : (
                          <span className="historyx-recent-dur">{runDurationText(run)}</span>
                        )}
                        <span className={`historyx-recent-status ${statusTone(run.status)}`}>{statusText(run.status)}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        )}
      </aside>
    </>
  );
}
