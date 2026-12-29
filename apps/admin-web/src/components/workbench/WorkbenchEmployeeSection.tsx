import { useState } from 'react';
import { Button } from 'antd';
import { BookOutlined, StarFilled, StarOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  favoriteEmployee,
  unfavoriteEmployee,
  type EmployeeDeskItem,
  type EmployeeDeskSessionItem,
} from '../../api/employee-desk';
import { sessionFallbackTitle } from '../../pages/workbench/format';
import type { EmployeeHistoryPaging, EmployeeHistoryState } from '../../pages/workbench/useEmployeeDesk';
import { sessionStatusLabel } from './statusLabel';
import { showApiError } from '../../utils/error';
import { formatRelativeTime } from '../../utils/timeFormat';

/**
 * 员工工位 v1：左栏「我的员工」分区（从 WorkbenchSessionRail 抽出）。
 * 列表为空时整块不渲染；行 = 首字圆形头像 + 姓名 + 岗位 + 能力数徽标。
 * 点行进入员工会话草稿态，不立即建会话。
 *
 * 草稿态下分区下方挂「我与该员工的历史会话」：三态（加载 / 空 / 错误+重试），
 * 点一行走页面既有 restore 路径恢复会话并退出草稿态。
 */
export interface WorkbenchEmployeeSectionProps {
  employees: EmployeeDeskItem[];
  employeeDeskStatus?: 'loading' | 'ready' | 'error';
  hasMoreEmployees?: boolean;
  onLoadMoreEmployees?: () => void;
  onRetryEmployees?: () => void;
  activeEmployeeId: string | null;
  onSelect: (employee: EmployeeDeskItem) => void;
  /** 历史会话行（当前草稿员工）；非 ready 态为空数组。 */
  historySessions: EmployeeDeskSessionItem[];
  historyState: EmployeeHistoryState;
  historyPaging?: EmployeeHistoryPaging;
  /** 历史加载失败后的重试入口。 */
  onRetryHistory: () => void;
  /** 恢复一条历史会话：把 sessionId 交给页面既有 restore 路径。 */
  onRestoreSession: (sessionId: string) => void;
  /** 打开当前员工的「私人记忆」抽屉（员工工位 v1 · 记忆中心）。 */
  onOpenMemory?: (employee: EmployeeDeskItem) => void;
  /** 打开「发现员工」抽屉（员工授权申请 v1）：即使我的员工为空也必须可见。 */
  onOpenDiscover?: () => void;
  /**
   * 收藏/取消收藏成功后的外部通知：页面侧重拉 desk，让「收藏优先」排序与
   * 星标态即时反映。**纯通知**，不改变选择 / 会话 / 历史状态。
   */
  onToggleFavorite?: (employeeId: string, favorite: boolean) => void;
  /** Hide section completely when the user has 0 employees (Discover entry lives in rail filter popover). */
  hideWhenEmpty?: boolean;
}

function EmployeeListFooter({
  employeeDeskStatus, hasMoreEmployees, onLoadMoreEmployees, onRetryEmployees,
}: Pick<WorkbenchEmployeeSectionProps, 'employeeDeskStatus' | 'hasMoreEmployees' | 'onLoadMoreEmployees' | 'onRetryEmployees'>) {
  const { t } = useTranslation();
  if (employeeDeskStatus === 'loading') return <div role="status">{t('workbench.employees.listLoading')}</div>;
  if (employeeDeskStatus === 'error') {
    return (
      <div role="alert">
        {t('workbench.employees.link.loadFailed')}
        <Button size="small" type="link" onClick={onRetryEmployees}>{t('workbench.action.retry')}</Button>
      </div>
    );
  }
  return hasMoreEmployees ? (
    <Button size="small" type="link" onClick={onLoadMoreEmployees}>{t('workbench.employees.loadMore')}</Button>
  ) : null;
}

function EmployeeHistoryFooter({ paging }: { paging?: EmployeeHistoryPaging }) {
  const { t } = useTranslation();
  if (!paging?.hasMore) return null;
  return (
    <div>
      {paging.error && <span role="alert">{t('diagwb.session.loadMoreFail')}</span>}
      <Button
        size="small"
        type="text"
        style={{ minHeight: 24 }}
        loading={paging.loading}
        aria-busy={paging.loading}
        data-testid={paging.error ? 'workbench-employee-history-load-more-retry' : 'workbench-employee-history-load-more'}
        onClick={paging.onLoadMore}
      >
        {paging.error ? t('workbench.action.retry') : t('diagwb.session.loadMore')}
      </Button>
    </div>
  );
}

export default function WorkbenchEmployeeSection({
  employees,
  employeeDeskStatus,
  hasMoreEmployees,
  onLoadMoreEmployees,
  onRetryEmployees,
  activeEmployeeId,
  onSelect,
  historySessions,
  historyState,
  historyPaging,
  onRetryHistory,
  onRestoreSession,
  onOpenMemory,
  onOpenDiscover,
  onToggleFavorite,
  hideWhenEmpty = false,
}: WorkbenchEmployeeSectionProps) {
  const { t } = useTranslation();
  // 本地覆盖：页面尚未接线刷新时也让星标即时可见；父级重拉后以服务端数据为准。
  const [favoriteOverrides, setFavoriteOverrides] = useState<Record<string, boolean>>({});
  const [favoriteBusyId, setFavoriteBusyId] = useState<string | null>(null);

  const isFavorite = (employee: EmployeeDeskItem) =>
    favoriteOverrides[employee.employeeId] ?? Boolean(employee.favorite);

  const toggleFavorite = (employee: EmployeeDeskItem) => {
    if (favoriteBusyId) return;
    const next = !isFavorite(employee);
    setFavoriteBusyId(employee.employeeId);
    void (next ? favoriteEmployee : unfavoriteEmployee)(employee.employeeId)
      .then((result) => {
        // 回执 favorite 为准；缺字段时退回本地取反，避免把行改反。
        const favorite =
          typeof result?.favorite === 'boolean' ? result.favorite : next;
        setFavoriteOverrides((prev) => ({
          ...prev,
          [employee.employeeId]: favorite,
        }));
        // 纯通知页面刷新；不改变选择 / 会话 / 历史。
        onToggleFavorite?.(employee.employeeId, favorite);
      })
      .catch((error: unknown) => {
        // 失败：保持原星标态（不误改），不触发刷新。
        showApiError(error, t('workbench.employeeDiscover.favoriteFail'));
      })
      .finally(() => setFavoriteBusyId(null));
  };

  // 没有已授权员工但有「发现员工」入口时仍渲染分组：业务用户正是靠这个入口
  // 申请第一个员工，不能因为「我的员工」为空把路径藏掉。
  if (employees.length === 0 && (hideWhenEmpty || !onOpenDiscover)) return null;

  const activeEmployee = employees.find((item) => item.employeeId === activeEmployeeId) ?? null;
  const historyTitle = t('workbench.employees.history.title', { name: activeEmployee?.name ?? '' });

  const renderHistory = () => {
    if (!activeEmployeeId) return null;
    if (historyState === 'loading') {
      return (
        <div
          className="cxwb-employee-history"
          data-testid="workbench-employee-history"
          role="status"
          aria-live="polite"
        >
          <div className="cxwb-group-label">
            <span>{historyTitle}</span>
          </div>
          <div data-testid="workbench-employee-history-loading">
            {t('workbench.employees.history.loading')}
          </div>
        </div>
      );
    }
    if (historyState === 'empty') {
      return (
        <div className="cxwb-employee-history" data-testid="workbench-employee-history">
          <div className="cxwb-group-label">
            <span>{historyTitle}</span>
          </div>
          <div data-testid="workbench-employee-history-empty">
            {t('workbench.employees.history.empty')}
          </div>
        </div>
      );
    }
    if (historyState === 'error') {
      return (
        <div className="cxwb-employee-history" data-testid="workbench-employee-history">
          <div className="cxwb-group-label">
            <span>{historyTitle}</span>
          </div>
          <div className="cxwb-employee-history-error" data-testid="workbench-employee-history-error">
            <span>{t('workbench.employees.history.error')}</span>
            <Button
              size="small"
              type="text"
              data-testid="workbench-employee-history-retry"
              onClick={onRetryHistory}
            >
              {t('workbench.action.retry')}
            </Button>
          </div>
        </div>
      );
    }
    return (
      <div className="cxwb-employee-history" data-testid="workbench-employee-history">
        <div className="cxwb-group-label">
          <span>{historyTitle}</span>
          <span className="cxwb-rail-count">{historySessions.length}</span>
        </div>
        {historySessions.map((item) => {
          const title = sessionFallbackTitle({
            title: item.title,
            sessionId: item.sessionId,
          });
          return (
            <button
              key={item.sessionId}
              type="button"
              data-testid="workbench-employee-history-row"
              onClick={() => onRestoreSession(item.sessionId)}
              className="cxwb-employee-history-row"
              title={title}
            >
              <span className="cxwb-employee-history-title" title={title}>{title}</span>
              <span className="cxwb-employee-history-sub">
                <span className="cxwb-employee-history-status">
                  {sessionStatusLabel(t, item.status)}
                </span>
                <span className="cxwb-employee-history-time" title={formatRelativeTime(item.lastActiveAt ?? item.createdAt, t)}>
                  {formatRelativeTime(item.lastActiveAt ?? item.createdAt, t)}
                </span>
              </span>
            </button>
          );
        })}
        <EmployeeHistoryFooter paging={historyPaging} />
      </div>
    );
  };

  return (
    <div className="cxwb-session-group cxwb-employee-group" data-testid="workbench-employees">
      <div className="cxwb-group-label">
        <span>{t('workbench.employees.title')}</span>
        <span className="cxwb-rail-count">{employees.length}</span>
        {onOpenDiscover ? (
          <Button
            type="link"
            size="small"
            data-testid="workbench-employee-discover"
            onClick={onOpenDiscover}
            style={{ marginLeft: 'auto', padding: 0 }}
          >
            {t('workbench.employeeDiscover.trigger')}
          </Button>
        ) : null}
      </div>
      {employees.map((item) => {
        const active = item.employeeId === activeEmployeeId;
        const initial = item.name?.trim().charAt(0) ?? '?';
        const capabilityCount = item.capabilities?.length ?? 0;
        const favorite = isFavorite(item);
        // 后端生成物到位前的组件内局部断言；新字段落地后该交集类型仍然成立。
        const remainingDailyRuns = (
          item as EmployeeDeskItem & { remainingDailyRuns?: number | null }
        ).remainingDailyRuns;
        return (
          // 星标必须与「选择员工」互不冒泡：行按钮保持独立，星标是兄弟节点，
          // 点击它不会进入草稿态、不会改选择/会话/历史。
          <div
            key={item.employeeId}
            className="cxwb-employee-row"
            style={{ display: 'flex', alignItems: 'center', gap: 2 }}
          >
            <button
              type="button"
              data-testid="workbench-rail-employee"
              aria-current={active ? 'true' : undefined}
              onClick={() => onSelect(item)}
              className={`cxwb-employee${active ? ' cxwb-employee--active' : ''}`}
              title={item.name}
              style={{ flex: 1, minWidth: 0 }}
            >
              <span className="cxwb-employee-avatar" aria-hidden="true">{initial}</span>
              <span className="cxwb-employee-main">
                <span className="cxwb-employee-name" title={item.name}>{item.name}</span>
                <span className="cxwb-employee-sub">
                  {item.title ? <span className="cxwb-employee-title">{item.title}</span> : null}
                  <span
                    className="cxwb-employee-badge"
                    data-testid="workbench-employee-capabilities"
                  >
                    {t('workbench.employees.capabilities', { count: capabilityCount })}
                  </span>
                  {remainingDailyRuns != null ? (
                    <span
                      className="cxwb-employee-remaining"
                      data-testid="workbench-employee-remaining"
                    >
                      {t('workbench.employees.remainingDailyRuns', {
                        count: remainingDailyRuns,
                      })}
                    </span>
                  ) : null}
                </span>
              </span>
            </button>
            <Button
              type="text"
              size="small"
              data-testid="workbench-employee-favorite"
              data-employee-id={item.employeeId}
              data-favorite={favorite ? 'true' : 'false'}
              aria-pressed={favorite}
              aria-label={
                favorite
                  ? t('workbench.employees.unfavorite')
                  : t('workbench.employees.favorite')
              }
              loading={favoriteBusyId === item.employeeId}
              icon={favorite ? <StarFilled aria-hidden /> : <StarOutlined aria-hidden />}
              onClick={() => toggleFavorite(item)}
            />
          </div>
        );
      })}
      <EmployeeListFooter
        employeeDeskStatus={employeeDeskStatus}
        hasMoreEmployees={hasMoreEmployees}
        onLoadMoreEmployees={onLoadMoreEmployees}
        onRetryEmployees={onRetryEmployees}
      />
      {activeEmployee ? (
        <div className="cxwb-employee-memory" style={{ padding: '2px 0 4px' }}>
          <Button
            type="text"
            size="small"
            icon={<BookOutlined aria-hidden />}
            data-testid="workbench-employee-memory"
            onClick={() => onOpenMemory?.(activeEmployee)}
          >
            {t('workbench.memory.trigger')}
          </Button>
        </div>
      ) : null}
      {renderHistory()}
    </div>
  );
}
