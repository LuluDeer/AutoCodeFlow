/**
 * C6（Wave 26）员工抽屉「通知中心」小节（**只读**）。
 *
 * 数据源：acfConsole:employeeNotificationFeed（main/acf-console/employee-notification-feed.ts）
 * 合并：待审批 + 审批已通过待生效 + 员工主动汇报 + 待办计数摘要；合并/排序/去重/
 * 已读水位全在 notification-center-view.ts 的纯函数里。
 *
 * 纪律（与 EmployeeProactiveSection / EmployeeAuditSection 同源）：
 *  - active=false 不发请求；切员工先清空并 ++seq 作废在途响应（防串号）；
 *  - 来源降级显示「部分来源暂不可用」，**绝不显示 0**；空态才显示「暂无通知」；
 *  - counts / stalledTotal 是全平台口径：员工视图里加「全平台」前缀，不冒充该员工；
 *  - 只读：没有业务写按钮；「全部已读」只写本机 localStorage 水位（标题里说明）；
 *  - 点条目只有在「有 sessionId 且调用方传了 onOpenSession」时才跳转，否则只展示。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Badge, Button, Spinner } from '../ui';
import { InlineError } from './shared';
import { tEmployee } from './texts';
import {
  markAllSeen,
  markSeen,
  newNotificationCount,
  notificationCountsLabel,
  notificationDegradedLabel,
  notificationFeedOutcome,
  notificationScopeLabel,
  notificationTimeLabel,
  readNotificationSeenKeys,
  unreadNotificationKeys,
  writeNotificationSeenKeys,
  type NotificationCenterStorage,
  type NotificationCenterView,
  type NotificationItemView,
  type NotificationKind,
} from './notification-center-view';

/** 可注入桥（selftest 用）；默认走 window.electronAPI.acfConsole.employeeNotificationFeed。 */
export interface EmployeeNotificationFeedApi {
  /** 返回 main 的原始 IPC 包络 {ok:true,data}|{ok:false,error}。 */
  loadFeed: (employeeId: string) => Promise<unknown>;
}

export interface EmployeeNotificationCenterProps {
  employeeId: string;
  /** 面板是否在前台；false 时不发任何请求。 */
  active?: boolean;
  /** 点条目跳转会话（抽屉自身没有会话打开能力时可不传，此时只展示）。 */
  onOpenSession?: (sessionId: string) => void;
  /** 可注入桥（selftest）；默认走 preload 的 acfConsole.employeeNotificationFeed。 */
  api?: EmployeeNotificationFeedApi;
  /** 可注入存储（selftest）；默认 window.localStorage。 */
  storage?: NotificationCenterStorage | null;
}

function defaultLoadFeed(employeeId: string): Promise<unknown> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('通知中心通道不可用'));
  }
  const host = (
    window as unknown as { electronAPI?: { acfConsole?: Record<string, unknown> } }
  ).electronAPI;
  const fn = host?.acfConsole?.employeeNotificationFeed;
  if (typeof fn !== 'function') {
    return Promise.reject(new Error('通知中心通道不可用'));
  }
  return Promise.resolve((fn as (input: unknown) => unknown)({ employeeId }));
}

const defaultApi: EmployeeNotificationFeedApi = { loadFeed: defaultLoadFeed };

function errorText(err: unknown): string {
  if (err instanceof Error && err.message.trim() !== '') return err.message;
  if (typeof err === 'string' && err.trim() !== '') return err;
  return '加载通知中心失败';
}

function kindTone(kind: NotificationKind): 'warning' | 'danger' | 'neutral' | 'info' {
  if (kind === 'approval') return 'warning';
  // 待生效 = 审批已通过但尚未生效（用户必须处理的卡点），用 danger 与待审批区分。
  if (kind === 'stalled') return 'danger';
  if (kind === 'proactive') return 'neutral';
  return 'info';
}

function renderNotificationContent(
  item: NotificationItemView,
  unread: boolean,
): React.ReactNode {
  return (
    <>
      <div className="flex items-start gap-1.5 text-ui-xs">
        {unread ? (
          <span
            data-testid="notification-unread-dot"
            aria-label="未读"
            className="mt-1 size-1.5 shrink-0 rounded-full bg-accent"
          />
        ) : null}
        <Badge tone={kindTone(item.kind)} size="sm" className="shrink-0">
          {item.kindLabel}
        </Badge>
        <span className="min-w-0 flex-1 break-words font-medium text-fg-primary">
          {item.title}
        </span>
      </div>
      {item.subtitle ? (
        <p className="mt-0.5 line-clamp-2 break-words text-ui-xs text-fg-secondary">
          {item.subtitle}
        </p>
      ) : null}
      {item.createdAt ? (
        <p className="mt-0.5 text-ui-xs text-fg-subtle">
          {notificationTimeLabel(item.createdAt)}
        </p>
      ) : null}
    </>
  );
}

export default function EmployeeNotificationCenter({
  employeeId,
  active = true,
  onOpenSession,
  api = defaultApi,
  storage,
}: EmployeeNotificationCenterProps): React.JSX.Element {
  const [view, setView] = useState<NotificationCenterView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seenKeys, setSeenKeys] = useState<string[]>(() =>
    readNotificationSeenKeys(employeeId, storage),
  );

  const aliveRef = useRef(true);
  const seqRef = useRef(0);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  // 换员工：作废在途响应并清空上一位员工的视图（防串号），水位按员工分键重读。
  useEffect(() => {
    seqRef.current += 1;
    setView(null);
    setError(null);
    setLoading(false);
    setSeenKeys(readNotificationSeenKeys(employeeId, storage));
  }, [employeeId, storage]);

  const load = useCallback(async (): Promise<void> => {
    if (!active) return;
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    try {
      const raw = await api.loadFeed(employeeId);
      if (!aliveRef.current || seq !== seqRef.current) return;
      const outcome = notificationFeedOutcome(raw);
      if (outcome.kind === 'error') {
        setError(outcome.message);
        return;
      }
      setView(outcome.view);
    } catch (err: unknown) {
      if (!aliveRef.current || seq !== seqRef.current) return;
      setError(errorText(err));
    } finally {
      if (aliveRef.current && seq === seqRef.current) setLoading(false);
    }
  }, [active, api, employeeId]);

  // active 门禁：不在前台不发请求；切回前台时重读一次。
  useEffect(() => {
    if (!active) {
      seqRef.current += 1;
      setLoading(false);
      return;
    }
    void load();
  }, [active, load]);

  const persistSeen = useCallback(
    (next: string[]): void => {
      writeNotificationSeenKeys(employeeId, next, storage);
      setSeenKeys(next);
    },
    [employeeId, storage],
  );

  const markAllRead = useCallback((): void => {
    if (view === null || view.items.length === 0) return;
    persistSeen(markAllSeen(seenKeys, view.items));
  }, [persistSeen, seenKeys, view]);

  const openItem = useCallback(
    (item: NotificationItemView): void => {
      if (!item.sessionId || !onOpenSession) return;
      persistSeen(markSeen(seenKeys, item.key));
      onOpenSession(item.sessionId);
    },
    [onOpenSession, persistSeen, seenKeys],
  );

  const items = view?.items ?? [];
  const unreadKeys = new Set(unreadNotificationKeys(items, seenKeys));
  const unreadCount = newNotificationCount(items, seenKeys);
  const degradedLabel = view === null ? null : notificationDegradedLabel(view.sources);
  const scopeLabel = view === null ? null : notificationScopeLabel(view.scope, view.employeeScope);
  const initialLoading = view === null && loading && error === null;

  return (
    <section
      data-testid="employee-notification-center"
      data-degraded={degradedLabel === null ? 'false' : 'true'}
      className="space-y-1.5"
    >
      <div className="flex items-center gap-2">
        <h3 className="text-ui-xs font-semibold text-fg-secondary">通知中心</h3>
        {unreadCount > 0 ? (
          <span
            data-testid="notification-unread"
            aria-label={`${unreadCount} 条未读`}
            className="inline-flex items-center gap-1 text-ui-xs text-accent"
          >
            <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
            <span aria-hidden="true" className="tabular-nums">
              {unreadCount}
            </span>
          </span>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="ml-auto"
          data-testid="notification-mark-all-read"
          title="仅记录在本机，不改变服务端状态"
          disabled={items.length === 0 || unreadCount === 0}
          onClick={markAllRead}
        >
          全部已读
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-label="刷新通知中心"
          data-testid="notification-refresh"
          disabled={!active || loading}
          onClick={() => void load()}
        >
          <RefreshCw className={loading ? 'size-3 animate-spin' : 'size-3'} aria-hidden="true" />
          {tEmployee('employee.action.refresh')}
        </Button>
      </div>
      <p className="text-ui-xs text-fg-subtle">
        只读聚合：待审批 + 待生效 + 主动汇报按时间合并，不改变任何业务状态。
      </p>

      {view !== null ? (
        <p data-testid="notification-counts" className="text-ui-xs text-fg-secondary">
          {notificationCountsLabel(view.counts, view.scope, view.stalledTotal)}
        </p>
      ) : null}
      {degradedLabel !== null ? (
        <p data-testid="notification-degraded" className="text-ui-xs text-fg-muted">
          {degradedLabel}
        </p>
      ) : null}
      {scopeLabel !== null ? (
        <p data-testid="notification-scope" className="text-ui-xs text-fg-muted">
          {scopeLabel}
        </p>
      ) : null}

      {initialLoading ? (
        <p className="flex items-center gap-2 text-ui-xs text-fg-muted">
          <Spinner size="xs" /> {tEmployee('employee.action.loading')}
        </p>
      ) : view === null && error !== null ? (
        <div className="space-y-1">
          <p data-testid="notification-error" className="text-ui-xs text-danger">
            {error}
          </p>
          <Button
            size="xs"
            variant="secondary"
            data-testid="notification-retry"
            disabled={!active || loading}
            onClick={() => void load()}
          >
            {tEmployee('employee.action.retry')}
          </Button>
        </div>
      ) : view === null ? null : items.length === 0 ? (
        degradedLabel === null ? (
          <p data-testid="notification-empty" className="text-ui-xs text-fg-muted">
            暂无通知
          </p>
        ) : null
      ) : (
        <>
          <ul className="space-y-1.5">
            {items.map((item) => {
              const unread = unreadKeys.has(item.key);
              const canOpen = item.sessionId !== null && onOpenSession !== undefined;
              return (
                <li
                  key={item.key}
                  data-testid="notification-item"
                  data-kind={item.kind}
                  data-unread={unread ? 'true' : 'false'}
                  className="rounded-lg border border-border-subtle bg-card/60 px-2.5 py-2"
                >
                  {canOpen ? (
                    <button
                      type="button"
                      className="w-full text-left"
                      aria-label={`打开通知：${item.title}`}
                      onClick={() => openItem(item)}
                    >
                      {renderNotificationContent(item, unread)}
                    </button>
                  ) : (
                    renderNotificationContent(item, unread)
                  )}
                </li>
              );
            })}
          </ul>
          {error !== null ? (
            <InlineError message={error} onRetry={active ? () => void load() : undefined} />
          ) : null}
        </>
      )}
    </section>
  );
}
