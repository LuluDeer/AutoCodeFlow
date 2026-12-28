/**
 * 每日碰撞强度分布柱图子组件（UTC 日历桶可视化 + 单日交互聚焦）。
 */
import { useMemo } from 'react';
import { Button, Empty, Space, Tooltip, Typography } from 'antd';

import type { MaintenanceWindowMode } from '../../api/maintenanceWindows';
import { SectionBlock } from '../../components/ui/page-kit';
import {
  formatBucketShortDate,
  modeLabel,
  modeToneClass,
} from './formatters';
import type { BiFn, CalendarDayBucket } from './types';

const { Text } = Typography;

export interface DailyIntensityChartProps {
  dailyBuckets: CalendarDayBucket[];
  selectedDay: string | null;
  onSelectDay: (day: string | null) => void;
  bi: BiFn;
}

function strictestModeOf(
  modes: MaintenanceWindowMode[],
): MaintenanceWindowMode | null {
  if (modes.includes('freeze_block')) return 'freeze_block';
  if (modes.includes('require_approval')) return 'require_approval';
  if (modes.includes('advisory')) return 'advisory';
  return null;
}

export default function DailyIntensityChart({
  dailyBuckets,
  selectedDay,
  onSelectDay,
  bi,
}: DailyIntensityChartProps) {
  const maxIntensity = useMemo(() => {
    let maxVal = 0;
    for (const bucket of dailyBuckets) {
      if (bucket.collidingExecutionCount > maxVal) {
        maxVal = bucket.collidingExecutionCount;
      }
    }
    return maxVal;
  }, [dailyBuckets]);

  const selectedBucket = useMemo(() => {
    if (!selectedDay) return null;
    return dailyBuckets.find((b) => b.date === selectedDay) ?? null;
  }, [dailyBuckets, selectedDay]);

  return (
    <SectionBlock
      title={bi('每日碰撞强度分布（UTC 日历）', 'Daily Collision Intensity (UTC)')}
      description={bi(
        '柱体高度代表当日落入维护窗口的计划执行次数，颜色按当日最严格策略着色；点击某日可筛选下方窗口实例。',
        'Bar height shows colliding scheduled runs per UTC day, colored by strictest policy mode. Click a day to filter occurrences below.',
      )}
      extra={
        selectedDay ? (
          <Button size="small" onClick={() => onSelectDay(null)}>
            {bi(
              `已选 ${selectedDay} · 清除筛选`,
              `Selected ${selectedDay} · Clear`,
            )}
          </Button>
        ) : undefined
      }
    >
      {dailyBuckets.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={bi('暂无日历时间桶数据', 'No calendar buckets available')}
        />
      ) : (
        <>
          <div className="mw-intensity-scroll">
            <div
              className="mw-intensity-grid"
              style={{
                gridTemplateColumns: `repeat(${dailyBuckets.length}, minmax(${dailyBuckets.length > 15 ? 42 : 56}px, 1fr))`,
              }}
            >
              {dailyBuckets.map((bucket) => {
                const strictMode = strictestModeOf(bucket.modes);
                const tone = modeToneClass(strictMode);
                const { md, weekday } = formatBucketShortDate(bucket.date);
                const hasCollisions = bucket.collidingExecutionCount > 0;
                const heightPct = hasCollisions
                  ? Math.max(
                      16,
                      Math.round(
                        (bucket.collidingExecutionCount /
                          Math.max(1, maxIntensity)) *
                          100,
                      ),
                    )
                  : bucket.activeWindowCount > 0
                    ? 12
                    : 5;
                const isSelected = selectedDay === bucket.date;

                return (
                  <Tooltip
                    key={bucket.date}
                    title={
                      <Space orientation="vertical" size={2}>
                        <Text strong style={{ color: 'inherit' }}>
                          {bucket.date} (UTC)
                        </Text>
                        <span>
                          {bi('生效窗口实例：', 'Active occurrences: ')}
                          {bucket.activeWindowCount}
                        </span>
                        <span>
                          {bi('碰撞任务数：', 'Colliding tasks: ')}
                          {bucket.collidingTaskCount}
                        </span>
                        <span>
                          {bi('碰撞执行次数：', 'Colliding runs: ')}
                          {bucket.collidingExecutionCount}
                        </span>
                        {bucket.modes.length > 0 && (
                          <span>
                            {bi('生效策略：', 'Modes: ')}
                            {bucket.modes
                              .map((m) => modeLabel(m, bi))
                              .join(', ')}
                          </span>
                        )}
                      </Space>
                    }
                  >
                    <button
                      type="button"
                      className={`mw-day-btn${isSelected ? ' mw-day-selected' : ''}`}
                      aria-pressed={isSelected}
                      onClick={() =>
                        onSelectDay(isSelected ? null : bucket.date)
                      }
                    >
                      <span className="mw-day-count">
                        {hasCollisions
                          ? bucket.collidingExecutionCount
                          : bucket.activeWindowCount > 0
                            ? '·'
                            : ''}
                      </span>
                      <div className="mw-day-bar-track">
                        <div
                          className={`mw-day-bar-fill ${tone}`}
                          style={{ height: `${heightPct}%` }}
                        />
                      </div>
                      <span className="mw-day-label-md">{md}</span>
                      <span className="mw-day-label-wk">{weekday}</span>
                      <span className="mw-day-dots">
                        {bucket.modes.map((m) => (
                          <span
                            key={m}
                            className={`mw-mode-dot ${modeToneClass(m)}`}
                          />
                        ))}
                      </span>
                    </button>
                  </Tooltip>
                );
              })}
            </div>
          </div>

          <div className="mw-legend-row">
            <div className="mw-legend-items">
              <span className="mw-legend-item">
                <span
                  className="mw-legend-swatch"
                  style={{ background: 'var(--mw-freeze-dot)' }}
                />
                {modeLabel('freeze_block', bi)}
              </span>
              <span className="mw-legend-item">
                <span
                  className="mw-legend-swatch"
                  style={{ background: 'var(--mw-approval-dot)' }}
                />
                {modeLabel('require_approval', bi)}
              </span>
              <span className="mw-legend-item">
                <span
                  className="mw-legend-swatch"
                  style={{ background: 'var(--mw-advisory-dot)' }}
                />
                {modeLabel('advisory', bi)}
              </span>
              <span className="mw-legend-item">
                <span
                  className="mw-legend-swatch"
                  style={{ background: 'var(--mw-bar-empty)' }}
                />
                {bi('无维护窗口', 'Clear')}
              </span>
            </div>
            {selectedBucket && (
              <Text strong>
                {selectedBucket.date}:{' '}
                {bi(
                  `${selectedBucket.activeWindowCount} 个窗口实例 · ${selectedBucket.collidingTaskCount} 个任务 · ${selectedBucket.collidingExecutionCount} 次碰撞`,
                  `${selectedBucket.activeWindowCount} occurrence(s) · ${selectedBucket.collidingTaskCount} task(s) · ${selectedBucket.collidingExecutionCount} colliding run(s)`,
                )}
              </Text>
            )}
          </div>
        </>
      )}
    </SectionBlock>
  );
}
