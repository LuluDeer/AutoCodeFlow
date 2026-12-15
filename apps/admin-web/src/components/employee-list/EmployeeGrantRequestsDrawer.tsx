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
import type { TableRowSelection } from 'antd/es/table/interface';
import { useTranslation } from 'react-i18next';
import {
  approveGrantRequest,
  batchApproveGrantRequests,
  batchRejectGrantRequests,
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
  cancelled: 'default',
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
  if (status === 'cancelled') return t('empList.grantRequests.status.cancelled');
  return t('empList.grantRequests.status.rejected');
}

/**
 * 审批备注输入：必须自带 state。
 * 命令式 Modal.confirm 的 content 是独立 React root，父组件重渲染不会刷新它，
 * 所以备注值通过 onChange 回写父级 ref，输入态由本组件自己持有。
 */
function DecisionNoteInput({
  onChange,
  noteLabel,
  notePlaceholder,
}: {
  onChange: (value: string) => void;
  /** 批量审批复用同一输入时允许切换到 batch.* 文案；单条审批不传回落默认。 */
  noteLabel?: string;
  notePlaceholder?: string;
}): ReactElement {
  const { t } = useTranslation();
  const [value, setValue] = useState('');
  return (
    <div data-testid="grant-request-decision-modal">
      <Typography.Text type="secondary">
        {noteLabel ?? t('empList.grantRequests.note')}
      </Typography.Text>
      <Input.TextArea
        data-testid="grant-request-note"
        aria-label={noteLabel ?? t('empList.grantRequests.note')}
        placeholder={notePlaceholder ?? t('empList.grantRequests.notePlaceholder')}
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
  rowSelection: TableRowSelection<EmployeeGrantRequestItem>;
  onPageChange: (page: number) => void;
  onDecision: (record: EmployeeGrantRequestItem, action: DecisionAction) => void;
}

/** 队列表格（从抽屉主函数拆出，避免单函数体超过 size-caps 阈值）。 */
function GrantRequestsTable({
  items,
  total,
  page,
  rowSelection,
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
        <Typography.Text
          data-testid="grant-request-reason"
          ellipsis={{ tooltip: record.reason?.trim() || undefined }}
          style={{ maxWidth: 280, wordBreak: 'break-word' }}
        >
          {record.reason?.trim() || '—'}
        </Typography.Text>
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
        rowSelection={rowSelection}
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
 * 批量操作工具条：只在 pending 页签展示；未选中时按钮禁用。
 * 与表格拆开是为了让主组件函数体保持在 size-caps 阈值内。
 */
function BatchToolbar({
  selectedCount,
  onBatch,
}: {
  selectedCount: number;
  onBatch: (action: DecisionAction) => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <div
      data-testid="grant-requests-batch-toolbar"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        marginBottom: 8,
      }}
    >
      <Typography.Text
        type="secondary"
        data-testid="grant-requests-batch-selected-count"
      >
        {t('empList.grantRequests.batch.selected', { count: selectedCount })}
      </Typography.Text>
      <Space>
        <Button
          data-testid="grant-requests-batch-approve"
          disabled={selectedCount === 0}
          onClick={() => onBatch('approve')}
        >
          {t('empList.grantRequests.batch.batchApprove')}
        </Button>
        <Button
          danger
          data-testid="grant-requests-batch-reject"
          disabled={selectedCount === 0}
          onClick={() => onBatch('reject')}
        >
          {t('empList.grantRequests.batch.batchReject')}
        </Button>
      </Space>
    </div>
  );
}

/**
 * 批量审批确认/提交逻辑（抽成独立 hook，避免主组件函数体超过 size-caps 阈值）。
 * 返回 open(action)：按当前选中集打开确认框；提交成功后刷新并清空选择。
 */
function useBatchDecision({
  selectedRowKeys,
  status,
  page,
  loadList,
  loadSummary,
  onChanged,
  onSelectionCleared,
}: {
  selectedRowKeys: string[];
  status: EmployeeGrantRequestStatus;
  page: number;
  loadList: (status: EmployeeGrantRequestStatus, page?: number) => Promise<void>;
  loadSummary: () => Promise<void>;
  onChanged?: () => void;
  onSelectionCleared: () => void;
}): (action: DecisionAction) => void {
  const { t } = useTranslation();
  const noteRef = useRef('');

  return (action) => {
    if (selectedRowKeys.length === 0) return;
    // 快照选中集：提交期间用户理论上无法操作抽屉，但避免闭包引用后续变化的 state。
    const ids = [...selectedRowKeys];
    noteRef.current = '';
    const actionLabel =
      action === 'approve'
        ? t('empList.grantRequests.batch.batchApprove')
        : t('empList.grantRequests.batch.batchReject');
    confirmModal.confirm({
      title: t('empList.grantRequests.batch.confirm', {
        action: actionLabel,
        count: ids.length,
      }),
      content: (
        <div data-testid="grant-request-batch-modal">
          <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
            {t('empList.grantRequests.batch.confirmDesc', { count: ids.length })}
          </Typography.Paragraph>
          <DecisionNoteInput
            noteLabel={t('empList.grantRequests.batch.note')}
            notePlaceholder={t('empList.grantRequests.batch.notePlaceholder')}
            onChange={(value) => {
              noteRef.current = value;
            }}
          />
        </div>
      ),
      okText: actionLabel,
      cancelText: t('empList.grantRequests.cancel'),
      okButtonProps: {
        danger: action === 'reject',
        id: 'grant-request-batch-confirm-ok',
      },
      onOk: async () => {
        const trimmed = noteRef.current.trim();
        try {
          const result =
            action === 'approve'
              ? await batchApproveGrantRequests(ids, trimmed || undefined)
              : await batchRejectGrantRequests(ids, trimmed || undefined);
          const succeeded = result.succeeded?.length ?? 0;
          const failures = result.failed ?? [];
          const resultText = t('empList.grantRequests.batch.partial', {
            succeeded,
            failed: failures.length,
          });
          if (failures.length > 0) {
            const codes = [...new Set(failures.map((item) => item.errorCode))].join(
              ', ',
            );
            message.warning(
              `${resultText} · ${t('empList.grantRequests.batch.failedCodes', {
                codes,
              })}`,
            );
          } else {
            message.success(resultText);
          }
          // 部分成功也刷新：成功项已落库、失败项状态不变并留在 pending 列表。
          await Promise.all([loadList(status, page), loadSummary()]);
          onSelectionCleared();
          onChanged?.();
        } catch (err: unknown) {
          showApiError(err, t('empList.grantRequests.error'));
          // 请求级失败（网络/校验/权限）：确认框与抽屉保持打开，选中集保留以便重试。
          throw err;
        }
      },
    });
  };
}

/**
 * 员工授权申请审批抽屉（任务书 §2.2 B-2）。
 *
 * 受控打开：打开即拉 `summary` + 默认 pending 队列；筛选三态（pending/approved/
 * rejected）切换重新拉取；pending 行可批准/拒绝（二次确认 + 可选 note ≤500）。
 * pending 页签支持多选批量批准/拒绝：逐条独立事务、可部分成功，失败项保留原状态。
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
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>([]);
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

  // 抽屉重开、切换页签或翻页后，旧选中行已不可见：一律清空，避免把不可见行
  // 卷进批量审批（与 TaskListPage 的跨页选中约定一致）。
  useEffect(() => {
    setSelectedRowKeys([]);
  }, [open, status, page]);

  const handleStatusChange = (next: string) => {
    if (next !== 'pending' && next !== 'approved' && next !== 'rejected') return;
    setStatus(next);
    setItems([]);
    setTotal(0);
    setPage(1);
    void loadList(next, 1);
  };

  /**
   * 多选只允许 pending：非 pending 行的 checkbox 直接禁用；即使有事件绕过
   * disabled 传入其他 id，也在 onChange 里按当前页 pending 集合过滤。
   */
  const rowSelection: TableRowSelection<EmployeeGrantRequestItem> = {
    selectedRowKeys,
    columnWidth: 48,
    onChange: (keys) => {
      const pendingIds = new Set(
        items.filter((item) => item.status === 'pending').map((item) => item.id),
      );
      setSelectedRowKeys(
        keys.map((key) => String(key)).filter((id) => pendingIds.has(id)),
      );
    },
    getCheckboxProps: (record) => ({
      disabled: record.status !== 'pending',
      id: `grant-request-select-${record.id}`,
    }),
  };

  const openBatchDecision = useBatchDecision({
    selectedRowKeys,
    status,
    page,
    loadList,
    loadSummary,
    onChanged,
    onSelectionCleared: () => setSelectedRowKeys([]),
  });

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
          <>
            {status === 'pending' && (
              <BatchToolbar
                selectedCount={selectedRowKeys.length}
                onBatch={openBatchDecision}
              />
            )}
            <GrantRequestsTable
              items={items}
              total={total}
              page={page}
              rowSelection={rowSelection}
              onPageChange={(nextPage) => void loadList(status, nextPage)}
              onDecision={openDecision}
            />
          </>
        )}
      </div>
    </Drawer>
  );
}
