/**
 * 审批单处置（grant / deny）的状态与在途重入闸（从 AgentSessionsPage 外提）。
 *
 * R9：`decidingKey` 既是渲染量也是互斥量，两个动作的保护强度必须一致；
 * 同步 ref 闸放在 `setDecidingKey` 之前，挡同一 tick 的第二击。完整论证
 * 见 AgentSessionsPage 文件顶部「R9 · 审批单处置的在途重入闸」块注释。
 */
import { useCallback, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { agentApi, type AgentSession } from '../../api/agent';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';

export interface DecideApprovalOptions {
  detail: AgentSession | null;
  refreshDetail: (id: string) => Promise<unknown>;
  load: (opts?: { silent?: boolean }) => Promise<unknown>;
  t: TFunction;
}

export function useDecideApproval({
  detail,
  refreshDetail,
  load,
  t,
}: DecideApprovalOptions) {
  const [decidingKey, setDecidingKey] = useState<string | null>(null);
  const decidingRef = useRef(false);

  const decideApproval = useCallback(async (
    approvalKey: string,
    decision: 'grant' | 'deny',
    scope?: 'once' | 'session',
  ) => {
    if (!detail) return;
    if (decidingRef.current) return;
    decidingRef.current = true;
    setDecidingKey(approvalKey);
    try {
      // R295：仅 once 显式透传 scope；session / 缺省都走旧的两参 post
      // （后端缺省即 session 派生，与改造前逐字等价）。
      const r = decision === 'grant'
        ? scope === 'once'
          ? await agentApi.grantApproval(detail.id, approvalKey, 'once')
          : await agentApi.grantApproval(detail.id, approvalKey)
        : await agentApi.denyApproval(detail.id, approvalKey);
      // 文案按 decision × resumed × scope 逐一写字面量键（动态键对缺键守卫不可判）。
      const once = scope === 'once';
      const okMessage = decision === 'grant'
        ? once
          ? r.resumed
            ? t('agents.approval.grantOnceOk.resumed', { key: approvalKey })
            : t('agents.approval.grantOnceOk', { key: approvalKey })
          : r.resumed
            ? t('agents.approval.grantOk.resumed', { key: approvalKey })
            : t('agents.approval.grantOk', { key: approvalKey })
        : r.resumed
          ? t('agents.approval.denyOk.resumed', { key: approvalKey })
          : t('agents.approval.denyOk', { key: approvalKey });
      message.success(okMessage);
      await refreshDetail(detail.id);
      await load({ silent: true });
    } catch (err: unknown) {
      showApiError(err, t('agents.approval.decideFailed', { key: approvalKey }));
      // 409 后到者也要刷新——审批单状态已被对方翻转，本侧列表如实跟进。
      const status = (err as { __status?: unknown } | null)?.__status;
      if (status === 409) {
        await refreshDetail(detail.id);
        await load({ silent: true });
      }
    } finally {
      // R9：必须与置位成对复位——否则一次失败后「拒绝」永久不可用。
      decidingRef.current = false;
      setDecidingKey(null);
    }
  }, [detail, refreshDetail, load, t]);

  return { decidingKey, decideApproval };
}
