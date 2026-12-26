/**
 * 单维护窗口干跑影响预估抽屉（对接 `POST /maintenance-windows/:id/impact`）。
 *
 * 展示目标窗口元数据、未来 7 天与 30 天并排影响汇总卡、即将展开的窗口实例及受影响任务明细。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Col,
  Descriptions,
  Drawer,
  Empty,
  Row,
  Segmented,
  Skeleton,
  Space,
  Tag,
  Typography,
} from 'antd';
import {
  CalendarOutlined,
  ExclamationCircleOutlined,
  InfoCircleOutlined,
  ReloadOutlined,
  SafetyOutlined,
  StopOutlined,
  WarningOutlined,
} from '@ant-design/icons';

import {
  CALENDAR_RANGE_PRESETS,
  estimateMaintenanceImpact,
  type CalendarRangePresetDays,
} from '../../api/maintenanceWindows';
import StateError from '../../components/StateError';
import { formatDateTime } from '../../utils/timeFormat';
import CollidingTasksTable from './CollidingTasksTable';
import {
  formatWindowScheduleSummary,
  modeLabel,
  modeTagColor,
  modeToneClass,
  resolveProjectName,
  scheduleTypeLabel,
} from './formatters';
import type {
  BiFn,
  ImpactHorizonSummary,
  MaintenanceWindowItem,
  ProjectSelectOption,
  WindowImpactResponse,
} from './types';

const { Text } = Typography;

export interface ImpactPreviewDrawerProps {
  open: boolean;
  windowId: string | null;
  initialWindow?: MaintenanceWindowItem | null;
  onClose: () => void;
  projectsMap: ReadonlyMap<string, ProjectSelectOption>;
  bi: BiFn;
}

function HorizonSummaryCard({
  title,
  summary,
  bi,
}: {
  title: string;
  summary: ImpactHorizonSummary;
  bi: BiFn;
}) {
  return (
    <div className="mw-impact-card">
      <Space
        style={{ width: '100%', justifyContent: 'space-between' }}
        wrap
      >
        <Text strong>{title}</Text>
        <Text type="secondary" className="mw-mono" style={{ fontSize: 11 }}>
          {formatDateTime(summary.rangeStart)} →{' '}
          {formatDateTime(summary.rangeEnd)}
        </Text>
      </Space>

      <div className="mw-impact-stat-row">
        <div className="mw-impact-stat-box">
          <div className="mw-impact-stat-val">{summary.windowOccurrences}</div>
          <div className="mw-impact-stat-lbl">
            {bi('窗口展开次数', 'Occurrences')}
          </div>
        </div>
        <div className="mw-impact-stat-box">
          <div className="mw-impact-stat-val">{summary.affectedTaskCount}</div>
          <div className="mw-impact-stat-lbl">
            {bi('受影响任务', 'Affected Tasks')}
          </div>
        </div>
        <div className="mw-impact-stat-box">
          <div className="mw-impact-stat-val">
            {summary.affectedExecutionCount}
          </div>
          <div className="mw-impact-stat-lbl">
            {bi('受影响运行次数', 'Impacted Runs')}
          </div>
        </div>
      </div>

      <Space size={6} wrap style={{ marginTop: 10 }}>
        <Tag color="error" icon={<StopOutlined />} style={{ margin: 0 }}>
          {bi('阻断', 'Blocked')}: {summary.blockedExecutionCount}
        </Tag>
        <Tag
          color="warning"
          icon={<ExclamationCircleOutlined />}
          style={{ margin: 0 }}
        >
          {bi('需审批', 'Approval')}: {summary.approvalRequiredExecutionCount}
        </Tag>
        <Tag
          color="processing"
          icon={<InfoCircleOutlined />}
          style={{ margin: 0 }}
        >
          {bi('提醒', 'Advisory')}: {summary.advisoryExecutionCount}
        </Tag>
      </Space>
    </div>
  );
}

export default function ImpactPreviewDrawer({
  open,
  windowId,
  initialWindow,
  onClose,
  projectsMap,
  bi,
}: ImpactPreviewDrawerProps) {
  const [horizonDays, setHorizonDays] = useState<CalendarRangePresetDays>(30);
  const [data, setData] = useState<WindowImpactResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const abortRef = useRef<AbortController | null>(null);

  const loadImpact = useCallback(
    async (id: string, days: CalendarRangePresetDays) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setLoading(true);
      setError(null);
      try {
        const res = await estimateMaintenanceImpact(
          id,
          { days },
          ctrl.signal,
        );
        if (!ctrl.signal.aborted) {
          setData(res);
        }
      } catch (err: unknown) {
        if (!ctrl.signal.aborted) {
          setError(err);
        }
      } finally {
        if (!ctrl.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (!open || !windowId) {
      abortRef.current?.abort();
      setData(null);
      setError(null);
      return;
    }
    void loadImpact(windowId, horizonDays);
    return () => {
      abortRef.current?.abort();
    };
  }, [open, windowId, horizonDays, loadImpact]);

  const targetWin = data?.window ?? initialWindow ?? null;

  return (
    <Drawer
      open={open}
      size={740}
      destroyOnHidden
      onClose={onClose}
      title={
        <Space wrap size={8}>
          <span>{bi('维护窗口影响面干跑预估', 'Maintenance Impact Preview')}</span>
          {targetWin && (
            <Tag color={modeTagColor(targetWin.mode)} style={{ margin: 0 }}>
              {modeLabel(targetWin.mode, bi)}
            </Tag>
          )}
        </Space>
      }
      extra={
        <Space size={8}>
          <Segmented<CalendarRangePresetDays>
            size="small"
            value={horizonDays}
            onChange={(val) => setHorizonDays(val)}
            options={CALENDAR_RANGE_PRESETS.map((d) => ({
              value: d,
              label: bi(`${d} 天明细`, `${d}d Detail`),
            }))}
          />
          {windowId && (
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => void loadImpact(windowId, horizonDays)}
            >
              {bi('重算', 'Recalculate')}
            </Button>
          )}
        </Space>
      }
    >
      <Space orientation="vertical" size={16} style={{ width: '100%' }}>
        {targetWin && (
          <Descriptions
            bordered
            size="small"
            column={{ xs: 1, sm: 2 }}
            items={[
              {
                key: 'name',
                label: bi('窗口名称', 'Window'),
                children: <Text strong>{targetWin.name}</Text>,
              },
              {
                key: 'scope',
                label: bi('作用域', 'Scope'),
                children: (
                  <Space size={4} wrap>
                    <Tag style={{ margin: 0 }}>
                      {resolveProjectName(targetWin.projectId, projectsMap, bi)}
                    </Tag>
                    {targetWin.taskTags.map((tag) => (
                      <Tag key={tag} style={{ margin: 0, fontSize: 11 }}>
                        {tag}
                      </Tag>
                    ))}
                  </Space>
                ),
              },
              {
                key: 'schedule',
                label: bi('排程规则', 'Schedule'),
                span: 'filled',
                children: (
                  <Space wrap size={8}>
                    <Tag style={{ margin: 0 }}>
                      {scheduleTypeLabel(targetWin.scheduleType, bi)}
                    </Tag>
                    <Text className="mw-mono" style={{ fontSize: 12 }}>
                      {formatWindowScheduleSummary(targetWin, bi)}
                    </Text>
                    {targetWin.allowEmergencyOverride && (
                      <Tag
                        color="cyan"
                        icon={<SafetyOutlined />}
                        style={{ margin: 0 }}
                      >
                        {bi('允许紧急覆盖', 'Override Allowed')}
                      </Tag>
                    )}
                  </Space>
                ),
              },
            ]}
          />
        )}

        {targetWin && !targetWin.enabled && (
          <Alert
            type="info"
            showIcon
            title={bi(
              '该维护窗口当前处于停用状态：本次干跑按「假定启用」估算其实际生效后的定时任务影响面。',
              'This window is currently disabled. Dry-run estimation evaluates impact assuming it is enabled.',
            )}
          />
        )}

        {error ? (
          <StateError
            error={error}
            onRetry={
              windowId ? () => void loadImpact(windowId, horizonDays) : undefined
            }
            title={bi('影响面预估失败', 'Failed to estimate maintenance impact')}
          />
        ) : null}

        {loading && !data ? (
          <Skeleton active paragraph={{ rows: 8 }} />
        ) : data ? (
          <>
            {data.truncatedTasks && (
              <Alert
                type="warning"
                showIcon
                icon={<WarningOutlined />}
                title={bi(
                  '定时任务扫描达到单次上限，统计结果可能为下界估计。',
                  'Scheduled task scan reached per-request limit; counts represent a lower bound.',
                )}
              />
            )}

            <Row gutter={[12, 12]}>
              <Col xs={24} md={12}>
                <HorizonSummaryCard
                  title={bi('未来 7 天影响汇总', 'Next 7 Days Impact')}
                  summary={data.next7Days}
                  bi={bi}
                />
              </Col>
              <Col xs={24} md={12}>
                <HorizonSummaryCard
                  title={bi('未来 30 天影响汇总', 'Next 30 Days Impact')}
                  summary={data.next30Days}
                  bi={bi}
                />
              </Col>
            </Row>

            <Space orientation="vertical" size={8} style={{ width: '100%' }}>
              <Space
                style={{ width: '100%', justifyContent: 'space-between' }}
                wrap
              >
                <Text strong>
                  {bi(
                    `未来 ${data.horizonDays} 天受影响定时任务（${data.affectedTasks.length}）`,
                    `Affected Scheduled Tasks — Next ${data.horizonDays}d (${data.affectedTasks.length})`,
                  )}
                </Text>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {bi(
                    `已扫描 ${data.totalScheduledTasksScanned} 个启用态定时任务`,
                    `Scanned ${data.totalScheduledTasksScanned} active tasks`,
                  )}
                </Text>
              </Space>
              <CollidingTasksTable
                tasks={data.affectedTasks}
                projectsMap={projectsMap}
                compact
                loading={loading}
                bi={bi}
                emptyText={bi(
                  `未来 ${data.horizonDays} 天内该窗口不会与任何启用态定时任务发生碰撞`,
                  `No active scheduled tasks collide with this window in the next ${data.horizonDays} days`,
                )}
              />
            </Space>

            <Space orientation="vertical" size={8} style={{ width: '100%' }}>
              <Text strong>
                {bi(
                  `即将生效的窗口实例（${data.upcomingOccurrences.length}）`,
                  `Upcoming Window Occurrences (${data.upcomingOccurrences.length})`,
                )}
              </Text>
              {data.upcomingOccurrences.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={bi(
                    `未来 ${data.horizonDays} 天内该窗口无展开实例`,
                    `No window occurrences scheduled in the next ${data.horizonDays} days`,
                  )}
                />
              ) : (
                <div className="mw-occurrence-list">
                  {data.upcomingOccurrences.slice(0, 15).map((occ) => (
                    <div
                      key={`${occ.windowId}-${occ.occurrenceStartsAt}`}
                      className={`mw-occurrence-row ${modeToneClass(occ.mode)}`}
                    >
                      <Text className="mw-mono" style={{ fontSize: 12 }}>
                        <CalendarOutlined style={{ marginRight: 6 }} />
                        {formatDateTime(occ.startsAt)} →{' '}
                        {formatDateTime(occ.endsAt)}
                      </Text>
                      <Tag
                        color={
                          occ.collidingExecutionCount > 0 ? 'volcano' : 'green'
                        }
                        style={{ margin: 0 }}
                      >
                        {bi(
                          `${occ.collidingTaskCount} 任务 · ${occ.collidingExecutionCount} 次碰撞`,
                          `${occ.collidingTaskCount} task(s) · ${occ.collidingExecutionCount} run(s)`,
                        )}
                      </Tag>
                    </div>
                  ))}
                  {data.upcomingOccurrences.length > 15 && (
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {bi(
                        `仅展示前 15 段实例（共 ${data.upcomingOccurrences.length} 段）`,
                        `Showing first 15 of ${data.upcomingOccurrences.length} occurrences`,
                      )}
                    </Text>
                  )}
                </div>
              )}
            </Space>
          </>
        ) : null}
      </Space>
    </Drawer>
  );
}
