import { useState } from 'react';
import { message } from '../../utils/toast';
import { Modal as ConfirmModal } from '../../utils/modal';
import { showApiError } from '../../utils/error';
import { agentApprovalStatusLabel } from '../../utils/agent-label';
import { useTranslation } from 'react-i18next';
// Round14-A：审批处置后**必须**同时失效 Dashboard 的两个 react-query 缓存键——
// 只派发 INBOX_REFRESH_EVENT 只刷顶栏徽标（手写 useEffect + 事件，不走 query），
// Dashboard 的 useInboxCounts/usePendingApprovals 完全收不到信号，30s staleTime
// 内切过去仍显示处置前的数字。详见 invalidateInboxData 头注。
import { useInboxInvalidation } from '../../api/queries';
import {
  INBOX_REFRESH_EVENT,
  agentApi,
  deploymentsApi,
  type InboxItem,
} from '../../api/inbox';

type ActingAction = 'approve' | 'reject' | 'grant' | 'deny' | 'resume';
type T = ReturnType<typeof useTranslation>['t'];
type ActingRunner = (
  item: InboxItem,
  action: ActingAction,
  fn: () => Promise<void>,
) => Promise<void>;

/**
 * Round14-A：处置成功后的**唯一**通知出口 —— 两条通道都要发，缺一不可。
 *
 * ① `INBOX_REFRESH_EVENT`：顶栏 `InboxBadge` 是手写 `useEffect` + 事件监听
 *    （不是 query），只认这个窗口事件；
 * ② `invalidateInbox()`（= `useInboxInvalidation`）：Dashboard 的 `useInboxCounts` /
 *    `usePendingApprovals` 是 react-query 缓存，只认失效标记。
 *
 * 此前只有 ①，于是「收件箱处置完 10 条 → 切 Dashboard 仍显示 10」。抽成一个
 * 函数而不是在两个调用点各写两行，是为了让「以后新增第三个通道」只有一个落点。
 */
function notifyInboxChanged(invalidateInbox: () => void): void {
  window.dispatchEvent(new Event(INBOX_REFRESH_EVENT));
  invalidateInbox();
}

/** 收件箱写动作与二次确认状态：从页面抽出，保持 InboxPage 函数体不膨胀。 */
export function useInboxWriteActions(reload: () => Promise<void>) {
  const { t } = useTranslation();
  const invalidateInbox = useInboxInvalidation();
  const [actingId, setActingId] = useState<string | null>(null);
  const [actingAction, setActingAction] = useState<ActingAction | null>(null);
  const [rejectTarget, setRejectTarget] = useState<InboxItem | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const confirmThen = (title: string, action: () => Promise<void>, danger = false) => {
    confirmThenWith(t, title, action, {
      danger,
      onDone: () => {
        notifyInboxChanged(invalidateInbox);
        void reload();
      },
    });
  };

  /**
   * 在途闸：与 `confirmReject` 同口径——写请求挂起期间把本行标成
   * `actingId/actingAction`，行内按钮据此进入 loading/disabled（antd Button
   * loading 时 handleClick 直接 return，第二下点击被吞），请求 settle 后在
   * `finally` 复位，失败仍可重试，不做永久禁用。
   *
   * 此前只有 reject 设置 acting 态；approve/grant/deny/resume 的行按钮虽然
   * 接了 `rowActing && actingAction === ...` 的 loading 分支，但 actingId 从未
   * 被置位，保护分支永远不触发——确认框确认后到列表刷新落地前，行按钮仍可
   * 再次点开确认框，存在连点发出第二次写请求的窗口（对照 r9 拒绝双提交）。
   */
  const acting = (item: InboxItem, action: ActingAction, fn: () => Promise<void>): Promise<void> => {
    setActingId(item.id);
    setActingAction(action);
    return fn().finally(() => {
      setActingId(null);
      setActingAction(null);
    });
  };

  const handleApprove = (item: InboxItem) => {
    const dep = item.deployment;
    if (!dep) return;
    confirmThen(t('inbox.approveConfirm.title', { title: item.title }), () =>
      acting(item, 'approve', async () => {
        await deploymentsApi.approve(dep.id);
        message.success(t('inbox.success.approved'));
      }),
    );
  };

  const openReject = (item: InboxItem) => {
    setRejectTarget(item);
    setRejectReason('');
  };

  const confirmReject = async () => {
    const dep = rejectTarget?.deployment;
    if (!dep) return;
    setActingId(rejectTarget.id);
    setActingAction('reject');
    try {
      await deploymentsApi.reject(dep.id, rejectReason.trim() || undefined);
      message.success(t('inbox.success.rejected'));
      notifyInboxChanged(invalidateInbox);
      setRejectTarget(null);
      await reload();
    } catch (err) {
      showApiError(err);
    } finally {
      setActingId(null);
      setActingAction(null);
    }
  };

  const handleGrant = (item: InboxItem) =>
    grantPublishApproval(item, t, confirmThen, acting);

  const handleDeny = (item: InboxItem) => {
    const { session, approval, title } = item;
    if (!session || !approval) return;
    confirmThen(
      t('inbox.denyConfirm.title', { title, tool: approval.toolName }),
      () =>
        acting(item, 'deny', async () => {
          const result = await agentApi.denyApproval(session.id, approval.approvalKey);
          // 生成合同里 approval 是快照行，可能为 null（理论路径：行已被并发清理）
          const snapshot = result.approval;
          if (result.ok && snapshot?.status === 'denied') {
            message.success(t('inbox.success.denied'));
          } else {
            message.warning(t('inbox.approvalState', {
              status: agentApprovalStatusLabel(
                typeof snapshot?.status === 'string' ? snapshot.status : null,
                t,
              ),
            }));
          }
        }),
      true,
    );
  };

  const handleResume = (item: InboxItem) => {
    const { canResume, session, title } = item;
    if (!canResume || !session) return;
    confirmThen(t('inbox.resumeConfirm.title', { title }), () =>
      acting(item, 'resume', async () => {
        const result = await agentApi.resume(session.id);
        if (result.ok) message.success(t('inbox.success.resumed'));
        else message.warning(result.reason || t('inbox.resumeNotQueued'));
      }),
    );
  };

  return {
    actingId,
    actingAction,
    rejectTarget,
    rejectReason,
    setRejectReason,
    setRejectTarget,
    confirmReject,
    handleApprove,
    openReject,
    handleGrant,
    handleDeny,
    handleResume,
  };
}

function confirmThenWith(
  t: T,
  title: string,
  action: () => Promise<void>,
  options: { danger?: boolean; onDone: () => void },
): void {
  ConfirmModal.confirm({
    title,
    okText: t('inbox.action.confirm'),
    cancelText: t('inbox.action.cancel'),
    okButtonProps: options.danger ? { danger: true } : undefined,
    onOk: async () => {
      try {
        await action();
      } catch (err) {
        showApiError(err);
        if ((err as { __status?: number } | null)?.__status !== 409) throw err;
      }
      options.onDone();
    },
  });
}

function grantPublishApproval(
  item: InboxItem,
  t: T,
  confirm: (title: string, action: () => Promise<void>) => void,
  acting: ActingRunner,
): void {
  const { session, approval } = item;
  if (!session || !approval) return;
  confirm(t('agents.approval.confirmTitle', { tool: approval.toolName }), () =>
    acting(item, 'grant', async () => {
      const result = await agentApi.grantApproval(session.id, approval.approvalKey);
      // 生成合同里 approval 是快照行，可能为 null（理论路径：行已被并发清理）
      const snapshot = result.approval;
      if (result.ok && snapshot?.status === 'granted') {
        message.success(t('agents.approval.grantOk', { key: approval.approvalKey }));
      } else {
        message.warning(t('inbox.approvalState', {
          status: agentApprovalStatusLabel(
            typeof snapshot?.status === 'string' ? snapshot.status : null,
            t,
          ),
        }));
      }
    }),
  );
}
