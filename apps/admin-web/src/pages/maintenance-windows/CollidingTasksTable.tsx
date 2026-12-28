/**
 * 碰撞定时任务明细表（复用于冻结日历、影响预估抽屉及新建/编辑冲突预演区）。
 */
import { useMemo } from 'react';
import type { ColumnsType } from 'antd/es/table';
import { Empty, Popover, Space, Table, Tag, Tooltip, Typography } from 'antd';
import {
  ClockCircleOutlined,
  ExclamationCircleOutlined,
  InfoCircleOutlined,
  StopOutlined,
} from '@ant-design/icons';
import { Link } from 'react-router-dom';

import { formatDateTime } from '../../utils/timeFormat';
import {
  formatFixedRateSeconds,
  modeLabel,
  resolveProjectName,
} from './formatters';
import type {
  BiFn,
  CollidingTaskSummary,
  ProjectSelectOption,
} from './types';

const { Text } = Typography;

export interface CollidingTasksTableProps {
  tasks: CollidingTaskSummary[];
  windowNamesMap?: ReadonlyMap<string, string>;
  projectsMap: ReadonlyMap<string, ProjectSelectOption>;
  bi: BiFn;
  compact?: boolean;
  loading?: boolean;
  emptyText?: string;
}

export default function CollidingTasksTable({
  tasks,
  windowNamesMap,
  projectsMap,
  bi,
  compact = false,
  loading = false,
  emptyText,
}: CollidingTasksTableProps) {
  const columns = useMemo<ColumnsType<CollidingTaskSummary>>(() => {
    const base: ColumnsType<CollidingTaskSummary> = [
      {
        title: bi('定时任务与触发规则', 'Scheduled Task & Trigger'),
        key: 'task',
        width: compact ? 220 : 260,
        render: (_, row) => {
          const triggerSummary =
            row.triggerType === 'fixed_rate'
              ? formatFixedRateSeconds(row.fixedRate, bi)
              : row.cronExpression || '—';
          return (
            <Space orientation="vertical" size={2}>
              <Link to={`/tasks/${encodeURIComponent(row.taskId)}`}>
                <Text strong>{row.taskName}</Text>
              </Link>
              <Space size={6} wrap>
                <Tag className="mw-mono" style={{ margin: 0, fontSize: 11 }}>
                  {triggerSummary}
                </Tag>
                {row.timezone && (
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    {row.timezone}
                  </Text>
                )}
              </Space>
              {!compact && (
                <Space size={4} wrap>
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    {resolveProjectName(row.projectId, projectsMap, bi)}
                  </Text>
                  {row.tags.slice(0, 3).map((tag) => (
                    <Tag key={tag} style={{ margin: 0, fontSize: 11 }}>
                      {tag}
                    </Tag>
                  ))}
                  {row.tags.length > 3 && (
                    <Text type="secondary" style={{ fontSize: 11 }}>
                      +{row.tags.length - 3}
                    </Text>
                  )}
                </Space>
              )}
            </Space>
          );
        },
      },
      {
        title: bi('碰撞 / 计划次数', 'Colliding / Scheduled'),
        key: 'counts',
        width: 150,
        sorter: (a, b) => a.collidingRunsCount - b.collidingRunsCount,
        defaultSortOrder: 'descend',
        render: (_, row) => (
          <Space orientation="vertical" size={2}>
            <Text strong className="mw-mono">
              {row.collidingRunsCount} / {row.totalScheduledRunsInRange}
            </Text>
            <Text type="secondary" style={{ fontSize: 11 }}>
              {bi('次计划运行命中', 'scheduled runs impacted')}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('生效策略分布', 'Policy Modes'),
        key: 'modes',
        width: compact ? 180 : 210,
        render: (_, row) => (
          <Space size={4} wrap>
            {row.blockedRunsCount > 0 && (
              <Tooltip title={modeLabel('freeze_block', bi)}>
                <Tag color="error" icon={<StopOutlined />} style={{ margin: 0 }}>
                  {modeLabel('freeze_block', bi)} · {row.blockedRunsCount}
                </Tag>
              </Tooltip>
            )}
            {row.approvalRequiredRunsCount > 0 && (
              <Tooltip title={modeLabel('require_approval', bi)}>
                <Tag
                  color="warning"
                  icon={<ExclamationCircleOutlined />}
                  style={{ margin: 0 }}
                >
                  {modeLabel('require_approval', bi)} ·{' '}
                  {row.approvalRequiredRunsCount}
                </Tag>
              </Tooltip>
            )}
            {row.advisoryRunsCount > 0 && (
              <Tooltip title={modeLabel('advisory', bi)}>
                <Tag
                  color="processing"
                  icon={<InfoCircleOutlined />}
                  style={{ margin: 0 }}
                >
                  {modeLabel('advisory', bi)} · {row.advisoryRunsCount}
                </Tag>
              </Tooltip>
            )}
          </Space>
        ),
      },
    ];

    if (!compact && windowNamesMap && windowNamesMap.size > 0) {
      base.push({
        title: bi('碰撞窗口', 'Matched Windows'),
        key: 'windows',
        width: 180,
        render: (_, row) => (
          <Space size={4} wrap>
            {row.matchedWindowIds.slice(0, 2).map((wid) => (
              <Tag key={wid} style={{ margin: 0, fontSize: 11 }}>
                {windowNamesMap.get(wid) ?? (wid === 'draft' ? bi('当前草稿', 'Draft') : wid.slice(0, 8))}
              </Tag>
            ))}
            {row.matchedWindowIds.length > 2 && (
              <Text type="secondary" style={{ fontSize: 11 }}>
                +{row.matchedWindowIds.length - 2}
              </Text>
            )}
          </Space>
        ),
      });
    }

    base.push({
      title: bi('代表性碰撞时刻样本', 'Sample Collision Timestamps'),
      key: 'samples',
      width: compact ? 210 : 280,
      render: (_, row) => {
        const samples = row.sampleCollisionTimes ?? [];
        if (samples.length === 0) {
          return <Text type="secondary">—</Text>;
        }
        const visibleCount = compact ? 2 : 3;
        const visible = samples.slice(0, visibleCount);
        const hiddenCount = samples.length - visible.length;
        return (
          <Space size={4} wrap>
            {visible.map((iso) => (
              <span key={iso} className="mw-sample-chip">
                <ClockCircleOutlined style={{ marginRight: 4, fontSize: 10 }} />
                {formatDateTime(iso)}
              </span>
            ))}
            {hiddenCount > 0 && (
              <Popover
                title={bi(
                  `全部碰撞时刻样本（共 ${samples.length} 条）`,
                  `All Sample Timestamps (${samples.length})`,
                )}
                content={
                  <Space orientation="vertical" size={4}>
                    {samples.map((iso) => (
                      <Text key={iso} className="mw-mono" style={{ fontSize: 12 }}>
                        {formatDateTime(iso)}
                      </Text>
                    ))}
                  </Space>
                }
              >
                <Tag style={{ margin: 0, cursor: 'pointer', fontSize: 11 }}>
                  +{hiddenCount}
                </Tag>
              </Popover>
            )}
          </Space>
        );
      },
    });

    return base;
  }, [bi, compact, projectsMap, windowNamesMap]);

  if (!loading && tasks.length === 0) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={
          emptyText ??
          bi(
            '当前时间范围内未发现与维护窗口碰撞的定时任务',
            'No scheduled tasks collide with maintenance windows in this range',
          )
        }
      />
    );
  }

  return (
    <Table<CollidingTaskSummary>
      rowKey="taskId"
      size="small"
      loading={loading}
      columns={columns}
      dataSource={tasks}
      scroll={{ x: compact ? 760 : 980 }}
      pagination={
        tasks.length > (compact ? 5 : 10)
          ? {
              pageSize: compact ? 5 : 10,
              showSizeChanger: !compact,
              size: 'small',
            }
          : false
      }
    />
  );
}
