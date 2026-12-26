/**
 * Tab 1：可视化冻结日历与定时任务碰撞时间轴（对接 `GET /maintenance-windows/calendar`）。
 */
import { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Col,
  Row,
  Segmented,
  Select,
  Skeleton,
  Space,
  Switch,
  Typography,
  theme,
} from 'antd';
import { ReloadOutlined, WarningOutlined } from '@ant-design/icons';

import {
  CALENDAR_RANGE_PRESETS,
  type CalendarRangePresetDays,
} from '../../api/maintenanceWindows';
import StateError from '../../components/StateError';
import { MetricTile, SectionBlock } from '../../components/ui/page-kit';
import { formatDateTime } from '../../utils/timeFormat';
import CollidingTasksTable from './CollidingTasksTable';
import DailyIntensityChart from './DailyIntensityChart';
import WindowOccurrencesList from './WindowOccurrencesList';
import type {
  BiFn,
  CalendarWindowOccurrence,
  MaintenanceCalendarResponse,
  ProjectSelectOption,
} from './types';

const { Text } = Typography;

export interface FreezeCalendarTabProps {
  calendar: MaintenanceCalendarResponse | null;
  loading: boolean;
  error: unknown;
  rangeDays: CalendarRangePresetDays;
  onRangeDaysChange: (days: CalendarRangePresetDays) => void;
  projectId: string | undefined;
  onProjectIdChange: (projectId: string | undefined) => void;
  includeDisabled: boolean;
  onIncludeDisabledChange: (checked: boolean) => void;
  onRefresh: () => void;
  onInspectImpactById: (windowId: string) => void;
  projects: ProjectSelectOption[];
  projectsMap: ReadonlyMap<string, ProjectSelectOption>;
  bi: BiFn;
}

function occurrenceOverlapsUtcDay(
  occ: CalendarWindowOccurrence,
  dayIso: string,
): boolean {
  const dayStart = Date.parse(`${dayIso}T00:00:00.000Z`);
  if (Number.isNaN(dayStart)) return true;
  const dayEnd = dayStart + 86_400_000;
  const occStart = Date.parse(occ.startsAt);
  const occEnd = Date.parse(occ.endsAt);
  if (Number.isNaN(occStart) || Number.isNaN(occEnd)) return true;
  return occStart < dayEnd && occEnd > dayStart;
}

export default function FreezeCalendarTab({
  calendar,
  loading,
  error,
  rangeDays,
  onRangeDaysChange,
  projectId,
  onProjectIdChange,
  includeDisabled,
  onIncludeDisabledChange,
  onRefresh,
  onInspectImpactById,
  projects,
  projectsMap,
  bi,
}: FreezeCalendarTabProps) {
  const { token } = theme.useToken();
  const [selectedDay, setSelectedDay] = useState<string | null>(null);

  const dailyBuckets = useMemo(
    () => calendar?.dailyBuckets ?? [],
    [calendar?.dailyBuckets],
  );

  const effectiveSelectedDay = useMemo(() => {
    if (!selectedDay) return null;
    return dailyBuckets.some((b) => b.date === selectedDay) ? selectedDay : null;
  }, [dailyBuckets, selectedDay]);

  const windowNamesMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const occ of calendar?.windows ?? []) {
      map.set(occ.windowId, occ.name);
    }
    return map;
  }, [calendar?.windows]);

  const filteredOccurrences = useMemo(() => {
    const list = calendar?.windows ?? [];
    if (!effectiveSelectedDay) return list;
    return list.filter((occ) =>
      occurrenceOverlapsUtcDay(occ, effectiveSelectedDay),
    );
  }, [calendar?.windows, effectiveSelectedDay]);

  const rangeOptions = useMemo(
    () =>
      CALENDAR_RANGE_PRESETS.map((days) => ({
        value: days,
        label: bi(`未来 ${days} 天`, `Next ${days}d`),
      })),
    [bi],
  );

  const summary = calendar?.summary;

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <div className="mw-calendar-toolbar">
        <Space wrap size={12}>
          <Segmented<CalendarRangePresetDays>
            value={rangeDays}
            options={rangeOptions}
            onChange={(val) => {
              setSelectedDay(null);
              onRangeDaysChange(val);
            }}
          />
          <Select<string>
            allowClear
            showSearch
            optionFilterProp="label"
            style={{ minWidth: 210 }}
            value={projectId}
            placeholder={bi('全部项目作用域', 'All Project Scopes')}
            onChange={(val) => onProjectIdChange(val)}
            options={projects.map((p) => ({ value: p.id, label: p.name }))}
          />
          <Space size={6}>
            <Switch
              size="small"
              checked={includeDisabled}
              onChange={onIncludeDisabledChange}
            />
            <Text type="secondary" style={{ fontSize: 13 }}>
              {bi('时间轴显示已停用窗口', 'Show Disabled Windows')}
            </Text>
          </Space>
        </Space>

        <Space size={8}>
          {calendar && (
            <Text type="secondary" className="mw-mono" style={{ fontSize: 12 }}>
              {formatDateTime(calendar.rangeStart)} →{' '}
              {formatDateTime(calendar.rangeEnd)}
            </Text>
          )}
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={onRefresh}
          >
            {bi('刷新日历', 'Refresh')}
          </Button>
        </Space>
      </div>

      {error ? (
        <StateError
          error={error}
          onRetry={onRefresh}
          title={bi('冻结日历加载失败', 'Failed to load freeze calendar')}
        />
      ) : null}

      {summary?.truncatedTasks && (
        <Alert
          type="warning"
          showIcon
          icon={<WarningOutlined />}
          title={bi(
            '定时任务扫描已达到单次上限（5,000 条），请按项目过滤以获得精确碰撞视图。',
            'Scheduled task scan hit the per-request limit (5,000 tasks). Filter by project for complete precision.',
          )}
        />
      )}

      {loading && !calendar ? (
        <Skeleton active paragraph={{ rows: 6 }} />
      ) : (
        <>
          <Row gutter={[16, 16]}>
            <Col xs={24} sm={12} lg={6}>
              <MetricTile
                label={bi('展开窗口实例', 'Window Occurrences')}
                value={summary?.totalOccurrences ?? 0}
                hint={bi(
                  `来自 ${summary?.totalWindows ?? 0} 条维护窗口规则`,
                  `From ${summary?.totalWindows ?? 0} window rule(s)`,
                )}
              />
            </Col>
            <Col xs={24} sm={12} lg={6}>
              <MetricTile
                label={bi('碰撞定时任务', 'Colliding Tasks')}
                value={summary?.collidingTaskCount ?? 0}
                hint={bi(
                  `已扫描 ${summary?.totalScheduledTasksScanned ?? 0} 个启用态定时任务`,
                  `Scanned ${summary?.totalScheduledTasksScanned ?? 0} active scheduled tasks`,
                )}
                valueColor={
                  (summary?.collidingTaskCount ?? 0) > 0
                    ? token.colorWarning
                    : token.colorSuccess
                }
              />
            </Col>
            <Col xs={24} sm={12} lg={6}>
              <MetricTile
                label={bi('冻结阻断次数', 'Blocked Runs')}
                value={summary?.blockedExecutions ?? 0}
                hint={bi(
                  `总碰撞运行 ${summary?.totalCollidingExecutions ?? 0} 次`,
                  `${summary?.totalCollidingExecutions ?? 0} total colliding runs`,
                )}
                valueColor={
                  (summary?.blockedExecutions ?? 0) > 0
                    ? token.colorError
                    : undefined
                }
              />
            </Col>
            <Col xs={24} sm={12} lg={6}>
              <MetricTile
                label={bi('需审批 / 提醒次数', 'Approval / Advisory Runs')}
                value={`${summary?.approvalRequiredExecutions ?? 0} / ${summary?.advisoryExecutions ?? 0}`}
                hint={bi(
                  '分别对应 require_approval 与 advisory 策略',
                  'require_approval / advisory runs',
                )}
                valueColor={
                  (summary?.approvalRequiredExecutions ?? 0) > 0
                    ? token.colorWarning
                    : token.colorPrimary
                }
              />
            </Col>
          </Row>

          <DailyIntensityChart
            dailyBuckets={dailyBuckets}
            selectedDay={effectiveSelectedDay}
            onSelectDay={setSelectedDay}
            bi={bi}
          />

          <WindowOccurrencesList
            occurrences={filteredOccurrences}
            selectedDay={effectiveSelectedDay}
            projectsMap={projectsMap}
            onInspectImpactById={onInspectImpactById}
            bi={bi}
          />

          <SectionBlock
            title={bi('受影响的定时任务碰撞清单', 'Colliding Scheduled Tasks')}
            description={bi(
              '列出区间内至少有 1 次计划执行落入启用维护窗口的 Cron / FixedRate 任务及其代表性碰撞时刻样本。',
              'Active Cron & FixedRate tasks with at least one scheduled run colliding with an enabled maintenance window.',
            )}
          >
            <CollidingTasksTable
              tasks={calendar?.collidingTasks ?? []}
              windowNamesMap={windowNamesMap}
              projectsMap={projectsMap}
              loading={loading}
              bi={bi}
            />
          </SectionBlock>
        </>
      )}
    </Space>
  );
}
