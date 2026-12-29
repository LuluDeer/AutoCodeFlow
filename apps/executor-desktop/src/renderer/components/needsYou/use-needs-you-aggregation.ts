/**
 * R16：「待我处理」全会话聚合 React hook。
 *
 * 来源（全部复用既有桥，不新造后端端点）：
 *  - items：宿主已投影的当前会话审批（保持原样）；
 *  - 其它本地等待审批会话：既有 window.electronAPI.getSession(id) 详情中的 approvals；
 *  - 中台跨会话待审批：既有 acfConsole.listPendingApprovals(50) 信封。
 *
 * 读不到就保留上次已知（或空），绝不伪造；轮询 30 秒且页面隐藏时跳过。
 * 纯聚合逻辑在 needs-you-aggregate.ts，本文件只负责取数与合并。
 */
import { useEffect, useMemo, useState } from 'react';
import {
  aggregateNeedsYouItems,
  needsYouItemsFromLocalApprovals,
  needsYouItemsFromPendingApprovals,
  pendingPeerSessionIds,
  type NeedsYouSessionSummaryLike,
} from './needs-you-aggregate';
import type { NeedsYouItem } from './needs-you-model';

export const NEEDS_YOU_POLL_INTERVAL_MS = 30_000;
const PEER_KEY_SEP = '\u0001';

export interface UseAggregatedNeedsYouItemsInput {
  /** 当前会话的审批投影（沿用宿主既有映射结果）。 */
  items: readonly NeedsYouItem[];
  /** 会话列表摘要（只需要 id / title / status）。 */
  sessions: readonly NeedsYouSessionSummaryLike[];
  /** 当前选中会话 id（其审批已由 items 提供，不重复拉取）。 */
  activeSessionId?: string | null;
  pollMs?: number;
}

export function useAggregatedNeedsYouItems(
  input: UseAggregatedNeedsYouItemsInput,
): NeedsYouItem[] {
  const { items, sessions, activeSessionId = null, pollMs = NEEDS_YOU_POLL_INTERVAL_MS } = input;
  const [cloudItems, setCloudItems] = useState<NeedsYouItem[]>([]);
  const [peerItems, setPeerItems] = useState<NeedsYouItem[]>([]);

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
    if (typeof fn !== 'function') return undefined;
    let cancelled = false;
    const load = async (): Promise<void> => {
      try {
        const res = await fn.call(bridge, 50);
        if (cancelled || !res || res.ok !== true) return;
        setCloudItems(needsYouItemsFromPendingApprovals(res.data));
      } catch {
        /* 读不到保留上次已知或空，不伪造 */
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
  }, [pollMs]);

  // 其它等待审批的本地会话（既有 localAgent.getSession 详情）。
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const peerIds = peerKey === '' ? [] : peerKey.split(PEER_KEY_SEP);
    const api = window.electronAPI;
    const fn = api?.getSession;
    if (typeof fn !== 'function' || peerIds.length === 0) {
      setPeerItems([]);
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
        for (const res of results) {
          if (!res || res.ok !== true || !res.data) continue;
          const data = res.data;
          next.push(...needsYouItemsFromLocalApprovals(
            typeof data.id === 'string' ? data.id : '',
            typeof data.title === 'string' ? data.title : null,
            Array.isArray(data.approvals) ? data.approvals : [],
          ));
        }
        setPeerItems(next);
      } catch {
        /* 保留上次已知或空 */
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
  }, [peerKey, pollMs]);

  return useMemo(
    () => aggregateNeedsYouItems([items, peerItems, cloudItems], { sessionLabels }),
    [items, peerItems, cloudItems, sessionLabels],
  );
}
