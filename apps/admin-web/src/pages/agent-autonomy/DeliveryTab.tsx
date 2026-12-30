/**
 * W3-3：定时投递 Tab。
 *
 * 列出本人名下定时任务（后端按 createdBy 归属过滤），支持新建 / 编辑 / 立即执行 /
 * 暂停 / 恢复 / 删除。计划字段对齐后端 CreateDeliveryDto；非法 cron 由后端解析拒建。
 */
import { useState } from 'react';
import {
  Button,
  Input,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { ColumnsType } from 'antd/es/table';
import {
  agentAutonomyApi,
  type DeliveryStatus,
  type ScheduledDelivery,
} from './api';
import DeliveryModal from './DeliveryModal';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';

const { Text } = Typography;

const STATUS_COLOR: Record<DeliveryStatus, string> = {
  active: 'green',
  paused: 'default',
  completed: 'blue',
  disabled_error: 'red',
};

const STATUS_T_KEY: Record<DeliveryStatus, string> = {
  active: 'agentAutonomy.delivery.statusActive',
  paused: 'agentAutonomy.delivery.statusPaused',
  completed: 'agentAutonomy.delivery.statusCompleted',
  disabled_error: 'agentAutonomy.delivery.statusDisabledError',
};

interface DeliveryTabProps {
  /** 面板绑定的会话 ID；缺省时新建投递需在表单侧补目标会话。 */
  sessionId?: string;
}

export default function DeliveryTab({ sessionId }: DeliveryTabProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [sessionInput, setSessionInput] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ScheduledDelivery | null>(null);

  const effectiveSessionId = sessionId ?? sessionInput.trim();

  const listQuery = useQuery({
    queryKey: ['agent-autonomy-deliveries'],
    queryFn: () => agentAutonomyApi.listDeliveries({ limit: 100 }),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['agent-autonomy-deliveries'] });
  };

  const runMutation = useMutation({
    mutationFn: (id: string) => agentAutonomyApi.runDelivery(id),
    onSuccess: invalidate,
    onError: (err) => showApiError(err),
  });
  const pauseMutation = useMutation({
    mutationFn: (id: string) => agentAutonomyApi.pauseDelivery(id),
    onSuccess: invalidate,
    onError: (err) => showApiError(err),
  });
  const resumeMutation = useMutation({
    mutationFn: (id: string) => agentAutonomyApi.resumeDelivery(id),
    onSuccess: invalidate,
    onError: (err) => showApiError(err),
  });
  const removeMutation = useMutation({
    mutationFn: (id: string) => agentAutonomyApi.removeDelivery(id),
    onSuccess: invalidate,
    onError: (err) => showApiError(err),
  });

  const statusLabel = (status: DeliveryStatus) => t(STATUS_T_KEY[status]);

  const columns: ColumnsType<ScheduledDelivery> = [
    {
      title: t('agentAutonomy.delivery.promptLabel'),
      dataIndex: 'prompt',
      ellipsis: true,
      render: (prompt: string) => <Text>{prompt}</Text>,
    },
    {
      title: t('agentAutonomy.delivery.type'),
      dataIndex: 'scheduleType',
      width: 100,
      render: (type: 'once' | 'cron') =>
        type === 'once'
          ? t('agentAutonomy.delivery.typeOnce')
          : t('agentAutonomy.delivery.typeCron'),
    },
    {
      title: t('agentAutonomy.delivery.scheduleType'),
      key: 'schedule',
      width: 180,
      render: (_, row) =>
        row.scheduleType === 'once'
          ? formatDateTime(row.runAt)
          : row.cronExpression ?? '—',
    },
    {
      title: t('agentAutonomy.delivery.nextRunAt'),
      dataIndex: 'nextRunAt',
      width: 170,
      render: (value: string | null) => (value ? formatDateTime(value) : '—'),
    },
    {
      title: t('agentAutonomy.delivery.lastDeliveredAt'),
      dataIndex: 'lastDeliveredAt',
      width: 170,
      render: (value: string | null) => (value ? formatDateTime(value) : '—'),
    },
    { title: t('agentAutonomy.delivery.failureCount'), dataIndex: 'failureCount', width: 90 },
    {
      title: t('agentAutonomy.delivery.status'),
      dataIndex: 'status',
      width: 130,
      render: (status: DeliveryStatus) => (
        <Tag color={STATUS_COLOR[status] ?? 'default'}>{statusLabel(status)}</Tag>
      ),
    },
    {
      title: t('agentAutonomy.common.submit'),
      key: 'actions',
      width: 250,
      render: (_, row) => (
        <Space>
          <Button
            size="small"
            data-testid={`run-now-${row.id}`}
            loading={runMutation.isPending && runMutation.variables === row.id}
            disabled={row.status === 'completed'}
            onClick={() => runMutation.mutate(row.id)}
          >
            {t('agentAutonomy.delivery.actionRunNow')}
          </Button>
          {row.status === 'paused' ? (
            <Button
              size="small"
              data-testid={`resume-${row.id}`}
              onClick={() => resumeMutation.mutate(row.id)}
            >
              {t('agentAutonomy.delivery.actionResume')}
            </Button>
          ) : (
            <Button
              size="small"
              data-testid={`pause-${row.id}`}
              disabled={row.status !== 'active'}
              onClick={() => pauseMutation.mutate(row.id)}
            >
              {t('agentAutonomy.delivery.actionPause')}
            </Button>
          )}
          <Button
            size="small"
            onClick={() => {
              setEditing(row);
              setModalOpen(true);
            }}
          >
            {t('agentAutonomy.delivery.actionEdit')}
          </Button>
          <Button
            size="small"
            danger
            onClick={(event) => {
              void dangerPopconfirm({
                title: t('agentAutonomy.delivery.deleteConfirm'),
                event,
              }).then((confirmed) => {
                if (confirmed) removeMutation.mutate(row.id);
              });
            }}
          >
            {t('agentAutonomy.delivery.actionDelete')}
          </Button>
        </Space>
      ),
    },
  ];

  return (
    <Space orientation="vertical" style={{ width: '100%' }}>
      {!sessionId && (
        <Input
          allowClear
          value={sessionInput}
          onChange={(e) => setSessionInput(e.target.value)}
          placeholder={t('agentAutonomy.panel.sessionIdInput')}
        />
      )}
      <Space>
        <Button
          type="primary"
          disabled={!effectiveSessionId}
          onClick={() => {
            setEditing(null);
            setModalOpen(true);
          }}
        >
          {t('agentAutonomy.delivery.createButton')}
        </Button>
      </Space>
      <Table
        rowKey="id"
        loading={listQuery.isLoading}
        columns={columns}
        dataSource={listQuery.data ?? []}
        pagination={false}
        locale={{ emptyText: t('agentAutonomy.delivery.empty') }}
      />
      <DeliveryModal
        open={modalOpen}
        sessionId={effectiveSessionId}
        editing={editing}
        onClose={() => setModalOpen(false)}
        onSubmitted={invalidate}
      />
    </Space>
  );
}
