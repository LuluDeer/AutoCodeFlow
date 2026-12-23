/**
 * Plan 模式紧凑步骤卡（底座 UI，接线由 lead 完成）。
 * 只消费 props，不发 IPC / 不做网络请求；字阶只用 text-ui-*，颜色只用语义令牌。
 */
import React, { useId, useState } from 'react';
import { cn } from '../../ui';
import type { PlanStep, PlanStepState } from '../conversation/planSteps';
import { tPlan, type PlanTextKey } from '../texts-plan';

export interface TodoPanelProps {
  steps: readonly PlanStep[];
  title?: string;
  streaming?: boolean;
  /** true 时全完成也保留摘要卡；默认 false 时全完成整卡返回 null。 */
  defaultOpen?: boolean;
}

const STATE_KEY: Record<PlanStepState, PlanTextKey> = {
  pending: 'plan.step.pending',
  in_progress: 'plan.step.inProgress',
  completed: 'plan.step.completed',
};

export default function TodoPanel({
  steps, title, streaming = false, defaultOpen = false,
}: TodoPanelProps): React.JSX.Element | null {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  const list: readonly PlanStep[] = Array.isArray(steps) ? [...steps] : [];
  const total = list.length;
  if (total === 0) return null;

  let completed = 0;
  for (const step of list) if (step.state === 'completed') completed += 1;
  const allDone = completed === total;
  if (allDone && !defaultOpen) return null;

  const current = list.find((step) => step.state === 'in_progress')
    ?? list.find((step) => step.state === 'pending') ?? null;
  const count = tPlan('plan.count', completed, total);
  const countAria = tPlan('plan.count.aria', completed, total);
  const canToggle = !allDone;
  const toggleLabel = open ? tPlan('plan.collapse') : tPlan('plan.expand');
  const heading = title || tPlan('plan.title.default');
  const headerContent = (
    <>
      <span className="min-w-0 flex-1 truncate font-medium">{heading}</span>
      <span
        className="shrink-0 rounded-full bg-subtle px-1.5 text-ui-xs tabular-nums text-fg-secondary"
        title={countAria}
        aria-label={countAria}
      >
        {count}
      </span>
      {canToggle ? (
        <span aria-hidden="true" className="shrink-0 text-ui-xs text-fg-muted">{open ? '▾' : '▸'}</span>
      ) : null}
    </>
  );
  const headerClass = 'flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-fg-primary transition-colors hover:bg-menu-hover/60';

  return (
    <section
      data-testid="wb-todo-panel"
      data-streaming={streaming ? 'true' : undefined}
      aria-label={heading}
      className="overflow-hidden rounded-lg border border-border-subtle bg-card/80 text-ui-xs"
    >
      {canToggle ? (
        <button
          type="button"
          data-testid="wb-todo-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          aria-label={toggleLabel}
          onClick={() => { setOpen(!open); }}
          className={`${headerClass} cursor-pointer`}
        >
          {headerContent}
        </button>
      ) : (
        <div data-testid="wb-todo-header" className={headerClass}>{headerContent}</div>
      )}

      {allDone ? (
        <p
          data-testid="wb-todo-done"
          className="m-0 border-t border-border-subtle/70 px-2.5 py-1 text-ui-xs text-success"
        >
          {tPlan('plan.allDone')}
        </p>
      ) : null}

      {current ? (
        <div className="flex items-center gap-1.5 border-t border-border-subtle/70 px-2.5 py-1 text-ui-xs text-fg-secondary">
          <span className="shrink-0 text-fg-muted">
            {current.state === 'in_progress' ? tPlan('plan.current.label') : tPlan('plan.next.label')}
          </span>
          <span data-testid="wb-todo-current" title={current.text} className="min-w-0 flex-1 truncate text-fg-primary">
            {current.text}
          </span>
          {streaming ? (
            <span
              data-testid="wb-todo-streaming"
              role="status"
              aria-label={tPlan('plan.streaming.aria')}
              className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent motion-reduce:animate-none"
            />
          ) : null}
        </div>
      ) : null}

      {open && canToggle ? (
        <ul
          id={bodyId}
          data-testid="wb-todo-list"
          aria-label={tPlan('plan.steps.aria')}
          className="m-0 max-h-40 list-none overflow-auto border-t border-border-subtle/70 py-1 pl-0"
        >
          {list.filter((step) => step.state !== 'completed').map((step) => (
            <li
              key={step.id}
              data-testid="wb-todo-item"
              data-state={step.state}
              className={cn(
                'flex items-start gap-1.5 px-2.5 py-0.5 text-ui-xs',
                step.state === 'in_progress' ? 'text-fg-primary' : 'text-fg-secondary',
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'mt-px flex size-3 shrink-0 items-center justify-center rounded text-ui-xs leading-none',
                  step.state === 'in_progress' ? 'bg-accent-soft text-accent' : 'bg-subtle text-fg-muted',
                )}
              >
                {step.state === 'in_progress' ? '•' : '○'}
              </span>
              <span className="min-w-0 flex-1 break-words">{step.text}</span>
              <span className="sr-only">{tPlan(STATE_KEY[step.state])}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
