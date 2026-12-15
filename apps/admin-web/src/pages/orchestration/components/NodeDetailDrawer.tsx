/**
 * P4-C/P4-E/P4-D 节点详情抽屉。每个 node_run 按 state 显示人工干预动作面板（矩阵见
 * ../intervention）。三种「等人」的情形各有自己的入口：
 *   · blocked：可执行的 resume/cancel（节点级端点，pause 之后用户唯一的闭环出口）
 *     与「处理」深链；
 *   · escalated（P4-E）：升级处置三动作（takeover/cancel/resume，走
 *     escalation-disposition 端点）与同一深链。升级件在这里**从只读变成可动作**，
 *     因为「已升级」如果没人能收口，就等于节点永远停在那 —— 但也没有一键放行：
 *     每个动作都要理由、二次确认，且服务端会写审计行。
 *   · 闸门（P4-D）：`human_approval` / `wait_event` 且仍在 running 时给
 *     批准 / 拒绝 / 上报事件（判据与角色门控见 ../gates）。传输层在「在等」期间
 *     刻意不改节点状态，所以 running 就是待处置；blocked / escalated 仍走上面两条。
 */
import { useEffect, useState } from 'react';
import { displayDuration, useT } from '../view';
import type { GraphNode, NodeRun } from '../api';
import { JoinPolicyLabel, RunStateLabel } from './Labels';
import { isHandleableState, NODE_KIND_CLASS } from '../view';
import { actionsForState, ESCALATION_STATE, escalatedForMs } from '../intervention';
import InterventionActions from './InterventionActions';
import NodeGateActions from './NodeGateActions';
import NodeRunCreate from './NodeRunCreate';
import TakeoverSkeleton from './TakeoverSkeleton';
import { EmptyHint, SideDrawer } from './Ui';

interface NodeDetailDrawerProps {
  node: GraphNode | null;
  nodeRuns: readonly NodeRun[];
  /** 当前选中的 run：有值时在抽屉内提供「新建节点实例」入口（预填当前 nodeKey）。 */
  runId?: string;
  onClose: () => void;
  /** 干预成功 → 页面重拉图/节点/run/trace。 */
  onActionDone: () => void;
  /** 干预失败 → 页面顶部错误条（不改变已渲染的读模型）。 */
  onActionError: (message: string) => void;
}

export default function NodeDetailDrawer({
  node,
  nodeRuns,
  runId,
  onClose,
  onActionDone,
  onActionError,
}: NodeDetailDrawerProps) {
  const t = useT();
  const selectedRuns = nodeRuns.filter((run) => run.nodeId === node?.id);
  /**
   * 关闭时 node 已是 null，拿不到 nodeKey；记住最后一个非空节点，让焦点能按
   * 「同一个节点入口」归位（干预成功后图会重拉，入口是重渲染后的新按钮）。
   */
  const [lastNodeKey, setLastNodeKey] = useState<string | null>(null);
  useEffect(() => {
    if (node) setLastNodeKey(node.nodeKey);
  }, [node]);

  return (
    <SideDrawer
      open={node !== null}
      onClose={onClose}
      title={t('orch.node.detail.title')}
      closeLabel={t('orch.dialog.close')}
      returnFocusSelector={
        lastNodeKey ? `[data-testid="orch-node"][data-node-key="${lastNodeKey}"]` : undefined
      }
      fallbackSelector='[data-testid="orch-detail-page"]'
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

          <div className="acf-orch-node-runs-head">
            <h4>{t('orch.run.nodeRuns')}</h4>
            {runId ? (
              <NodeRunCreate
                runId={runId}
                defaultNodeKey={node.nodeKey}
                onCreated={onActionDone}
              />
            ) : null}
          </div>
          {selectedRuns.length === 0 ? (
            <EmptyHint text={t('orch.node.runs.empty')} />
          ) : (
            <ul className="acf-orch-run-list" data-testid="orch-node-runs">
              {selectedRuns.map((run) => {
                // blocked：深链入口 + 节点级 resume/cancel（骨架隐藏重复的状态文案，
                // 否则抽屉里会出现两遍「已阻塞」）；escalated：仍只有深链，不混入
                // 任何可执行动作（升级件的出口是人工处理流程，不做一键放行）。
                const handleable = isHandleableState(run.state);
                const hasActions = actionsForState(run.state).length > 0;
                return (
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
                    {/* 「被看见」在抽屉里的那一份：违约时刻 + 已经等了多久。
                        时长在渲染期按 result.slaBreachedAt 算，不缓存。 */}
                    {run.state === ESCALATION_STATE ? (
                      <div className="acf-orch-run-item__meta" data-testid="orch-escalation-age">
                        {t('orch.escalation.label.slaAt')} {run.slaAt ?? '—'} ·{' '}
                        {t('orch.escalation.label.escalatedFor')}{' '}
                        {(() => {
                          const age = escalatedForMs(run.result, run.slaAt, Date.now());
                          return age === null ? '—' : displayDuration(age);
                        })()}
                      </div>
                    ) : null}
                    {/* 闸门节点的人工操作面（P4-D）：节点类型 + 仍在 running 才出现，
                        否则组件自己返回 null。与下面的干预动作并列：pause 是「先拦住」，
                        批准 / 上报事件才是「推进它」。 */}
                    <NodeGateActions
                      node={node}
                      run={run}
                      onRefetch={onActionDone}
                      onError={onActionError}
                    />
                    {handleable ? <TakeoverSkeleton run={run} hideState={hasActions} /> : null}
                    {handleable && !hasActions ? null : (
                      <InterventionActions
                        run={run}
                        onRefetch={onActionDone}
                        onError={onActionError}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </SideDrawer>
  );
}
