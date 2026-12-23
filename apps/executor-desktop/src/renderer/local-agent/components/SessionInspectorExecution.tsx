/**
 * 会话详情 · 执行 Tab（R385 WB-01）。
 */
import React from 'react';
import { Loader2 } from 'lucide-react';
import { StepRow, t } from './shared';
import { Badge, Button } from '../../ui';
import { lt } from '../texts';
import type { LocalSession, LocalStep } from '../types';

const EXECUTION_STEP_PAGE = 60;

export interface ExecutionSummary {
  total: number;
  tools: number;
  failed: number;
}

export function executionSummaryOf(steps: readonly LocalStep[]): ExecutionSummary {
  const list = Array.isArray(steps) ? steps : [];
  return {
    total: list.length,
    tools: list.filter((step) => step.kind === 'tool').length,
    failed: list.filter((step) => step.toolPart?.status === 'error').length,
  };
}

export interface SessionInspectorExecutionProps {
  activeSession: LocalSession;
}

export default function SessionInspectorExecution({ activeSession }: SessionInspectorExecutionProps): React.JSX.Element {
  const steps = Array.isArray(activeSession.steps) ? activeSession.steps : [];
  const [page, setPage] = React.useState<{ sessionId: string; count: number }>({
    sessionId: activeSession.id,
    count: EXECUTION_STEP_PAGE,
  });
  const visibleCount = page.sessionId === activeSession.id ? page.count : EXECUTION_STEP_PAGE;
  const visibleSteps = steps.slice(0, visibleCount);
  const remaining = Math.max(0, steps.length - visibleSteps.length);
  const summary = executionSummaryOf(steps);

  return (
    <section className="space-y-3 text-xs" data-testid="inspector-execution">
      <div className="space-y-2 border-b border-border-subtle pb-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">{lt('localWb4.inspector.execution.title')}</h3>
          {activeSession.status === 'running' ? (
            <Badge tone="accent" size="sm" data-testid="inspector-execution-running">
              <Loader2 className="size-3 animate-spin" />
              {lt('localWb4.inspector.execution.running')}
            </Badge>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted tabular-nums" data-testid="inspector-execution-summary">
          <span data-testid="inspector-execution-total">
            {lt('localWb4.inspector.execution.total', summary.total)}
          </span>
          <span className="text-border-default select-none" aria-hidden="true">·</span>
          <span data-testid="inspector-execution-tools">
            {lt('localWb4.inspector.execution.tools', summary.tools)}
          </span>
          <span className="text-border-default select-none" aria-hidden="true">·</span>
          <span className={summary.failed > 0 ? 'font-medium text-danger' : undefined} data-testid="inspector-execution-failed">
            {lt('localWb4.inspector.execution.failed', summary.failed)}
          </span>
        </div>
      </div>

      {steps.length === 0 ? (
        <p className="py-2 text-xs text-fg-muted" data-testid="inspector-execution-empty">
          {lt('localWb4.inspector.execution.empty')}
        </p>
      ) : (
        <ol className="space-y-1" data-testid="inspector-execution-list">
          {visibleSteps.map((step) => (
            <li key={step.stepId ?? `${step.seq}-${step.timestamp}`}>
              <StepRow step={step} texts={t} sessionId={activeSession.id} />
            </li>
          ))}
        </ol>
      )}

      {remaining > 0 ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="w-full text-fg-muted hover:text-fg-primary"
          data-testid="inspector-execution-show-more"
          onClick={() => setPage((current) => ({
            sessionId: activeSession.id,
            count: Math.min((current.sessionId === activeSession.id ? current.count : EXECUTION_STEP_PAGE) + EXECUTION_STEP_PAGE, steps.length),
          }))}
        >
          {lt('localWb4.execution.showMore', remaining)}
        </Button>
      ) : null}
    </section>
  );
}
