/**
 * R16 ST-08：状态页「今日概览」条外提成子组件。
 *
 * 原实现把 80 行汇总 JSX 内联在 StatusWindow 主组件里，体量守卫最长函数体
 * 已顶到基线上限；这里只搬渲染，数据仍由 StatusWindow 的 summarizeToday /
 * concurrencyGauge 现算后传入，不改口径、不新增 IPC。
 */
import React from 'react';
import Icon from '../../components/Icon';
import RunningTaskChip from './RunningTaskChip';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
import { formatRunningDuration, formatRunningMs, type TodaySummary } from './status-helpers';
import type { concurrencyGauge } from '../../concurrency-gauge';

const t = createCfgTexts(resolveRendererLocale(() => navigator.language));

interface TodaySummaryBarProps {
  summary: TodaySummary;
  gauge: ReturnType<typeof concurrencyGauge>;
  nowMs: number;
  onOpen: () => void;
}

export default function TodaySummaryBar({
  summary, gauge, nowMs, onOpen,
}: TodaySummaryBarProps): React.JSX.Element {
  return (
    <button
      type="button"
      className="today-summary"
      onClick={onOpen}
      title={t('status.viewHistory')}
    >
      <span className="today-summary-main">
        {summary.total === 0 ? (
          <span>{t('status.todayNone')}</span>
        ) : (
          <>
            <span>{t('status.todayPrefix')} <b className="today-summary-num">{summary.total}</b> {t('status.todayExecSuffix')}</span>
            <span className="today-summary-sep" aria-hidden="true">·</span>
            <span>{t('status.todayOk')} <b className="today-summary-num is-ok">{summary.success}</b></span>
            <span className="today-summary-sep" aria-hidden="true">·</span>
            <span>{t('status.todayFail')} <b className="today-summary-num is-fail">{summary.failed}</b></span>
            {/* ST-08：running 无 startTime 也计入 total；显式「运行中 N」避免
                概览只说「今日 1 次执行」却看不出是进行中的任务。 */}
            {summary.running > 0 && (
              <>
                <span className="today-summary-sep" aria-hidden="true">·</span>
                <span className="today-summary-running-count">{t('history.chip.running', summary.running)}</span>
              </>
            )}
            {/* 上面的「运行中 N」只数今日（含 ST-08 无 startTime 的进行中），
                下面的并发条按全量 running（可能含昨天遗留），分隔符不能省。 */}
            <span className="today-summary-sep" aria-hidden="true">·</span>
            <span
              className={`today-summary-gauge is-${gauge.state}`}
              title={gauge.known
                ? t('status.concurrencyAria', gauge.running, gauge.max, gauge.percent)
                : t('status.concurrencyAriaUnknown', gauge.running)}
            >
              <span className="today-summary-gauge-label">{t('status.concurrency')}</span>
              <b className="today-summary-gauge-num">
                {gauge.known
                  ? t('status.concurrencyValue', gauge.running, gauge.max)
                  : t('status.concurrencyUnknown', gauge.running)}
              </b>
              {gauge.known && (
                <progress
                  className="today-summary-gauge-bar"
                  value={gauge.percent}
                  max={100}
                  aria-label={t('status.concurrencyAria', gauge.running, gauge.max, gauge.percent)}
                />
              )}
              {gauge.known && (gauge.state === 'full' || gauge.state === 'over') && (
                <span className="today-summary-gauge-tag">
                  {gauge.state === 'over' ? t('status.concurrencyOver') : t('status.concurrencyFull')}
                </span>
              )}
            </span>
            {summary.lastFailedClock && (
              <>
                <span className="today-summary-sep" aria-hidden="true">·</span>
                <span>{t('status.todayLastFail', summary.lastFailedClock)}</span>
              </>
            )}
            {summary.runningTasks.length > 0 && (
              <span className="today-summary-running">
                <Icon name="play" className="today-summary-runicon" />
                {summary.runningTasks.slice(0, 2).map((task) => (
                  <RunningTaskChip
                    key={task.id}
                    name={task.name}
                    duration={formatRunningDuration(task.since, formatRunningMs, (d) => t('status.runningFor', d), nowMs)}
                  />
                ))}
                {summary.runningTasks.length > 2 && (
                  <span className="today-summary-task">+{summary.runningTasks.length - 2}</span>
                )}
              </span>
            )}
          </>
        )}
      </span>
      <Icon name="chevron-right" className="today-summary-arrow icon-xs" />
    </button>
  );
}
