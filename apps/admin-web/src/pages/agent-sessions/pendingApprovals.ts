/**
 * 列表行的「等待审批」徽标数据源。
 *
 * 旧判据只看 status==='waiting_input'，但 LLM 瞬时错误后的自动续跑也会短暂进入
 * waiting_input——那不是「有人在等审批」，误报会把值班引向不存在的审批单。
 * 这里只在全库待审批端点明确给出该 sessionId 且**响应未被截断/降级**时返回集合；
 * 未知（null）由调用方选择不显示 / 不批量恢复，而不是把未知渲染成「无待审批」。
 */
import { useEffect, useState } from 'react';
import { agentApi, type AgentPendingApprovalsResponse } from '../../api/agent';

const PENDING_LIMIT = 200;

/**
 * 响应是否足以代表「全库待审批全集」。
 *
 * 后端 `PENDING_APPROVAL_LIMIT_MAX = 200`，`truncated` / `total > items.length`
 * 表示还有落在前 200 条之外的审批单；`degraded` / `total` 未知同样不是全集。
 * 此时必须判未知（null），让批量恢复 fail-closed，而不是把「不在前 200 条」
 * 误当成「无待审批」（后端 resume 会 409 `AGENT_SESSION_PENDING_APPROVAL`）。
 */
export function isPendingApprovalSnapshotComplete(
  r: AgentPendingApprovalsResponse | null | undefined,
): boolean {
  if (!r || typeof r.total !== 'number' || !Number.isFinite(r.total)) return false;
  const rows = Array.isArray(r.items) ? r.items : [];
  if (r.degraded === true || r.truncated === true || r.total > rows.length) return false; // mutation-residue-ok: 总条数大于已取行数说明快照不完整，必须判未知让批量恢复 fail-closed
  return true;
}

/** 完整快照 → sessionId 集合；截断 / 降级 / 未知 ⇒ null（fail-closed）。 */
export function pendingApprovalIdsFromResponse(
  r: AgentPendingApprovalsResponse | null | undefined,
): ReadonlySet<string> | null {
  if (!isPendingApprovalSnapshotComplete(r)) return null;
  const rows = Array.isArray(r?.items) ? r.items : [];
  return new Set(rows.map((item) => item.sessionId).filter((id): id is string => Boolean(id)));
}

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
      setIds(pendingApprovalIdsFromResponse(r));
    }).catch(() => {
      if (alive) setIds(null);
    });
    return () => { alive = false; };
  }, [refreshToken]);
  return ids;
}
