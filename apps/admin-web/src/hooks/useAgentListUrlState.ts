import { useSearchParams } from 'react-router-dom';
import { agentSessionTab } from '../utils/agentSessionUrl';
import { DEFAULT_PAGE_SIZE, parsePageSize } from '../utils/pageSize';

function positiveInt(raw: string | null, fallback: number, max: number): number {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}

/** Read directly from the router, including Back/Forward and links on the same route.
 * Each gesture changes all its fields in one navigation: setSearchParams does not
 * queue multiple functional updates the way React state setters do. */
export function useAgentListUrlState() {
  const [params, setParams] = useSearchParams();
  const pageSize = parsePageSize(params.get('pageSize'));
  const patch = (fields: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(fields)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { replace: true });
  };
  return {
    page: positiveInt(params.get('page'), 1, 10000), pageSize,
    kindFilter: params.get('kind') || undefined,
    statusFilter: params.get('status') || undefined,
    stalledOnly: params.get('stalled') === '1',
    sessionId: params.get('session'), tab: agentSessionTab(params.get('tab')),
    approvalKey: params.get('tab') === 'approvals' ? params.get('approvalKey') : null,
    paginate: (page: number, size: number) => {
      const nextSize = parsePageSize(size);
      return patch({
        page: page > 1 && nextSize === pageSize ? String(page) : undefined,
        pageSize: nextSize === DEFAULT_PAGE_SIZE ? undefined : String(nextSize),
      });
    },
    filterKind: (kind?: string) => patch({ kind, page: undefined }),
    // `attention` 必须一起清：积压视图（attention=backlog）是独立的 id 集合 + 客户端分页，
    // 其 load 分支只认 kind，不传 status/stalled；不清 attention 的话 URL 里的 status/stalled
    // 变了、列表却还是积压集合（状态筛选被静默忽略）。清掉后退出积压，回到普通服务端筛选请求。
    // 回归：agent-sessions-list-filter-url-state / agent-sessions-backlog-states。
    filterStatus: (status?: string) => patch({ status, stalled: undefined, page: undefined, attention: undefined }),
    showStalled: () => patch({ stalled: '1', status: undefined, page: undefined, attention: undefined }),
    clearStalled: () => patch({ stalled: undefined, page: undefined }),
    // `attention` 必须一起清：页面的 `hasFilters` 含 `attentionKind`，空态据此给「清除筛选」
    // 出口。只清 kind/status/stalled 时，积压深链（?attention=backlog）点下去 URL、筛选标签、
    // 空态全都不变——按钮点了等于没点，用户被困在空列表里。回归：agent-sessions-backlog-states。
    clearFilters: () => patch({
      kind: undefined, status: undefined, stalled: undefined, page: undefined, attention: undefined,
    }),
    selectSession: (id?: string) => patch({ session: id, tab: undefined, approvalKey: undefined }),
    selectTab: (key: string) => patch({ tab: key === 'steps' ? undefined : agentSessionTab(key), approvalKey: undefined }),
  };
}
