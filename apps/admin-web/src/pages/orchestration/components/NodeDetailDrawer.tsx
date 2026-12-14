/**
 * P4-C 节点详情抽屉。每个 node_run 按 state 显示人工干预动作面板（矩阵见
 * ../intervention）；blocked/escalated 仍保留深链「处理」入口与明确的禁用态，
 * 因为那两个状态的出口是人工审批/升级流程，不是一次 API 调用。
 */
import { useT } from '../view';
import type { GraphNode, NodeRun } from '../api';
import { JoinPolicyLabel, RunStateLabel } from './Labels';
import { isHandleableState, NODE_KIND_CLASS } from '../view';
import InterventionActions from './InterventionActions';
import TakeoverSkeleton from './TakeoverSkeleton';
import { EmptyHint, SideDrawer } from './Ui';

interface NodeDetailDrawerProps {
  node: GraphNode | null;
  nodeRuns: readonly NodeRun[];
  onClose: () => void;
  /** 干预成功 → 页面重拉图/节点/run/trace。 */
  onActionDone: () => void;
  /** 干预失败 → 页面顶部错误条（不改变已渲染的读模型）。 */
  onActionError: (message: string) => void;
}

export default function NodeDetailDrawer({
  node,
  nodeRuns,
  onClose,
  onActionDone,
  onActionError,
}: NodeDetailDrawerProps) {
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
                  {isHandleableState(run.state) ? (
                    <TakeoverSkeleton run={run} />
                  ) : (
                    <InterventionActions
                      run={run}
                      onRefetch={onActionDone}
                      onError={onActionError}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </SideDrawer>
  );
}
