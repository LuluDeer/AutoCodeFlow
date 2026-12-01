/**
 * 会话页积压深链的客户端分页模型。
 *
 * 后端 `/agent/sessions/backlogged` 只给 id、count、probed、truncated，没有会话行，
 * 也没有按 backlog 过滤的 `/agent/sessions` 参数。这里用 id 集合作为唯一口径，
 * 从普通 pending 列表补齐行对象，再按 URL 的 page/pageSize 分页：
 *   · total 取 backlog 端点的 count（不取「当前页过滤后剩几条」）；
 *   · probed/truncated 原样透出，前端必须把「只看到这些」说清楚。
 */
import { useEffect, useState } from 'react';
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
};

/** 只探测 backlog 深链；读不到时保持 null（未知），不把 pending 列表冒充积压。 */
export function useAttentionBacklog(attention: AgentAttentionKind | null): AttentionBacklogState {
  const [state, setState] = useState<AttentionBacklogState>({
    status: 'idle', snapshot: null, error: null,
  });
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
  }, [attention]);
  return state;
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
