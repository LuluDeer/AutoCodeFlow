import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { Avatar, Button, Drawer, Empty, Input, Modal, Spin, Tag, Typography } from 'antd';
import { StarFilled, StarOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  cancelMyGrantRequest,
  favoriteEmployee,
  fetchEmployeeDirectory,
  fetchMyGrantRequests,
  requestEmployeeGrant,
  unfavoriteEmployee,
  type EmployeeDirectoryItemDto,
  type EmployeeGrantRequestCreateDto,
  type EmployeeGrantRequestMineItemDto,
} from '../../api/employee-desk';
import { useIsMobile } from '../../hooks/useIsMobile';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const PAGE_SIZE = 20;
const MY_REQUESTS_SIZE = 5;
const MAX_REASON_LENGTH = 500;
const MAX_CANCEL_REASON_LENGTH = 200;

type LoadState = 'loading' | 'ready' | 'error';

/** grantState → 词条。逐分支字面量调用，避免动态 t(key) 触发 i18n 缺键守卫。 */
function grantStateLabel(
  t: (key: string) => string,
  state: EmployeeDirectoryItemDto['grantState'],
): string {
  switch (state) {
    case 'granted':
      return t('workbench.employeeDiscover.granted');
    case 'pending':
      return t('workbench.employeeDiscover.pending');
    default:
      return t('workbench.employeeDiscover.none');
  }
}

function grantStateColor(state: EmployeeDirectoryItemDto['grantState']): string {
  if (state === 'granted') return 'green';
  if (state === 'pending') return 'orange';
  return 'default';
}

/** 我的申请状态 → 词条（同样逐分支字面量）。 */
function myRequestStatusLabel(
  t: (key: string) => string,
  status: EmployeeGrantRequestMineItemDto['status'],
): string {
  switch (status) {
    case 'approved':
      return t('workbench.employeeDiscover.status.approved');
    case 'rejected':
      return t('workbench.employeeDiscover.status.rejected');
    case 'cancelled':
      return t('workbench.employeeDiscover.cancelled');
    default:
      return t('workbench.employeeDiscover.status.pending');
  }
}

function myRequestStatusColor(status: EmployeeGrantRequestMineItemDto['status']): string {
  if (status === 'approved') return 'green';
  if (status === 'rejected') return 'red';
  if (status === 'cancelled') return 'default';
  return 'orange';
}

function DirectoryRow({
  item,
  favoriteBusy,
  onApply,
  onToggleFavorite,
}: {
  item: EmployeeDirectoryItemDto;
  favoriteBusy: boolean;
  onApply: (item: EmployeeDirectoryItemDto) => void;
  onToggleFavorite: (item: EmployeeDirectoryItemDto) => void;
}) {
  const { t } = useTranslation();
  const initial = item.name?.trim().charAt(0) ?? '?';
  const favorite = Boolean(item.favorite);
  return (
    <div
      data-testid="employee-directory-row"
      data-employee-id={item.employeeId}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '10px 0',
        borderBottom: '1px solid var(--border-subtle, #f0f0f0)',
      }}
    >
      <Avatar src={item.avatar ?? undefined} size={40}>
        {initial}
      </Avatar>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 600 }}>{item.name}</div>
        <div style={{ fontSize: 12, color: 'var(--text-secondary, #888)' }}>
          {item.title ? <span>{item.title} · </span> : null}
          <span>
            {t('workbench.employees.capabilities', {
              count: item.capabilities?.length ?? 0,
            })}
          </span>
        </div>
      </div>
      <Button
        type="text"
        size="small"
        data-testid="employee-directory-favorite"
        data-favorite={favorite ? 'true' : 'false'}
        aria-pressed={favorite}
        aria-label={
          favorite
            ? t('workbench.employeeDiscover.unfavorite')
            : t('workbench.employeeDiscover.favorite')
        }
        loading={favoriteBusy}
        icon={favorite ? <StarFilled aria-hidden /> : <StarOutlined aria-hidden />}
        onClick={() => onToggleFavorite(item)}
      />
      <span data-testid="employee-directory-status" data-grant-state={item.grantState}>
        <Tag color={grantStateColor(item.grantState)}>
          {grantStateLabel(t, item.grantState)}
        </Tag>
      </span>
      {item.grantState === 'none' ? (
        <Button
          type="primary"
          size="small"
          data-testid="employee-directory-apply"
          onClick={() => onApply(item)}
        >
          {t('workbench.employeeDiscover.apply')}
        </Button>
      ) : null}
    </div>
  );
}

function MyRequestRow({
  item,
  onCancel,
}: {
  item: EmployeeGrantRequestMineItemDto;
  onCancel: (item: EmployeeGrantRequestMineItemDto) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      data-testid="employee-directory-my-request"
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 8,
        padding: '6px 0',
        borderBottom: '1px solid var(--border-subtle, #f0f0f0)',
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div>{item.employeeName}</div>
        <div style={{ fontSize: 12, color: 'var(--text-secondary, #888)' }}>
          {formatDateTime(item.requestedAt)}
        </div>
        {item.decisionNote ? (
          <div
            data-testid="employee-directory-my-request-note"
            style={{ fontSize: 12, color: 'var(--text-secondary, #888)' }}
          >
            {t('workbench.employeeDiscover.decisionNote', { note: item.decisionNote })}
          </div>
        ) : null}
      </div>
      <span data-testid="employee-directory-my-request-status" data-status={item.status}>
        <Tag color={myRequestStatusColor(item.status)}>{myRequestStatusLabel(t, item.status)}</Tag>
      </span>
      {item.status === 'pending' ? (
        <Button
          type="link"
          size="small"
          danger
          data-testid="employee-directory-my-request-cancel"
          onClick={() => onCancel(item)}
        >
          {t('workbench.employeeDiscover.cancelRequest')}
        </Button>
      ) : null}
    </div>
  );
}

function ReasonModal({
  open,
  title,
  description,
  reasonLabel,
  reasonPlaceholder,
  maxLength,
  testIdPrefix,
  reasonTestId,
  confirmLabel,
  confirmDanger = false,
  reason,
  submitting,
  onReasonChange,
  onCancel,
  onSubmit,
}: {
  open: boolean;
  title: string;
  description?: string;
  reasonLabel: string;
  reasonPlaceholder: string;
  maxLength: number;
  testIdPrefix: string;
  reasonTestId?: string;
  confirmLabel: string;
  confirmDanger?: boolean;
  reason: string;
  submitting: boolean;
  onReasonChange: (value: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      open={open}
      title={title}
      onCancel={onCancel}
      destroyOnHidden
      mask={{ closable: !submitting }}
      footer={[
        <Button
          key="cancel"
          data-testid={`${testIdPrefix}-cancel`}
          disabled={submitting}
          onClick={onCancel}
        >
          {t('workbench.employeeDiscover.cancel')}
        </Button>,
        <Button
          key="ok"
          type="primary"
          danger={confirmDanger}
          loading={submitting}
          data-testid={`${testIdPrefix}-confirm`}
          onClick={onSubmit}
        >
          {confirmLabel}
        </Button>,
      ]}
    >
      <div data-testid={`${testIdPrefix}-modal`}>
        {description ? <div style={{ marginBottom: 8 }}>{description}</div> : null}
        <div style={{ marginBottom: 8 }}>{reasonLabel}</div>
        <Input.TextArea
          data-testid={reasonTestId ?? `${testIdPrefix}-reason`}
          aria-label={reasonLabel}
          placeholder={reasonPlaceholder}
          maxLength={maxLength}
          showCount
          rows={4}
          value={reason}
          onChange={(event) => onReasonChange(event.target.value)}
        />
      </div>
    </Modal>
  );
}

export interface EmployeeDirectoryDrawerProps {
  open: boolean;
  onClose: () => void;
  /**
   * 申请成功或收藏变更后的外部通知（例如页面侧刷新「我的员工」入口）；
   * 不参与抽屉内部列表刷新。
   */
  onChanged?: () => void;
}

/**
 * 员工授权申请 v2 · 用户端「发现员工」抽屉（契约 §2.2 B）。
 *
 * - 打开即加载目录第 1 页（20/页）：已发布员工 + 当前用户的 grantState；
 * - 顶部搜索框按员工姓名/岗位过滤（回车或搜索按钮提交，清空恢复全量）；
 *   空态区分「无匹配员工」与「暂无已发布员工」；
 * - 可申请（none）行 → 填可选理由（≤500，trim 空不传）→ 提交申请；
 *   成功后该行变「待审批」、toast、按当前搜索词刷新；失败 showApiError 且保留弹窗；
 * - 底部「我的申请」最近 5 条（employeeName/status/requestedAt/decisionNote），
 *   只展示本人申请，不显示任何 UUID 或他人申请。
 * - R353：每行星标按钮 → PUT/DELETE favorite，成功只改该行、失败保留原状。
 */
/**
 * R353：目录行「收藏 / 取消收藏」的请求中状态与成功/失败语义。
 * 抽成模块级 hook，让抽屉主函数体保持在体量上限内。
 *
 * - 成功：只更新回执对应的那一行（保持搜索词与滚动位置，不重拉整页），
 *   并以 `onChanged` 通知页面侧刷新「我的员工」；
 * - 失败：保留原星标态，`showApiError` 弹出本地化文案，不重拉、不关抽屉。
 */
function useFavoriteToggle(
  setItems: Dispatch<SetStateAction<EmployeeDirectoryItemDto[]>>,
  onChanged: (() => void) | undefined,
) {
  const { t } = useTranslation();
  const [favoriteBusyId, setFavoriteBusyId] = useState<string | null>(null);

  const toggleFavorite = (item: EmployeeDirectoryItemDto) => {
    if (favoriteBusyId) return;
    const next = !item.favorite;
    setFavoriteBusyId(item.employeeId);
    void (next ? favoriteEmployee : unfavoriteEmployee)(item.employeeId)
      .then((result) => {
        // 回执 favorite 为准；缺字段时退回本地取反，避免把行改反。
        const favorite =
          typeof result?.favorite === 'boolean' ? result.favorite : next;
        setItems((prev) =>
          prev.map((row) =>
            row.employeeId === item.employeeId ? { ...row, favorite } : row,
          ),
        );
        // 页面侧可选刷新（我的员工置顶/星标）；未接线时是 no-op。
        onChanged?.();
      })
      .catch((error: unknown) => {
        // 失败：保留原星标态，不重拉列表、不关闭抽屉。
        showApiError(error, t('workbench.employeeDiscover.favoriteFail'));
      })
      .finally(() => setFavoriteBusyId(null));
  };

  return { favoriteBusyId, toggleFavorite };
}

/**
 * R354：撤回本人 pending 申请。目标行 / 理由 / 提交中状态收在模块级 hook，
 * 控制主函数体量；成功刷新「我的申请」与目录（该员工 grantState 由 pending 变 none），
 * 失败 showApiError 且保留弹窗与理由。
 */
function useCancelRequest(
  drawerOpen: boolean,
  loadMyRequests: () => void,
  refreshDirectory: () => void,
) {
  const { t } = useTranslation();
  const [target, setTarget] = useState<EmployeeGrantRequestMineItemDto | null>(null);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // 抽屉关闭时丢弃未完成的撤回弹窗，避免重开时残留上一屏的目标。
  useEffect(() => {
    if (drawerOpen) return;
    setTarget(null);
    setReason('');
    setSubmitting(false);
  }, [drawerOpen]);

  const close = () => {
    if (submitting) return;
    setTarget(null);
    setReason('');
  };

  const openCancel = (item: EmployeeGrantRequestMineItemDto) => {
    setTarget(item);
    setReason('');
  };

  const submit = () => {
    if (!target || submitting) return;
    const trimmed = reason.trim();
    // 契约：reason 可选；trim 后为空不传字段（不是传空串）。
    setSubmitting(true);
    void cancelMyGrantRequest(target.id, trimmed ? { reason: trimmed } : {})
      .then(() => {
        message.success(t('workbench.employeeDiscover.cancelled'));
        setTarget(null);
        setReason('');
        loadMyRequests();
        refreshDirectory();
      })
      .catch((error: unknown) => {
        // 失败保留弹窗与已填理由，状态行不误改。
        showApiError(error, t('workbench.employeeDiscover.cancelFail'));
      })
      .finally(() => setSubmitting(false));
  };

  const cancelModal = (
    <ReasonModal
      open={target !== null}
      title={t('workbench.employeeDiscover.cancelRequest')}
      description={t('workbench.employeeDiscover.cancelConfirm')}
      reasonLabel={t('workbench.employeeDiscover.cancelReason')}
      reasonPlaceholder={t('workbench.employeeDiscover.cancelReason')}
      maxLength={MAX_CANCEL_REASON_LENGTH}
      testIdPrefix="employee-directory-cancel"
      confirmLabel={t('workbench.employeeDiscover.cancelRequest')}
      confirmDanger
      reason={reason}
      submitting={submitting}
      onReasonChange={setReason}
      onCancel={close}
      onSubmit={submit}
    />
  );

  return { openCancel, cancelModal };
}

export default function EmployeeDirectoryDrawer({
  open,
  onClose,
  onChanged,
}: EmployeeDirectoryDrawerProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();

  const [items, setItems] = useState<EmployeeDirectoryItemDto[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [state, setState] = useState<LoadState>('loading');
  const [loadingMore, setLoadingMore] = useState(false);
  const [queryInput, setQueryInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [applyTarget, setApplyTarget] = useState<EmployeeDirectoryItemDto | null>(null);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [myItems, setMyItems] = useState<EmployeeGrantRequestMineItemDto[]>([]);
  const [myState, setMyState] = useState<LoadState>('loading');
  // R353：星标请求中状态 + 成功/失败语义（模块级 hook，控制主函数体量）。
  const { favoriteBusyId, toggleFavorite } = useFavoriteToggle(setItems, onChanged);

  const seqRef = useRef(0);
  const mySeqRef = useRef(0);
  // 与 state 同步维护：Input.Search 点 allowClear 时先 onSearch（clear）后 onChange，
  // 用 ref 防止同一次清空触发两次请求。
  const activeQueryRef = useRef('');

  const loadFirstPage = useCallback((q: string) => {
    const seq = ++seqRef.current;
    setState('loading');
    void fetchEmployeeDirectory({
      page: 1,
      pageSize: PAGE_SIZE,
      ...(q ? { q } : {}),
    })
      .then((result) => {
        if (seq !== seqRef.current) return;
        setItems(result.data ?? []);
        setTotal(result.total ?? 0);
        setPage(result.page ?? 1);
        setState('ready');
      })
      .catch(() => {
        if (seq !== seqRef.current) return;
        setState('error');
      });
  }, []);

  const loadMyRequests = useCallback(() => {
    const seq = ++mySeqRef.current;
    setMyState('loading');
    void fetchMyGrantRequests({ page: 1, pageSize: MY_REQUESTS_SIZE })
      .then((result) => {
        if (seq !== mySeqRef.current) return;
        setMyItems(result.data ?? []);
        setMyState('ready');
      })
      .catch(() => {
        if (seq !== mySeqRef.current) return;
        setMyState('error');
      });
  }, []);

  // R354：撤回 pending 申请（同样模块级 hook）。
  const { openCancel, cancelModal } = useCancelRequest(open, loadMyRequests, () => loadFirstPage(activeQueryRef.current));

  useEffect(() => {
    if (!open) return;
    // 关闭 / 重开时让在途响应失效，避免旧数据落进新一屏。
    seqRef.current += 1;
    mySeqRef.current += 1;
    setQueryInput('');
    setActiveQuery('');
    activeQueryRef.current = '';
    setApplyTarget(null);
    setReason('');
    setSubmitting(false);
    loadFirstPage('');
    loadMyRequests();
    return () => {
      seqRef.current += 1;
      mySeqRef.current += 1;
    };
  }, [open, loadFirstPage, loadMyRequests]);

  const applySearch = (value: string) => {
    const q = value.trim();
    activeQueryRef.current = q;
    setActiveQuery(q);
    loadFirstPage(q);
  };

  const handleQueryChange = (value: string) => {
    setQueryInput(value);
    // allowClear / 手动删空都恢复全量，不必再点一次搜索。
    if (!value.trim() && activeQueryRef.current) {
      activeQueryRef.current = '';
      setActiveQuery('');
      loadFirstPage('');
    }
  };

  const loadMore = () => {
    if (state !== 'ready' || loadingMore || items.length >= total) return;
    const seq = seqRef.current;
    const nextPage = page + 1;
    setLoadingMore(true);
    void fetchEmployeeDirectory({
      page: nextPage,
      pageSize: PAGE_SIZE,
      ...(activeQuery ? { q: activeQuery } : {}),
    })
      .then((result) => {
        if (seq !== seqRef.current) return;
        setItems((prev) => [...prev, ...(result.data ?? [])]);
        setTotal(result.total ?? 0);
        setPage(result.page ?? nextPage);
      })
      .catch((error: unknown) => {
        if (seq !== seqRef.current) return;
        showApiError(error, t('workbench.employeeDiscover.error'));
      })
      .finally(() => setLoadingMore(false));
  };

  const closeApply = () => {
    if (submitting) return;
    setApplyTarget(null);
    setReason('');
  };

  const submitApply = () => {
    if (!applyTarget || submitting) return;
    const trimmed = reason.trim();
    // 契约：reason 可选；trim 后为空不传字段（不是传空串）。
    const body: EmployeeGrantRequestCreateDto = trimmed ? { reason: trimmed } : {};
    setSubmitting(true);
    void requestEmployeeGrant(applyTarget.employeeId, body)
      .then(() => {
        message.success(t('workbench.employeeDiscover.applied'));
        setApplyTarget(null);
        setReason('');
        loadFirstPage(activeQuery);
        loadMyRequests();
        onChanged?.();
      })
      .catch((error: unknown) => {
        // 失败保留弹窗与已填理由，用户可直接改后重试。
        showApiError(error, t('workbench.employeeDiscover.applyFail'));
      })
      .finally(() => setSubmitting(false));
  };

  const renderDirectory = () => {
    if (state === 'loading') {
      return (
        <div
          data-testid="employee-directory-loading"
          role="status"
          aria-live="polite"
          style={{ padding: '24px 8px', textAlign: 'center' }}
        >
          <Spin />
          <div style={{ marginTop: 8 }}>{t('workbench.employeeDiscover.loading')}</div>
        </div>
      );
    }
    if (state === 'error') {
      return (
        <div data-testid="employee-directory-error" style={{ padding: '24px 8px', textAlign: 'center' }}>
          <div style={{ marginBottom: 8 }}>{t('workbench.employeeDiscover.error')}</div>
          <Button data-testid="employee-directory-retry" onClick={() => loadFirstPage(activeQuery)}>
            {t('workbench.employeeDiscover.retry')}
          </Button>
        </div>
      );
    }
    if (items.length === 0) {
      return (
        <Empty
          data-testid="employee-directory-empty"
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            activeQuery
              ? t('workbench.employeeDiscover.searchEmpty')
              : t('workbench.employeeDiscover.empty')
          }
        />
      );
    }
    return (
      <>
        {items.map((item) => (
          <DirectoryRow
            key={item.employeeId}
            item={item}
            favoriteBusy={favoriteBusyId === item.employeeId}
            onApply={setApplyTarget}
            onToggleFavorite={toggleFavorite}
          />
        ))}
        {items.length < total ? (
          <div style={{ textAlign: 'center', padding: '12px 0' }}>
            <Button data-testid="employee-directory-load-more" loading={loadingMore} onClick={loadMore}>
              {t('workbench.employeeDiscover.loadMore')}
            </Button>
          </div>
        ) : null}
      </>
    );
  };

  const renderMyRequests = () => {
    if (myState === 'loading') {
      return <div data-testid="employee-directory-my-requests-loading">{t('workbench.employeeDiscover.loading')}</div>;
    }
    if (myState === 'error') {
      return (
        <div data-testid="employee-directory-my-requests-error">
          <span>{t('workbench.employeeDiscover.myRequestsError')}</span>
          <Button
            type="link"
            size="small"
            data-testid="employee-directory-my-requests-retry"
            onClick={loadMyRequests}
          >
            {t('workbench.employeeDiscover.retry')}
          </Button>
        </div>
      );
    }
    if (myItems.length === 0) {
      return <div data-testid="employee-directory-my-requests-empty">{t('workbench.employeeDiscover.myRequestsEmpty')}</div>;
    }
    return myItems.map((item) => (
      <MyRequestRow key={item.id} item={item} onCancel={openCancel} />
    ));
  };

  return (
    <Drawer
      rootClassName="cxwb-employee-directory-drawer"
      open={open}
      onClose={onClose}
      title={t('workbench.employeeDiscover.title')}
      size={isMobile ? '100%' : 560}
      destroyOnHidden
    >
      <div data-testid="employee-directory-drawer">
        <Input.Search
          data-testid="employee-directory-search"
          aria-label={t('workbench.employeeDiscover.searchPlaceholder')}
          placeholder={t('workbench.employeeDiscover.searchPlaceholder')}
          enterButton={
            <Button autoInsertSpace={false}>{t('workbench.employeeDiscover.search')}</Button>
          }
          allowClear
          value={queryInput}
          style={{ marginBottom: 12 }}
          onChange={(event) => handleQueryChange(event.target.value)}
          onSearch={(value) => applySearch(value)}
        />
        <Typography.Paragraph type="secondary">
          {t('workbench.employeeDiscover.desc')}
        </Typography.Paragraph>
        {renderDirectory()}

        <div
          data-testid="employee-directory-my-requests"
          style={{
            marginTop: 24,
            paddingTop: 12,
            borderTop: '1px solid var(--border-color, #e5e5e5)',
          }}
        >
          <div className="cxwb-group-label" style={{ marginBottom: 8 }}>
            <span>{t('workbench.employeeDiscover.myRequests')}</span>
          </div>
          {renderMyRequests()}
        </div>
      </div>

      <ReasonModal
        open={applyTarget !== null}
        title={t('workbench.employeeDiscover.apply')}
        reasonLabel={t('workbench.employeeDiscover.reason')}
        reasonPlaceholder={t('workbench.employeeDiscover.reasonPlaceholder')}
        maxLength={MAX_REASON_LENGTH}
        testIdPrefix="employee-directory-apply"
        confirmLabel={t('workbench.employeeDiscover.applyConfirm')}
        reasonTestId="employee-directory-reason" reason={reason}
        submitting={submitting}
        onReasonChange={setReason}
        onCancel={closeApply}
        onSubmit={submitApply}
      />
      {cancelModal}
    </Drawer>
  );
}
