/**
 * Plan 模式批准卡：只读摘要 + 用户显式批准。纯渲染组件，不直接发 IPC。
 */
import React from 'react';
import { cn } from '../../ui';
import type { PlanStep } from '../conversation/planSteps';
import {
  PLAN_APPROVAL_SEND_TEXT,
  planApprovalSnippet,
} from '../conversation/plan-approval';
import { planApprovalT } from '../conversation/plan-approval-texts';

export interface PlanApprovalCardProps {
  step: PlanStep;
  onAccept: () => void;
  onDismiss: () => void;
}

export default function PlanApprovalCard({
  step,
  onAccept,
  onDismiss,
}: PlanApprovalCardProps): React.JSX.Element | null {
  const snippet = planApprovalSnippet(step);
  const title = planApprovalT('plan.approval.title');
  const acceptLabel = planApprovalT('plan.approval.accept');
  const acceptAria = `${planApprovalT('plan.approval.acceptAria')}：${PLAN_APPROVAL_SEND_TEXT}`;
  const dismissLabel = planApprovalT('plan.approval.dismiss');

  return (
    <section
      data-testid="wb-plan-approval"
      aria-label={title}
      className="flex flex-wrap items-center gap-2 rounded-lg border border-border-subtle bg-subtle/40 px-3 py-2 text-ui-xs text-fg-secondary"
    >
      <span className="font-medium text-fg-primary">{title}</span>
      <span
        data-testid="wb-plan-approval-text"
        title={snippet || undefined}
        aria-label={planApprovalT('plan.approval.snippetAria')}
        className={cn('min-w-0 flex-1 truncate text-fg-secondary')}
      >
        {snippet || '—'}
      </span>
      <span className="w-full text-fg-muted">{planApprovalT('plan.approval.body')}</span>
      <button
        type="button"
        data-testid="wb-plan-approval-accept"
        aria-label={acceptAria}
        title={acceptAria}
        onClick={onAccept}
        className="cursor-pointer rounded-md border border-border-default bg-elevated px-2 py-1 text-ui-xs font-medium text-fg-primary transition-colors hover:bg-menu-hover/60"
      >
        {acceptLabel}
      </button>
      <button
        type="button"
        data-testid="wb-plan-approval-dismiss"
        aria-label={planApprovalT('plan.approval.dismissAria')}
        title={dismissLabel}
        onClick={onDismiss}
        className="cursor-pointer rounded-md border border-border-subtle bg-transparent px-2 py-1 text-ui-xs text-fg-secondary transition-colors hover:bg-menu-hover/60"
      >
        {dismissLabel}
      </button>
    </section>
  );
}
