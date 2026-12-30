/**
 * Tab 2：维护窗口规则管理表（对接 `GET / PATCH / DELETE /maintenance-windows`）。
 */
import { useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Button,
  Input,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import {
  ClearOutlined,
  DeleteOutlined,
  EditOutlined,
  ExperimentOutlined,
  GlobalOutlined,
  PlusOutlined,
  ProjectOutlined,
  ReloadOutlined,
  SafetyOutlined,
  SearchOutlined,
} from '@ant-design/icons';

import {
  MAINTENANCE_WINDOW_MODES,
  MAINTENANCE_WINDOW_SCHEDULE_TYPES,
  type MaintenanceWindowMode,
  type MaintenanceWindowScheduleType,
} from '../../api/maintenanceWindows';
import StateError from '../../components/StateError';
import { formatDateTime } from '../../utils/timeFormat';
import {
  formatWindowScheduleSummary,
  modeLabel,
  modeTagColor,
  resolveProjectName,
  scheduleTypeLabel,
} from './formatters';
import type {
  BiFn,
  MaintenanceWindowItem,
  ProjectSelectOption,
} from './types';

const { Text } = Typography;

export interface WindowsTableFilters {
  search: string;
  mode?: MaintenanceWindowMode;
  scheduleType?: MaintenanceWindowScheduleType;
  enabled?: boolean;
  projectId?: string;
  page: number;
  pageSize: number;
}

export interface WindowsManagementTabProps {
  items: MaintenanceWindowItem[];
  total: number;
  loading: boolean;
  error: unknown;
  filters: WindowsTableFilters;
  onFiltersChange: (patch: Partial<WindowsTableFilters>) => void;
  onResetFilters: () => void;
  onRefresh: () => void;
  onCreate: () => void;
  onEdit: (item: MaintenanceWindowItem) => void;
  onDelete: (item: MaintenanceWindowItem) => Promise<void>;
  onToggleEnabled: (
    item: MaintenanceWindowItem,
    nextEnabled: boolean,
  ) => Promise<void>;
  onOpenImpact: (item: MaintenanceWindowItem) => void;
  projects: ProjectSelectOption[];
  projectsMap: ReadonlyMap<string, ProjectSelectOption>;
  isAdmin: boolean;
  bi: BiFn;
}

interface BuildColumnsArgs {
  bi: BiFn;
  isAdmin: boolean;
  togglingId: string | null;
  deletingId: string | null;
  projectsMap: ReadonlyMap<string, ProjectSelectOption>;
  onOpenImpact: (item: MaintenanceWindowItem) => void;
  onEdit: (item: MaintenanceWindowItem) => void;
  onTriggerToggle: (item: MaintenanceWindowItem, checked: boolean) => void;
  onTriggerDelete: (item: MaintenanceWindowItem) => Promise<void>;
}

function buildWindowColumns({
  bi,
  isAdmin,
  togglingId,
  deletingId,
  projectsMap,
  onOpenImpact,
  onEdit,
  onTriggerToggle,
  onTriggerDelete,
}: BuildColumnsArgs): ColumnsType<MaintenanceWindowItem> {
  return [
    {
      title: bi('维护窗口名称', 'Window Name'),
      key: 'name',
      width: 240,
      render: (_, row) => (
        <Space orientation="vertical" size={2}>
          <Space size={6} wrap>
            <Text strong>{row.name}</Text>
            {row.allowEmergencyOverride && (
              <Tooltip
                title={bi(
                  '允许运维/审批流执行紧急覆盖放行',
                  'Emergency override allowed',
                )}
              >
                <Tag
                  color="cyan"
                  icon={<SafetyOutlined />}
                  style={{ margin: 0, fontSize: 11 }}
                >
                  {bi('可覆盖', 'Override')}
                </Tag>
              </Tooltip>
            )}
          </Space>
          {row.description && (
            <Text
              type="secondary"
              ellipsis={{ tooltip: row.description }}
              style={{ fontSize: 12, maxWidth: 220 }}
            >
              {row.description}
            </Text>
          )}
        </Space>
      ),
    },
    {
      title: bi('策略模式', 'Policy Mode'),
      dataIndex: 'mode',
      key: 'mode',
      width: 140,
      render: (mode: MaintenanceWindowMode) => (
        <Tag color={modeTagColor(mode)} style={{ margin: 0 }}>
          {modeLabel(mode, bi)}
        </Tag>
      ),
    },
    {
      title: bi('排程配置', 'Schedule'),
      key: 'schedule',
      width: 270,
      render: (_, row) => (
        <Space orientation="vertical" size={2}>
          <Tag style={{ margin: 0, width: 'fit-content' }}>
            {scheduleTypeLabel(row.scheduleType, bi)}
          </Tag>
          <Text className="mw-mono" style={{ fontSize: 12 }}>
            {formatWindowScheduleSummary(row, bi)}
          </Text>
        </Space>
      ),
    },
    {
      title: bi('作用域与标签', 'Scope & Tags'),
      key: 'scope',
      width: 210,
      render: (_, row) => (
        <Space orientation="vertical" size={4}>
          <Tag
            color={row.projectId ? 'blue' : 'purple'}
            icon={row.projectId ? <ProjectOutlined /> : <GlobalOutlined />}
            style={{ margin: 0, width: 'fit-content' }}
          >
            {resolveProjectName(row.projectId, projectsMap, bi)}
          </Tag>
          <Space size={4} wrap>
            {row.taskTags.length === 0 ? (
              <Text type="secondary" style={{ fontSize: 11 }}>
                {bi('匹配作用域内全部任务', 'All tasks in scope')}
              </Text>
            ) : (
              <>
                {row.taskTags.slice(0, 3).map((tag) => (
                  <Tag key={tag} style={{ margin: 0, fontSize: 11 }}>
                    {tag}
                  </Tag>
                ))}
                {row.taskTags.length > 3 && (
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    +{row.taskTags.length - 3}
                  </Text>
                )}
              </>
            )}
          </Space>
        </Space>
      ),
    },
    {
      title: bi('状态', 'Status'),
      key: 'enabled',
      width: 100,
      render: (_, row) => {
        const toggleNode = (
          <Switch
            size="small"
            checked={row.enabled}
            disabled={!isAdmin}
            loading={togglingId === row.id}
            checkedChildren={bi('启用', 'On')}
            unCheckedChildren={bi('停用', 'Off')}
            onChange={(checked) => onTriggerToggle(row, checked)}
          />
        );
        return isAdmin ? (
          toggleNode
        ) : (
          <Tooltip title={bi('仅管理员可启停维护窗口', 'Admin only')}>
            {toggleNode}
          </Tooltip>
        );
      },
    },
    {
      title: bi('更新时间', 'Updated'),
      dataIndex: 'updatedAt',
      key: 'updatedAt',
      width: 155,
      render: (iso: string) => (
        <Text type="secondary" className="mw-mono" style={{ fontSize: 12 }}>
          {formatDateTime(iso)}
        </Text>
      ),
    },
    {
      title: bi('操作', 'Actions'),
      key: 'actions',
      fixed: 'right',
      width: 225,
      render: (_, row) => (
        <Space size={4}>
          <Button
            size="small"
            icon={<ExperimentOutlined />}
            onClick={() => onOpenImpact(row)}
          >
            {bi('影响预估', 'Impact')}
          </Button>
          {isAdmin && (
            <>
              <Button
                size="small"
                icon={<EditOutlined />}
                onClick={() => onEdit(row)}
              >
                {bi('编辑', 'Edit')}
              </Button>
              <Button
                size="small"
                danger
                icon={<DeleteOutlined />}
                aria-label={bi('删除', 'Delete')}
                onClick={(event) => {
                  void dangerPopconfirm({
                    title: bi('确认删除该维护窗口？', 'Delete maintenance window?'),
                    description: bi(
                      `删除「${row.name}」后将立即解除其冻结/审批约束，不可恢复。`,
                      `Deleting "${row.name}" immediately removes its schedule rules and cannot be undone.`,
                    ),
                    okText: bi('删除', 'Delete'),
                    cancelText: bi('取消', 'Cancel'),
                    okButtonProps: { loading: deletingId === row.id },
                    event,
                  }).then((ok) => {
                    if (ok) onTriggerDelete(row);
                  });
                }}
              />
            </>
          )}
        </Space>
      ),
    },
  ];
}

export default function WindowsManagementTab({
  items,
  total,
  loading,
  error,
  filters,
  onFiltersChange,
  onResetFilters,
  onRefresh,
  onCreate,
  onEdit,
  onDelete,
  onToggleEnabled,
  onOpenImpact,
  projects,
  projectsMap,
  isAdmin,
  bi,
}: WindowsManagementTabProps) {
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const hasActiveFilters = Boolean(
    filters.search.trim() ||
      filters.mode ||
      filters.scheduleType ||
      filters.enabled !== undefined ||
      filters.projectId,
  );

  const columns = useMemo(
    () =>
      buildWindowColumns({
        bi,
        isAdmin,
        togglingId,
        deletingId,
        projectsMap,
        onOpenImpact,
        onEdit,
        onTriggerToggle: (row, checked) => {
          setTogglingId(row.id);
          void onToggleEnabled(row, checked).finally(() =>
            setTogglingId((curr) => (curr === row.id ? null : curr)),
          );
        },
        onTriggerDelete: (row) => {
          setDeletingId(row.id);
          return onDelete(row).finally(() =>
            setDeletingId((curr) => (curr === row.id ? null : curr)),
          );
        },
      }),
    [
      bi,
      deletingId,
      isAdmin,
      onDelete,
      onEdit,
      onOpenImpact,
      onToggleEnabled,
      projectsMap,
      togglingId,
    ],
  );

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <div className="mw-calendar-toolbar">
        <Space wrap size={10}>
          <Input
            allowClear
            prefix={<SearchOutlined />}
            style={{ width: 220 }}
            value={filters.search}
            placeholder={bi('搜索窗口名称或备注…', 'Search name or notes…')}
            onChange={(e) =>
              onFiltersChange({ search: e.target.value, page: 1 })
            }
          />
          <Select<MaintenanceWindowMode>
            allowClear
            style={{ width: 155 }}
            value={filters.mode}
            placeholder={bi('策略模式', 'Policy Mode')}
            onChange={(val) => onFiltersChange({ mode: val, page: 1 })}
            options={MAINTENANCE_WINDOW_MODES.map((m) => ({
              value: m,
              label: modeLabel(m, bi),
            }))}
          />
          <Select<MaintenanceWindowScheduleType>
            allowClear
            style={{ width: 145 }}
            value={filters.scheduleType}
            placeholder={bi('排程形态', 'Schedule Type')}
            onChange={(val) => onFiltersChange({ scheduleType: val, page: 1 })}
            options={MAINTENANCE_WINDOW_SCHEDULE_TYPES.map((st) => ({
              value: st,
              label: scheduleTypeLabel(st, bi),
            }))}
          />
          <Select<'enabled' | 'disabled'>
            allowClear
            style={{ width: 120 }}
            value={
              filters.enabled === true
                ? 'enabled'
                : filters.enabled === false
                  ? 'disabled'
                  : undefined
            }
            placeholder={bi('启用状态', 'Status')}
            onChange={(val) =>
              onFiltersChange({
                enabled:
                  val === 'enabled'
                    ? true
                    : val === 'disabled'
                      ? false
                      : undefined,
                page: 1,
              })
            }
            options={[
              { value: 'enabled', label: bi('已启用', 'Enabled') },
              { value: 'disabled', label: bi('已停用', 'Disabled') },
            ]}
          />
          <Select<string>
            allowClear
            showSearch
            optionFilterProp="label"
            style={{ width: 185 }}
            value={filters.projectId}
            placeholder={bi('按项目筛选', 'Filter by Project')}
            onChange={(val) => onFiltersChange({ projectId: val, page: 1 })}
            options={projects.map((p) => ({ value: p.id, label: p.name }))}
          />
          {hasActiveFilters && (
            <Button icon={<ClearOutlined />} onClick={onResetFilters}>
              {bi('重置', 'Reset')}
            </Button>
          )}
        </Space>

        <Space size={8}>
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={onRefresh}
          >
            {bi('刷新', 'Refresh')}
          </Button>
          {isAdmin && (
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={onCreate}
            >
              {bi('新建维护窗口', 'New Window')}
            </Button>
          )}
        </Space>
      </div>

      {error ? (
        <StateError
          error={error}
          onRetry={onRefresh}
          title={bi('维护窗口列表加载失败', 'Failed to load maintenance windows')}
        />
      ) : null}

      <Table<MaintenanceWindowItem>
        rowKey="id"
        loading={loading}
        columns={columns}
        dataSource={items}
        scroll={{ x: 1180 }}
        pagination={{
          current: filters.page,
          pageSize: filters.pageSize,
          total,
          showSizeChanger: true,
          pageSizeOptions: ['20', '50', '100'],
          showTotal: (count) =>
            bi(`共 ${count} 条维护窗口`, `${count} maintenance window(s)`),
          onChange: (page, pageSize) => onFiltersChange({ page, pageSize }),
        }}
      />
    </Space>
  );
}
