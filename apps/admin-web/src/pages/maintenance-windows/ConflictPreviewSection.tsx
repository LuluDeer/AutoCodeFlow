/**
 * 新建/编辑弹窗内嵌「落库前干跑冲突预演」结果展示面板。
 */
import { Alert, Checkbox, Segmented, Space, Tag, Typography } from 'antd';
import {
  CheckCircleOutlined,
  ExperimentOutlined,
  WarningOutlined,
} from '@ant-design/icons';

import {
  CALENDAR_RANGE_PRESETS,
  type CalendarRangePresetDays,
} from '../../api/maintenanceWindows';
import CollidingTasksTable from './CollidingTasksTable';
import { previewSourceLabel } from './formatters';
import type {
  BiFn,
  ConflictPreviewResponse,
  ProjectSelectOption,
} from './types';

const { Text } = Typography;

export interface ConflictPreviewSectionProps {
  previewDays: CalendarRangePresetDays;
  onPreviewDaysChange: (days: CalendarRangePresetDays) => void;
  includeExisting: boolean;
  onIncludeExistingChange: (checked: boolean) => void;
  previewLoading: boolean;
  previewData: ConflictPreviewResponse | null;
  previewStale: boolean;
  projectsMap: ReadonlyMap<string, ProjectSelectOption>;
  bi: BiFn;
}

export default function ConflictPreviewSection({
  previewDays,
  onPreviewDaysChange,
  includeExisting,
  onIncludeExistingChange,
  previewLoading,
  previewData,
  previewStale,
  projectsMap,
  bi,
}: ConflictPreviewSectionProps) {
  return (
    <div className="mw-preview-panel" data-testid="mw-conflict-preview-panel">
      <div className="mw-preview-header">
        <Space wrap size={8}>
          <ExperimentOutlined />
          <Text strong>
            {bi('落库前冲突干跑预演', 'Pre-Save Dry-Run Conflict Preview')}
          </Text>
          {previewData && (
            <Tag color="blue" style={{ margin: 0 }}>
              {previewSourceLabel(previewData.previewSource, bi)}
            </Tag>
          )}
        </Space>
        <Space wrap size={10}>
          <Segmented<CalendarRangePresetDays>
            size="small"
            value={previewDays}
            onChange={onPreviewDaysChange}
            options={CALENDAR_RANGE_PRESETS.map((d) => ({
              value: d,
              label: bi(`${d} 天`, `${d}d`),
            }))}
          />
          <Checkbox
            checked={includeExisting}
            onChange={(e) => onIncludeExistingChange(e.target.checked)}
          >
            <Text style={{ fontSize: 12 }}>
              {bi('叠加既有启用窗口', 'Include existing windows')}
            </Text>
          </Checkbox>
        </Space>
      </div>

      {previewStale && previewData && (
        <Alert
          type="warning"
          showIcon
          icon={<WarningOutlined />}
          title={bi(
            '排程或作用域参数已变动，请再次点击「预览冲突」刷新干跑结果。',
            'Window parameters changed — click "Preview Conflicts" to refresh.',
          )}
        />
      )}

      {!previewData ? (
        <Text type="secondary" style={{ fontSize: 12 }}>
          {bi(
            '点击左下角「预览冲突」按钮，不保存草稿即可精确扫描该窗口在选定区间内会碰撞的定时任务与执行次数。',
            'Click "Preview Conflicts" below to simulate colliding scheduled tasks and run counts before saving.',
          )}
        </Text>
      ) : (
        <Space orientation="vertical" size={10} style={{ width: '100%' }}>
          <Space wrap size={8}>
            <Tag style={{ margin: 0 }}>
              {bi('窗口展开实例', 'Occurrences')}:{' '}
              {previewData.summary.totalOccurrences}
            </Tag>
            <Tag
              color={
                previewData.summary.collidingTaskCount > 0
                  ? 'volcano'
                  : 'success'
              }
              style={{ margin: 0 }}
            >
              {bi('碰撞任务', 'Colliding Tasks')}:{' '}
              {previewData.summary.collidingTaskCount} /{' '}
              {previewData.summary.totalScheduledTasksScanned}
            </Tag>
            <Tag color="error" style={{ margin: 0 }}>
              {bi('阻断运行', 'Blocked')}:{' '}
              {previewData.summary.blockedExecutions}
            </Tag>
            <Tag color="warning" style={{ margin: 0 }}>
              {bi('需审批运行', 'Approval')}:{' '}
              {previewData.summary.approvalRequiredExecutions}
            </Tag>
            <Tag color="processing" style={{ margin: 0 }}>
              {bi('告警提示', 'Advisory')}:{' '}
              {previewData.summary.advisoryExecutions}
            </Tag>
          </Space>

          {previewData.collidingTasks.length === 0 ? (
            <Alert
              type="success"
              showIcon
              icon={<CheckCircleOutlined />}
              title={bi(
                `太棒了！在所选 ${previewData.rangeDays} 天区间内，该草稿窗口与全部 ${previewData.summary.totalScheduledTasksScanned} 个启用态定时任务均无冲突。`,
                `All clear! Zero collisions across ${previewData.summary.totalScheduledTasksScanned} active scheduled task(s) over ${previewData.rangeDays} day(s).`,
              )}
            />
          ) : (
            <CollidingTasksTable
              tasks={previewData.collidingTasks}
              projectsMap={projectsMap}
              compact
              loading={previewLoading}
              bi={bi}
            />
          )}
        </Space>
      )}
    </div>
  );
}
