/**
 * 运行实例（含 run 级动作及深链节点处置）+ 只读 trace 时间线。错误态与空态严格区分；
 * 所有 span 均来自 GET /orchestration-runs/:id/trace，不写 trace、不重放事件。
 */
import { useEffect, useRef, useState } from 'react';
import type { NodeRun, RunDetail, RunRow, TraceSpan } from '../api';
import { useT } from '../view';
import { displayDuration, displayTime, isHandleableState, useNowMs } from '../view';
import { readNodeRunBlockedReason } from '../blockedReason';
import BlockedReasonNote from './BlockedReasonNote';
import { RunStateLabel, SpanKindLabel } from './Labels';
import InterventionActions from './InterventionActions';
import NodeRunCreate from './NodeRunCreate';
import { canCreateNodeRun } from './nodeRunCreateForm';
import RunActions from './RunActions';
import TakeoverSkeleton from './TakeoverSkeleton';
import { EmptyHint, ErrorBlock, Skeleton } from './Ui';
import WaitingOnPanel from './WaitingOnPanel';
import RunOverviewDrawer from './RunOverviewDrawer';

interface RunTracePanelProps {
  runs: readonly RunRow[];
  selectedRunId?: string;
  onSelectRun: (id: string) => void;
  /** 详情读模型（含 waitingOn / waitingNodes，见 api.ts 的 RunDetail）。 */
  runDetail?: RunDetail | null;
  spans: readonly TraceSpan[];
  runsLoading?: boolean;
  runsError?: unknown;
  onRetryRuns?: () => void;
  traceLoading?: boolean;
  traceError?: unknown;
  onRetryTrace?: () => void;
  highlightedNodeRunId?: string;
  /** 仅运行深链页提供：图详情页在节点抽屉中处置，不重复挂载确认框。 */
  nodeIntervention?: { onRefetch: () => void; onError: (message: string) => void };
  /** 非根 node_run 建行成功后的读模型重拉（run 详情 / 节点实例列表）。 */
  onNodeRunCreated?: () => void;
  /** run 级动作（pause/resume/cancel）成功后的读模型重拉；两个回调都给才渲染动作条。 */
  onRunRefetch?: () => void;
  /** run 级动作失败（原始错误，页面在渲染期按当前语言翻译）→ 顶部错误条（旧数据保持不变）。 */
  onRunError?: (error: unknown) => void;
}

export default function RunTracePanel({
  runs,
  selectedRunId,
  onSelectRun,
  runDetail,
  spans,
  runsLoading = false,
  runsError,
  onRetryRuns,
  traceLoading = false,
  traceError,
  onRetryTrace,
  highlightedNodeRunId,
  nodeIntervention,
  onNodeRunCreated,
  onRunRefetch,
  onRunError,
}: RunTracePanelProps) {
  const t = useT();
  const [overviewRunId, setOverviewRunId] = useState<string | null>(null);

  const nodeRuns: readonly NodeRun[] = runDetail?.nodeRuns ?? [];
  const handleable = nodeRuns.filter((run) => isHandleableState(run.state));
  // 有原因才起表：倒计时与「已卡住多久」都要每秒推进，没有原因就不该常驻定时器。
  const nowMs = useNowMs(
    nodeRuns.some((run) => readNodeRunBlockedReason(run) !== null),
  );
  const targetId = nodeIntervention ? highlightedNodeRunId : undefined;
  const target = handleable.find((run) => run.id === targetId && run.runId === selectedRunId);
  const targetRef = useRef<HTMLLIElement>(null);
  const unavailableRef = useRef<HTMLParagraphElement>(null);

  // 仅导航时定位；同一 run 的写后重拉不能打断对话框的焦点归还。
  useEffect(() => {
    if (targetId === undefined) return;
    const destination = targetRef.current ?? unavailableRef.current;
    destination?.focus({ preventScroll: true });
    destination?.scrollIntoView?.({ block: 'center' });
  }, [targetId, selectedRunId]);

  return (
    <aside className="acf-orch-side" aria-label={t('orch.detail.section.runs')}>
      <section className="acf-orch-panel" data-testid="orch-run-list">
        <h3>{t('orch.detail.section.runs')}</h3>
        {runsError ? (
          <ErrorBlock
            title={t('orch.detail.runs.loadFail')}
            onRetry={onRetryRuns}
            retryLabel={t('orch.refresh')}
          />
        ) : runsLoading && runs.length === 0 ? (
          <Skeleton rows={3} />
        ) : runs.length === 0 ? (
          <EmptyHint text={t('orch.detail.empty.runs')} />
        ) : (
          <ul className="acf-orch-run-list">
            {runs.map((run) => (
              <li key={run.id}>
                <button
                  type="button"
                  className="acf-orch-run-select"
                  data-testid="orch-run-item"
                  data-run-id={run.id}
                  aria-current={run.id === selectedRunId ? 'true' : undefined}
                  onClick={() => onSelectRun(run.id)}
                >
                  <span className="acf-orch-run-select__state"><RunStateLabel state={run.status} /></span>
                  <span className="acf-orch-run-select__trace">{run.traceId}</span>
                  <span className="acf-orch-run-select__time">{displayTime(run.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {runDetail ? (
        <section className="acf-orch-panel" data-testid="orch-run-nodes">
          <div className="acf-orch-node-runs-head">
            <h3>{t('orch.run.nodeRuns')}</h3>
            {onNodeRunCreated && canCreateNodeRun(runDetail.state) ? (
              <NodeRunCreate
                runId={runDetail.id}
                onCreated={onNodeRunCreated}
                triggerTestId="orch-run-node-create-open"
              />
            ) : null}
          </div>
          {onRunRefetch && onRunError ? (
            <RunActions
              runId={runDetail.id}
              state={runDetail.state}
              onRefetch={onRunRefetch}
              onError={onRunError}
            />
          ) : null}
          <WaitingOnPanel detail={runDetail} />
          {targetId !== undefined && !target ? (
            <p
              ref={unavailableRef}
              className="acf-orch-panel__hint"
              role="status"
              tabIndex={-1}
              data-testid="orch-takeover-unavailable"
            >
              {t('orch.takeover.unavailable')}
            </p>
          ) : null}
          <ul className="acf-orch-run-list">
            {nodeRuns.map((run) => (
              <li
                key={run.id}
                ref={run.id === targetId ? targetRef : undefined}
                tabIndex={run.id === targetId ? -1 : undefined}
                className="acf-orch-run-node"
                data-testid="orch-run-node"
                data-node-run-id={run.id}
                data-highlighted={run.id === highlightedNodeRunId ? 'true' : undefined}
              >
                <div className="acf-orch-run-node__head">
                  <span>{run.nodeId}</span>
                  <RunStateLabel state={run.state} />
                </div>
                <BlockedReasonNote nodeRun={run} nowMs={nowMs} />
                {nodeIntervention && run === target ? (
                  <InterventionActions
                    run={run}
                    onRefetch={nodeIntervention.onRefetch}
                    onError={nodeIntervention.onError}
                  />
                ) : isHandleableState(run.state) ? (
                  <TakeoverSkeleton run={run} hideState />
                ) : null}
              </li>
            ))}
          </ul>
          {handleable.length === 0 ? null : (
            <p className="acf-orch-panel__hint">{t('orch.takeover.hint')}</p>
          )}
        </section>
      ) : null}

      <section className="acf-orch-panel" data-testid="orch-trace-panel">
        <h3>{t('orch.detail.section.trace')}</h3>
        {traceError ? (
          <ErrorBlock
            title={t('orch.detail.trace.loadFail')}
            onRetry={onRetryTrace}
            retryLabel={t('orch.refresh')}
          />
        ) : traceLoading ? (
          <Skeleton rows={3} />
        ) : spans.length === 0 ? (
          <EmptyHint text={t('orch.detail.empty.trace')} />
        ) : (
          <ol className="acf-orch-timeline" data-testid="orch-trace-timeline">
            {spans.map((span) => (
              <li key={span.id} className="acf-orch-timeline__item" data-testid="orch-trace-span" data-kind={span.kind}>
                <div className="acf-orch-timeline__head">
                  <span className="acf-orch-timeline__kind"><SpanKindLabel kind={span.kind} /></span>
                  <time dateTime={span.startedAt}>{displayTime(span.startedAt)}</time>
                </div>
                <div className="acf-orch-timeline__meta">
                  <span>{span.spanId}</span>
                  {span.endedAt ? <span>{displayDuration(new Date(span.endedAt).getTime() - new Date(span.startedAt).getTime())}</span> : null}
                  {span.agentRunId ? (
                    <button
                      type="button"
                      className="acf-orch-run-overview__link"
                      data-testid="orch-overview-open"
                      onClick={() => setOverviewRunId(span.agentRunId ?? null)}
                    >
                      {t('orch.overview.open')}
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      <RunOverviewDrawer
        agentRunId={overviewRunId}
        open={overviewRunId !== null}
        onClose={() => setOverviewRunId(null)}
      />
    </aside>
  );
}
