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
 *
 * ## R92-F2 · 键盘语义 / 禁答单锁 / 记住我的选择（R13 范式）
 *
 * · 聚焦本组后 **Enter = 批准、Esc = 拒绝**；输入控件聚焦时不抢键；
 * · 「已撤销 / 已被替换 / 已过期 / 另一单在途」→ 按钮禁用且键盘不触发（单一锁
 *   `canAnswerApproval`，与指针共用）；
 * · 批准需二次确认（`grantRequiresConfirm` / session-eligible 的 always-allow 档）时
 *   **Enter 不直接触发**（避免 Enter 触发确认弹窗后再被 Enter 二次确认）；
 * · 「记住我的选择」默认未勾选，且只有能持久化偏好（`rememberChoice.available`）才显示；
 *   勾选后批准走 session scope（本会话免审）。
 */
import { useState } from 'react';
import { Button, Space } from 'antd';
import type { AgentApproval } from '../../api/agent';
import { isEditableTarget } from '../../hooks/useGlobalHotkeys';
import { canAnswerApproval, resolveApprovalKeyAction } from './approval-answer';

/** 按钮文案（页面已用 `t(...)` 解析完成，组件只消费）。 */
export interface ApprovalActionsLabels {
  grantOnce: string;
  grantSession: string;
  grant: string;
  deny: string;
  rememberChoice?: string;
}

export interface ApprovalRememberChoice {
  /** 能持久化偏好才为 true（否则不显示勾选框）。 */
  available: boolean;
  onChange: (remember: boolean) => void;
}

export interface ApprovalActionsProps {
  approval: AgentApproval;
  /** 当前在途审批键；既是渲染量也是互斥量（与页面 decideApproval 同一状态）。 */
  decidingKey: string | null;
  labels: ApprovalActionsLabels;
  onGrant: (approval: AgentApproval, scope?: 'once' | 'session') => void;
  onDeny: (approval: AgentApproval) => void;
  /** R92-F2：批准需二次确认时 Enter 不直接触发（默认 false）。 */
  grantRequiresConfirm?: boolean;
  /** R92-F2：已撤销 / 已被替换（外部投影；未落到 approval.status 时用）。 */
  revoked?: boolean;
  superseded?: boolean;
  /** R92-F2：到期时间（ISO / 毫秒）；过期即禁答。 */
  expiresAt?: string | number | null;
  /** R92-F2：可持久化偏好时传（否则不显示「记住我的选择」）。 */
  rememberChoice?: ApprovalRememberChoice;
}

export default function ApprovalActions({
  approval: a,
  decidingKey,
  labels,
  onGrant,
  onDeny,
  grantRequiresConfirm,
  revoked,
  superseded,
  expiresAt,
  rememberChoice,
}: ApprovalActionsProps) {
  const [remember, setRemember] = useState(false);

  if (a.status !== 'pending') return null;

  const answerability = canAnswerApproval({
    approvalKey: a.approvalKey,
    status: a.status,
    decidingKey,
    revoked,
    superseded,
    expiresAt,
  });
  // 在途态（本单）走 loading；其余不可作答（另一单在途 / 已撤销 / 已过期）走 disabled。
  const loading = decidingKey === a.approvalKey;
  const lockedByOther = decidingKey !== null && decidingKey !== a.approvalKey;
  const disabled = lockedByOther || !answerability.answerable;
  const eligible = a.sessionGrantEligible === true;
  const showRemember = rememberChoice?.available === true;

  const grant = (scope?: 'once' | 'session') => {
    if (remember && eligible) {
      onGrant(a, 'session');
      return;
    }
    if (scope !== undefined) {
      onGrant(a, scope);
      return;
    }
    onGrant(a);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const action = resolveApprovalKeyAction({
      key: e.key,
      editableTarget: isEditableTarget(e.target),
      answerable: answerability.answerable,
      // session-eligible（always allow / 本会话免审）与显式声明的确认门都算「需二次确认」。
      grantRequiresConfirm: grantRequiresConfirm === true || eligible,
    });
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    if (action === 'deny') onDeny(a);
    else grant();
  };

  return (
    <div
      role="group"
      tabIndex={0}
      data-testid="approval-actions"
      onKeyDown={handleKeyDown}
    >
      <Space size={4}>
        {/* R295：仅后端投影 eligible=true 的工具暴露「仅本次 / 本会话」两个
            批准入口；严格 === true 判定——undefined/false 一律回落旧的单个
            「批准」（缺省 session 派生，与改造前逐字等价）。 */}
        {eligible ? (
          <>
            <Button
              size="small"
              type="primary"
              loading={loading}
              disabled={disabled}
              data-testid="approval-grant-once"
              onClick={() => grant('once')}
            >
              {labels.grantOnce}
            </Button>
            <Button
              size="small"
              loading={loading}
              disabled={disabled}
              data-testid="approval-grant-session"
              onClick={() => grant('session')}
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
            data-testid="approval-grant"
            // WEB-4：单击即执行 → 二次确认（正文列出工具名/参数摘要/不可撤销，见 confirmGrant）
            onClick={() => grant()}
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
          data-testid="approval-deny"
          onClick={() => onDeny(a)}
        >
          {labels.deny}
        </Button>
        {showRemember ? (
          <label
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}
          >
            <input
              type="checkbox"
              data-testid="approval-remember-choice"
              checked={remember}
              disabled={disabled}
              onChange={(e) => {
                const next = e.target.checked;
                setRemember(next);
                rememberChoice?.onChange(next);
              }}
            />
            {labels.rememberChoice}
          </label>
        ) : null}
      </Space>
    </div>
  );
}