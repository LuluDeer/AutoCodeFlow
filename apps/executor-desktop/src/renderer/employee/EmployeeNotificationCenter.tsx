/**
 * C6（Wave 26）员工抽屉「通知中心」小节（**只读**）；C8（Wave 30）起已读水位走主进程。
 *
 * 数据源：acfConsole:employeeNotificationFeed（main/acf-console/employee-notification-feed.ts）
 * 合并：待审批 + 审批已通过待生效 + 员工主动汇报 + 待办计数摘要；合并/排序/去重/
 * 已读水位解析全在 notification-center-view.ts 的纯函数里。
 *
 * 已读水位（C8）：**优先主进程单一存储**（`employeeNotificationSeenGet` /
 * `employeeNotificationSeenSet` + 广播 `employeeNotificationSeenChanged`），主窗与
 * 「员工会话独立窗口」读同一份投影、写后同步；桥缺失或主进程写失败 ⇒ 退回本机
 * localStorage 并在标题行标注「仅本机」（降级保留，不假装已同步）。
 * 未读角标与列表条的未读点都由**同一个** `seen` 投影算出来，不开第二份真相源。
 *
 * 纪律（与 EmployeeProactiveSection / EmployeeAuditSection 同源）：
 *  - active=false 不发请求；切员工先清空并 ++seq 作废在途响应（防串号）；
 *  - 来源降级显示「部分来源暂不可用」，**绝不显示 0**；空态才显示「暂无通知」；
 *  - counts / stalledTotal 是全平台口径：员工视图里加「全平台」前缀，不冒充该员工；
 *  - 只读：没有业务写按钮；「全部已读」只写已读水位（默认写主进程并广播，不改变
 *    服务端状态）；主进程写不进时退化为只写本机并标注；
 *  - 点条目只有在「有 sessionId 且调用方传了 onOpenSession」时才跳转，否则只展示。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Badge, Button, Spinner } from '../ui';
import { InlineError } from './shared';
import { tEmployee } from './texts';
import {
  markAllSeen,
  markSeen,
  newNotificationCount,
  normalizeSeenKeys,
  notificationCountsLabel,
  notificationDegradedLabel,
  notificationFeedOutcome,
  notificationScopeLabel,
  notificationSeenChangedOf,
  notificationSeenProjectionOf,
  notificationSeenSourceLabel,
  notificationTimeLabel,
  readNotificationSeenKeys,
  shouldApplyNotificationSeenProjection,
  unreadNotificationKeys,
  writeNotificationSeenKeys,
  type NotificationCenterStorage,
  type NotificationCenterView,
  type NotificationItemView,
  type NotificationKind,
  type NotificationSeenView,
} from './notification-center-view';

/** 可注入桥（selftest 用）；默认走 window.electronAPI.acfConsole.employeeNotificationFeed。 */
export interface EmployeeNotificationFeedApi {
  /** 返回 main 的原始 IPC 包络 {ok:true,data}|{ok:false,error}。 */
  loadFeed: (employeeId: string) => Promise<unknown>;
}

/**
 * 已读水位桥（C8）：对应 preload 的 `acfConsole` 三个方法。
 * 契约：get/set 返回 main 的原始包络（本组件负责解析，坏包一律降级不抛）；
 * subscribe 返回取消订阅函数；**任一方法缺失即视为桥不可用**（退回本机水位）。
 */
export interface EmployeeNotificationSeenBridge {
  get: (input: { employeeId: string }) => Promise<unknown>;
  set: (input: { employeeId: string; keys?: string[]; seenBefore?: string }) => Promise<unknown>;
  subscribe?: (listener: (payload: unknown) => void) => () => void;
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
  /**
   * 可注入已读水位桥（selftest）。
   *  - 省略（undefined）：按 `window.electronAPI.acfConsole` 现场探测；
   *  - `null`：强制「主进程不可用」，只走本机 localStorage（用于验证降级标注）。
   */
  seenBridge?: EmployeeNotificationSeenBridge | null;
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

/** 现场探测已读水位桥：三个方法缺一个就整体不可用（不做半桥降级）。 */
function defaultSeenBridge(): EmployeeNotificationSeenBridge | null {
  if (typeof window === 'undefined') return null;
  const acf = (
    window as unknown as {
      electronAPI?: { acfConsole?: Record<string, unknown> };
    }
  ).electronAPI?.acfConsole;
  const get = acf?.employeeNotificationSeenGet;
  const set = acf?.employeeNotificationSeenSet;
  const onChanged = acf?.onEmployeeNotificationSeenChanged;
  if (typeof get !== 'function' || typeof set !== 'function') return null;
  const call = (fn: unknown, input: unknown): Promise<unknown> =>
    Promise.resolve((fn as (value: unknown) => unknown)(input));
  return {
    get: (input) => call(get, input),
    set: (input) => call(set, input),
    subscribe:
      typeof onChanged === 'function'
        ? (listener: (payload: unknown) => void) => {
            const off = (onChanged as (cb: (payload: unknown) => void) => unknown)(listener);
            return typeof off === 'function' ? (off as () => void) : () => undefined;
          }
        : undefined,
  };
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

/**
 * 已读水位 hook（C8）：把「读主进程投影 / 桥缺失↔失败降级本机 / 订阅广播 / 写并集」
 * 收在一处，组件只消费 `seen` 与 `persistSeen`。未读角标与列表的未读点都读同一个
 * `seen.keys`，不开第二份真相源。
 */
function useNotificationSeenWatermark(args: {
  employeeId: string;
  storage: NotificationCenterStorage | null | undefined;
  bridge: EmployeeNotificationSeenBridge | null;
}): { seen: NotificationSeenView; persistSeen: (next: string[]) => void } {
  const { employeeId, storage, bridge } = args;
  const [seen, setSeen] = useState<NotificationSeenView>(() => ({
    keys: readNotificationSeenKeys(employeeId, storage),
    source: bridge === null ? 'local' : 'pending',
    revision: 0,
  }));
  const aliveRef = useRef(true);
  const seqRef = useRef(0);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  // 读：优先主进程投影；桥缺失/坏包/异常 ⇒ 本机 localStorage 并标注「仅本机」。
  useEffect(() => {
    const seq = ++seqRef.current;
    const localSeen = (): NotificationSeenView => ({
      keys: readNotificationSeenKeys(employeeId, storage),
      source: 'local',
      revision: 0,
    });
    if (bridge === null) {
      setSeen(localSeen());
      return;
    }
    let cancelled = false;
    void Promise.resolve()
      .then(() => bridge.get({ employeeId }))
      .then((raw) => {
        if (cancelled || seqRef.current !== seq) return;
        const projection = notificationSeenProjectionOf(raw, employeeId);
        if (projection === null) {
          setSeen(localSeen());
          return;
        }
        // 读回可能晚于一条广播（广播先到、读回是更早的旧水位）：用同一门槛收敛，
        // 水位只进不退（否则一次慢读回会把另一窗口刚标的已读还原成未读）。
        setSeen((current) =>
          shouldApplyNotificationSeenProjection(employeeId, current, projection)
            ? { keys: projection.keys, source: 'main', revision: projection.revision }
            : current,
        );
      })
      .catch(() => {
        if (cancelled || seqRef.current !== seq) return;
        setSeen(localSeen());
      });
    return () => {
      cancelled = true;
    };
  }, [bridge, employeeId, storage]);

  // 订阅广播：另一窗口（主窗 / 员工会话独立窗口）写成功后把同一份投影并进来。
  useEffect(() => {
    if (bridge === null || typeof bridge.subscribe !== 'function') return;
    let off: (() => void) | null = null;
    try {
      const unsubscribe = bridge.subscribe((payload: unknown) => {
        const incoming = notificationSeenChangedOf(payload);
        if (incoming === null) return;
        setSeen((current) =>
          shouldApplyNotificationSeenProjection(employeeId, current, incoming)
            ? { keys: incoming.keys, source: 'main', revision: incoming.revision }
            : current,
        );
      });
      if (typeof unsubscribe === 'function') off = unsubscribe;
    } catch {
      // 订阅失败：保持本机水位，已读语义不受影响（只是不跨窗口同步）。
    }
    return () => {
      if (off !== null) {
        try {
          off();
        } catch {
          // 取消订阅失败：不阻断卸载。
        }
      }
    };
  }, [bridge, employeeId]);

  /** 降级落点：主进程写不进时只写本机，并显式标注「仅本机」。 */
  const fallbackSeenToLocal = useCallback(
    (keys: string[]): void => {
      writeNotificationSeenKeys(employeeId, keys, storage);
      setSeen({ keys: normalizeSeenKeys(keys), source: 'local', revision: 0 });
    },
    [employeeId, storage],
  );

  /**
   * 写已读水位：桥可用 ⇒ 先乐观更新本窗（点一下立刻生效），再以主进程返回的投影为准
   * （主进程做并集，可能包含另一窗口的 key）；写不进 ⇒ 退化成本机 + 标注。
   * 桥缺失 ⇒ 只写本机 localStorage（Wave 26 的既有路径，保留）。
   */
  const persistSeen = useCallback(
    (next: string[]): void => {
      const keys = normalizeSeenKeys(next);
      if (bridge === null) {
        writeNotificationSeenKeys(employeeId, keys, storage);
        setSeen({ keys, source: 'local', revision: 0 });
        return;
      }
      setSeen((current) => ({ keys, source: 'main', revision: current.revision }));
      void Promise.resolve()
        .then(() => bridge.set({ employeeId, keys }))
        .then((raw) => {
          if (!aliveRef.current) return;
          const projection = notificationSeenProjectionOf(raw, employeeId);
          if (projection === null) {
            fallbackSeenToLocal(keys);
            return;
          }
          setSeen((current) =>
            shouldApplyNotificationSeenProjection(employeeId, current, projection)
              ? { keys: projection.keys, source: 'main', revision: projection.revision }
              : current,
          );
        })
        .catch(() => {
          if (!aliveRef.current) return;
          fallbackSeenToLocal(keys);
        });
    },
    [bridge, employeeId, fallbackSeenToLocal, storage],
  );

  return { seen, persistSeen };
}

export default function EmployeeNotificationCenter({
  employeeId,
  active = true,
  onOpenSession,
  api = defaultApi,
  storage,
  seenBridge,
}: EmployeeNotificationCenterProps): React.JSX.Element {
  const [view, setView] = useState<NotificationCenterView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 桥只解析一次（props 不变就不重复探测）；null = 强制本机水位。
  const bridge = useMemo<EmployeeNotificationSeenBridge | null>(
    () => (seenBridge === undefined ? defaultSeenBridge() : seenBridge),
    [seenBridge],
  );

  // 已读水位：唯一一份投影（未读角标 / 未读点 / 「全部已读」都读它）。
  const { seen, persistSeen } = useNotificationSeenWatermark({ employeeId, storage, bridge });

  const aliveRef = useRef(true);
  const seqRef = useRef(0);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  // 换员工：作废在途响应并清空上一位员工的视图（防串号）。
  useEffect(() => {
    seqRef.current += 1;
    setView(null);
    setError(null);
    setLoading(false);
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

  const markAllRead = useCallback((): void => {
    if (view === null || view.items.length === 0) return;
    persistSeen(markAllSeen(seen.keys, view.items));
  }, [persistSeen, seen.keys, view]);

  const openItem = useCallback(
    (item: NotificationItemView): void => {
      if (!item.sessionId || !onOpenSession) return;
      persistSeen(markSeen(seen.keys, item.key));
      onOpenSession(item.sessionId);
    },
    [onOpenSession, persistSeen, seen.keys],
  );

  const items = view?.items ?? [];
  // 未读角标与逐条未读点共用 `seen.keys`（同一份投影，不另读 localStorage）。
  const unreadKeys = new Set(unreadNotificationKeys(items, seen.keys));
  const unreadCount = newNotificationCount(items, seen.keys);
  const degradedLabel = view === null ? null : notificationDegradedLabel(view.sources);
  const scopeLabel = view === null ? null : notificationScopeLabel(view.scope, view.employeeScope);
  const seenSourceLabel = notificationSeenSourceLabel(seen.source);
  const initialLoading = view === null && loading && error === null;

  return (
    <section
      data-testid="employee-notification-center"
      data-degraded={degradedLabel === null ? 'false' : 'true'}
      data-seen-source={seen.source}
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
          title={
            seen.source === 'local'
              ? '仅记录在本机（主进程通道不可用，其他窗口不会同步）'
              : '记录到主进程并同步到同一账号的所有窗口（不改变服务端状态）'
          }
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
      {seenSourceLabel !== null ? (
        <p
          data-testid="notification-seen-scope"
          data-seen-source={seen.source}
          className="text-ui-xs text-fg-muted"
        >
          {seenSourceLabel}
        </p>
      ) : null}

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
