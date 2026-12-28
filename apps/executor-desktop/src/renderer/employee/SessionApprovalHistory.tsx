/**
 * C9 会话「审批历史」只读小节（组件层，无 hooks、无副作用）。
 *
 * 与 `SessionApprovalSection`（待审批，带 grant/deny/phrase 写入口）分工明确：
 * 这里**只列已经处置过的单**，一个写按钮都没有——审批历史是证据，不是操作台。
 * 数据由 `SessionPane` 统一取（与 detail/pending 同一次 refresh），组件只负责
 * 加载 / 空 / 失败三态与渲染，因此 selftest 可以纯函数式断言。
 *
 * 渲染的信息（对应审计要回答的问题）：
 *  · 工具名 + 决定（批准 / 拒绝 / 已超时 / 未知状态）——批成了什么；
 *  · 范围（一次性 / 本会话 / 未记录）——批了多大；
 *  · 处置人与决定时间——谁批的、什么时候；
 *  · 「已执行 / 批准后未执行」（`consumedAt` 缺失时明说）——批完到底做没做；
 *  · 理由（全文换行，不截断成省略号）。
 */
import React from 'react';
import { Badge, Button } from '../ui';
import { approvalExpiryTone, describeApprovalExpiry, tApprovalExpiry } from './approval-expiry';
import { approvalHistoryAnchorId } from './approval-link';
import {
  describeApprovalHistoryRow,
  selectDecidedApprovals,
  tApprovalHistory,
  type SessionApprovalHistoryRow,
} from './session-approval-history-view';

export type ApprovalHistoryState = 'loading' | 'ready' | 'error';

export interface SessionApprovalHistoryProps {
  rows: readonly SessionApprovalHistoryRow[];
  state: ApprovalHistoryState;
  error?: string | null;
  onRetry?: () => void;
}

function decisionTone(
  decision: ReturnType<typeof describeApprovalHistoryRow>['decision'],
): 'success' | 'danger' | 'neutral' | 'info' {
  if (decision === 'grant') return 'success';
  if (decision === 'deny') return 'danger';
  if (decision === 'expired') return 'neutral';
  return 'info';
}

/** C8：时效语气 → 文字配色（未知按最保守的一档，不冒充「正常」）。 */
function expiryClass(state: 'expired' | 'dueSoon' | 'normal' | 'unknown'): string {
  const tone = approvalExpiryTone(state);
  if (tone === 'danger') return 'text-danger';
  if (tone === 'warning') return 'text-warning';
  return 'text-fg-subtle';
}

/** 时间只做到「年月日 时:分」（与其余员工面板同口径）；解析失败原样显示。 */
export function approvalTimeText(value: string | null): string {
  if (!value) return '';
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return value;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

export function SessionApprovalHistory({
  rows,
  state,
  error,
  onRetry,
}: SessionApprovalHistoryProps): React.JSX.Element {
  const decided = selectDecidedApprovals(rows);
  return (
    <section
      aria-label={tApprovalHistory('employee.approvalHistory.title')}
      data-testid="employee-session-approval-history"
      className="mx-auto w-full max-w-3xl space-y-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-ui-xs font-semibold text-fg-secondary">
          {tApprovalHistory('employee.approvalHistory.title')}
        </h4>
        {/* 只读事实：写入口只在「待审批」区块，这里没有 grant/deny。 */}
        <span className="text-ui-xs text-fg-subtle">
          {tApprovalHistory('employee.approvalHistory.readonly')}
        </span>
      </div>

      {state === 'loading' ? (
        <p className="text-ui-xs text-fg-muted" role="status">
          {tApprovalHistory('employee.approvalHistory.loading')}
        </p>
      ) : state === 'error' ? (
        <div
          role="alert"
          data-testid="employee-session-approval-history-error"
          className="flex items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2 text-ui-caption text-fg-primary"
        >
          <span className="min-w-0">{error || tApprovalHistory('employee.approvalHistory.error')}</span>
          {onRetry ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-testid="employee-session-approval-history-retry"
              onClick={onRetry}
            >
              {tApprovalHistory('employee.approvalHistory.retry')}
            </Button>
          ) : null}
        </div>
      ) : decided.length === 0 ? (
        <p
          data-testid="employee-session-approval-history-empty"
          className="text-ui-xs text-fg-muted"
        >
          {tApprovalHistory('employee.approvalHistory.empty')}
        </p>
      ) : (
        <ul className="space-y-2" data-testid="employee-session-approval-history-list">
          {decided.map((row) => {
            const view = describeApprovalHistoryRow(row);
            // C8：时效只按服务端给的 expiresAt 判（不拿 createdAt 自己加天数）。
            const expiry = describeApprovalExpiry({
              expiresAt: row.expiresAt,
              now: Date.now(),
              status: row.status,
              expiredAt: row.expiredAt,
            });
            return (
              <li
                key={row.approvalKey}
                // C6：工具调用行的「审批 apr-…」链接按该锚点跳到这里。
                id={approvalHistoryAnchorId(row.approvalKey)}
                data-testid="employee-session-approval-history-item"
                className="space-y-1 rounded-card border border-border-subtle bg-surface-raised/40 px-3 py-2"
              >
                <div className="flex flex-wrap items-center gap-2 text-ui-xs">
                  <Badge tone={decisionTone(view.decision)}>{view.decisionLabel}</Badge>
                  <code className="font-mono font-medium text-fg-primary">{row.toolName}</code>
                  <span className="text-fg-subtle">
                    {tApprovalHistory('employee.approvalHistory.scope')}：{view.scopeLabel}
                  </span>
                  {view.executionLabel ? (
                    <span
                      className={view.execution === 'executed' ? 'text-success' : 'text-warning'}
                      data-testid="employee-session-approval-history-execution"
                    >
                      {view.executionLabel}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-3 text-ui-xs text-fg-subtle">
                  <span>
                    {tApprovalHistory('employee.approvalHistory.operator')}：{view.operator}
                  </span>
                  {/*
                   * C8：「到期」与「系统已关闭」分开说——只有后端说 expired 才敢说被关掉，
                   * 否则 granted 但过了有效期的行会被渲染成假事实。
                   */}
                  <span
                    className={expiryClass(expiry.state)}
                    data-testid="employee-session-approval-history-expiry"
                    data-expiry-state={expiry.state}
                  >
                    {expiry.label}
                    {expiry.closedAt
                      ? ` · ${tApprovalExpiry('employee.approvalExpiry.closedAt', approvalTimeText(expiry.closedAt))}`
                      : ''}
                  </span>
                  {view.decidedAt ? (
                    <span className="tabular-nums">
                      {tApprovalHistory('employee.approvalHistory.decidedAt')}：
                      {approvalTimeText(view.decidedAt)}
                    </span>
                  ) : null}
                </div>
                {row.reason ? (
                  <p className="whitespace-pre-wrap break-words text-ui-xs text-fg-secondary">
                    {tApprovalHistory('employee.approvalHistory.reason')}：{row.reason}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export default SessionApprovalHistory;
