/**
 * P4-C 节点详情抽屉（只读）。blocked/escalated 的 node_run 提供深链「处理」入口，
 * 紧邻一个明确的禁用态：真实接管写操作属于后续切片，这里不调用任何写端点。
 */
import { useT } from '../view';
import type { GraphNode, NodeRun } from '../api';
import { JoinPolicyLabel, RunStateLabel } from './Labels';
import { isHandleableState, NODE_KIND_CLASS } from '../view';
import TakeoverSkeleton from './TakeoverSkeleton';
import { EmptyHint, SideDrawer } from './Ui';

interface NodeDetailDrawerProps {
  node: GraphNode | null;
  nodeRuns: readonly NodeRun[];
  onClose: () => void;
}

export default function NodeDetailDrawer({ node, nodeRuns, onClose }: NodeDetailDrawerProps) {
  const t = useT();
  const selectedRuns = nodeRuns.filter((run) => run.nodeId === node?.id);

  return (
    <SideDrawer
      open={node !== null}
      onClose={onClose}
      title={t('orch.node.detail.title')}
      testId="orch-node-drawer"
    >
      {node ? (
        <div className="acf-orch-detail">
          <div className={`acf-orch-kind-chip ${NODE_KIND_CLASS[node.nodeType]}`} data-testid="orch-node-kind">
            <span className="acf-orch-kind-chip__dot" aria-hidden="true" />
            {node.nodeType}
          </div>
          <dl className="acf-orch-kv">
            <dt>{t('orch.node.field.id')}</dt>
            <dd data-testid="orch-node-id">{node.id}</dd>
            <dt>{t('orch.node.field.key')}</dt>
            <dd>{node.nodeKey}</dd>
            <dt>{t('orch.node.field.kind')}</dt>
            <dd>{node.nodeType}</dd>
            <dt>{t('orch.node.field.join')}</dt>
            <dd><JoinPolicyLabel policy={node.joinPolicy} /></dd>
            <dt>{t('orch.node.field.maxAttempts')}</dt>
            <dd>{node.maxAttempts}</dd>
            <dt>{t('orch.node.field.slaMs')}</dt>
            <dd>{node.slaMs ?? '—'}</dd>
          </dl>

          <h4>{t('orch.run.nodeRuns')}</h4>
          {selectedRuns.length === 0 ? (
            <EmptyHint text={t('orch.node.runs.empty')} />
          ) : (
            <ul className="acf-orch-run-list" data-testid="orch-node-runs">
              {selectedRuns.map((run) => (
                <li key={run.id} className="acf-orch-run-item">
                  <div className="acf-orch-run-item__head">
                    <span data-testid="orch-node-run-state"><RunStateLabel state={run.state} /></span>
                    <span className="acf-orch-run-item__attempt">
                      {t('orch.node.field.attempt')} {run.attempt}
                    </span>
                  </div>
                  <div className="acf-orch-run-item__meta">
                    {run.assignedCloneId ?? '—'} · checkpoint {run.checkpointSeq} · {run.slaAt ?? '—'}
                  </div>
                  {isHandleableState(run.state) ? <TakeoverSkeleton run={run} /> : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </SideDrawer>
  );
}
