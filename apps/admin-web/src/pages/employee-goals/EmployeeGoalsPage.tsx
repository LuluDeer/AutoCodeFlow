/**
 * R40-S1：员工目标与里程碑页面（/employee-goals）。
 *
 * 功能：员工选择器、目标列表 / 状态筛选 / 分页、新建 / 编辑目标、详情抽屉、
 * 里程碑增改删与勾选、目标状态流转（暂停 / 继续 / 等待人工 / 完成 / 取消）。
 *
 * 契约口径：
 * - 列表为服务端 SQL 分页；进度由后端按里程碑重算，前端只展示；
 * - 越权读 / 写由后端收口为 404/403，页面统一走 showApiError 兜底；
 * - 所有可见文案走 i18n（unit `employeeGoals`）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Checkbox,
  DatePicker,
  Drawer,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Progress,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import dayjs from 'dayjs';
import type { Dayjs } from 'dayjs';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { employeeGoalsApi } from './api';
import type {
  AccessibleEmployee,
  Goal,
  GoalDetail,
  GoalMilestone,
  GoalPriority,
  GoalStatus,
  GoalTransitionAction,
  MilestoneStatus,
} from './types';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import { formatProgress, softDisplayProgressForSubtask } from '../../lib/task-progress-model';
import LoadingState from '../../components/LoadingState';
import StateError from '../../components/StateError';
import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';

const { Text, Paragraph } = Typography;

const DEFAULT_PAGE_SIZE = 20;

/** 目标状态 Tag 配色（与既有面板同口径）。 */
const STATUS_TONE: Record<GoalStatus, string> = { active: 'blue', waiting_user: 'orange', paused: 'default', completed: 'green', cancelled: 'default' };
/** 优先级 Tag 配色。 */
const PRIORITY_TONE: Record<GoalPriority, string> = {
  low: 'default', normal: 'default', high: 'orange', urgent: 'red',
};
/** 里程碑状态 Tag 配色。 */
const MILESTONE_STATUS_TONE: Record<MilestoneStatus, string> = {
  pending: 'default', in_progress: 'blue', done: 'green', skipped: 'default',
};

/** 判断错误是否为目标版本冲突（GOAL_VERSION_CONFLICT，HTTP 409）。 */
function isGoalVersionConflict(err: unknown): boolean {
  const data = err as {
    errorCode?: string;
    response?: { data?: { errorCode?: string } };
  } | null;
  const code = data?.errorCode ?? data?.response?.data?.errorCode;
  return code === 'GOAL_VERSION_CONFLICT';
}

type ListState =
  { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; items: Goal[]; total: number };

interface GoalFormValues {
  employeeId: string;
  title: string;
  objective: string;
  priority: GoalPriority;
  dueAt?: Dayjs | null;
  latestSummary?: string;
}

interface MilestoneFormValues {
  title: string;
  note?: string;
  dueAt?: Dayjs | null;
}

/** 状态本地化：逐状态字面量 t()，避免动态键（i18n 守卫静态可判）。 */
function goalStatusLabel(t: ReturnType<typeof useTranslation>['t'], status: GoalStatus): string {
  switch (status) {
    case 'active':
      return t('employeeGoals.status.active');
    case 'waiting_user':
      return t('employeeGoals.status.waiting_user');
    case 'paused':
      return t('employeeGoals.status.paused');
    case 'completed':
      return t('employeeGoals.status.completed');
    case 'cancelled':
      return t('employeeGoals.status.cancelled');
    default:
      return status;
  }
}

function priorityLabel(t: ReturnType<typeof useTranslation>['t'], priority: GoalPriority): string {
  switch (priority) {
    case 'low':
      return t('employeeGoals.priority.low');
    case 'normal':
      return t('employeeGoals.priority.normal');
    case 'high':
      return t('employeeGoals.priority.high');
    case 'urgent':
      return t('employeeGoals.priority.urgent');
    default:
      return priority;
  }
}

function milestoneStatusLabel(t: ReturnType<typeof useTranslation>['t'], status: MilestoneStatus): string {
  switch (status) {
    case 'pending':
      return t('employeeGoals.milestone.status.pending');
    case 'in_progress':
      return t('employeeGoals.milestone.status.in_progress');
    case 'done':
      return t('employeeGoals.milestone.status.done');
    case 'skipped':
      return t('employeeGoals.milestone.status.skipped');
    default:
      return status;
  }
}

// ── 目标操作项（状态 → 可执行流转动作）──────────────────────────────────────

interface GoalActionItem {
  action: GoalTransitionAction;
  label: string;
  tone: 'default' | 'link' | 'danger';
}

/** 按当前状态给出可用流转动作；终态返回空数组。 */
function buildGoalActions(t: ReturnType<typeof useTranslation>['t'], goal: Goal): GoalActionItem[] {
  switch (goal.status) {
    case 'active':
      return [
        {
          action: 'pause',
          label: t('employeeGoals.action.pause'),
          tone: 'default',
        },
        {
          action: 'markWaitingUser',
          label: t('employeeGoals.action.waitingUser'),
          tone: 'default',
        },
        {
          action: 'complete',
          label: t('employeeGoals.action.complete'),
          tone: 'link',
        },
        {
          action: 'cancel',
          label: t('employeeGoals.action.cancel'),
          tone: 'danger',
        },
      ];
    case 'waiting_user':
      return [
        {
          action: 'resume',
          label: t('employeeGoals.action.resume'),
          tone: 'default',
        },
        {
          action: 'complete',
          label: t('employeeGoals.action.complete'),
          tone: 'link',
        },
        {
          action: 'cancel',
          label: t('employeeGoals.action.cancel'),
          tone: 'danger',
        },
      ];
    case 'paused':
      return [
        {
          action: 'resume',
          label: t('employeeGoals.action.resume'),
          tone: 'default',
        },
        {
          action: 'markWaitingUser',
          label: t('employeeGoals.action.waitingUser'),
          tone: 'default',
        },
        {
          action: 'complete',
          label: t('employeeGoals.action.complete'),
          tone: 'link',
        },
        {
          action: 'cancel',
          label: t('employeeGoals.action.cancel'),
          tone: 'danger',
        },
      ];
    default:
      return [];
  }
}

// ── 筛选栏 ──────────────────────────────────────────────────────────────────

interface GoalFilterBarProps {
  employees: AccessibleEmployee[];
  employeeFilter: string;
  statusFilter: GoalStatus | '';
  onEmployeeChange: (value: string | undefined) => void;
  onStatusChange: (value: string | undefined) => void;
  onReload: () => void;
}

function GoalFilterBar({
  employees,
  employeeFilter,
  statusFilter,
  onEmployeeChange,
  onStatusChange,
  onReload,
}: GoalFilterBarProps) {
  const { t } = useTranslation();
  return (
    <Space wrap style={{ marginBottom: 16 }}>
      <Select
        allowClear
        placeholder={t('employeeGoals.filter.employee')}
        style={{ minWidth: 180 }}
        value={employeeFilter || undefined}
        onChange={onEmployeeChange}
        options={employees.map((e) => ({ value: e.id, label: e.name }))}
      />
      <Select
        allowClear
        placeholder={t('employeeGoals.filter.status')}
        style={{ minWidth: 160 }}
        value={statusFilter || undefined}
        onChange={onStatusChange}
        options={(Object.keys(STATUS_TONE) as GoalStatus[]).map((status) => ({
          value: status,
          label: goalStatusLabel(t, status),
        }))}
      />
      <Button icon={<ReloadOutlined />} onClick={onReload}>
        {t('employeeGoals.filter.reload')}
      </Button>
    </Space>
  );
}

// ── 目标列表表格 ────────────────────────────────────────────────────────────

interface GoalListTableProps {
  list: ListState;
  columns: ColumnsType<Goal>;
  page: number;
  pageSize: number;
  onPageChange: (next: number) => void;
  onRetry: () => void;
}

function GoalListTable({ list, columns, page, pageSize, onPageChange, onRetry }: GoalListTableProps) {
  const { t } = useTranslation();
  if (list.status === 'loading') {
    return <LoadingState tip={t('employeeGoals.state.loading')} />;
  }
  if (list.status === 'error') {
    return <StateError error={list.message} onRetry={onRetry} />;
  }
  return (
    <Table
      rowKey="id"
      columns={columns}
      dataSource={list.items}
      pagination={{
        current: page,
        pageSize,
        total: list.total,
        showSizeChanger: false,
        onChange: onPageChange,
      }}
      locale={{
        emptyText: (
          <Empty
            description={
              <Space orientation="vertical">
                <Text>{t('employeeGoals.state.empty')}</Text>
                <Text type="secondary">{t('employeeGoals.state.emptyHint')}</Text>
              </Space>
            }
          />
        ),
      }}
    />
  );
}

// ── 列表列配置 ──────────────────────────────────────────────────────────────

interface GoalColumnsParams {
  t: ReturnType<typeof useTranslation>['t'];
  employeeName: (id: string) => string;
  openDetail: (goal: Goal) => void;
  handleTransition: (goal: Goal, action: GoalTransitionAction) => void;
  goalActions: (goal: Goal) => GoalActionItem[];
}

function buildGoalColumns({
  t,
  employeeName,
  openDetail,
  handleTransition,
  goalActions,
}: GoalColumnsParams): ColumnsType<Goal> {
  return [
    {
      title: t('employeeGoals.column.title'),
      dataIndex: 'title',
      ellipsis: true,
      render: (title: string, goal: Goal) => (
        <Space orientation="vertical" size={0}>
          <Text>{title}</Text>
          {goal.latestSummary ? <Text type="secondary">{goal.latestSummary}</Text> : null}
        </Space>
      ),
    },
    {
      title: t('employeeGoals.column.employee'),
      dataIndex: 'employeeId',
      width: 140,
      render: (id: string) => employeeName(id),
    },
    {
      title: t('employeeGoals.column.status'),
      dataIndex: 'status',
      width: 120,
      render: (status: GoalStatus) => <Tag color={STATUS_TONE[status]}>{goalStatusLabel(t, status)}</Tag>,
    },
    {
      title: t('employeeGoals.column.priority'),
      dataIndex: 'priority',
      width: 100,
      render: (priority: GoalPriority) => <Tag color={PRIORITY_TONE[priority]}>{priorityLabel(t, priority)}</Tag>,
    },
    {
      title: t('employeeGoals.column.progress'),
      dataIndex: 'progress',
      width: 140,
      // 后端按里程碑重算 stored；此处仅派生展示值，永不写回。
      render: (progress: number, goal: Goal) => {
        const display = softDisplayProgressForSubtask({
          stored: progress, status: goal.status, createdAt: goal.createdAt, updatedAt: goal.updatedAt,
        });
        return (
          <Space size={6}>
            <Progress percent={display.display} size="small" style={{ minWidth: 64 }} />
            <Text type="secondary" data-testid="goal-progress-text">{formatProgress(display, 0)}</Text>
          </Space>
        );
      },
    },
    {
      title: t('employeeGoals.column.dueAt'),
      dataIndex: 'dueAt',
      width: 170,
      render: (dueAt: string | null) => (dueAt ? formatDateTime(dueAt) : '—'),
    },
    {
      title: t('employeeGoals.column.actions'),
      key: 'actions',
      width: 220,
      render: (_: unknown, goal: Goal) => (
        <Space size={4} wrap>
          <Button type="link" size="small" onClick={() => openDetail(goal)}>
            {t('employeeGoals.action.view')}
          </Button>
          {goalActions(goal).map((item) =>
            item.action === 'cancel' ? (
              <Popconfirm
                key={item.action}
                title={t('employeeGoals.confirm.cancelGoalTitle')}
                description={t('employeeGoals.confirm.cancelGoal')}
                onConfirm={() => handleTransition(goal, item.action)}
              >
                <Button type="link" size="small" danger>
                  {item.label}
                </Button>
              </Popconfirm>
            ) : (
              <Button
                key={item.action}
                type={item.tone === 'link' ? 'link' : 'default'}
                size="small"
                onClick={() => handleTransition(goal, item.action)}
              >
                {item.label}
              </Button>
            ),
          )}
        </Space>
      ),
    },
  ];
}

export function EmployeeGoalsPage() {
  const { t } = useTranslation();

  const [employees, setEmployees] = useState<AccessibleEmployee[]>([]);
  const [list, setList] = useState<ListState>({ status: 'loading' });
  const [employeeFilter, setEmployeeFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<GoalStatus | ''>('');
  const [page, setPage] = useState(1);
  const [pageSize] = useState(DEFAULT_PAGE_SIZE);

  const [detail, setDetail] = useState<GoalDetail | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  const [goalModalOpen, setGoalModalOpen] = useState(false);
  const [editingGoal, setEditingGoal] = useState<Goal | GoalDetail | null>(null);

  const [milestoneModalOpen, setMilestoneModalOpen] = useState(false);
  const [editingMilestone, setEditingMilestone] = useState<GoalMilestone | null>(null);

  const employeeName = useMemo(() => {
    const map = new Map(employees.map((e) => [e.id, e.name]));
    return (id: string) => map.get(id) ?? id;
  }, [employees]);

  const loadEmployees = useCallback(async (signal?: AbortSignal) => {
    try {
      const data = await employeeGoalsApi.listAccessibleEmployees(signal);
      setEmployees(data);
    } catch (err) {
      showApiError(err);
    }
  }, []);

  const loadGoals = useCallback(
    async (targetPage: number, signal?: AbortSignal) => {
      setList({ status: 'loading' });
      try {
        const result = await employeeGoalsApi.list(
          {
            employeeId: employeeFilter || undefined,
            status: statusFilter || undefined,
            page: targetPage,
            pageSize,
          },
          signal,
        );
        setList({ status: 'ready', items: result.data, total: result.total });
      } catch (err) {
        setList({
          status: 'error',
          message: t('employeeGoals.state.loadFailed'),
        });
        showApiError(err);
      }
    },
    [employeeFilter, statusFilter, pageSize, t],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadEmployees(controller.signal);
    return () => controller.abort();
  }, [loadEmployees]);

  useEffect(() => {
    const controller = new AbortController();
    void loadGoals(page, controller.signal);
    return () => controller.abort();
  }, [loadGoals, page]);

  const refreshDetail = useCallback(async (goalId: string) => {
    try {
      const detail = await employeeGoalsApi.get(goalId);
      setDetail(detail);
    } catch (err) {
      showApiError(err);
    }
  }, []);

  const openDetail = useCallback(
    async (goal: Goal) => {
      setDetailOpen(true);
      setDetail(null);
      await refreshDetail(goal.id);
    },
    [refreshDetail],
  );

  const handleTransition = useCallback(
    async (goal: Goal, action: GoalTransitionAction) => {
      try {
        await employeeGoalsApi.transition(goal.id, action, goal.version);
        message.success(t('employeeGoals.success.transition'));
        await loadGoals(page);
        if (detailOpen && detail?.id === goal.id) {
          await refreshDetail(goal.id);
        }
      } catch (err) {
        if (isGoalVersionConflict(err)) {
          message.warning(t('employeeGoals.state.versionConflict'));
          await loadGoals(page);
          if (detailOpen && detail?.id === goal.id) {
            await refreshDetail(goal.id);
          }
          return;
        }
        showApiError(err);
      }
    },
    [detail?.id, detailOpen, loadGoals, page, refreshDetail, t],
  );

  const goalActions = useCallback((goal: Goal) => buildGoalActions(t, goal), [t]);

  const columns = useMemo(
    () =>
      buildGoalColumns({
        t,
        employeeName,
        openDetail,
        handleTransition,
        goalActions,
      }),
    [employeeName, goalActions, handleTransition, openDetail, t],
  );

  return (
    <PageCanvas>
      <PageHeader
        title={t('employeeGoals.title')}
        description={t('employeeGoals.subtitle')}
        extra={
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => {
              setEditingGoal(null);
              setGoalModalOpen(true);
            }}
          >
            {t('employeeGoals.action.newGoal')}
          </Button>
        }
      />

      <GoalFilterBar
        employees={employees}
        employeeFilter={employeeFilter}
        statusFilter={statusFilter}
        onEmployeeChange={(value) => {
          setEmployeeFilter(value ?? '');
          setPage(1);
        }}
        onStatusChange={(value) => {
          setStatusFilter((value ?? '') as '' | GoalStatus);
          setPage(1);
        }}
        onReload={() => loadGoals(page)}
      />

      <GoalListTable
        list={list}
        columns={columns}
        page={page}
        pageSize={pageSize}
        onPageChange={setPage}
        onRetry={() => loadGoals(page)}
      />

      <GoalModal
        open={goalModalOpen}
        editing={editingGoal}
        employees={employees}
        onClose={() => setGoalModalOpen(false)}
        onSaved={async () => {
          setGoalModalOpen(false);
          await loadGoals(page);
        }}
      />

      <GoalDrawer
        detail={detail}
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        onChanged={async () => {
          if (detail) await refreshDetail(detail.id);
          await loadGoals(page);
        }}
        onEditGoal={(goal) => {
          setEditingGoal(goal);
          setGoalModalOpen(true);
        }}
        onAddMilestone={(goal) => {
          setEditingMilestone(null);
          setDetail(goal);
          setMilestoneModalOpen(true);
        }}
        onEditMilestone={(goal, milestone) => {
          setDetail(goal);
          setEditingMilestone(milestone);
          setMilestoneModalOpen(true);
        }}
      />

      <MilestoneModal
        open={milestoneModalOpen}
        goal={detail}
        editing={editingMilestone}
        onClose={() => setMilestoneModalOpen(false)}
        onSaved={async () => {
          setMilestoneModalOpen(false);
          if (detail) await refreshDetail(detail.id);
        }}
      />
    </PageCanvas>
  );
}

// ── 新建 / 编辑目标弹窗 ────────────────────────────────────────────────────

interface GoalModalProps {
  open: boolean;
  editing: Goal | GoalDetail | null;
  employees: AccessibleEmployee[];
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}

export function GoalModal({ open, editing, employees, onClose, onSaved }: GoalModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<GoalFormValues>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      form.resetFields();
      if (editing) {
        form.setFieldsValue({
          title: editing.title,
          objective: editing.objective,
          priority: editing.priority,
          latestSummary: editing.latestSummary ?? undefined,
          dueAt: editing.dueAt ? dayjs(editing.dueAt) : null,
        });
      } else {
        form.setFieldsValue({ priority: 'normal' });
      }
    }
  }, [open, editing, form]);

  const handleSubmit = async () => {
    let values: GoalFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setSubmitting(true);
    try {
      const dueAt = values.dueAt?.toISOString();
      if (editing) {
        await employeeGoalsApi.update(editing.id, {
          title: values.title,
          objective: values.objective,
          priority: values.priority,
          dueAt,
          latestSummary: values.latestSummary,
          ...(editing.version !== undefined
            ? { expectedVersion: editing.version }
            : {}),
        });
        message.success(t('employeeGoals.success.updated'));
      } else {
        await employeeGoalsApi.create({
          employeeId: values.employeeId,
          title: values.title,
          objective: values.objective,
          priority: values.priority,
          dueAt,
          latestSummary: values.latestSummary,
        });
        message.success(t('employeeGoals.success.created'));
      }
      await onSaved();
    } catch (err) {
      if (isGoalVersionConflict(err)) {
        message.warning(t('employeeGoals.state.versionConflict'));
        await onSaved();
      } else {
        showApiError(err);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={editing ? t('employeeGoals.modal.editGoalTitle') : t('employeeGoals.modal.newGoalTitle')}
      onCancel={onClose}
      onOk={handleSubmit}
      confirmLoading={submitting}
      destroyOnHidden
    >
      <Form form={form} layout="vertical">
        {!editing && (
          <Form.Item name="employeeId" label={t('employeeGoals.modal.field.employee')} rules={[{ required: true }]}>
            <Select
              placeholder={t('employeeGoals.modal.field.employee')}
              options={employees.map((e) => ({ value: e.id, label: e.name }))}
            />
          </Form.Item>
        )}
        <Form.Item name="title" label={t('employeeGoals.modal.field.title')} rules={[{ required: true, max: 200 }]}>
          <Input maxLength={200} placeholder={t('employeeGoals.modal.field.titlePlaceholder')} />
        </Form.Item>
        <Form.Item
          name="objective"
          label={t('employeeGoals.modal.field.objective')}
          rules={[{ required: true, max: 4000 }]}
        >
          <Input.TextArea rows={3} maxLength={4000} placeholder={t('employeeGoals.modal.field.objectivePlaceholder')} />
        </Form.Item>
        <Form.Item name="priority" label={t('employeeGoals.modal.field.priority')}>
          <Select
            options={(
              Object.keys({
                low: 1,
                normal: 1,
                high: 1,
                urgent: 1,
              }) as GoalPriority[]
            ).map((priority) => ({
              value: priority,
              label: priorityLabel(t, priority),
            }))}
          />
        </Form.Item>
        <Form.Item name="dueAt" label={t('employeeGoals.modal.field.dueAt')}>
          <DatePicker showTime style={{ width: '100%' }} />
        </Form.Item>
        <Form.Item name="latestSummary" label={t('employeeGoals.modal.field.summary')}>
          <Input.TextArea rows={2} maxLength={2000} placeholder={t('employeeGoals.modal.field.summaryPlaceholder')} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

// ── 目标详情抽屉 ────────────────────────────────────────────────────────────

interface GoalDrawerProps {
  detail: GoalDetail | null;
  open: boolean;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
  onEditGoal: (goal: GoalDetail) => void;
  onAddMilestone: (goal: GoalDetail) => void;
  onEditMilestone: (goal: GoalDetail, milestone: GoalMilestone) => void;
}

function GoalDrawer({
  detail,
  open,
  onClose,
  onChanged,
  onEditGoal,
  onAddMilestone,
  onEditMilestone,
}: GoalDrawerProps) {
  const { t } = useTranslation();
  const [pendingId, setPendingId] = useState<string | null>(null);

  const toggleMilestone = async (milestone: GoalMilestone, done: boolean) => {
    setPendingId(milestone.id);
    try {
      await employeeGoalsApi.toggleMilestone(milestone.id, done);
      await onChanged();
    } catch (err) {
      showApiError(err);
    } finally {
      setPendingId(null);
    }
  };

  const removeMilestone = async (milestone: GoalMilestone) => {
    try {
      await employeeGoalsApi.removeMilestone(milestone.id);
      message.success(t('employeeGoals.success.milestoneDeleted'));
      await onChanged();
    } catch (err) {
      showApiError(err);
    }
  };

  return (
    <Drawer open={open} onClose={onClose} size={480} title={t('employeeGoals.drawer.title')}>
      {!detail ? (
        <LoadingState tip={t('employeeGoals.state.loading')} />
      ) : (
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          <Space orientation="vertical" size={4}>
            <Text strong>{detail.title}</Text>
            <Space wrap>
              <Tag color={STATUS_TONE[detail.status]}>{goalStatusLabel(t, detail.status)}</Tag>
              <Tag color={PRIORITY_TONE[detail.priority]}>{priorityLabel(t, detail.priority)}</Tag>
              {detail.dueAt ? <Text type="secondary">{formatDateTime(detail.dueAt)}</Text> : null}
            </Space>
          </Space>

          {detail.suggestComplete && <Alert type="info" showIcon title={t('employeeGoals.suggestComplete')} />}

          <div>
            <Text type="secondary">{t('employeeGoals.drawer.objective')}</Text>
            <Paragraph>{detail.objective}</Paragraph>
          </div>

          {detail.latestSummary ? (
            <div>
              <Text type="secondary">{t('employeeGoals.drawer.summary')}</Text>
              <div>{detail.latestSummary}</div>
            </div>
          ) : null}

          {detail.creatorName ? (
            <Text type="secondary">
              {t('employeeGoals.drawer.creator')}: {detail.creatorName}
            </Text>
          ) : null}

          <div>
            <Space style={{ marginBottom: 8 }}>
              <Text strong>{t('employeeGoals.drawer.milestones')}</Text>
              <Button size="small" onClick={() => onAddMilestone(detail)}>
                {t('employeeGoals.action.addMilestone')}
              </Button>
              <Button size="small" onClick={() => onEditGoal(detail)}>
                {t('employeeGoals.action.edit')}
              </Button>
            </Space>

            {detail.milestones.length === 0 ? (
              <Empty description={t('employeeGoals.drawer.emptyMilestones')} />
            ) : (
              <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                {detail.milestones.map((milestone) => (
                  <Space key={milestone.id} align="start" wrap>
                    <Checkbox
                      checked={milestone.status === 'done'}
                      disabled={pendingId === milestone.id}
                      onChange={(e) => toggleMilestone(milestone, e.target.checked)}
                    />
                    <Space orientation="vertical" size={0}>
                      <Space wrap>
                        <Text>{milestone.title}</Text>
                        <Tag color={MILESTONE_STATUS_TONE[milestone.status]}>
                          {milestoneStatusLabel(t, milestone.status)}
                        </Tag>
                      </Space>
                      {milestone.note ? <Text type="secondary">{milestone.note}</Text> : null}
                    </Space>
                    <Button size="small" onClick={() => onEditMilestone(detail, milestone)}>
                      {t('employeeGoals.action.edit')}
                    </Button>
                    <Popconfirm
                      title={t('employeeGoals.confirm.deleteMilestoneTitle')}
                      description={t('employeeGoals.confirm.deleteMilestone')}
                      onConfirm={() => removeMilestone(milestone)}
                    >
                      <Button size="small" danger>
                        {t('employeeGoals.action.delete')}
                      </Button>
                    </Popconfirm>
                  </Space>
                ))}
              </Space>
            )}
          </div>
        </Space>
      )}
    </Drawer>
  );
}

// ── 里程碑新增 / 编辑弹窗 ───────────────────────────────────────────────────

interface MilestoneModalProps {
  open: boolean;
  goal: GoalDetail | null;
  editing: GoalMilestone | null;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}

function MilestoneModal({ open, goal, editing, onClose, onSaved }: MilestoneModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<MilestoneFormValues>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      form.resetFields();
      if (editing) {
        form.setFieldsValue({
          title: editing.title,
          note: editing.note ?? undefined,
          dueAt: editing.dueAt ? dayjs(editing.dueAt) : null,
        });
      }
    }
  }, [open, editing, form]);

  const handleSubmit = async () => {
    let values: MilestoneFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    if (!goal) return;
    setSubmitting(true);
    try {
      const dueAt = values.dueAt?.toISOString();
      if (editing) {
        await employeeGoalsApi.updateMilestone(editing.id, {
          title: values.title,
          note: values.note,
          dueAt,
        });
        message.success(t('employeeGoals.success.milestoneUpdated'));
      } else {
        await employeeGoalsApi.addMilestone(goal.id, {
          title: values.title,
          note: values.note,
          dueAt,
        });
        message.success(t('employeeGoals.success.milestoneAdded'));
      }
      await onSaved();
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={t('employeeGoals.milestone.modal.title')}
      onCancel={onClose}
      onOk={handleSubmit}
      confirmLoading={submitting}
      destroyOnHidden
    >
      <Form form={form} layout="vertical">
        <Form.Item name="title" label={t('employeeGoals.milestone.field.title')} rules={[{ required: true, max: 200 }]}>
          <Input maxLength={200} placeholder={t('employeeGoals.milestone.titlePlaceholder')} />
        </Form.Item>
        <Form.Item name="note" label={t('employeeGoals.milestone.field.note')}>
          <Input.TextArea rows={2} maxLength={2000} placeholder={t('employeeGoals.milestone.notePlaceholder')} />
        </Form.Item>
        <Form.Item name="dueAt" label={t('employeeGoals.milestone.field.dueAt')}>
          <DatePicker showTime style={{ width: '100%' }} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
