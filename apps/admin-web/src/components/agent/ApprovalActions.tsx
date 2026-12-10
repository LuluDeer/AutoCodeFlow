/**
 * R295-B3 · 审批操作列按钮组（纯展示组件，**不含决定语义**）。
 *
 * ## 为什么外提
 *
 * `AgentSessionsPage` 在 `check:size-caps` 的逐文件只减不增基线上双顶格
 * （nonCommentLines 1066/1024、functionLines 1040/1025）⇒ 操作列这段三/二分支
 * JSX 留在页面上必然继续破顶，按 R199/R380 的做法等价外提：本组件只负责渲染
 * 批准/拒绝按钮与在途态，决策（confirmGrant / decideApproval）仍由页面装配。
 *
 * ## 口径约束
 *
 * · 组件内**不引 i18n、不写死中文**：文案由页面用 `t(...)` 解析后经 `labels` 传入；
 * · 行为、文案、按钮次序、`Space size={4}`、`size="small"`、loading/disabled 判据
 *   与外提前逐字等价；非 pending 单回落渲染 `null`（与原页面一致）。
 */
import { Button, Space } from 'antd';
import type { AgentApproval } from '../../api/agent';

/** 按钮文案（页面已用 `t(...)` 解析完成，组件只消费）。 */
export interface ApprovalActionsLabels {
  grantOnce: string;
  grantSession: string;
  grant: string;
  deny: string;
}

export interface ApprovalActionsProps {
  approval: AgentApproval;
  /** 当前在途审批键；既是渲染量也是互斥量（与页面 decideApproval 同一状态）。 */
  decidingKey: string | null;
  labels: ApprovalActionsLabels;
  onGrant: (approval: AgentApproval, scope?: 'once' | 'session') => void;
  onDeny: (approval: AgentApproval) => void;
}

export default function ApprovalActions({
  approval: a,
  decidingKey,
  labels,
  onGrant,
  onDeny,
}: ApprovalActionsProps) {
  if (a.status !== 'pending') return null;

  const loading = decidingKey === a.approvalKey;
  const disabled = decidingKey !== null && decidingKey !== a.approvalKey;

  return (
    <Space size={4}>
      {/* R295：仅后端投影 eligible=true 的工具暴露「仅本次 / 本会话」两个
          批准入口；严格 === true 判定——undefined/false 一律回落旧的单个
          「批准」（缺省 session 派生，与改造前逐字等价）。 */}
      {a.sessionGrantEligible === true ? (
        <>
          <Button
            size="small"
            type="primary"
            loading={loading}
            disabled={disabled}
            onClick={() => onGrant(a, 'once')}
          >
            {labels.grantOnce}
          </Button>
          <Button
            size="small"
            loading={loading}
            disabled={disabled}
            onClick={() => onGrant(a, 'session')}
          >
            {labels.grantSession}
          </Button>
        </>
      ) : (
        <Button
          size="small"
          type="primary"
          loading={loading}
          disabled={disabled}
          // WEB-4：单击即执行 → 二次确认（正文列出工具名/参数摘要/不可撤销，见 confirmGrant）
          onClick={() => onGrant(a)}
        >
          {labels.grant}
        </Button>
      )}
      {/* 拒绝保持单击：无副作用，多一步确认只会训练用户盲点「确定」 */}
      <Button
        size="small"
        danger
        // R9：与「批准」对齐——本行在途时进入 loading（既给出可见在途态，
        // 也让 antd Button 的 handleClick 吞掉后续点击）。此前缺这一项，
        // 双击会发两次 deny（见 decideApproval 的 R9 注释）。
        loading={loading}
        disabled={disabled}
        onClick={() => onDeny(a)}
      >
        {labels.deny}
      </Button>
    </Space>
  );
}
