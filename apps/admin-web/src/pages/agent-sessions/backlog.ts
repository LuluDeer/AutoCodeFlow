/**
 * 会话页积压深链的客户端分页模型。
 *
 * 后端 `/agent/sessions/backlogged` 只给 id、count、probed、truncated，没有会话行，
 * 也没有按 backlog 过滤的 `/agent/sessions` 参数。这里用 id 集合作为唯一口径，
 * 从普通 pending 列表补齐行对象，再按 URL 的 page/pageSize 分页：
 *   · total 取 backlog 端点的 count（不取「当前页过滤后剩几条」）；
 *   · probed/truncated 原样透出，前端必须把「只看到这些」说清楚。
 */
import { useCallback, useEffect, useState } from 'react';
import { agentApi } from '../../api/agent';
import type { AgentSession } from '../../api/agent';
import type { AgentAttentionKind } from '../../components/AgentAttentionBadges';

/** 后端会话列表的单页上限（见 agent-pagination.ts：pageSize ∈ [1,100]）。 */
const LIST_PAGE_SIZE = 100;

export interface BacklogSnapshot {
  ids: string[];
  count: number;
  probed: number;
  truncated: boolean;
}

export type AttentionBacklogState = {
  status: 'idle' | 'loading' | 'ready' | 'error';
  snapshot: BacklogSnapshot | null;
  error: unknown;
  /**
   * 重新读一次积压快照（错误态重试入口）。
   *
   * 为什么必须有：`error` 是**上一次请求的结果**，页内 `load()` 在 `status === 'error'`
   * 时抛的就是它。只重跑 `load()` 不会发任何请求 ⇒ 重试按钮原地重抛同一条错误、
   * 永远不恢复。重试必须把「重新读」这件事交回本 hook（唯一持有该请求的地方）。
   */
  reload: () => void;
};

type BacklogReadState = Omit<AttentionBacklogState, 'reload'>;

/** 只探测 backlog 深链；读不到时保持 null（未知），不把 pending 列表冒充积压。 */
export function useAttentionBacklog(attention: AgentAttentionKind | null): AttentionBacklogState {
  const [state, setState] = useState<BacklogReadState>({
    status: 'idle', snapshot: null, error: null,
  });
  // 重试信号：+1 ⇒ 下面的 effect 重跑一次（同一 attention 也能重读）。
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (attention !== 'backlog' || typeof agentApi.backloggedCount !== 'function') {
      setState({ status: 'idle', snapshot: null, error: null });
      return;
    }
    let alive = true;
    setState({ status: 'loading', snapshot: null, error: null });
    void agentApi.backloggedCount().then((r) => {
      if (!alive) return;
      setState({
        status: 'ready',
        snapshot: {
          ids: Array.isArray(r?.sessionIds) ? r.sessionIds : [],
          count: Number.isFinite(r?.count) ? r.count : 0,
          probed: Number.isFinite(r?.probed) ? r.probed : 0,
          truncated: r?.truncated === true,
        },
        error: null,
      });
    }).catch((error: unknown) => {
      if (alive) setState({ status: 'error', snapshot: null, error });
    });
    return () => { alive = false; };
  }, [attention, nonce]);
  const reload = useCallback(() => { setNonce(n => n + 1); }, []);
  return { ...state, reload };
}

/**
 * 首屏骨架判据（含积压深链的「未知」态）。
 *
 * 积压视图的行来自 `/backlogged` 的 id 集合，端点回来之前页面 `loading` 是 false
 * （`load()` 在 `status !== 'ready'` 时直接 return，不置 loading）⇒ 单看 `loading`
 * 会把「还没读到」渲染成「没有匹配的会话」，用户据此以为积压是 0 条。这与 UI-08
 * 修掉的「加载中误报成没有数据」是同一缺陷类。
 *
 * 为什么判据放这里：本页在 `check:size-caps` 的分支密度上已顶格，且「积压快照
 * 是否未知」本来就属于积压视图的模型（同 `projectBacklogPage` 的口径说明）。
 */
export function isFirstPaintPending(
  loading: boolean,
  attention: AgentAttentionKind | null,
  state: AttentionBacklogState,
): boolean {
  return loading || (attention === 'backlog' && state.status !== 'ready' && state.status !== 'error');
}

/**
 * 错误态「重试」该重发哪一发。
 *
 * 积压端点失败时 `load()` 抛的是 hook 里**缓存**的 `state.error`，一个请求都不发
 * ⇒ 重试按钮原地重抛、永不恢复。只有 `reloadSnapshot`（hook 自己重读）能真的重试；
 * 其余失败（列表请求、补齐行失败）重跑 `load` 即可。
 */
export function backlogRetryHandler(
  attention: AgentAttentionKind | null,
  state: AttentionBacklogState,
  reloadSnapshot: () => void,
  reloadList: () => void,
): () => void {
  return attention === 'backlog' && state.status === 'error' ? reloadSnapshot : reloadList;
}

/**
 * 补齐积压 id 对应的会话行。探测上限 200（BACKLOG_PROBE_LIMIT），列表单页 100，
 * 所以至多两发；并发拉取避免串行延迟，顺序由 projectBacklogPage 按 id 恢复。
 */
export async function fetchBacklogRows(
  snapshot: BacklogSnapshot,
  kindFilter?: string,
): Promise<AgentSession[]> {
  const probed = Math.max(snapshot.ids.length, snapshot.probed || 0);
  const pages = Math.max(1, Math.ceil(Math.min(probed, 200) / LIST_PAGE_SIZE));
  const responses = await Promise.all(
    Array.from({ length: pages }, (_, index) =>
      agentApi.list({
        kind: kindFilter,
        status: 'pending',
        page: index + 1,
        pageSize: LIST_PAGE_SIZE,
      })),
  );
  return responses.flatMap((r) => (Array.isArray(r?.items) ? r.items : []));
}

export interface BacklogPage<T> {
  items: T[];
  total: number;
  loaded: number;
}

/** 按 backlog id 的顺序分页；总数恒为探测到的 count，绝不用本页剩余数冒充总数。 */
export function projectBacklogPage<T extends { id: string }>(
  rows: readonly T[],
  snapshot: BacklogSnapshot,
  page: number,
  pageSize: number,
): BacklogPage<T> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const ordered = snapshot.ids
    .map((id) => byId.get(id))
    .filter((row): row is T => row !== undefined);
  const start = (Math.max(1, page) - 1) * Math.max(1, pageSize);
  return {
    items: ordered.slice(start, start + Math.max(1, pageSize)),
    total: snapshot.count,
    loaded: ordered.length,
  };
}
