/**
 * P1 · 「卡住的原因」条目（预算终态 / 推进器收敛共用一块）。
 *
 * 挂在两处：run 详情的节点列表（`RunTracePanel`）与图详情页的节点抽屉
 * （`NodeDetailDrawer`）。数据只来自已经拉到的 `node_run.result` + `sla_at`：
 * **不发请求、不写状态**，读不到就整块不渲染（「没有原因」≠「原因是空」）。
 *
 * ## 三条口径
 *
 * 1. **人话在前，code 兜底。** 五个稳定 code 各一条标签；未知取值显示
 *    「未知原因」并把原始 code 放在单独的弱化片段里——排障要看得出是哪个词，
 *    但界面不能变成一串技术栈错误。
 * 2. **倒计时与「已卡住多久」复用既有实现。** 数值一律来自
 *    `slaRemainingInfo()`（与审批时效、等待面板同一份实现），时长文案用
 *    `view.ts` 的 `displayDuration`；本组件不新写时间逻辑，也不自己起定时器
 *    ——`nowMs` 由父级每秒推进，列表里 N 个节点共用一只表。
 * 3. **终态与暂时态视觉可分。** `budget_reservation_pending` 的节点仍是
 *    queued（在按退避重试），文案说「自动重试中」；其余是 blocked，说「需要
 *    人工处理」。两者的 SLA 只有终态才真的会升级成 escalated。
 */
import { slaRemainingInfo } from '../../../api/employee-decisions';
import type { NodeRun } from '../api';
import {
  blockedReasonLabel,
  blockedReasonSlaAt,
  isKnownBlockedReasonCode,
  readNodeRunBlockedReason,
} from '../blockedReason';
import { displayDuration, useT } from '../view';

interface BlockedReasonNoteProps {
  /** 单个节点实例；只取状态、结果与期限三列，不要求整个 DTO。 */
  nodeRun: Pick<NodeRun, 'state' | 'result' | 'slaAt'>;
  /** 父级每秒推进的「现在」（没有倒计时时父级不起表，这里只读快照）。 */
  nowMs: number;
}

export default function BlockedReasonNote({
  nodeRun,
  nowMs,
}: BlockedReasonNoteProps) {
  const t = useT();
  // 读 + 状态自洽判定在同一个入口里（resume 不清 result，见 blockedReason.ts）。
  const reason = readNodeRunBlockedReason(nodeRun);
  if (!reason) return null;

  const slaAt = blockedReasonSlaAt(reason, nodeRun.slaAt);
  const sla = slaRemainingInfo(slaAt, nowMs);
  const stuckMs = reason.sinceMs === null ? null : nowMs - reason.sinceMs;
  const known = isKnownBlockedReasonCode(reason.code);

  return (
    <div
      className={
        reason.terminal
          ? 'acf-orch-blocked acf-orch-blocked--terminal'
          : 'acf-orch-blocked'
      }
      data-testid="orch-blocked-reason"
      data-source={reason.source}
      data-code={reason.code}
      data-terminal={reason.terminal ? 'true' : 'false'}
    >
      <span className="acf-orch-blocked__reason">
        {blockedReasonLabel(t, reason)}
      </span>
      {known ? null : (
        // 未知 code：原始取值单独成片段，不并进人话句子，避免读成「技术栈错误」。
        <span className="acf-orch-blocked__code" data-testid="orch-blocked-reason-code">
          {t('orch.blockedReason.code', { code: reason.code })}
        </span>
      )}
      <span
        className="acf-orch-blocked__handling"
        data-testid="orch-blocked-reason-handling"
      >
        {reason.needsHuman
          ? t('orch.blockedReason.needsHuman')
          : t('orch.blockedReason.retrying')}
      </span>
      {stuckMs === null ? null : (
        <span className="acf-orch-blocked__stuck" data-testid="orch-blocked-reason-stuck">
          {t('orch.blockedReason.stuckFor', { duration: displayDuration(stuckMs) })}
        </span>
      )}
      {sla ? (
        <span
          className={
            sla.overdue
              ? 'acf-orch-wait__sla acf-orch-wait__sla--overdue'
              : 'acf-orch-wait__sla'
          }
          data-testid="orch-blocked-reason-sla"
          data-overdue={sla.overdue ? 'true' : 'false'}
        >
          {sla.overdue
            ? t('orch.waiting.overdue', { duration: sla.duration })
            : t('orch.waiting.remaining', { duration: sla.duration })}
        </span>
      ) : (
        <span className="acf-orch-wait__muted" data-testid="orch-blocked-reason-sla-none">
          {slaAt ? t('orch.waiting.slaUnknown') : t('orch.waiting.noSla')}
        </span>
      )}
    </div>
  );
}
