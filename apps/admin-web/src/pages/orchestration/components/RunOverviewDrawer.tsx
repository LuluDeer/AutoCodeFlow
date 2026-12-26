/**
 * W43-D（X-21）·「一次 run 一张图」概览抽屉。
 *
 * 只读聚合 GET /runs/:runId/overview：run 本体 + 关联会话 + 工具调用计数 +
 * 工作项 + 产物 + 成本。后端各分段独立降级：某段 `status=degraded` 时只渲染该段
 * 的降级提示，其它段照常展示；本抽屉不做任何写操作。
 *
 * 文案全部走 `t()`；降级原因短码在 `reasonLabel` 里逐字面量映射，避免动态键。
 */
import { useEffect, useState } from 'react';
import type { TFunction } from 'i18next';
import {
  orchestrationApi,
  type OverviewSegment,
  type RunOverviewArtifactSummary,
  type RunOverviewCostSummary,
  type RunOverviewResponse,
  type RunOverviewSessionSummary,
  type RunOverviewToolCallSummary,
  type RunOverviewWorkItemSummary,
} from '../api';
import { errText, useT } from '../view';
import { ErrorBlock, SideDrawer, Skeleton } from './Ui';

interface RunOverviewDrawerProps {
  /** 待查看的 agent_run ID；null 时抽屉不发请求。 */
  agentRunId: string | null;
  open: boolean;
  onClose: () => void;
}

/** 受控降级短码 → 人话；未知码回落通用降级提示。 */
function reasonLabel(t: TFunction, reason: string | null): string {
  switch (reason) {
    case 'no_session':
      return t('orch.overview.reason.no_session');
    case 'session_missing':
      return t('orch.overview.reason.session_missing');
    case 'no_work_item':
      return t('orch.overview.reason.no_work_item');
    case 'query_failed':
      return t('orch.overview.reason.query_failed');
    default:
      return t('orch.overview.degraded');
  }
}

function SegmentHint({
  t,
  segment,
}: {
  t: TFunction;
  segment: OverviewSegment<unknown>;
}) {
  if (segment.status !== 'degraded') return null;
  return (
    <p className="acf-orch-panel__hint" role="status">
      {reasonLabel(t, segment.reason)}
    </p>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="acf-orch-run-overview__field">
      <span className="acf-orch-run-overview__label">{label}</span>
      <span>{value}</span>
    </div>
  );
}

function SessionBlock({ t, segment }: { t: TFunction; segment: OverviewSegment<RunOverviewSessionSummary> }) {
  const data = segment.data;
  return (
    <section className="acf-orch-panel" data-testid="orch-overview-session">
      <h3>{t('orch.overview.session')}</h3>
      <SegmentHint t={t} segment={segment} />
      {data ? (
        <div>
          <Field label={t('orch.overview.session.title')} value={data.title ?? data.id} />
          <Field label={t('orch.overview.session.status')} value={data.status} />
          <Field label={t('orch.overview.session.kind')} value={data.kind} />
        </div>
      ) : null}
    </section>
  );
}

function ToolCallsBlock({ t, segment }: { t: TFunction; segment: OverviewSegment<RunOverviewToolCallSummary> }) {
  const data = segment.data;
  const entries = (map: Record<string, number>) =>
    Object.entries(map).map(([label, count]) => `${label}: ${count}`);
  return (
    <section className="acf-orch-panel" data-testid="orch-overview-tool-calls">
      <h3>{t('orch.overview.toolCalls')}</h3>
      <SegmentHint t={t} segment={segment} />
      {data ? (
        <div>
          <Field label={t('orch.overview.toolCalls.total')} value={String(data.total)} />
          <Field label={t('orch.overview.toolCalls.byStatus')} value={entries(data.byStatus).join(t('common.listSep.comma')) || '—'} />
          <Field label={t('orch.overview.toolCalls.byTier')} value={entries(data.byTier).join(t('common.listSep.comma')) || '—'} />
        </div>
      ) : null}
    </section>
  );
}

function WorkItemsBlock({ t, segment }: { t: TFunction; segment: OverviewSegment<RunOverviewWorkItemSummary[]> }) {
  const items = segment.data ?? [];
  return (
    <section className="acf-orch-panel" data-testid="orch-overview-work-items">
      <h3>{t('orch.overview.workItems')}</h3>
      <SegmentHint t={t} segment={segment} />
      {items.length > 0 ? (
        <ul className="acf-orch-run-overview__list">
          {items.map((item) => (
            <li key={item.id}>
              <Field label={item.id} value={`${item.state} · ${item.source}`} />
              {item.primary ? <span className="acf-orch-run-overview__badge">{t('orch.overview.workItems.primary')}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function ArtifactsBlock({ t, segment }: { t: TFunction; segment: OverviewSegment<RunOverviewArtifactSummary[]> }) {
  const items = segment.data ?? [];
  return (
    <section className="acf-orch-panel" data-testid="orch-overview-artifacts">
      <h3>{t('orch.overview.artifacts')}</h3>
      <SegmentHint t={t} segment={segment} />
      {items.length > 0 ? (
        <ul className="acf-orch-run-overview__list">
          {items.map((artifact) => (
            <li key={artifact.id}>
              <Field label={artifact.display ?? artifact.path} value={`+${artifact.added} / -${artifact.deleted}`} />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function CostBlock({ t, segment }: { t: TFunction; segment: OverviewSegment<RunOverviewCostSummary> }) {
  const data = segment.data;
  return (
    <section className="acf-orch-panel" data-testid="orch-overview-cost">
      <h3>{t('orch.overview.cost')}</h3>
      <SegmentHint t={t} segment={segment} />
      {data ? (
        <div>
          <Field label={t('orch.overview.cost.steps')} value={String(data.stepCount)} />
          <Field
            label={t('orch.overview.cost.tokens')}
            value={`${data.tokensIn} / ${data.tokensOut}`}
          />
          <Field
            label={t('orch.overview.cost.cost')}
            value={data.costMicroUsd ?? '—'}
          />
          <Field label={t('orch.overview.cost.priced')} value={String(data.pricedStepCount)} />
        </div>
      ) : null}
    </section>
  );
}

export default function RunOverviewDrawer({ agentRunId, open, onClose }: RunOverviewDrawerProps) {
  const t = useT();
  const [overview, setOverview] = useState<RunOverviewResponse | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !agentRunId) {
      setOverview(null);
      setError(null);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    orchestrationApi
      .getRunOverview(agentRunId, controller.signal)
      .then((data) => {
        if (cancelled) return;
        setOverview(data);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err);
        setOverview(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [open, agentRunId]);

  const run = overview?.run ?? null;

  return (
    <SideDrawer
      open={open}
      title={t('orch.overview.title')}
      closeLabel={t('orch.overview.close')}
      onClose={onClose}
      testId="orch-run-overview-drawer"
    >
      {error ? (
        <ErrorBlock
          title={t('orch.overview.loadFail')}
          description={errText(error, t('orch.overview.loadFail'))}
          onRetry={() => agentRunId && orchestrationApi.getRunOverview(agentRunId)}
          retryLabel={t('orch.overview.retry')}
        />
      ) : loading && !overview ? (
        <Skeleton rows={4} />
      ) : overview ? (
        <div className="acf-orch-run-overview">
          <section className="acf-orch-panel" data-testid="orch-overview-run">
            <h3>{t('orch.overview.run')}</h3>
            <Field label={t('orch.overview.run.attempt')} value={String(run?.attempt ?? '—')} />
            <Field label={t('orch.overview.run.state')} value={run?.state ?? '—'} />
            <Field label={t('orch.overview.run.employee')} value={run?.employeeId ?? '—'} />
            <Field label={t('orch.overview.run.errorCode')} value={run?.errorCode ?? '—'} />
          </section>
          <SessionBlock t={t} segment={overview.session} />
          <ToolCallsBlock t={t} segment={overview.toolCalls} />
          <WorkItemsBlock t={t} segment={overview.workItems} />
          <ArtifactsBlock t={t} segment={overview.artifacts} />
          <CostBlock t={t} segment={overview.cost} />
        </div>
      ) : null}
    </SideDrawer>
  );
}
