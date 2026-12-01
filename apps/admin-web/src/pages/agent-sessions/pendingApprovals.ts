/**
 * 列表行的「等待审批」徽标数据源。
 *
 * 旧判据只看 status==='waiting_input'，但 LLM 瞬时错误后的自动续跑也会短暂进入
 * waiting_input——那不是「有人在等审批」，误报会把值班引向不存在的审批单。
 * 这里只在全库待审批端点明确给出该 sessionId 时返回它；读不到返回 null（未知），
 * 由调用方选择不显示，而不是把未知渲染成「有审批」。
 */
import { useEffect, useState } from 'react';
import { agentApi } from '../../api/agent';

const PENDING_LIMIT = 200;

export function usePendingApprovalSessionIds(refreshToken = 0): ReadonlySet<string> | null {
  const [ids, setIds] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    // 老测试夹具/旧后端可能没有这个方法：宁可不显示，也不误报。
    if (typeof agentApi.listPendingApprovals !== 'function') {
      setIds(null);
      return;
    }
    let alive = true;
    void agentApi.listPendingApprovals(PENDING_LIMIT).then((r) => {
      if (!alive) return;
      const rows = Array.isArray(r?.items) ? r.items : [];
      setIds(new Set(rows.map((item) => item.sessionId).filter((id): id is string => Boolean(id))));
    }).catch(() => {
      if (alive) setIds(null);
    });
    return () => { alive = false; };
  }, [refreshToken]);
  return ids;
}
