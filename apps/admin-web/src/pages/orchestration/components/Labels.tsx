/**
 * 只读文案映射：全部使用字面量 t() key，避免 i18n-key-check 的动态键登记面。
 *
 * RunStateLabel 的 case 必须覆盖 DDL `chk_orch_node_run_state` 的全部取值
 * （created/queued/running/blocked/escalated/succeeded/failed/cancelled/
 * taken_over）与 run 侧多出来的 paused；少一个就会在真栈里显示「未知状态」
 * （R13 缺 queued：resume 把节点放回 queued 后抽屉里就是这么显示的）。
 */
import type { NodeRun, TraceSpan } from '../api';
import { useT } from '../view';

/** 图定义的状态与运行状态是两组枚举（chk_orch_graph_status）。 */
export function GraphStatusLabel({ status }: { status: string }) {
  const t = useT();
  switch (status) {
    case 'active': return <>{t('orch.graph.status.active')}</>;
    case 'archived': return <>{t('orch.graph.status.archived')}</>;
    default: return <>{t('orch.run.unknown')}</>;
  }
}

export function RunStateLabel({ state }: { state: string }) {
  const t = useT();
  switch (state) {
    // 仅 DAG 聚合态会用到：全部 created/queued 时折叠为「待运行」，不是后端状态。
    case 'pending': return <>{t('orch.run.pending')}</>;
    case 'created': return <>{t('orch.run.created')}</>;
    case 'queued': return <>{t('orch.run.queued')}</>;
    case 'running': return <>{t('orch.run.running')}</>;
    case 'paused': return <>{t('orch.run.paused')}</>;
    case 'blocked': return <>{t('orch.run.blocked')}</>;
    case 'escalated': return <>{t('orch.run.escalated')}</>;
    case 'taken_over': return <>{t('orch.run.taken_over')}</>;
    case 'succeeded': return <>{t('orch.run.succeeded')}</>;
    case 'failed': return <>{t('orch.run.failed')}</>;
    case 'cancelled': return <>{t('orch.run.cancelled')}</>;
    default: return <>{t('orch.run.unknown')}</>;
  }
}

export function SpanKindLabel({ kind }: { kind: TraceSpan['kind'] }) {
  const t = useT();
  switch (kind) {
    case 'graph.start': return <>{t('orch.trace.kind.graph.start')}</>;
    case 'fork': return <>{t('orch.trace.kind.fork')}</>;
    case 'node.start': return <>{t('orch.trace.kind.node.start')}</>;
    case 'tool.call': return <>{t('orch.trace.kind.tool.call')}</>;
    case 'checkpoint.write': return <>{t('orch.trace.kind.checkpoint.write')}</>;
    case 'decision': return <>{t('orch.trace.kind.decision')}</>;
    case 'join': return <>{t('orch.trace.kind.join')}</>;
    case 'intervention': return <>{t('orch.trace.kind.intervention')}</>;
    case 'node.end': return <>{t('orch.trace.kind.node.end')}</>;
    case 'graph.end': return <>{t('orch.trace.kind.graph.end')}</>;
    default: return <>{t('orch.run.unknown')}</>;
  }
}

export function JoinPolicyLabel({ policy }: { policy: NodeRun['joinPolicy'] }) {
  const t = useT();
  switch (policy) {
    case 'all': return <>{t('orch.node.join.all')}</>;
    case 'any': return <>{t('orch.node.join.any')}</>;
    case 'brain': return <>{t('orch.node.join.brain')}</>;
    default: return <>{t('orch.node.join.none')}</>;
  }
}
