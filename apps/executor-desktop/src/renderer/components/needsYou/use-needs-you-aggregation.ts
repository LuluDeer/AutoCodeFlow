/**
 * R16：「待我处理」全会话聚合 React hook。
 *
 * 来源（全部复用既有桥，不新造后端端点）：
 *  - items：宿主已投影的当前会话审批（保持原样）；
 *  - 其它本地等待审批会话：既有 window.electronAPI.getSession(id) 详情中的 approvals；
 *  - 中台跨会话待审批：既有 acfConsole.listPendingApprovals(50) 信封。
 *
 * R79：读失败不再静默保旧值 —— 结果带 `stale` / `lastError` / `lastFetchedAt` / `refresh`。
 *   - 失败：保留上次已知 items（不伪造新值），置 stale=true + lastError；
 *   - 成功：清掉该来源的错误；全部来源无错 ⇒ stale=false；
 *   - 轮询 30 秒且页面隐藏时跳过；refresh() 立即重读。
 * 纯聚合逻辑在 needs-you-aggregate.ts，本文件只负责取数与合并。
 */
import { useEffect, useMemo, useState } from 'react';
import {
  aggregateNeedsYouItems,
  needsYouItemsFromLocalApprovals,
  needsYouItemsFromPendingApprovals,
  pendingPeerSessionIds,
  type NeedsYouAggregationResult,
  type NeedsYouSessionSummaryLike,
} from './needs-you-aggregate';
import type { NeedsYouItem } from './needs-you-model';

export const NEEDS_YOU_POLL_INTERVAL_MS = 30_000;
const PEER_KEY_SEP = '\u0001';
const ERROR_TEXT_MAX = 200;

export interface UseAggregatedNeedsYouItemsInput {
  /** 当前会话的审批投影（沿用宿主既有映射结果）。 */
  items: readonly NeedsYouItem[];
  /** 会话列表摘要（只需要 id / title / status）。 */
  sessions: readonly NeedsYouSessionSummaryLike[];
  /** 当前选中会话 id（其审批已由 items 提供，不重复拉取）。 */
  activeSessionId?: string | null;
  pollMs?: number;
}

/** 失败原因归一：有界文本，绝不把失败写成空串（空串会被读成「没有错误」）。 */
function readErrorText(value: unknown): string {
  if (typeof value === 'string' && value.trim() !== '') return value.trim().slice(0, ERROR_TEXT_MAX);
  if (value instanceof Error && value.message) return value.message.slice(0, ERROR_TEXT_MAX);
  return 'read_failed';
}

export function useAggregatedNeedsYouItems(
  input: UseAggregatedNeedsYouItemsInput,
): NeedsYouAggregationResult {
  const { items, sessions, activeSessionId = null, pollMs = NEEDS_YOU_POLL_INTERVAL_MS } = input;
  const [cloudItems, setCloudItems] = useState<NeedsYouItem[]>([]);
  const [peerItems, setPeerItems] = useState<NeedsYouItem[]>([]);
  /** null = 该来源最近一次读成功（或本就不适用）；字符串 = 最近一次失败原因。 */
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [peerError, setPeerError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  /** 递增即触发两个来源各重读一次（手动「重试」）。 */
  const [reloadTick, setReloadTick] = useState(0);

  const peerKey = useMemo(
    () => pendingPeerSessionIds(sessions, activeSessionId).join(PEER_KEY_SEP),
    [sessions, activeSessionId],
  );

  const sessionLabels = useMemo(() => {
    const map = new Map<string, string | null>();
    for (const session of sessions) {
      if (!session || typeof session.id !== 'string' || session.id === '') continue;
      map.set(session.id, typeof session.title === 'string' ? session.title : null);
    }
    return map;
  }, [sessions]);

  // 中台跨会话待审批（既有桥）。
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const api = window.electronAPI;
    const bridge = api?.acfConsole;
    const fn = bridge?.listPendingApprovals;
    if (typeof fn !== 'function') {
      // 没有这条桥 = 本来源不适用（不是读失败），按「无错」处理。
      setCloudError(null);
      return undefined;
    }
    let cancelled = false;
    const load = async (): Promise<void> => {
      try {
        const res = await fn.call(bridge, 50);
        if (cancelled) return;
        if (!res || res.ok !== true) {
          // 读失败：保留上次已知（不伪造新值），并把失败摆到台面上。
          setCloudError(readErrorText((res as { error?: unknown } | null | undefined)?.error ?? null));
          return;
        }
        setCloudError(null);
        setCloudItems(needsYouItemsFromPendingApprovals(res.data));
        setFetchedAt(Date.now());
      } catch (err: unknown) {
        if (!cancelled) setCloudError(readErrorText(err));
      }
    };
    void load();
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) void load();
    }, pollMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [pollMs, reloadTick]);

  // 其它等待审批的本地会话（既有 localAgent.getSession 详情）。
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const peerIds = peerKey === '' ? [] : peerKey.split(PEER_KEY_SEP);
    const api = window.electronAPI;
    const fn = api?.getSession;
    if (typeof fn !== 'function' || peerIds.length === 0) {
      setPeerItems([]);
      setPeerError(null);
      return undefined;
    }
    let cancelled = false;
    const load = async (): Promise<void> => {
      try {
        const results = await Promise.all(
          peerIds.map((id) => api.getSession(id).catch(() => null)),
        );
        if (cancelled) return;
        const next: NeedsYouItem[] = [];
        let failed: string | null = null;
        for (const res of results) {
          if (!res || res.ok !== true || !res.data) {
            if (failed === null) failed = readErrorText((res as { error?: unknown } | null | undefined)?.error ?? null);
            continue;
          }
          const data = res.data;
          next.push(...needsYouItemsFromLocalApprovals(
            typeof data.id === 'string' ? data.id : '',
            typeof data.title === 'string' ? data.title : null,
            Array.isArray(data.approvals) ? data.approvals : [],
          ));
        }
        if (failed !== null) {
          // 部分失败：保留上次已知（不拿残缺结果覆盖），并标记陈旧。
          setPeerError(failed);
          return;
        }
        setPeerError(null);
        setPeerItems(next);
        setFetchedAt(Date.now());
      } catch (err: unknown) {
        if (!cancelled) setPeerError(readErrorText(err));
      }
    };
    void load();
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) void load();
    }, pollMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [peerKey, pollMs, reloadTick]);

  return useMemo(() => {
    const merged = aggregateNeedsYouItems([items, peerItems, cloudItems], { sessionLabels });
    const lastError = cloudError ?? peerError;
    return {
      items: merged,
      stale: lastError !== null,
      lastFetchedAt: fetchedAt,
      lastError,
      refresh: () => { setReloadTick((n) => n + 1); },
    };
  }, [items, peerItems, cloudItems, sessionLabels, cloudError, peerError, fetchedAt]);
}
