/**
 * 会话详情 · 执行 Tab（R385 WB-01）。
 *
 * 只读渐进展示 activeSession.steps（首屏 60 步，按需 +60），直接复用 shared.tsx 的 StepRow：
 * 不传 actions，因此没有 StepActionMenu / 撤销 / 重试等行内操作；工具输出
 * （2000 字符截断提示）、diff、状态徽标、时间与序号都由 StepRow 统一渲染。
 *
 * 该组件只在「执行」Tab 激活时由 SessionInspector 挂载，切走即卸载；
 * 200 步长会话不会在其他 Tab 预先渲染。
 */
import React from 'react';
import { StepRow, t } from './shared';
import { lt } from '../texts';
import type { LocalSession, LocalStep } from '../types';

/** PERF-03：执行 Tab 与对话区同口径渐进渲染——首屏 60 步，「显示更多」每次 +60。 */
const EXECUTION_STEP_PAGE = 60;

export interface ExecutionSummary {
  total: number;
  tools: number;
  failed: number;
}

/** 顶部汇总口径：步骤总数 / 工具调用次数 / 失败步数（toolPart.status=error）。 */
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
  // 会话切换时直接回到首屏 60 步，避免沿用上一个会话的展开游标。
  const [page, setPage] = React.useState<{ sessionId: string; count: number }>({
    sessionId: activeSession.id,
    count: EXECUTION_STEP_PAGE,
  });
  const visibleCount = page.sessionId === activeSession.id ? page.count : EXECUTION_STEP_PAGE;
  const visibleSteps = steps.slice(0, visibleCount);
  const remaining = Math.max(0, steps.length - visibleSteps.length);
  const summary = executionSummaryOf(steps);
  return (
    <section className="wb-inspector-block" data-testid="inspector-execution">
      <h3>{lt('localWb4.inspector.execution.title')}</h3>
      <p className="wb-exec-summary" data-testid="inspector-execution-summary">
        <span data-testid="inspector-execution-total">{lt('localWb4.inspector.execution.total', summary.total)}</span>
        <span data-testid="inspector-execution-tools">{lt('localWb4.inspector.execution.tools', summary.tools)}</span>
        <span data-testid="inspector-execution-failed">{lt('localWb4.inspector.execution.failed', summary.failed)}</span>
        {activeSession.status === 'running' ? (
          <span className="wb-exec-running" data-testid="inspector-execution-running">
            {lt('localWb4.inspector.execution.running')}
          </span>
        ) : null}
      </p>
      {steps.length === 0 ? (
        <p className="wb-state-card is-inline" data-testid="inspector-execution-empty">
          {lt('localWb4.inspector.execution.empty')}
        </p>
      ) : (
        <ol className="wb-exec-list" data-testid="inspector-execution-list">
          {visibleSteps.map((step) => (
            <li key={step.stepId ?? `${step.seq}-${step.timestamp}`} className="wb-exec-item">
              <StepRow step={step} texts={t} sessionId={activeSession.id} />
            </li>
          ))}
        </ol>
      )}
      {remaining > 0 ? (
        <button
          type="button"
          className="btn btn-xs btn-outline wb-execution-more"
          data-testid="inspector-execution-show-more"
          onClick={() => setPage((current) => ({
            sessionId: activeSession.id,
            count: Math.min((current.sessionId === activeSession.id ? current.count : EXECUTION_STEP_PAGE) + EXECUTION_STEP_PAGE, steps.length),
          }))}
        >
          {lt('localWb4.execution.showMore', remaining)}
        </button>
      ) : null}
    </section>
  );
}
