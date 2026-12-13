/**
 * 员工详情 · 记忆升格审批面板（R355 §2.2 B-3，ADMIN）。
 *
 * 表格列：申请人 / 记忆预览 / 理由 / 申请时间 / 状态；pending 行提供
 * 「批准 / 拒绝」（note ≤500）。批准生成团队记忆，拒绝不生成；两者都刷新列表。
 * 非 ADMIN 不渲染、不请求（员工详情路由本身为 ADMIN 面，这里再做一层防御）。
 */
import { useCallback, useEffect, useState } from 'react';
import type { HTMLAttributes } from 'react';
import {
  Button,
  Card,
  Empty,
  Input,
  Modal,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
  type TableProps,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  approveMemoryPromotion,
  listMemoryPromotions,
  rejectMemoryPromotion,
  type MemoryPromotionItemDto,
} from '../../api/memories';
import { isAdminUser, useAuthStore } from '../../store/auth';
import StateError from '../../components/StateError';
import { useIsMobile } from '../../hooks/useIsMobile';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';

const PAGE_SIZE = 20;
const MAX_NOTE_LENGTH = 500;

type LoadState = 'loading' | 'ready' | 'error';
type DecisionAction = 'approve' | 'reject';

interface DecisionTarget {
  row: MemoryPromotionItemDto;
  action: DecisionAction;
}

function statusLabel(t: (key: string) => string, status: string): string {
  switch (status) {
    case 'approved':
      return t('empDetail.memoryPromotions.status.approved');
    case 'rejected':
      return t('empDetail.memoryPromotions.status.rejected');
    default:
      return t('empDetail.memoryPromotions.status.pending');
  }
}

function statusColor(status: string): string {
  if (status === 'approved') return 'green';
  if (status === 'rejected') return 'red';
  return 'orange';
}

interface MobilePromotionCardsProps {
  items: MemoryPromotionItemDto[];
  loading: boolean;
  onApprove: (row: MemoryPromotionItemDto) => void;
  onReject: (row: MemoryPromotionItemDto) => void;
}

/**
 * R10-06：≤768px 结构级卡片降级（MOBILE-CARD-01 同口径）。
 * 申请人 / 记忆预览 / 理由 / 申请时间 / 状态 / 操作全部在卡片内可达。
 */
function MobilePromotionCards({
  items,
  loading,
  onApprove,
  onReject,
}: MobilePromotionCardsProps) {
  const { t } = useTranslation();
  if (loading) {
    return (
      <div style={{ textAlign: 'center', padding: 24 }}>
        <Spin />
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <div data-testid="employee-memory-promotions-empty">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('empDetail.memoryPromotions.empty')}
        />
      </div>
    );
  }
  return (
    <Space orientation="vertical" size={12} style={{ width: '100%' }}>
      {items.map((row) => (
        <Card
          key={row.id}
          size="small"
          data-testid="memory-promotion-mobile-card"
          title={
            <Space wrap>
              <Tag color={statusColor(row.status)}>{statusLabel(t, row.status)}</Tag>
              <Typography.Text strong>
                {row.requesterUsername ?? `#${row.requesterUserId}`}
              </Typography.Text>
            </Space>
          }
        >
          <Space orientation="vertical" size={6} style={{ width: '100%' }}>
            <div>
              <Typography.Text type="secondary">{`${t('empDetail.memoryPromotions.col.preview')}: `}</Typography.Text>
              <Typography.Text>{row.memoryContent}</Typography.Text>
            </div>
            <div>
              <Typography.Text type="secondary">{`${t('empDetail.memoryPromotions.col.reason')}: `}</Typography.Text>
              {row.reason ?? <Typography.Text type="secondary">—</Typography.Text>}
            </div>
            <div>
              <Typography.Text type="secondary">{`${t('empDetail.memoryPromotions.col.requestedAt')}: `}</Typography.Text>
              {formatDateTime(row.createdAt)}
            </div>
            {row.status === 'pending' && (
              <Space size={4} wrap>
                <Button
                  type="link"
                  size="small"
                  data-testid="employee-memory-promotion-approve"
                  onClick={() => onApprove(row)}
                >
                  {t('empDetail.memoryPromotions.approve')}
                </Button>
                <Button
                  type="link"
                  size="small"
                  danger
                  data-testid="employee-memory-promotion-reject"
                  onClick={() => onReject(row)}
                >
                  {t('empDetail.memoryPromotions.reject')}
                </Button>
              </Space>
            )}
          </Space>
        </Card>
      ))}
    </Space>
  );
}

export interface EmployeeMemoryPromotionsPanelProps {
  employeeId: string;
}

export default function EmployeeMemoryPromotionsPanel({
  employeeId,
}: EmployeeMemoryPromotionsPanelProps) {
  const { t } = useTranslation();
  const isAdmin = isAdminUser(useAuthStore((state) => state.user));
  const isMobile = useIsMobile();
  const [items, setItems] = useState<MemoryPromotionItemDto[]>([]);
  const [total, setTotal] = useState(0);
  const [state, setState] = useState<LoadState>('loading');
  const [loadError, setLoadError] = useState<unknown>(null);
  const [decision, setDecision] = useState<DecisionTarget | null>(null);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    if (!isAdmin) return;
    setState('loading');
    setLoadError(null);
    try {
      const result = await listMemoryPromotions(employeeId, {
        page: 1,
        pageSize: PAGE_SIZE,
      });
      setItems(result.data ?? []);
      setTotal(result.total ?? 0);
      setState('ready');
    } catch (error: unknown) {
      setLoadError(error);
      setState('error');
    }
  }, [employeeId, isAdmin]);

  useEffect(() => {
    void load();
  }, [load]);

  const openDecision = (row: MemoryPromotionItemDto, action: DecisionAction) => {
    setDecision({ row, action });
    setNote('');
  };

  const submitDecision = async () => {
    if (!decision || submitting) return;
    const trimmed = note.trim();
    const body = trimmed ? { decisionNote: trimmed } : {};
    setSubmitting(true);
    try {
      if (decision.action === 'approve') {
        await approveMemoryPromotion(employeeId, decision.row.id, body);
        message.success(t('empDetail.memoryPromotions.approved'));
      } else {
        await rejectMemoryPromotion(employeeId, decision.row.id, body);
        message.success(t('empDetail.memoryPromotions.rejected'));
      }
      setDecision(null);
      setNote('');
      await load();
    } catch (error: unknown) {
      showApiError(
        error,
        decision.action === 'approve'
          ? t('empDetail.memoryPromotions.approveFail')
          : t('empDetail.memoryPromotions.rejectFail'),
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (!isAdmin) return null;

  const columns: TableProps<MemoryPromotionItemDto>['columns'] = [
    {
      title: t('empDetail.memoryPromotions.col.requester'),
      key: 'requester',
      width: 140,
      render: (_: unknown, row) => (
        <span data-testid="employee-memory-promotion-requester">
          {row.requesterUsername ?? `#${row.requesterUserId}`}
        </span>
      ),
    },
    {
      title: t('empDetail.memoryPromotions.col.preview'),
      key: 'preview',
      ellipsis: true,
      render: (_: unknown, row) => (
        <Typography.Text
          data-testid="employee-memory-promotion-preview"
          ellipsis={{ tooltip: row.memoryContent }}
        >
          {row.memoryContent}
        </Typography.Text>
      ),
    },
    {
      title: t('empDetail.memoryPromotions.col.reason'),
      key: 'reason',
      width: 180,
      ellipsis: true,
      render: (_: unknown, row) => (
        <span data-testid="employee-memory-promotion-reason">
          {row.reason ?? <Typography.Text type="secondary">—</Typography.Text>}
        </span>
      ),
    },
    {
      title: t('empDetail.memoryPromotions.col.requestedAt'),
      key: 'requestedAt',
      width: 170,
      render: (_: unknown, row) => (
        <span data-testid="employee-memory-promotion-requested-at">
          {formatDateTime(row.createdAt)}
        </span>
      ),
    },
    {
      title: t('empDetail.memoryPromotions.col.status'),
      key: 'status',
      width: 100,
      render: (_: unknown, row) => (
        <Tag data-testid="employee-memory-promotion-status" color={statusColor(row.status)}>
          {statusLabel(t, row.status)}
        </Tag>
      ),
    },
    {
      title: t('empDetail.memoryPromotions.col.actions'),
      key: 'actions',
      width: 140,
      render: (_: unknown, row) =>
        row.status === 'pending' ? (
          <Space size={4}>
            <Button
              type="link"
              size="small"
              data-testid="employee-memory-promotion-approve"
              onClick={() => openDecision(row, 'approve')}
            >
              {t('empDetail.memoryPromotions.approve')}
            </Button>
            <Button
              type="link"
              size="small"
              danger
              data-testid="employee-memory-promotion-reject"
              onClick={() => openDecision(row, 'reject')}
            >
              {t('empDetail.memoryPromotions.reject')}
            </Button>
          </Space>
        ) : null,
    },
  ];

  return (
    <div data-testid="employee-memory-promotions">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          marginBottom: 12,
        }}
      >
        <Typography.Text type="secondary">
          {t('empDetail.memoryPromotions.desc')}
          {total > 0 ? ` · ${t('empDetail.memoryPromotions.total', { total })}` : ''}
        </Typography.Text>
        <Button
          icon={<ReloadOutlined aria-hidden />}
          size="small"
          data-testid="employee-memory-promotions-refresh"
          loading={state === 'loading'}
          onClick={() => void load()}
        >
          {t('empDetail.memoryPromotions.refresh')}
        </Button>
      </div>

      {state === 'error' ? (
        <div data-testid="employee-memory-promotions-error">
          <StateError
            error={loadError}
            title={t('empDetail.memoryPromotions.loadFail')}
            onRetry={() => void load()}
          />
        </div>
      ) : isMobile ? (
        <MobilePromotionCards
          items={items}
          loading={state === 'loading'}
          onApprove={(row) => openDecision(row, 'approve')}
          onReject={(row) => openDecision(row, 'reject')}
        />
      ) : (
        <Table<MemoryPromotionItemDto>
          data-testid="employee-memory-promotions-table"
          rowKey="id"
          size="middle"
          loading={state === 'loading'}
          columns={columns}
          dataSource={items}
          pagination={false}
          scroll={{ x: 760 }}
          locale={{
            // 加载中由 Table spinner 承担，避免空态文案与加载态叠加。
            emptyText:
              state === 'loading' ? null : (
                <div data-testid="employee-memory-promotions-empty">
                  {t('empDetail.memoryPromotions.empty')}
                </div>
              ),
          }}
          onRow={() => ({ 'data-testid': 'employee-memory-promotion-row' } as unknown as HTMLAttributes<HTMLTableRowElement>)}
        />
      )}

      <Modal
        open={decision !== null}
        title={
          decision?.action === 'reject'
            ? t('empDetail.memoryPromotions.rejectTitle')
            : t('empDetail.memoryPromotions.approveTitle')
        }
        onCancel={() => {
          if (!submitting) setDecision(null);
        }}
        footer={[
          <Button
            key="cancel"
            data-testid="employee-memory-promotion-decision-cancel"
            disabled={submitting}
            onClick={() => setDecision(null)}
          >
            {t('empDetail.memoryPromotions.cancel')}
          </Button>,
          <Button
            key="ok"
            type="primary"
            danger={decision?.action === 'reject'}
            loading={submitting}
            data-testid="employee-memory-promotion-decision-confirm"
            onClick={() => void submitDecision()}
          >
            {t('empDetail.memoryPromotions.ok')}
          </Button>,
        ]}
        destroyOnHidden
      >
        <div data-testid="employee-memory-promotion-decision">
          <Typography.Paragraph type="secondary">
            {decision?.action === 'reject'
              ? t('empDetail.memoryPromotions.rejectDesc')
              : t('empDetail.memoryPromotions.approveDesc')}
          </Typography.Paragraph>
          <Input.TextArea
            aria-label={t('empDetail.memoryPromotions.note')}
            placeholder={t('empDetail.memoryPromotions.notePlaceholder')}
            maxLength={MAX_NOTE_LENGTH}
            showCount
            rows={3}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            data-testid="employee-memory-promotion-note"
          />
        </div>
      </Modal>
    </div>
  );
}
