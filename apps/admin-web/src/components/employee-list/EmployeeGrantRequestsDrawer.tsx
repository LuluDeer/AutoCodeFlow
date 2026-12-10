import { useCallback, useEffect, useRef, useState } from 'react';
import type { HTMLAttributes, ReactElement } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Input,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useTranslation } from 'react-i18next';
import {
  approveGrantRequest,
  fetchGrantRequestSummary,
  fetchGrantRequests,
  rejectGrantRequest,
  type EmployeeGrantRequestItem,
  type EmployeeGrantRequestStatus,
  type EmployeeGrantRequestSummary,
} from '../../api/employeeGrantRequests';
import { useIsMobile } from '../../hooks/useIsMobile';
import { getErrMsg, showApiError } from '../../utils/error';
import { Modal as confirmModal } from '../../utils/modal';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import '../../i18n';

const PAGE_SIZE = 20;

const STATUS_COLORS: Record<EmployeeGrantRequestStatus, string> = {
  pending: 'gold',
  approved: 'green',
  rejected: 'red',
};

type LoadState = 'loading' | 'ready' | 'error';
type DecisionAction = 'approve' | 'reject';

export interface EmployeeGrantRequestsDrawerProps {
  open: boolean;
  onClose: () => void;
  /** 审批成功后的页面级通知（员工列表页用它刷新角标）。 */
  onChanged?: () => void;
}

/** 状态词条逐分支字面量调用，避免动态 t(key) 触发 i18n 缺键守卫。 */
function statusLabel(
  t: (key: string) => string,
  status: EmployeeGrantRequestStatus,
): string {
  if (status === 'pending') return t('empList.grantRequests.status.pending');
  if (status === 'approved') return t('empList.grantRequests.status.approved');
  return t('empList.grantRequests.status.rejected');
}

/**
 * 审批备注输入：必须自带 state。
 * 命令式 Modal.confirm 的 content 是独立 React root，父组件重渲染不会刷新它，
 * 所以备注值通过 onChange 回写父级 ref，输入态由本组件自己持有。
 */
function DecisionNoteInput({
  onChange,
}: {
  onChange: (value: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const [value, setValue] = useState('');
  return (
    <div data-testid="grant-request-decision-modal">
      <Typography.Text type="secondary">
        {t('empList.grantRequests.note')}
      </Typography.Text>
      <Input.TextArea
        data-testid="grant-request-note"
        aria-label={t('empList.grantRequests.note')}
        placeholder={t('empList.grantRequests.notePlaceholder')}
        maxLength={500}
        showCount
        rows={3}
        value={value}
        onChange={(event) => {
          const next = event.target.value;
          setValue(next);
          onChange(next);
        }}
        style={{ marginTop: 8 }}
      />
    </div>
  );
}

interface GrantRequestsTableProps {
  items: EmployeeGrantRequestItem[];
  total: number;
  page: number;
  onPageChange: (page: number) => void;
  onDecision: (record: EmployeeGrantRequestItem, action: DecisionAction) => void;
}

/** 队列表格（从抽屉主函数拆出，避免单函数体超过 size-caps 阈值）。 */
function GrantRequestsTable({
  items,
  total,
  page,
  onPageChange,
  onDecision,
}: GrantRequestsTableProps): ReactElement {
  const { t } = useTranslation();
  const columns: ColumnsType<EmployeeGrantRequestItem> = [
    {
      title: t('empList.grantRequests.columns.employee'),
      key: 'employee',
      width: 160,
      render: (_: unknown, record) => (
        <span data-testid="grant-request-employee">{record.employeeName}</span>
      ),
    },
    {
      title: t('empList.grantRequests.columns.applicant'),
      key: 'applicant',
      width: 180,
      render: (_: unknown, record) => (
        <div data-testid="grant-request-applicant">
          <div>{record.username ?? '—'}</div>
          {record.email ? (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {record.email}
            </Typography.Text>
          ) : null}
        </div>
      ),
    },
    {
      title: t('empList.grantRequests.reason'),
      key: 'reason',
      render: (_: unknown, record) => (
        <span data-testid="grant-request-reason">{record.reason?.trim() || '—'}</span>
      ),
    },
    {
      title: t('empList.grantRequests.requestedAt'),
      key: 'requestedAt',
      width: 170,
      render: (_: unknown, record) => (
        <span data-testid="grant-request-requested-at">
          {formatDateTime(record.requestedAt)}
        </span>
      ),
    },
    {
      title: t('empList.grantRequests.status'),
      key: 'status',
      width: 100,
      render: (_: unknown, record) => (
        <Tag data-testid="grant-request-status" color={STATUS_COLORS[record.status] || 'default'}>
          {statusLabel(t, record.status)}
        </Tag>
      ),
    },
    {
      title: t('empList.grantRequests.columns.actions'),
      key: 'actions',
      width: 150,
      render: (_: unknown, record) =>
        record.status === 'pending' ? (
          <Space data-testid="grant-request-actions">
            <Button
              type="link"
              size="small"
              data-testid={`grant-request-approve-${record.id}`}
              onClick={() => onDecision(record, 'approve')}
            >
              {t('empList.grantRequests.approve')}
            </Button>
            <Button
              type="link"
              size="small"
              danger
              data-testid={`grant-request-reject-${record.id}`}
              onClick={() => onDecision(record, 'reject')}
            >
              {t('empList.grantRequests.reject')}
            </Button>
          </Space>
        ) : (
          '—'
        ),
    },
  ];

  return (
    <div data-testid="grant-requests-table">
      <Table
        columns={columns}
        dataSource={items}
        rowKey="id"
        size="middle"
        scroll={{ x: 900 }}
        onRow={(record) =>
          ({
            'data-testid': 'grant-request-row',
            'data-request-id': record.id,
            'data-status': record.status,
          }) as HTMLAttributes<HTMLTableRowElement>
        }
        locale={{
          emptyText: (
            <div data-testid="grant-requests-empty">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('empList.grantRequests.empty')}
              />
            </div>
          ),
        }}
        pagination={{
          current: page,
          pageSize: PAGE_SIZE,
          total,
          showSizeChanger: false,
          hideOnSinglePage: true,
          onChange: onPageChange,
        }}
      />
    </div>
  );
}

/**
 * 员工授权申请审批抽屉（任务书 §2.2 B-2）。
 *
 * 受控打开：打开即拉 `summary` + 默认 pending 队列；筛选三态（pending/approved/
 * rejected）切换重新拉取；pending 行可批准/拒绝（二次确认 + 可选 note ≤500）。
 * 成功 → toast + 刷新当前筛选列表 + summary + onChanged（页面刷新角标）；
 * 失败 → showApiError，确认框与抽屉都不关闭（onOk 继续 throw，antd 保持打开）。
 */
export default function EmployeeGrantRequestsDrawer({
  open,
  onClose,
  onChanged,
}: EmployeeGrantRequestsDrawerProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();

  const [status, setStatus] = useState<EmployeeGrantRequestStatus>('pending');
  const [items, setItems] = useState<EmployeeGrantRequestItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [state, setState] = useState<LoadState>('loading');
  const [loadError, setLoadError] = useState<unknown>(null);
  const [summary, setSummary] = useState<EmployeeGrantRequestSummary | null>(null);
  const seqRef = useRef(0);
  const noteRef = useRef('');

  const loadSummary = useCallback(async () => {
    try {
      const result = await fetchGrantRequestSummary();
      setSummary(result);
    } catch {
      // 角标/汇总只是增强信息：失败静默，绝不打断审批主流程（页面入口同样回落 0）。
      setSummary(null);
    }
  }, []);

  const loadList = useCallback(async (nextStatus: EmployeeGrantRequestStatus, nextPage = 1) => {
    const seq = ++seqRef.current;
    setState('loading');
    setLoadError(null);
    try {
      const result = await fetchGrantRequests({
        status: nextStatus,
        page: nextPage,
        pageSize: PAGE_SIZE,
      });
      if (seq !== seqRef.current) return;
      setItems(result.data ?? []);
      setTotal(result.total ?? 0);
      setPage(nextPage);
      setState('ready');
    } catch (err: unknown) {
      if (seq !== seqRef.current) return;
      setLoadError(err);
      setState('error');
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setStatus('pending');
    setItems([]);
    setTotal(0);
    setPage(1);
    void loadSummary();
    void loadList('pending');
    return () => {
      // 关闭/卸载时让在途响应失效，避免旧筛选结果落进下一次打开。
      seqRef.current += 1;
    };
  }, [open, loadList, loadSummary]);

  const handleStatusChange = (next: string) => {
    if (next !== 'pending' && next !== 'approved' && next !== 'rejected') return;
    setStatus(next);
    setItems([]);
    setTotal(0);
    setPage(1);
    void loadList(next, 1);
  };

  const openDecision = (record: EmployeeGrantRequestItem, action: DecisionAction) => {
    noteRef.current = '';
    const actionLabel =
      action === 'approve'
        ? t('empList.grantRequests.approve')
        : t('empList.grantRequests.reject');
    confirmModal.confirm({
      title: t('empList.grantRequests.confirm', { action: actionLabel }),
      content: (
        <DecisionNoteInput
          onChange={(value) => {
            noteRef.current = value;
          }}
        />
      ),
      okText: actionLabel,
      cancelText: t('empList.grantRequests.cancel'),
      okButtonProps: action === 'reject' ? { danger: true } : undefined,
      onOk: async () => {
        const trimmed = noteRef.current.trim();
        const body = trimmed ? { note: trimmed } : undefined;
        try {
          if (action === 'approve') {
            await approveGrantRequest(record.id, body);
            message.success(t('empList.grantRequests.approvedToast'));
          } else {
            await rejectGrantRequest(record.id, body);
            message.success(t('empList.grantRequests.rejectedToast'));
          }
          await Promise.all([loadList(status, page), loadSummary()]);
          onChanged?.();
        } catch (err: unknown) {
          showApiError(err, t('empList.grantRequests.error'));
          // 继续抛出：让确认框保持打开，用户可补备注重试；抽屉同样不关闭。
          throw err;
        }
      },
    });
  };

  return (
    <Drawer
      rootClassName="cx-employee-grant-requests-drawer"
      open={open}
      onClose={onClose}
      title={
        <span data-testid="grant-requests-drawer-title">
          {t('empList.grantRequests.title')}
        </span>
      }
      size={isMobile ? '100%' : 760}
      destroyOnHidden
    >
      <div data-testid="employee-grant-requests-drawer">
        {summary !== null && (
          <Typography.Text
            type="secondary"
            data-testid="grant-requests-summary"
            style={{ display: 'inline-block', marginBottom: 8 }}
          >
            {t('empList.grantRequests.badge', { count: summary.pending })}
          </Typography.Text>
        )}

        <Tabs
          activeKey={status}
          onChange={handleStatusChange}
          items={[
            {
              key: 'pending',
              label: (
                <span data-testid="grant-requests-tab-pending">
                  {t('empList.grantRequests.pending')}
                </span>
              ),
            },
            {
              key: 'approved',
              label: (
                <span data-testid="grant-requests-tab-approved">
                  {t('empList.grantRequests.approved')}
                </span>
              ),
            },
            {
              key: 'rejected',
              label: (
                <span data-testid="grant-requests-tab-rejected">
                  {t('empList.grantRequests.rejected')}
                </span>
              ),
            },
          ]}
        />

        {state === 'loading' ? (
          <div data-testid="grant-requests-loading" style={{ padding: 48, textAlign: 'center' }}>
            <Spin />
          </div>
        ) : state === 'error' ? (
          <div data-testid="grant-requests-error">
            <Alert
              type="error"
              showIcon
              title={t('empList.grantRequests.error')}
              description={getErrMsg(loadError)}
              action={
                <Button
                  size="small"
                  data-testid="grant-requests-retry"
                  onClick={() => void loadList(status)}
                >
                  {t('empList.grantRequests.retry')}
                </Button>
              }
            />
          </div>
        ) : (
          <GrantRequestsTable
            items={items}
            total={total}
            page={page}
            onPageChange={(nextPage) => void loadList(status, nextPage)}
            onDecision={openDecision}
          />
        )}
      </div>
    </Drawer>
  );
}
