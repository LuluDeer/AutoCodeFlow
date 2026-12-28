/**
 * 展开维护窗口实例时间轴列表子组件。
 */
import { Button, Empty, Space, Tag, Typography } from 'antd';
import {
  CalendarOutlined,
  ClockCircleOutlined,
  ExperimentOutlined,
  SafetyOutlined,
} from '@ant-design/icons';

import { SectionBlock } from '../../components/ui/page-kit';
import { formatDateTime } from '../../utils/timeFormat';
import {
  modeLabel,
  modeTagColor,
  modeToneClass,
  resolveProjectName,
  scheduleTypeLabel,
} from './formatters';
import type {
  BiFn,
  CalendarWindowOccurrence,
  ProjectSelectOption,
} from './types';

const { Text } = Typography;

export interface WindowOccurrencesListProps {
  occurrences: CalendarWindowOccurrence[];
  selectedDay: string | null;
  projectsMap: ReadonlyMap<string, ProjectSelectOption>;
  onInspectImpactById: (windowId: string) => void;
  bi: BiFn;
}

export default function WindowOccurrencesList({
  occurrences,
  selectedDay,
  projectsMap,
  onInspectImpactById,
  bi,
}: WindowOccurrencesListProps) {
  return (
    <SectionBlock
      title={bi('维护窗口展开时间轴', 'Expanded Window Occurrences')}
      description={
        selectedDay
          ? bi(
              `已按 ${selectedDay} (UTC) 过滤（共 ${occurrences.length} 段实例）`,
              `Filtered to ${selectedDay} (UTC) — ${occurrences.length} occurrence(s)`,
            )
          : bi(
              `当前查询区间内共展开 ${occurrences.length} 段维护窗口实例`,
              `${occurrences.length} window occurrence(s) expanded in range`,
            )
      }
    >
      {occurrences.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={bi(
            '该时间范围内暂无生效的维护窗口实例',
            'No maintenance window occurrences in this timeframe',
          )}
        />
      ) : (
        <div className="mw-occurrence-list">
          {occurrences.slice(0, 30).map((occ) => (
            <div
              key={`${occ.windowId}-${occ.occurrenceStartsAt}`}
              className={`mw-occurrence-row ${modeToneClass(occ.mode)}`}
            >
              <Space orientation="vertical" size={4}>
                <Space wrap size={8}>
                  <Tag color={modeTagColor(occ.mode)} style={{ margin: 0 }}>
                    {modeLabel(occ.mode, bi)}
                  </Tag>
                  <Text strong>{occ.name}</Text>
                  <Tag style={{ margin: 0 }}>
                    {scheduleTypeLabel(occ.scheduleType, bi)}
                  </Tag>
                  {!occ.enabled && (
                    <Tag color="default" style={{ margin: 0 }}>
                      {bi('已停用', 'Disabled')}
                    </Tag>
                  )}
                  {occ.allowEmergencyOverride && (
                    <Tag
                      color="cyan"
                      icon={<SafetyOutlined />}
                      style={{ margin: 0 }}
                    >
                      {bi('允许紧急覆盖', 'Override')}
                    </Tag>
                  )}
                </Space>
                <Space wrap size={12}>
                  <Text
                    type="secondary"
                    className="mw-mono"
                    style={{ fontSize: 12 }}
                  >
                    <CalendarOutlined style={{ marginRight: 5 }} />
                    {formatDateTime(occ.startsAt)} → {formatDateTime(occ.endsAt)}
                  </Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    <ClockCircleOutlined style={{ marginRight: 4 }} />
                    {occ.timezone}
                  </Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {resolveProjectName(occ.projectId, projectsMap, bi)}
                  </Text>
                  {occ.taskTags.map((tag) => (
                    <Tag key={tag} style={{ margin: 0, fontSize: 11 }}>
                      {tag}
                    </Tag>
                  ))}
                </Space>
              </Space>

              <Space wrap size={10}>
                <Tag
                  color={occ.collidingExecutionCount > 0 ? 'volcano' : 'green'}
                  style={{ margin: 0 }}
                >
                  {bi(
                    `碰撞 ${occ.collidingTaskCount} 任务 / ${occ.collidingExecutionCount} 次运行`,
                    `${occ.collidingTaskCount} task(s) / ${occ.collidingExecutionCount} run(s)`,
                  )}
                </Tag>
                {occ.windowId !== 'draft' && (
                  <Button
                    size="small"
                    icon={<ExperimentOutlined />}
                    onClick={() => onInspectImpactById(occ.windowId)}
                  >
                    {bi('影响预估', 'Impact')}
                  </Button>
                )}
              </Space>
            </div>
          ))}
          {occurrences.length > 30 && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {bi(
                `仅展示前 30 条实例（共 ${occurrences.length} 条），点击上方日期柱可聚焦单日明细。`,
                `Showing first 30 of ${occurrences.length} occurrences — click a day bar above to narrow down.`,
              )}
            </Text>
          )}
        </div>
      )}
    </SectionBlock>
  );
}
